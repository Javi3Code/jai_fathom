/**
 * T3 contract: v0.4 proposalFromComment hardening (odd/tasks/fathom-core-v0.4.md
 * «Contrato v0.4 congelado», advisory of review 15d1c74).
 *
 * Pinned through the public API only:
 * - source_comment_id travels through proposeAction's input, so its
 *   element-id grammar (el:<slug>) applies — a comment with an out-of-grammar
 *   id is rejected as `invalid_input`, and the appended action carries
 *   source_comment_id with no post-mutation;
 * - target_mismatch matrix (as implemented by W23):
 *   * modify/discard: payload.element_id must equal the comment anchor id —
 *     an anchor-matching ref passes, a different element (existing or not)
 *     is `target_mismatch`; the anchor check runs BEFORE unknown_target (a
 *     non-anchor ghost id is target_mismatch, not unknown_target); non-string
 *     refs are left to proposeAction's shape validation (`invalid_input`);
 *   * connect: AT LEAST ONE endpoint must equal the anchor (a
 *     both-endpoints-required rule would only allow self-loops) — source or
 *     target alone matching passes, both endpoints free is `target_mismatch`,
 *     and a mismatch is reported before an unknown endpoint
 *     (source=anchor + ghost target -> unknown_target only because the
 *     anchor check passed);
 *   * payloads without a concrete element reference of this scene (create,
 *     split, merge, integrate, derive_space, discard_branch) are not checked
 *     here and pass with the normal shape validation;
 * - pending purity preserved: the input scene is never mutated, only the
 *   action is appended, and key counters do not move;
 * - through the store: a target_mismatch rejection leaves the stored scene
 *   file byte-identical.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomProposalError,
  FathomValidationError,
  addElement,
  getScene,
  proposalFromComment,
  saveScene,
  sceneFilePath,
  updateScene,
  validateScene,
} from "../../src/index.js";
import type { ProposalPayload, Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v04-proposals-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

function expectCode(fn: () => unknown, code: string, errorType?: new (...args: never[]) => Error): void {
  if (errorType) expect(fn).toThrow(errorType);
  else expect(fn).toThrow();
  try {
    fn();
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect((error as { code: string }).code).toBe(code);
  }
}

/** Scene: keyed A1 (anchor), A2, A3 and one comment anchored to A1. */
function anchoredScene(spaceId = "page:v04-anchor"): {
  scene: Scene;
  commentId: string;
  anchorId: string;
  otherId: string;
  thirdId: string;
} {
  let scene = makeScene(spaceId);
  scene = addNode(scene, "A1", "anchored");
  scene = addNode(scene, "A2", "other");
  scene = addNode(scene, "A3", "third");
  const anchorId = scene.semantic_layer.nodes[0].id;
  const otherId = scene.semantic_layer.nodes[1].id;
  const thirdId = scene.semantic_layer.nodes[2].id;
  scene = addElement(scene, "comments", {
    semantic_type: "note",
    title: "note on A1",
    provenance: HUMAN,
    anchor: anchorId,
    body: "please refine this",
  });
  return { scene, commentId: scene.semantic_layer.comments[0].id, anchorId, otherId, thirdId };
}

describe("proposalFromComment v0.4: source_comment_id through proposeAction", () => {
  it("an out-of-grammar comment id is rejected as invalid_input (grammar path)", () => {
    const { scene, anchorId } = anchoredScene();
    // Hand-built comment whose id violates the element-id grammar (el:<slug>).
    const broken = structuredClone(scene);
    broken.semantic_layer.comments[0].id = "bad-comment-id";
    const frozen = structuredClone(broken);
    expectCode(
      () =>
        proposalFromComment(broken, {
          comment_id: "bad-comment-id",
          change_kind: "modify",
          payload: { element_id: anchorId, patch: { title: "x" } },
        }),
      "invalid_input",
      FathomProposalError,
    );
    expect(broken).toEqual(frozen); // the input scene is untouched
    expect(broken.semantic_layer.agent_actions).toHaveLength(0);
  });

  it("the appended action carries source_comment_id and the input is never mutated", () => {
    const { scene, commentId, anchorId } = anchoredScene();
    const frozen = structuredClone(scene);
    const next = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "modify",
      payload: { element_id: anchorId, patch: { title: "refined" } },
      batch_id: "btc:comment-v04",
    });
    const action = next.semantic_layer.agent_actions[0];
    expect(action.source_comment_id).toBe(commentId);
    expect(action.state).toBe("pending");
    expect(action.target).toBe("A1"); // derived from the anchor key
    expect(next.semantic_layer.nodes).toEqual(frozen.semantic_layer.nodes);
    expect(next.semantic_layer.comments).toEqual(frozen.semantic_layer.comments);
    expect(next.semantic_layer.keys).toEqual(frozen.semantic_layer.keys);
    expect(next.semantic_layer.keys.counters).toEqual({ A: 3 });
    expect(scene).toEqual(frozen); // purity: the input scene was not mutated
    expect(validateScene(next).valid).toBe(true);
  });
});

describe("proposalFromComment v0.4: target_mismatch matrix (advisory of 15d1c74)", () => {
  it("modify: element_id equal to the anchor passes; any other element is target_mismatch", () => {
    const { scene, commentId, anchorId, otherId } = anchoredScene();
    // The anchor itself passes.
    const ok = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "modify",
      payload: { element_id: anchorId, patch: { title: "refined" } },
    });
    expect(ok.semantic_layer.agent_actions[0].state).toBe("pending");
    // A different, existing element: target_mismatch.
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { element_id: otherId, patch: { title: "x" } },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    // The anchor check runs BEFORE unknown_target: a non-anchor ghost id is
    // target_mismatch, not unknown_target.
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { element_id: "el:does-not-exist", patch: { title: "x" } },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
  });

  it("discard: element_id equal to the anchor passes; any other element is target_mismatch", () => {
    const { scene, commentId, anchorId, otherId } = anchoredScene();
    const ok = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "discard",
      payload: { element_id: anchorId },
    });
    expect(ok.semantic_layer.agent_actions[0].state).toBe("pending");
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "discard",
          payload: { element_id: otherId },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "discard",
          payload: { element_id: "el:does-not-exist" },
        }),
      "target_mismatch",
      FathomProposalError,
    );
  });

  it("modify/discard: non-string or missing element_id falls through to shape validation (invalid_input)", () => {
    const { scene, commentId } = anchoredScene();
    // Non-string refs are left to proposeAction's payload shape validation.
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { element_id: 42, patch: { title: "x" } } as unknown as ProposalPayload,
        }),
      "invalid_input",
      FathomProposalError,
    );
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "discard",
          payload: { element_id: null } as unknown as ProposalPayload,
        }),
      "invalid_input",
      FathomProposalError,
    );
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { patch: { title: "x" } } as unknown as ProposalPayload,
        }),
      "invalid_input",
      FathomProposalError,
    );
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
  });

  it("connect: at least one endpoint equal to the anchor passes (source, target or both)", () => {
    const { scene, commentId, anchorId, otherId } = anchoredScene();
    // source is the anchor, target is free.
    const fromAnchor = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "connect",
      payload: { source: anchorId, target: otherId },
    });
    expect(fromAnchor.semantic_layer.agent_actions[0].state).toBe("pending");
    // target is the anchor, source is free.
    const toAnchor = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "connect",
      payload: { source: otherId, target: anchorId },
    });
    expect(toAnchor.semantic_layer.agent_actions[0].state).toBe("pending");
    // A self-loop on the anchor also passes.
    const selfLoop = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "connect",
      payload: { source: anchorId, target: anchorId },
    });
    expect(selfLoop.semantic_layer.agent_actions[0].state).toBe("pending");
  });

  it("connect: both endpoints free (existing or not) is target_mismatch, checked before unknown_target", () => {
    const { scene, commentId, anchorId, otherId, thirdId } = anchoredScene();
    // Both endpoints existing elements, neither the anchor.
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: otherId, target: thirdId },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    // Mismatch wins over unknown_target: a free + ghost pair is still
    // target_mismatch, not unknown_target.
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: otherId, target: "el:does-not-exist" },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    // Only when the anchor check PASSES does the unknown endpoint surface as
    // unknown_target (normal shape validation inside proposeAction).
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: anchorId, target: "el:does-not-exist" },
        }),
      "unknown_target",
      FathomProposalError,
    );
  });

  it("connect: non-string endpoints fall through to shape validation (invalid_input)", () => {
    const { scene, commentId, anchorId } = anchoredScene();
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: 42, target: anchorId } as unknown as ProposalPayload,
        }),
      "invalid_input",
      FathomProposalError,
    );
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: anchorId, target: {} } as unknown as ProposalPayload,
        }),
      "invalid_input",
      FathomProposalError,
    );
    // Both endpoints non-string: no concrete reference, so the anchor check
    // is skipped and proposeAction's shape validation reports invalid_input.
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: 42, target: null } as unknown as ProposalPayload,
        }),
      "invalid_input",
      FathomProposalError,
    );
    // One non-string + one free string endpoint: the string endpoint is a
    // concrete reference that does not match the anchor -> target_mismatch
    // (the anchor check only needs one concrete string to compare).
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: 42, target: "el:ghost" } as unknown as ProposalPayload,
        }),
      "target_mismatch",
      FathomProposalError,
    );
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
  });

  it("payloads without a concrete element reference pass with the normal shape validation", () => {
    const { scene, commentId } = anchoredScene();
    // create: valid shape passes (no anchor check for this scene's elements).
    const created = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "create",
      payload: {
        category: "documents",
        input: { semantic_type: "spec", title: "doc", provenance: HUMAN },
      },
    });
    expect(created.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(created.semantic_layer.agent_actions[0].source_comment_id).toBe(commentId);
    // create: malformed shape -> the normal shape error.
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "create",
          payload: { input: { semantic_type: "spec", title: "doc" } } as unknown as ProposalPayload,
        }),
      "invalid_payload",
      FathomProposalError,
    );
    // split / merge: any object payload passes; a missing payload also passes.
    for (const change_kind of ["split", "merge"] as const) {
      const withPayload = proposalFromComment(scene, {
        comment_id: commentId,
        change_kind,
        payload: { note: "record-only" } as unknown as ProposalPayload,
      });
      expect(withPayload.semantic_layer.agent_actions[0].change_kind).toBe(change_kind);
      const noPayload = proposalFromComment(scene, { comment_id: commentId, change_kind });
      expect(noPayload.semantic_layer.agent_actions.at(-1)?.change_kind).toBe(change_kind);
    }
    // integrate: valid shape passes; missing element_keys -> invalid_payload.
    const integrated = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "integrate",
      payload: { source_space_id: "page:source", element_keys: ["A1"] },
    });
    expect(integrated.semantic_layer.agent_actions.at(-1)?.state).toBe("pending");
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "integrate",
          payload: { source_space_id: "page:source" } as unknown as ProposalPayload,
        }),
      "invalid_payload",
      FathomProposalError,
    );
    // derive_space: valid shape passes; missing title -> the shape error
    // (requireString inside deriveSpacePayload reports invalid_input).
    const derived = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "derive_space",
      payload: {
        from_space_id: "page:v04-anchor",
        space_id: "xspace:child",
        title: "Child",
        label: "derivation",
        element_keys: ["A1"],
      },
    });
    expect(derived.semantic_layer.agent_actions.at(-1)?.state).toBe("pending");
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "derive_space",
          payload: {
            from_space_id: "page:v04-anchor",
            space_id: "xspace:child",
            label: "derivation",
            element_keys: ["A1"],
          } as unknown as ProposalPayload,
        }),
      "invalid_input",
      FathomProposalError,
    );
    // discard_branch: valid shape passes; missing branch_id -> invalid_input.
    const branch = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "discard_branch",
      payload: { branch_id: "brn:some-branch" },
    });
    expect(branch.semantic_layer.agent_actions.at(-1)?.state).toBe("pending");
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "discard_branch",
          payload: {} as unknown as ProposalPayload,
        }),
      "invalid_input",
      FathomProposalError,
    );
  });

  it("rejections leave the scene untouched: no action appended, counters do not move", () => {
    const { scene, commentId, otherId } = anchoredScene();
    const frozen = structuredClone(scene);
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { element_id: otherId, patch: { title: "x" } },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    expect(scene).toEqual(frozen);
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
    expect(scene.semantic_layer.keys.counters).toEqual({ A: 3 });
  });

  it("PRESERVE: unknown comment and dangling anchor keep their v0.3 codes", () => {
    const { scene } = anchoredScene("page:v04-preserve");
    expectCode(
      () => proposalFromComment(scene, { comment_id: "el:no-such-comment", change_kind: "modify" }),
      "unknown_comment",
      FathomProposalError,
    );
    const broken = structuredClone(scene);
    broken.semantic_layer.comments.push({
      id: "el:comment-dangling",
      category: "comments",
      semantic_type: "note",
      title: "orphan note",
      provenance: HUMAN,
      created_at: new Date().toISOString(),
      anchor: "el:ghost-anchor",
      body: "anchored nowhere",
    });
    expectCode(
      () => proposalFromComment(broken, { comment_id: "el:comment-dangling", change_kind: "modify" }),
      "dangling_reference",
      FathomIntegrityError,
    );
  });
});

describe("proposalFromComment v0.4 through the store", () => {
  it("a target_mismatch rejection leaves the stored scene file byte-identical", async () => {
    const { scene, commentId, otherId } = anchoredScene("page:v04-store");
    saveScene(scenesDir, scene);
    const file = sceneFilePath(scenesDir, "page:v04-store");
    const before = readFileSync(file);

    await expect(
      updateScene(scenesDir, "page:v04-store", (s) =>
        proposalFromComment(s, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { element_id: otherId, patch: { title: "x" } },
        }),
      ),
    ).rejects.toThrow(FathomProposalError);
    try {
      await updateScene(scenesDir, "page:v04-store", (s) =>
        proposalFromComment(s, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: otherId, target: "el:does-not-exist" },
        }),
      );
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FathomProposalError);
      expect((error as FathomProposalError).code).toBe("target_mismatch");
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    const stored = getScene(scenesDir, "page:v04-store");
    expect(stored.semantic_layer.agent_actions).toHaveLength(0);
    expect(stored.semantic_layer.keys.counters).toEqual({ A: 3 });
  });

  it("a valid anchored proposal stores with source_comment_id", async () => {
    const { scene, commentId, anchorId } = anchoredScene("page:v04-store-ok");
    saveScene(scenesDir, scene);
    const updated = await updateScene(scenesDir, "page:v04-store-ok", (s) =>
      proposalFromComment(s, {
        comment_id: commentId,
        change_kind: "modify",
        payload: { element_id: anchorId, patch: { title: "refined" } },
      }),
    );
    expect(updated.semantic_layer.agent_actions).toHaveLength(1);
    expect(updated.semantic_layer.agent_actions[0].source_comment_id).toBe(commentId);
    const raw = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:v04-store-ok"), "utf8")) as {
      semantic_layer: { agent_actions: { source_comment_id?: string }[] };
    };
    expect(raw.semantic_layer.agent_actions[0].source_comment_id).toBe(commentId);
  });
});