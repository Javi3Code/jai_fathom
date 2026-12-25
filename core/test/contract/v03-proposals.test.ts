/**
 * T2 contract: v0.3 proposal batches, candidate-set variants and
 * comment -> proposal (odd/tasks/fathom-core-v0.3.md «Contrato 0.3.0
 * congelado»; ADR 0013 batches/versions, ADR 0014 candidate sets and
 * comment -> proposal).
 *
 * Pinned through the public API only:
 * - batch_id grammar `^btc:[a-z0-9][a-z0-9-]{0,63}$` (valid `btc:a1`, the
 *   64-char slug boundary, invalid -> typed `invalid_batch_id`) at
 *   proposeAction, listBatch and the schema layer (grammar == domain);
 * - proposeAction with/without batch; pending never mutates content;
 *   listBatch returns exactly the batch's actions across states (pure clones);
 * - candidate sets: the 2..5 count boundary -> `invalid_input`, malformed
 *   entries / duplicate variant_id / missing payload -> `invalid_variant`;
 *   accepted/modified with variants require `selected_variant` (`invalid_input`
 *   missing, `invalid_variant` unknown); the selected variant payload is
 *   applied and the others discarded; rejected keeps variants; the no-variants
 *   flow is unchanged;
 * - proposalFromComment: target derived from the anchor (key when keyed,
 *   element id when keyless), `source_comment_id` carried, pending only,
 *   unknown comment -> `unknown_comment`, dangling anchor -> `dangling_reference`;
 * - rejected/invalid input through the store: the stored scene file stays
 *   byte-identical and the key counters do not move.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomProposalError,
  FathomValidationError,
  addElement,
  decideProposal,
  getScene,
  listBatch,
  proposalFromComment,
  proposeAction,
  saveScene,
  sceneFilePath,
  updateScene,
  validateScene,
} from "../../src/index.js";
import type { Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v03-proposals-"));
});

afterAll(() => {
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

/** Base scene: node A1 (keyed) and document D1 (keyless). */
function baseScene(spaceId = "page:v03-proposals"): Scene {
  let scene = makeScene(spaceId);
  scene = addNode(scene, "A1", "anchor node");
  scene = addElement(scene, "documents", {
    semantic_type: "spec",
    title: "keyless document",
    provenance: HUMAN,
  });
  return scene;
}

describe("batch_id grammar (ADR 0013): ^btc:[a-z0-9][a-z0-9-]{0,63}$", () => {
  it("accepts the frozen grammar: btc:a1, slugs, digits and the 64-char boundary", () => {
    const scene = baseScene();
    const nodeId = nodeIdByKey(scene, "A1");
    const valid = [
      "btc:a1",
      "btc:0",
      "btc:refactor-01",
      "btc:a-b-c",
      `btc:${"a".repeat(64)}`, // slug of exactly 64 chars: the boundary
    ];
    for (const batchId of valid) {
      const proposed = proposeAction(scene, {
        change_kind: "modify",
        target: "A1",
        preview: "rename",
        origin: "agent:flow",
        batch_id: batchId,
        payload: { element_id: nodeId, patch: { title: "renamed" } },
      });
      const action = proposed.semantic_layer.agent_actions[0];
      expect(action.batch_id).toBe(batchId);
      expect(validateScene(proposed).valid).toBe(true);
      // listBatch accepts the same ids.
      expect(listBatch(proposed, batchId)).toHaveLength(1);
    }
  });

  it("rejects ids outside the grammar with invalid_batch_id at proposeAction", () => {
    const scene = baseScene();
    const nodeId = nodeIdByKey(scene, "A1");
    const base = {
      change_kind: "modify" as const,
      target: "A1",
      preview: "rename",
      origin: "agent:flow",
      payload: { element_id: nodeId, patch: { title: "x" } },
    };
    const invalidStrings = [
      "btc:", // empty slug
      "btc:-lead", // slug must start with [a-z0-9]
      "btc:UPPER", // uppercase
      "BTC:a1", // uppercase prefix
      "btc:a_b", // underscore is not allowed in a batch slug
      "btc:a b", // space
      "btcx:one", // wrong prefix
      `btc:${"a".repeat(65)}`, // one char past the 64-char boundary
      "",
    ];
    for (const bad of invalidStrings) {
      expectCode(
        () => proposeAction(scene, { ...base, batch_id: bad }),
        "invalid_batch_id",
        FathomProposalError,
      );
    }
    // Non-string batch ids are rejected too.
    expectCode(
      () => proposeAction(scene, { ...base, batch_id: 42 as unknown as string }),
      "invalid_batch_id",
      FathomProposalError,
    );
    // The scene is untouched by every rejection.
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
  });

  it("rejects ids outside the grammar with invalid_batch_id at listBatch", () => {
    const scene = baseScene();
    for (const bad of ["btc:", "btc:UPPER", `btc:${"a".repeat(65)}`, "batch:a1"]) {
      expectCode(() => listBatch(scene, bad), "invalid_batch_id", FathomValidationError);
    }
    expectCode(() => listBatch(scene, null as unknown as string), "invalid_batch_id", FathomValidationError);
  });

  it("the schema layer pins the same grammar (grammar == domain)", () => {
    const scene = baseScene();
    const nodeId = nodeIdByKey(scene, "A1");
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "rename",
      origin: "agent:flow",
      batch_id: `btc:${"a".repeat(64)}`,
      payload: { element_id: nodeId, patch: { title: "x" } },
    });
    expect(validateScene(proposed).valid).toBe(true);

    const broken = structuredClone(proposed);
    broken.semantic_layer.agent_actions[0].batch_id = `btc:${"a".repeat(65)}`;
    const result = validateScene(broken);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === "/semantic_layer/agent_actions/0/batch_id")).toBe(true);

    const brokenCase = structuredClone(proposed);
    brokenCase.semantic_layer.agent_actions[0].batch_id = "BTC:UPPER";
    const result2 = validateScene(brokenCase);
    expect(result2.valid).toBe(false);
    expect(result2.errors.some((e) => e.path === "/semantic_layer/agent_actions/0/batch_id")).toBe(true);
  });
});

describe("proposeAction with/without batch and pending purity (ADR 0013)", () => {
  it("a proposal without batch_id carries no batch field", () => {
    const scene = baseScene();
    const nodeId = nodeIdByKey(scene, "A1");
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "rename",
      origin: "agent:flow",
      payload: { element_id: nodeId, patch: { title: "renamed" } },
    });
    const action = proposed.semantic_layer.agent_actions[0];
    expect(action).not.toHaveProperty("batch_id");
    expect(action.state).toBe("pending");
  });

  it("a proposal with batch_id records it and pending never mutates content", () => {
    const scene = baseScene();
    const before = structuredClone(scene);
    const nodeId = nodeIdByKey(scene, "A1");
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "rename",
      origin: "agent:flow",
      batch_id: "btc:refactor-01",
      payload: { element_id: nodeId, patch: { title: "renamed" } },
    });
    const action = proposed.semantic_layer.agent_actions[0];
    expect(action.batch_id).toBe("btc:refactor-01");
    expect(action.state).toBe("pending");
    // Nothing but the appended agent action changed: every other collection
    // and the key registry are deep-equal to the input.
    expect(proposed.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(proposed.semantic_layer.documents).toEqual(before.semantic_layer.documents);
    expect(proposed.semantic_layer.edges).toEqual(before.semantic_layer.edges);
    expect(proposed.semantic_layer.keys).toEqual(before.semantic_layer.keys);
    expect(proposed.visual_layer).toEqual(before.visual_layer);
    // Purity: the input scene was not mutated.
    expect(scene).toEqual(before);
    expect(validateScene(proposed).valid).toBe(true);
  });
});

describe("listBatch: exactly the actions of one batch, across states", () => {
  function twoBatchScene(): Scene {
    let scene = baseScene("page:listbatch");
    const nodeId = nodeIdByKey(scene, "A1");
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "first of batch one",
      origin: "agent:flow",
      batch_id: "btc:one",
      payload: { element_id: nodeId, patch: { title: "one" } },
    });
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "second of batch one",
      origin: "agent:flow",
      batch_id: "btc:one",
      payload: { element_id: nodeId, patch: { title: "two" } },
    });
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "only of batch two",
      origin: "agent:flow",
      batch_id: "btc:two",
      payload: { element_id: nodeId, patch: { title: "other" } },
    });
    // Decide the first action of batch one: accepted.
    scene = decideProposal(scene, {
      proposal_id: scene.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    return scene;
  }

  it("returns exactly the batch's actions, pending and terminal alike, in order", () => {
    const scene = twoBatchScene();
    const batchOne = listBatch(scene, "btc:one");
    expect(batchOne).toHaveLength(2);
    const expectedIds = [
      scene.semantic_layer.agent_actions[0].proposal_id,
      scene.semantic_layer.agent_actions[1].proposal_id,
    ];
    expect(batchOne.map((a) => a.proposal_id)).toEqual(expectedIds);
    expect(batchOne.map((a) => a.state)).toEqual(["accepted", "pending"]);
    expect(batchOne.every((a) => a.batch_id === "btc:one")).toBe(true);

    const batchTwo = listBatch(scene, "btc:two");
    expect(batchTwo).toHaveLength(1);
    expect(batchTwo[0].state).toBe("pending");

    // An unknown batch yields an empty list, not an error.
    expect(listBatch(scene, "btc:unknown-batch")).toEqual([]);
  });

  it("is a pure query: clones out, input untouched", () => {
    const scene = twoBatchScene();
    const before = structuredClone(scene);
    const listed = listBatch(scene, "btc:one");
    expect(scene).toEqual(before);
    // Mutating a returned clone never reaches the scene.
    listed[0].title = "mutated clone";
    listed[0].state = "rejected";
    expect(scene).toEqual(before);
    // A fresh call returns fresh clones.
    expect(listBatch(scene, "btc:one")[0].title).toBe(before.semantic_layer.agent_actions[0].title);
  });
});

describe("store: rejected proposals leave files byte-identical and counters unchanged", () => {
  it("an invalid batch_id through updateScene throws and leaves the file byte-identical", async () => {
    let scene = baseScene("page:batch-store");
    scene = addNode(scene, "A2", "extra");
    saveScene(scenesDir, scene);
    const file = sceneFilePath(scenesDir, "page:batch-store");
    const before = readFileSync(file);
    const nodeId = nodeIdByKey(scene, "A1");

    await expect(
      updateScene(scenesDir, "page:batch-store", (s) =>
        proposeAction(s, {
          change_kind: "modify",
          target: "A1",
          preview: "rename",
          origin: "agent:flow",
          batch_id: "BTC:bad",
          payload: { element_id: nodeId, patch: { title: "x" } },
        }),
      ),
    ).rejects.toThrow(FathomProposalError);
    try {
      await updateScene(scenesDir, "page:batch-store", (s) =>
        proposeAction(s, {
          change_kind: "modify",
          target: "A1",
          preview: "rename",
          origin: "agent:flow",
          batch_id: "btc:a_b",
          payload: { element_id: nodeId, patch: { title: "x" } },
        }),
      );
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FathomProposalError);
      expect((error as FathomProposalError).code).toBe("invalid_batch_id");
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    const stored = getScene(scenesDir, "page:batch-store");
    expect(stored.semantic_layer.agent_actions).toHaveLength(0);
    expect(stored.semantic_layer.keys.counters).toEqual({ A: 2 });
  });

  it("an unknown proposal through updateScene leaves the file byte-identical", async () => {
    const scene = baseScene("page:batch-store-unknown");
    saveScene(scenesDir, scene);
    const file = sceneFilePath(scenesDir, "page:batch-store-unknown");
    const before = readFileSync(file);
    await expect(
      updateScene(scenesDir, "page:batch-store-unknown", (s) =>
        decideProposal(s, { proposal_id: "prp:ghost", outcome: "accepted", actor: "operator" }),
      ),
    ).rejects.toThrow(FathomProposalError);
    try {
      await updateScene(scenesDir, "page:batch-store-unknown", (s) =>
        decideProposal(s, { proposal_id: "prp:ghost", outcome: "accepted", actor: "operator" }),
      );
      expect.unreachable();
    } catch (error) {
      expect((error as FathomProposalError).code).toBe("unknown_proposal");
    }
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("a valid pending proposal through updateScene stores only the action; counters do not move", async () => {
    const scene = baseScene("page:batch-store-valid");
    saveScene(scenesDir, scene);
    const nodeId = nodeIdByKey(scene, "A1");
    const updated = await updateScene(scenesDir, "page:batch-store-valid", (s) =>
      proposeAction(s, {
        change_kind: "modify",
        target: "A1",
        preview: "rename",
        origin: "agent:flow",
        batch_id: "btc:refactor-01",
        payload: { element_id: nodeId, patch: { title: "renamed" } },
      }),
    );
    expect(updated.semantic_layer.agent_actions).toHaveLength(1);
    expect(updated.semantic_layer.nodes).toEqual(scene.semantic_layer.nodes);
    expect(updated.semantic_layer.keys.counters).toEqual(scene.semantic_layer.keys.counters);
    const raw = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:batch-store-valid"), "utf8")) as {
      semantic_layer: { agent_actions: { batch_id?: string }[]; keys: { counters: Record<string, number> } };
    };
    expect(raw.semantic_layer.agent_actions[0].batch_id).toBe("btc:refactor-01");
    expect(raw.semantic_layer.keys.counters).toEqual({ A: 1 });
  });

  it("a rejected decision records only: content and key counters stay put", () => {
    let scene = baseScene("page:batch-rejected");
    const nodeId = nodeIdByKey(scene, "A1");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "A2",
      preview: "create a second node",
      origin: "agent:flow",
      batch_id: "btc:refactor-01",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "candidate", provenance: HUMAN, key: "A2" },
      },
    });
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;
    const before = structuredClone(scene);

    const rejected = decideProposal(scene, { proposal_id: proposalId, outcome: "rejected", actor: "operator" });
    // Content untouched: still only A1; no key was allocated.
    expect(rejected.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1"]);
    expect(rejected.semantic_layer.keys.counters).toEqual({ A: 1 });
    const action = rejected.semantic_layer.agent_actions[0];
    expect(action.state).toBe("rejected");
    expect(action.decision?.outcome).toBe("rejected");
    expect(action.decision?.actor).toBe("operator");
    expect(validateScene(rejected).valid).toBe(true);
    // Purity: the input scene was not mutated.
    expect(scene).toEqual(before);

    // The same proposal accepted now applies: A2 appears, the counter moves.
    const fresh = decideProposal(before, { proposal_id: proposalId, outcome: "accepted", actor: "operator" });
    expect(fresh.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);
    expect(fresh.semantic_layer.keys.counters).toEqual({ A: 2 });
  });
});

describe("candidate-set variants (ADR 0014): 2..5 entries, one selected", () => {
  function variantScene(spaceId = "page:variants"): Scene {
    return baseScene(spaceId);
  }

  function twoVariants(): { variant_id: string; label: string; payload: Scene["semantic_layer"]["agent_actions"][number]["payload"] }[] {
    return [
      {
        variant_id: "v1",
        label: "first candidate",
        payload: {
          category: "nodes",
          input: { semantic_type: "concept", title: "candidate one", provenance: HUMAN, key: "A1" },
        },
      },
      {
        variant_id: "v2",
        label: "second candidate",
        payload: {
          category: "nodes",
          input: { semantic_type: "concept", title: "candidate two", provenance: HUMAN, key: "A2" },
        },
      },
    ];
  }

  it("the count boundary: 1 and 6 entries are invalid_input; 2 and 5 are accepted", () => {
    const scene = variantScene();
    const nodeId = nodeIdByKey(scene, "A1");
    const entry = {
      variant_id: "v1",
      label: "only",
      payload: { element_id: nodeId, patch: { title: "x" } },
    };
    // 1 entry: too few.
    expectCode(
      () =>
        proposeAction(scene, {
          change_kind: "modify",
          target: "A1",
          preview: "p",
          origin: "o",
          variants: [entry],
        }),
      "invalid_input",
      FathomProposalError,
    );
    // 6 entries: too many.
    const six = [entry, { ...entry, variant_id: "v2" }, { ...entry, variant_id: "v3" }, { ...entry, variant_id: "v4" }, { ...entry, variant_id: "v5" }, { ...entry, variant_id: "v6" }];
    expectCode(
      () =>
        proposeAction(scene, {
          change_kind: "modify",
          target: "A1",
          preview: "p",
          origin: "o",
          variants: six,
        }),
      "invalid_input",
      FathomProposalError,
    );
    // A non-array is invalid_input as well.
    expectCode(
      () =>
        proposeAction(scene, {
          change_kind: "modify",
          target: "A1",
          preview: "p",
          origin: "o",
          variants: {} as never,
        }),
      "invalid_input",
      FathomProposalError,
    );
    // 2 entries validate; 5 entries validate too.
    const two = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p",
      origin: "o",
      variants: [entry, { ...entry, variant_id: "v2" }],
    });
    expect(two.semantic_layer.agent_actions[0].variants).toHaveLength(2);
    expect(validateScene(two).valid).toBe(true);
    const five = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p",
      origin: "o",
      variants: [entry, { ...entry, variant_id: "v2" }, { ...entry, variant_id: "v3" }, { ...entry, variant_id: "v4" }, { ...entry, variant_id: "v5" }],
    });
    expect(validateScene(five).valid).toBe(true);
  });

  it("the schema layer pins the same 2..5 boundary", () => {
    const scene = variantScene("page:variants-schema");
    const nodeId = nodeIdByKey(scene, "A1");
    const entry = {
      variant_id: "v1",
      label: "only",
      payload: { element_id: nodeId, patch: { title: "x" } },
    };
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p",
      origin: "o",
      variants: [entry, { ...entry, variant_id: "v2" }],
    });
    const tooFew = structuredClone(proposed);
    tooFew.semantic_layer.agent_actions[0].variants = [entry];
    const r1 = validateScene(tooFew);
    expect(r1.valid).toBe(false);
    expect(r1.errors.some((e) => e.path === "/semantic_layer/agent_actions/0/variants")).toBe(true);

    const tooMany = structuredClone(proposed);
    tooMany.semantic_layer.agent_actions[0].variants = [
      entry,
      { ...entry, variant_id: "v2" },
      { ...entry, variant_id: "v3" },
      { ...entry, variant_id: "v4" },
      { ...entry, variant_id: "v5" },
      { ...entry, variant_id: "v6" },
    ];
    const r2 = validateScene(tooMany);
    expect(r2.valid).toBe(false);
    expect(r2.errors.some((e) => e.path === "/semantic_layer/agent_actions/0/variants")).toBe(true);
  });

  it("malformed entries and duplicate variant_id are invalid_variant", () => {
    const scene = variantScene("page:variants-malformed");
    const nodeId = nodeIdByKey(scene, "A1");
    const good = {
      variant_id: "v1",
      label: "first",
      payload: { element_id: nodeId, patch: { title: "x" } },
    };
    const cases: unknown[] = [
      // duplicate variant_id
      [good, { ...good, variant_id: "v1", label: "second" }],
      // empty variant_id
      [{ variant_id: "", label: "x", payload: good.payload }, { ...good, variant_id: "v2" }],
      // whitespace-only variant_id
      [{ variant_id: "   ", label: "x", payload: good.payload }, { ...good, variant_id: "v2" }],
      // empty label
      [{ variant_id: "v2", label: "", payload: good.payload }, good],
      // missing payload
      [{ variant_id: "v2", label: "x" }, good],
      // payload that is an array
      [{ variant_id: "v2", label: "x", payload: [] }, good],
      // entry that is not an object
      ["not-an-entry", good],
    ];
    for (const variants of cases) {
      expectCode(
        () =>
          proposeAction(scene, {
            change_kind: "modify",
            target: "A1",
            preview: "p",
            origin: "o",
            variants: variants as never,
          }),
        "invalid_variant",
        FathomProposalError,
      );
    }
    // The scene is untouched by every rejection.
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
    expect(scene.semantic_layer.keys.counters).toEqual({ A: 1 });
  });

  it("every candidate payload is validated at propose time (unknown target)", () => {
    const scene = variantScene("page:variants-target");
    expectCode(
      () =>
        proposeAction(scene, {
          change_kind: "modify",
          target: "A1",
          preview: "p",
          origin: "o",
          variants: [
            {
              variant_id: "v1",
              label: "ghost target",
              payload: { element_id: "el:does-not-exist", patch: { title: "x" } },
            },
            {
              variant_id: "v2",
              label: "real target",
              payload: { element_id: nodeIdByKey(scene, "A1"), patch: { title: "y" } },
            },
          ],
        }),
      "unknown_target",
      FathomProposalError,
    );
  });

  it("accepted/modified with variants require selected_variant: missing -> invalid_input, unknown -> invalid_variant", () => {
    let scene = variantScene("page:variants-decide");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "A2",
      preview: "create with candidates",
      origin: "agent:flow",
      variants: twoVariants(),
    });
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;
    const before = structuredClone(scene);

    for (const outcome of ["accepted", "modified"] as const) {
      expectCode(
        () => decideProposal(scene, { proposal_id: proposalId, outcome, actor: "operator" }),
        "invalid_input",
        FathomProposalError,
      );
      expectCode(
        () =>
          decideProposal(scene, {
            proposal_id: proposalId,
            outcome,
            actor: "operator",
            selected_variant: "v-nope",
          }),
        "invalid_variant",
        FathomProposalError,
      );
    }
    // Every rejection left the scene untouched.
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.keys.counters).toEqual({ A: 1 });
  });

  it("accepted applies the selected variant payload and discards the rest", () => {
    let scene = variantScene("page:variants-apply");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "A2",
      preview: "create with candidates",
      origin: "agent:flow",
      batch_id: "btc:candidates",
      variants: twoVariants(),
    });
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;
    const before = structuredClone(scene);

    const decided = decideProposal(scene, {
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      rationale: "the second candidate wins",
      selected_variant: "v2",
    });
    // The selected payload was applied: A2 "candidate two" exists, A1 (the
    // v1 candidate key) was never created.
    expect(decided.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);
    const created = decided.semantic_layer.nodes.find((n) => n.key === "A2")!;
    expect(created.title).toBe("candidate two");
    // The decision record carries the choice; the candidate set is gone and
    // the applied payload replaced it.
    const action = decided.semantic_layer.agent_actions[0];
    expect(action.state).toBe("accepted");
    expect(action.decision?.selected_variant).toBe("v2");
    expect(action.decision?.outcome).toBe("accepted");
    expect(action.decision?.actor).toBe("operator");
    expect(action).not.toHaveProperty("variants");
    expect(action.payload).toEqual(twoVariants()[1].payload);
    expect(validateScene(decided).valid).toBe(true);
    // Purity: the input scene kept its candidate set and no applied node.
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.nodes).toHaveLength(1);
  });

  it("modified merges the decision patch over the selected variant payload (decision patch wins)", () => {
    let scene = variantScene("page:variants-modified");
    const nodeId = nodeIdByKey(scene, "A1");
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "rename with candidates",
      origin: "agent:flow",
      variants: [
        { variant_id: "v1", label: "one", payload: { element_id: nodeId, patch: { title: "one", semantic_type: "task" } } },
        { variant_id: "v2", label: "two", payload: { element_id: nodeId, patch: { title: "two", semantic_type: "task" } } },
      ],
    });
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    const decided = decideProposal(scene, {
      proposal_id: proposalId,
      outcome: "modified",
      actor: "operator",
      selected_variant: "v2",
      patch: { semantic_type: "concept" },
    });
    const node = decided.semantic_layer.nodes[0];
    // Variant v2's patch applied, the decision patch merged over it.
    expect(node.title).toBe("two");
    expect(node.semantic_type).toBe("concept");
    const action = decided.semantic_layer.agent_actions[0];
    expect(action.state).toBe("modified");
    expect(action.decision?.selected_variant).toBe("v2");
    expect(action).not.toHaveProperty("variants");
    expect(validateScene(decided).valid).toBe(true);
  });

  it("rejected keeps the variants: decision recorded, content and counters untouched", () => {
    let scene = variantScene("page:variants-rejected");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "A2",
      preview: "create with candidates",
      origin: "agent:flow",
      variants: twoVariants(),
    });
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;
    const before = structuredClone(scene);

    const rejected = decideProposal(scene, { proposal_id: proposalId, outcome: "rejected", actor: "operator" });
    // No selected_variant required for rejected; the candidate set survives.
    const action = rejected.semantic_layer.agent_actions[0];
    expect(action.state).toBe("rejected");
    expect(action.variants).toHaveLength(2);
    expect(action.decision?.outcome).toBe("rejected");
    expect(action.decision).not.toHaveProperty("selected_variant");
    // Content untouched: nothing was created, no key allocated.
    expect(rejected.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1"]);
    expect(rejected.semantic_layer.keys.counters).toEqual({ A: 1 });
    expect(validateScene(rejected).valid).toBe(true);
    expect(scene).toEqual(before);
  });

  it("without variants the flow is unchanged: selected_variant is ignored", () => {
    let scene = variantScene("page:variants-none");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "A2",
      preview: "plain create",
      origin: "agent:flow",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "plain", provenance: HUMAN, key: "A2" },
      },
    });
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    const decided = decideProposal(scene, {
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "vX", // ignored: the proposal carries no variants
    });
    expect(decided.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);
    const action = decided.semantic_layer.agent_actions[0];
    expect(action.state).toBe("accepted");
    expect(action).not.toHaveProperty("variants");
    expect(action.decision).not.toHaveProperty("selected_variant");
    expect(validateScene(decided).valid).toBe(true);
  });
});

describe("proposalFromComment (ADR 0014): comment -> pending proposal", () => {
  /** Scene with a comment anchored to keyed A1 and one anchored to keyless D1. */
  function commentedScene(spaceId = "page:comment-proposal"): { scene: Scene; keyedCommentId: string; keylessCommentId: string } {
    let scene = baseScene(spaceId);
    const a1 = nodeIdByKey(scene, "A1");
    const d1 = scene.semantic_layer.documents[0].id;
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "note on A1",
      provenance: HUMAN,
      anchor: a1,
      body: "please refine this",
    });
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "note on D1",
      provenance: HUMAN,
      anchor: d1,
      body: "split this doc",
    });
    return {
      scene,
      keyedCommentId: scene.semantic_layer.comments[0].id,
      keylessCommentId: scene.semantic_layer.comments[1].id,
    };
  }

  it("derives the target from the anchor key, carries source_comment_id, pending only", () => {
    const { scene, keyedCommentId } = commentedScene();
    const before = structuredClone(scene);
    const a1 = nodeIdByKey(scene, "A1");

    const next = proposalFromComment(scene, {
      comment_id: keyedCommentId,
      change_kind: "modify",
      payload: { element_id: a1, patch: { title: "refined" } },
      batch_id: "btc:comment-flow",
    });
    expect(next.semantic_layer.agent_actions).toHaveLength(1);
    const action = next.semantic_layer.agent_actions[0];
    // Target = the anchored element's key.
    expect(action.target).toBe("A1");
    expect(action.source_comment_id).toBe(keyedCommentId);
    expect(action.state).toBe("pending");
    expect(action.change_kind).toBe("modify");
    expect(action.batch_id).toBe("btc:comment-flow");
    // Derived preview and default origin from the comment.
    expect(action.preview).toBe(`Propose 'modify' from comment '${keyedCommentId}' on A1`);
    expect(action.origin).toBe(`comment:${keyedCommentId}`);
    expect(action.provenance).toEqual({ kind: "agent", origin: `comment:${keyedCommentId}` });
    // Pending never mutates content: only the action was appended.
    expect(next.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(next.semantic_layer.comments).toEqual(before.semantic_layer.comments);
    expect(next.semantic_layer.keys).toEqual(before.semantic_layer.keys);
    expect(scene).toEqual(before);
    expect(validateScene(next).valid).toBe(true);
  });

  it("a keyless anchor derives the target from the element id", () => {
    const { scene, keylessCommentId } = commentedScene("page:comment-keyless");
    const d1 = scene.semantic_layer.documents[0].id;
    const next = proposalFromComment(scene, { comment_id: keylessCommentId, change_kind: "split" });
    const action = next.semantic_layer.agent_actions[0];
    expect(action.target).toBe(d1);
    expect(action.source_comment_id).toBe(keylessCommentId);
    expect(action.state).toBe("pending");
  });

  it("explicit preview and origin are honored", () => {
    const { scene, keyedCommentId } = commentedScene("page:comment-custom");
    const next = proposalFromComment(scene, {
      comment_id: keyedCommentId,
      change_kind: "modify",
      preview: "custom preview",
      origin: "agent:custom-flow",
    });
    const action = next.semantic_layer.agent_actions[0];
    expect(action.preview).toBe("custom preview");
    expect(action.origin).toBe("agent:custom-flow");
  });

  it("an unknown comment is unknown_comment and leaves the scene untouched", () => {
    const { scene } = commentedScene("page:comment-unknown");
    const before = structuredClone(scene);
    expectCode(
      () => proposalFromComment(scene, { comment_id: "el:no-such-comment", change_kind: "modify" }),
      "unknown_comment",
      FathomProposalError,
    );
    expectCode(
      () => proposalFromComment(scene, { comment_id: "", change_kind: "modify" }),
      "invalid_input",
      FathomProposalError,
    );
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
  });

  it("a dangling comment anchor is a typed dangling_reference", () => {
    // The schema cannot express existence, so a hand-built scene with a
    // comment anchored at a missing element is schema-valid; the public
    // builder must refuse to propose from it.
    const { scene } = commentedScene("page:comment-dangling");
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
    expect(validateScene(broken).valid).toBe(true); // structural layer only
    expectCode(
      () => proposalFromComment(broken, { comment_id: "el:comment-dangling", change_kind: "modify" }),
      "dangling_reference",
      FathomIntegrityError,
    );
  });

  it("an invalid batch_id through proposalFromComment is invalid_batch_id", () => {
    const { scene, keyedCommentId } = commentedScene("page:comment-batch");
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: keyedCommentId,
          change_kind: "modify",
          batch_id: "btc:UPPER",
        }),
      "invalid_batch_id",
      FathomProposalError,
    );
  });

  it("through the store: an unknown comment leaves the file byte-identical", async () => {
    const { scene } = commentedScene("page:comment-store");
    saveScene(scenesDir, scene);
    const file = sceneFilePath(scenesDir, "page:comment-store");
    const before = readFileSync(file);
    await expect(
      updateScene(scenesDir, "page:comment-store", (s) =>
        proposalFromComment(s, { comment_id: "el:ghost-comment", change_kind: "modify" }),
      ),
    ).rejects.toThrow(FathomProposalError);
    try {
      await updateScene(scenesDir, "page:comment-store", (s) =>
        proposalFromComment(s, { comment_id: "el:ghost-comment", change_kind: "modify" }),
      );
      expect.unreachable();
    } catch (error) {
      expect((error as FathomProposalError).code).toBe("unknown_comment");
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(getScene(scenesDir, "page:comment-store").semantic_layer.agent_actions).toHaveLength(0);
  });
});

describe("rejected_variants on the decision record (lluvia delivery Gap 2: additive within scene schema 0.6.0)", () => {
  function twoVariants(): { variant_id: string; label: string; payload: Scene["semantic_layer"]["agent_actions"][number]["payload"] }[] {
    return [
      {
        variant_id: "v1",
        label: "first candidate",
        payload: {
          category: "nodes",
          input: { semantic_type: "concept", title: "candidate one", provenance: HUMAN, key: "A1" },
        },
      },
      {
        variant_id: "v2",
        label: "second candidate",
        payload: {
          category: "nodes",
          input: { semantic_type: "concept", title: "candidate two", provenance: HUMAN, key: "A2" },
        },
      },
    ];
  }

  function proposedScene(spaceId: string): Scene {
    return proposeAction(baseScene(spaceId), {
      change_kind: "create",
      target: "A2",
      preview: "create with candidates",
      origin: "agent:flow",
      variants: twoVariants(),
    });
  }

  it("accepted records the considered-but-rejected candidates as ids+labels only", () => {
    const scene = proposedScene("page:rejected-variants-accepted");
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    const decided = decideProposal(scene, {
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v2",
    });
    const action = decided.semantic_layer.agent_actions[0];
    // The decision record carries the considered-but-rejected set: the
    // non-selected candidates as ids+labels ONLY (the applied payload already
    // travels on the action; full candidate payloads would bloat every
    // decided scene).
    expect(action.decision?.rejected_variants).toEqual([
      { variant_id: "v1", label: "first candidate" },
    ]);
    expect(Object.keys(action.decision!.rejected_variants![0]).sort()).toEqual(["label", "variant_id"]);
    // The whole decision record never travels a candidate payload.
    expect(JSON.stringify(action.decision)).not.toContain("payload");
    expect(JSON.stringify(action.decision)).not.toContain("candidate one");
    // The pinned discard behavior stays: the candidate set is gone and the
    // selected variant is recorded as before.
    expect(action).not.toHaveProperty("variants");
    expect(action.decision?.selected_variant).toBe("v2");
    expect(validateScene(decided).valid).toBe(true);
  });

  it("modified records rejected_variants the same way", () => {
    const scene = baseScene("page:rejected-variants-modified");
    const nodeId = nodeIdByKey(scene, "A1");
    const withVariants = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "rename with candidates",
      origin: "agent:flow",
      variants: [
        { variant_id: "v1", label: "one", payload: { element_id: nodeId, patch: { title: "one" } } },
        { variant_id: "v2", label: "two", payload: { element_id: nodeId, patch: { title: "two" } } },
      ],
    });
    const decided = decideProposal(withVariants, {
      proposal_id: withVariants.semantic_layer.agent_actions[0].proposal_id,
      outcome: "modified",
      actor: "operator",
      selected_variant: "v1",
      patch: { semantic_type: "task" },
    });
    const action = decided.semantic_layer.agent_actions[0];
    expect(action.decision?.rejected_variants).toEqual([{ variant_id: "v2", label: "two" }]);
    // The pinned discard behavior stays.
    expect(action).not.toHaveProperty("variants");
    expect(validateScene(decided).valid).toBe(true);
  });

  it("rejected records no rejected_variants and no selected_variant", () => {
    const scene = proposedScene("page:rejected-variants-rejected");
    const rejected = decideProposal(scene, {
      proposal_id: scene.semantic_layer.agent_actions[0].proposal_id,
      outcome: "rejected",
      actor: "operator",
    });
    const action = rejected.semantic_layer.agent_actions[0];
    expect(action.decision).not.toHaveProperty("rejected_variants");
    expect(action.decision).not.toHaveProperty("selected_variant");
    // The candidate set survives a rejection untouched.
    expect(action.variants).toHaveLength(2);
    expect(validateScene(rejected).valid).toBe(true);
  });

  it("a decision without variants records no rejected_variants", () => {
    const scene = baseScene("page:rejected-variants-none");
    const nodeId = nodeIdByKey(scene, "A1");
    const plain = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "plain",
      origin: "agent:flow",
      payload: { element_id: nodeId, patch: { title: "plain" } },
    });
    const decided = decideProposal(plain, {
      proposal_id: plain.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.semantic_layer.agent_actions[0].decision).not.toHaveProperty("rejected_variants");
    expect(validateScene(decided).valid).toBe(true);
  });
});