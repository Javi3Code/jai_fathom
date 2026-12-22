/**
 * T2 contract: consolidation through an accepted HUMAN decision on a pending
 * `integrate` proposal (ADR 0009; odd/tasks/fathom-core-v0.2.md
 * «result/propuestas» and INV-04/07/12/15).
 *
 * Pinned through the public API on real files:
 * - accepted: the chosen keyed elements are copied into the parent scene with
 *   `derives_from` qualified lineage refs `<source_space_id>/<KEY>`, fresh keys
 *   when the parent already holds the origin key, the exploration space is
 *   marked `incorporated` (its active branches archived), the proposal reaches
 *   `accepted` with the recorded human decision, and the board file reflects it.
 * - rejected: only the decision is recorded on the proposal; the child scene
 *   and the board file stay byte-identical and the parent's design content is
 *   untouched.
 * - every pre-validation failure leaves all three files byte-identical.
 * - empty actor is refused (only a human decides); the runtime enforces a
 *   non-empty string — human-ness is the type-level contract.
 */
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomProposalError,
  FathomValidationError,
  addElement,
  boardFilePath,
  consolidate,
  createBoard,
  getBoard,
  getScene,
  proposeAction,
  removeElement,
  saveBoard,
  saveScene,
  sceneFilePath,
  validateScene,
} from "../../src/index.js";
import type { Board, ConsolidateInput, Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-consolidate-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

function bytes(path: string): Buffer {
  return readFileSync(path);
}

interface Fixture {
  parentFile: string;
  childFile: string;
  boardFile: string;
  proposalId: string;
  childIdeaId: string;
}

/**
 * A parent space (page:parent) with node A1, an exploration child
 * (xspace:child, parent page:parent) with keyed nodes B1/B2, the derivation
 * link on the board, and a pending `integrate` proposal for B1 in the parent.
 */
function setup(overrides: { parentKeys?: string[]; childElementKeys?: string[] } = {}): Fixture {
  let parentScene: Scene = makeScene("page:parent");
  parentScene = addNode(parentScene, "A1", "parent anchor");
  for (const key of overrides.parentKeys ?? []) {
    parentScene = addNode(parentScene, key, `parent ${key}`);
  }

  let childScene: Scene = makeScene("xspace:child");
  childScene = addNode(childScene, "B1", "child idea");
  childScene = addNode(childScene, "B2", "child second");
  for (const key of overrides.childElementKeys ?? []) {
    childScene = addNode(childScene, key, `child ${key}`);
  }
  saveScene(scenesDir, parentScene);
  saveScene(scenesDir, childScene);

  const board: Board = createBoard();
  board.spaces.push({ space_id: "page:parent", kind: "primary", title: "Parent", status: "open" });
  board.spaces.push({
    space_id: "xspace:child",
    kind: "exploration",
    parent_space_id: "page:parent",
    title: "Child exploration",
    status: "open",
  });
  board.derivation_links.push({
    derivation_id: "drv:seed",
    from_space_id: "xspace:child",
    to_space_id: "page:parent",
    to_element_keys: ["A1"],
    label: "derives from A1",
  });
  saveBoard(scenesDir, board);

  // Pending integrate proposal in the parent scene.
  const proposed = proposeAction(parentScene, {
    change_kind: "integrate",
    target: "B1",
    preview: "Integrate B1 from xspace:child",
    origin: "agent:harness",
    payload: { source_space_id: "xspace:child", element_keys: ["B1"] },
  });
  saveScene(scenesDir, proposed);

  return {
    parentFile: sceneFilePath(scenesDir, "page:parent"),
    childFile: sceneFilePath(scenesDir, "xspace:child"),
    boardFile: boardFilePath(scenesDir),
    proposalId: proposed.semantic_layer.agent_actions[0].proposal_id,
    childIdeaId: nodeIdByKey(childScene, "B1"),
  };
}

async function expectRejects(
  fn: () => Promise<unknown>,
  code: string,
  errorType?: new (...args: never[]) => Error,
): Promise<void> {
  if (errorType) await expect(fn()).rejects.toThrow(errorType);
  else await expect(fn()).rejects.toThrow();
  try {
    await fn();
    expect.unreachable();
  } catch (error) {
    expect((error as { code: string }).code).toBe(code);
  }
}

describe("consolidate: accepted human decision (INV-04/07/12)", () => {
  it("copies the chosen element into the parent with qualified lineage and records the decision", async () => {
    const fx = setup();
    const parentBefore = bytes(fx.parentFile);
    const childBefore = bytes(fx.childFile);

    const result = await consolidate(scenesDir, {
      space_id: "page:parent",
      proposal_id: fx.proposalId,
      actor: "operator",
      outcome: "accepted",
      rationale: "the idea earns its place",
    });

    // The parent scene: B1 now lives in the parent with the qualified lineage ref.
    const parent = getScene(scenesDir, "page:parent");
    expect(parent.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "B1"]);
    const consolidated = parent.semantic_layer.nodes.find((n) => n.key === "B1")!;
    expect(consolidated.title).toBe("child idea");
    expect(consolidated.semantic_type).toBe("concept");
    expect(consolidated.derives_from).toEqual(["xspace:child/B1"]);
    expect(consolidated.provenance).toEqual({ kind: "agent", origin: "agent:harness" });
    expect(parent.schema_version).toBe("0.6.0");
    expect(validateScene(parent).valid).toBe(true);
    // The returned parentScene equals the stored one.
    expect(result.parentScene).toEqual(parent);

    // The proposal reached accepted with the recorded human decision.
    const proposal = parent.semantic_layer.agent_actions.find((a) => a.proposal_id === fx.proposalId)!;
    expect(proposal.state).toBe("accepted");
    expect(result.decision.outcome).toBe("accepted");
    expect(result.decision.actor).toBe("operator");
    expect(result.decision.rationale).toBe("the idea earns its place");
    expect(result.decision.decision_id).toMatch(/^dec:/);
    expect(result.decision.proposal_id).toBe(fx.proposalId);
    expect(proposal.decision).toEqual(result.decision);

    // The exploration space is incorporated; the board file reflects it.
    const board = getBoard(scenesDir);
    const childSpace = board.spaces.find((s) => s.space_id === "xspace:child")!;
    expect(childSpace.status).toBe("incorporated");
    expect(result.board).toEqual(board);

    // The child scene is untouched; the parent file changed only by the
    // consolidation + decision (it was re-written, so compare content).
    expect(bytes(fx.childFile).equals(childBefore)).toBe(true);
    expect(bytes(fx.parentFile).equals(parentBefore)).toBe(false);
    expect(getScene(scenesDir, "xspace:child").semantic_layer.nodes.map((n) => n.key)).toEqual(["B1", "B2"]);
  });

  it("archives the child's active branches when the space is incorporated", async () => {
    const fx = setup();
    // Add an active branch on the child space.
    const board = getBoard(scenesDir);
    board.branches.push({
      branch_id: "brn:child-line",
      space_id: "xspace:child",
      status: "active",
      label: "child line",
    });
    saveBoard(scenesDir, board);

    const result = await consolidate(scenesDir, {
      space_id: "page:parent",
      proposal_id: fx.proposalId,
      actor: "operator",
      outcome: "accepted",
    });
    const branch = result.board.branches.find((b) => b.branch_id === "brn:child-line")!;
    expect(branch.status).toBe("archived");
    expect(getBoard(scenesDir).branches[0].status).toBe("archived");
  });

  it("a key already held by the parent allocates a fresh key and keeps both lineages", async () => {
    // The parent already owns B1: consolidation must not steal the key.
    const fx = setup({ parentKeys: ["B1"] });
    const result = await consolidate(scenesDir, {
      space_id: "page:parent",
      proposal_id: fx.proposalId,
      actor: "operator",
      outcome: "accepted",
    });
    const parent = result.parentScene;
    const keys = parent.semantic_layer.nodes.map((n) => n.key);
    expect(keys).toContain("B1"); // the parent's own B1 survives
    const fresh = parent.semantic_layer.nodes.filter((n) => n.title === "child idea");
    expect(fresh).toHaveLength(1);
    expect(fresh[0].key).toBe("B2"); // next free key of the prefix
    // Lineage: the qualified origin ref plus the collision origin element id.
    expect(fresh[0].derives_from).toContain("xspace:child/B1");
    expect(fresh[0].derives_from).toContain(nodeIdByKey(parent, "B1"));
    expect(validateScene(parent).valid).toBe(true);
  });

  it("consolidates several keys in one accepted decision", async () => {
    const fx = setup();
    // Propose a second integrate covering B2 as well.
    let parent = getScene(scenesDir, "page:parent");
    parent = proposeAction(parent, {
      change_kind: "integrate",
      target: "B2",
      preview: "Integrate B2 from xspace:child",
      origin: "agent:harness",
      payload: { source_space_id: "xspace:child", element_keys: ["B1", "B2"] },
    });
    saveScene(scenesDir, parent);
    const proposalId = parent.semantic_layer.agent_actions[1].proposal_id;

    const result = await consolidate(scenesDir, {
      space_id: "page:parent",
      proposal_id: proposalId,
      actor: "operator",
      outcome: "accepted",
    });
    expect(result.parentScene.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "B1", "B2"]);
    const b2 = result.parentScene.semantic_layer.nodes.find((n) => n.key === "B2")!;
    expect(b2.derives_from).toEqual(["xspace:child/B2"]);
  });
});

describe("consolidate: rejected human decision records only", () => {
  it("records the decision; the child scene and the board stay byte-identical", async () => {
    const fx = setup();
    const parentBefore = bytes(fx.parentFile);
    const childBefore = bytes(fx.childFile);
    const boardBefore = bytes(fx.boardFile);
    const parentBeforeScene = getScene(scenesDir, "page:parent");

    const result = await consolidate(scenesDir, {
      space_id: "page:parent",
      proposal_id: fx.proposalId,
      actor: "operator",
      outcome: "rejected",
      rationale: "not now",
    });

    // The proposal carries the decision...
    const parent = getScene(scenesDir, "page:parent");
    const proposal = parent.semantic_layer.agent_actions.find((a) => a.proposal_id === fx.proposalId)!;
    expect(proposal.state).toBe("rejected");
    expect(proposal.decision!.outcome).toBe("rejected");
    expect(proposal.decision!.actor).toBe("operator");
    expect(proposal.decision!.rationale).toBe("not now");
    expect(result.decision.outcome).toBe("rejected");
    // ...but no design change: nodes and keys are untouched (deep-equal to
    // the pre-decision scene).
    expect(parent.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1"]);
    expect(parent.semantic_layer.nodes).toEqual(parentBeforeScene.semantic_layer.nodes);
    expect(parent.semantic_layer.keys).toEqual(parentBeforeScene.semantic_layer.keys);
    // Child scene and board file byte-identical; the space stays open.
    expect(bytes(fx.childFile).equals(childBefore)).toBe(true);
    expect(bytes(fx.boardFile).equals(boardBefore)).toBe(true);
    expect(getBoard(scenesDir).spaces.find((s) => s.space_id === "xspace:child")!.status).toBe("open");
    // The parent file changed (the decision is recorded on the proposal).
    expect(bytes(fx.parentFile).equals(parentBefore)).toBe(false);
  });
});

describe("consolidate: pre-validation failures leave every file byte-identical", () => {
  it("unknown proposal, wrong change_kind and already-decided proposals", async () => {
    const fx = setup();
    const snapshots = () => [bytes(fx.parentFile), bytes(fx.childFile), bytes(fx.boardFile)];

    // Unknown proposal: nothing is written.
    let before = snapshots();
    await expectRejects(
      () =>
        consolidate(scenesDir, {
          space_id: "page:parent",
          proposal_id: "prp:ghost",
          actor: "operator",
          outcome: "accepted",
        }),
      "unknown_proposal",
      FathomProposalError,
    );
    expect(snapshots().map((b, i) => b.equals(before[i])).every(Boolean)).toBe(true);

    // A pending proposal of another change_kind is not an integrate.
    let parent = getScene(scenesDir, "page:parent");
    parent = proposeAction(parent, {
      change_kind: "modify",
      target: "A1",
      preview: "retitle A1",
      origin: "agent:harness",
      payload: { element_id: nodeIdByKey(parent, "A1"), patch: { title: "renamed" } },
    });
    saveScene(scenesDir, parent);
    const modifyProposalId = parent.semantic_layer.agent_actions[1].proposal_id;
    before = snapshots(); // snapshot AFTER the propose-time write
    await expectRejects(
      () =>
        consolidate(scenesDir, {
          space_id: "page:parent",
          proposal_id: modifyProposalId,
          actor: "operator",
          outcome: "accepted",
        }),
      "invalid_change_kind",
      FathomProposalError,
    );
    expect(snapshots().map((b, i) => b.equals(before[i])).every(Boolean)).toBe(true);

    // An already-decided proposal: reject first (a legal write), then decide again.
    await consolidate(scenesDir, {
      space_id: "page:parent",
      proposal_id: fx.proposalId,
      actor: "operator",
      outcome: "rejected",
    });
    before = snapshots();
    await expectRejects(
      () =>
        consolidate(scenesDir, {
          space_id: "page:parent",
          proposal_id: fx.proposalId,
          actor: "operator",
          outcome: "accepted",
        }),
      "already_decided",
      FathomProposalError,
    );
    expect(snapshots().map((b, i) => b.equals(before[i])).every(Boolean)).toBe(true);
  });

  it("payload-level failures: unknown source key, wrong source space", async () => {
    const fx = setup();
    let parent = getScene(scenesDir, "page:parent");

    // Payload with an unknown source element key.
    parent = proposeAction(parent, {
      change_kind: "integrate",
      target: "Z9",
      preview: "Integrate a key that does not exist",
      origin: "agent:harness",
      payload: { source_space_id: "xspace:child", element_keys: ["Z9"] },
    });
    // A source space that is not an exploration child of the target.
    parent = proposeAction(parent, {
      change_kind: "integrate",
      target: "B1",
      preview: "Integrate from the wrong space",
      origin: "agent:harness",
      payload: { source_space_id: "page:parent", element_keys: ["A1"] },
    });
    saveScene(scenesDir, parent);

    const before = [bytes(fx.parentFile), bytes(fx.childFile), bytes(fx.boardFile)];
    const assertUntouched = () => {
      expect(bytes(fx.parentFile).equals(before[0])).toBe(true);
      expect(bytes(fx.childFile).equals(before[1])).toBe(true);
      expect(bytes(fx.boardFile).equals(before[2])).toBe(true);
    };

    await expectRejects(
      () =>
        consolidate(scenesDir, {
          space_id: "page:parent",
          proposal_id: parent.semantic_layer.agent_actions[1].proposal_id,
          actor: "operator",
          outcome: "accepted",
        }),
      "unknown_source_element",
      FathomIntegrityError,
    );
    assertUntouched();

    await expectRejects(
      () =>
        consolidate(scenesDir, {
          space_id: "page:parent",
          proposal_id: parent.semantic_layer.agent_actions[2].proposal_id,
          actor: "operator",
          outcome: "accepted",
        }),
      "invalid_source_space",
      FathomIntegrityError,
    );
    assertUntouched();
    // Both proposals are still pending.
    const stored = getScene(scenesDir, "page:parent");
    expect(stored.semantic_layer.agent_actions.map((a) => a.state)).toEqual(["pending", "pending", "pending"]);
  });

  it("a retired source key does not resolve (unknown_source_element)", async () => {
    const fx = setup();
    // Retire B2 in the child scene: the tombstone keeps it out of living scope.
    const child = getScene(scenesDir, "xspace:child");
    const b2Id = nodeIdByKey(child, "B2");
    const retired = removeElement(child, b2Id);
    saveScene(scenesDir, retired);

    let parent = getScene(scenesDir, "page:parent");
    parent = proposeAction(parent, {
      change_kind: "integrate",
      target: "B2",
      preview: "Integrate the retired B2",
      origin: "agent:harness",
      payload: { source_space_id: "xspace:child", element_keys: ["B2"] },
    });
    saveScene(scenesDir, parent);

    const childFile = sceneFilePath(scenesDir, "xspace:child");
    const parentFile = sceneFilePath(scenesDir, "page:parent");
    const boardFile = boardFilePath(scenesDir);
    const before = [bytes(childFile), bytes(parentFile), bytes(boardFile)];
    // agent_actions[0] is the setup's pending B1 proposal; the B2 one is [1].
    await expectRejects(
      () =>
        consolidate(scenesDir, {
          space_id: "page:parent",
          proposal_id: parent.semantic_layer.agent_actions[1].proposal_id,
          actor: "operator",
          outcome: "accepted",
        }),
      "unknown_source_element",
      FathomIntegrityError,
    );
    expect(bytes(childFile).equals(before[0])).toBe(true);
    expect(bytes(parentFile).equals(before[1])).toBe(true);
    expect(bytes(boardFile).equals(before[2])).toBe(true);
  });

  it("a non-consolidatable category is refused (invalid_source_category)", async () => {
    const fx = setup();
    // Give the child an edge with a key: edges are not consolidatable in v0.2.
    let child = getScene(scenesDir, "xspace:child");
    const b1 = nodeIdByKey(child, "B1");
    const b2 = nodeIdByKey(child, "B2");
    child = addElement(child, "edges", {
      semantic_type: "dependency",
      title: "B1 depends on B2",
      provenance: HUMAN,
      key: "E1",
      source: b1,
      target: b2,
    });
    saveScene(scenesDir, child);

    let parent = getScene(scenesDir, "page:parent");
    parent = proposeAction(parent, {
      change_kind: "integrate",
      target: "E1",
      preview: "Integrate the edge",
      origin: "agent:harness",
      payload: { source_space_id: "xspace:child", element_keys: ["E1"] },
    });
    saveScene(scenesDir, parent);

    const childFile = sceneFilePath(scenesDir, "xspace:child");
    const parentFile = sceneFilePath(scenesDir, "page:parent");
    const boardFile = boardFilePath(scenesDir);
    const before = [bytes(childFile), bytes(parentFile), bytes(boardFile)];
    // agent_actions[0] is the setup's pending B1 proposal; the E1 one is [1].
    await expectRejects(
      () =>
        consolidate(scenesDir, {
          space_id: "page:parent",
          proposal_id: parent.semantic_layer.agent_actions[1].proposal_id,
          actor: "operator",
          outcome: "accepted",
        }),
      "invalid_source_category",
      FathomIntegrityError,
    );
    expect(bytes(childFile).equals(before[0])).toBe(true);
    expect(bytes(parentFile).equals(before[1])).toBe(true);
    expect(bytes(boardFile).equals(before[2])).toBe(true);
  });

  it("input validation: empty actor (invalid_actor), invalid outcome, empty space/proposal ids", async () => {
    const fx = setup();
    const base: ConsolidateInput = {
      space_id: "page:parent",
      proposal_id: fx.proposalId,
      actor: "operator",
      outcome: "accepted",
    };
    await expectRejects(() => consolidate(scenesDir, { ...base, actor: "" }), "invalid_actor", FathomProposalError);
    await expectRejects(() => consolidate(scenesDir, { ...base, actor: "   " }), "invalid_actor", FathomProposalError);
    await expectRejects(
      () => consolidate(scenesDir, { ...base, outcome: "pending" as never }),
      "invalid_outcome",
      FathomProposalError,
    );
    await expectRejects(() => consolidate(scenesDir, { ...base, space_id: "" }), "invalid_input", FathomValidationError);
    await expectRejects(
      () => consolidate(scenesDir, { ...base, proposal_id: "" }),
      "invalid_input",
      FathomValidationError,
    );
    await expectRejects(() => consolidate(scenesDir, null as never), "invalid_input", FathomValidationError);
    // Nothing was written: the proposal is still pending.
    const parent = getScene(scenesDir, "page:parent");
    expect(parent.semantic_layer.agent_actions[0].state).toBe("pending");
  });
});

describe("consolidate: the human-actor contract is pinned at the type level", () => {
  it("ConsolidateInput requires a string actor and an outcome of accepted|rejected", () => {
    // Runtime enforces a non-empty string only (human-ness is a contract, not
    // a runtime distinction); the type pins the shape.
    expectTypeOf<ConsolidateInput["actor"]>().toEqualTypeOf<string>();
    expectTypeOf<ConsolidateInput["outcome"]>().toEqualTypeOf<"accepted" | "rejected">();
    expectTypeOf<ConsolidateInput["proposal_id"]>().toEqualTypeOf<string>();
    expectTypeOf<ConsolidateInput["space_id"]>().toEqualTypeOf<string>();
    expectTypeOf<ConsolidateInput["rationale"]>().toEqualTypeOf<string | undefined>();
  });
});