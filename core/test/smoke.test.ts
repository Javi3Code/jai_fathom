/**
 * Contract smoke test for the FATHOM semantic core (T1, contract v0.3).
 *
 * Covers the frozen v0.3 decisions in odd/tasks/fathom-core-v0.3.md: contract
 * 0.3.0 with retrocompatible read of 0.1.0/0.2.0 (upgradeScene), proposal
 * batches (ADR 0013), candidate-set variants (ADR 0014), the
 * question/answer session channel (ADR 0014), comment -> proposal
 * (ADR 0014), versions anchored to batches and the advisory fixes from the
 * native reviews of c2bb118 and 6d148d2, on top of the v0.2 surface
 * (board document, spaces ADR 0009, keys ADR 0010, sessions ADR 0011,
 * proposals ADR 0005, atomic locked stores INV-13).
 *
 * v0.4 (odd/tasks/fathom-core-v0.4.md, contract still 0.3.0) adds: primary
 * space registration (`createPrimarySpace`), the proposalFromComment
 * hardening (source_comment_id grammar through proposeAction input +
 * `target_mismatch` payload anchoring), the question/answer channel bounds
 * and the validated context append (`recordContext`).
 *
 * v0.8 T2 (odd/tasks/fathom-core-v0.8.md, contract 0.4.0) bumps the scene
 * contract to 0.4.0: the upgrade path now reads stored 0.1.0/0.2.0/0.3.0
 * scenes (gaining the typed `semantic_layer.relations` collection empty) and
 * the write version is 0.4.0. The board contract stays 0.3.0.
 *
 * v0.9 T1 (odd/tasks/fathom-core-v0.9.md) bumps the scene contract to 0.5.0:
 * the additive optional `provenance_trace` field and the 0.4.0 -> 0.5.0 lift
 * (version bump alone, no backfill). v0.9 T3 bumps it to 0.6.0: the additive
 * optional `crystallization` record on typed relations, the 0.5.0 -> 0.6.0
 * lift (version bump alone, no backfill — absence is the uncrystallized draft
 * state) and the write version 0.6.0. The board contract stays 0.3.0.
 *
 * ADR 0016 (odd/tasks/fathom-ui-skeleton.md S5) bumps the scene contract to
 * 0.7.0: the governed `semantic_layer.ui_surfaces[]` collection and the
 * optional opaque `visual_layer.ui_boxes` map, the 0.6.0 -> 0.7.0 lift
 * (version bump plus `ui_surfaces: []`, visual_layer untouched) and the write
 * version 0.7.0. The board contract stays 0.3.0.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  SCHEMA_VERSION,
  createScene,
  addElement,
  updateElement,
  removeElement,
  setVisual,
  validateScene,
  validateBoard,
  proposeAction,
  decideProposal,
  resolveKey,
  aliasesFor,
  sceneFilePath,
  getScene,
  saveScene,
  updateScene,
  upgradeScene,
  BOARD_ID,
  BOARD_FILE,
  createBoard,
  getBoard,
  saveBoard,
  updateBoard,
  upgradeBoard,
  deriveSpace,
  addBranch,
  setBranchVerdict,
  consolidate,
  addAdapter,
  removeAdapter,
  openSession,
  transitionSession,
  buildAgentContext,
  recordResult,
  decideResult,
  questionSession,
  answerSessionQuestion,
  listBatch,
  proposalFromComment,
  recordBatchVersion,
  createPrimarySpace,
  recordContext,
  normalizeScopeKeys,
  SPACE_ID_PATTERN,
  FathomValidationError,
  FathomIntegrityError,
  FathomKeyError,
  FathomProposalError,
} from "../src/index.js";
import type {
  AgentActionVariant,
  AgentContext,
  Board,
  LegacyScene010,
  LegacyScene020,
  Scene,
} from "../src/index.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-smoke-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

const HUMAN = { kind: "human", origin: "operator" } as const;

function makeScene(spaceId = "page:smoke"): Scene {
  return createScene(spaceId);
}

function addNode(scene: Scene, key: string, title = "node"): Scene {
  return addElement(scene, "nodes", {
    semantic_type: "concept",
    title,
    provenance: HUMAN,
    key,
  });
}

describe("scene schema v0.5", () => {
  it("createScene produces a scene that validates, with schema_version 0.7.0", () => {
    expect(SCHEMA_VERSION).toBe("0.7.0");
    const scene = makeScene();
    expect(scene.schema_version).toBe("0.7.0");
    expect(scene.space_id).toBe("page:smoke");
    const result = validateScene(scene);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("rejects unknown or other schema_version with a path", () => {
    const scene = makeScene();
    for (const bad of ["0.1.0", "0.2.0", "0.3.0", "1.0.0", "nonsense", ""]) {
      const result = validateScene({ ...scene, schema_version: bad });
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0].path).toContain("schema_version");
      expect(typeof result.errors[0].message).toBe("string");
    }
  });

  it("rejects a malformed space_id at creation", () => {
    expect(() => createScene("nope")).toThrow(FathomValidationError);
    expect(() => createScene("")).toThrow(FathomValidationError);
    expect(() => createScene("Page:Upper")).toThrow(FathomValidationError);
  });

  it("accepts page: and xspace: space_ids", () => {
    expect(validateScene(makeScene("page:my-canvas")).valid).toBe(true);
    expect(validateScene(makeScene("xspace:dev-a1-a2")).valid).toBe(true);
  });
});

describe("builders are pure", () => {
  it("never mutate the input scene", () => {
    const scene = makeScene();
    const frozen = structuredClone(scene);
    const withNode = addNode(scene, "A1");
    expect(scene).toEqual(frozen);
    expect(withNode).not.toBe(scene);
    const realId = withNode.semantic_layer.nodes[0].id;
    const withVisual = setVisual(withNode, realId, { shape: "sticky", x: 1, y: 2, w: 3, h: 4 });
    expect(scene).toEqual(frozen);
    expect(withNode.visual_layer.elements).toEqual({}); // setVisual did not mutate its input
    expect(withVisual.visual_layer.elements[realId]).toMatchObject({ shape: "sticky", x: 1 });
  });
});

describe("keys (ADR 0010)", () => {
  it("nodes require a key; other categories take keys on request only", () => {
    const scene = makeScene();
    expect(() =>
      addElement(scene, "nodes", { semantic_type: "concept", title: "no key", provenance: HUMAN }),
    ).toThrow(FathomKeyError);
    // documents: key optional, not allocated when absent
    const doc = addElement(scene, "documents", {
      semantic_type: "spec",
      title: "spec",
      provenance: HUMAN,
    });
    expect((doc.semantic_layer.documents[0] as { key?: string }).key).toBeUndefined();
  });

  it("key is stable on retitle and resolves case-insensitively", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "Captura de contexto");
    const id = scene.semantic_layer.nodes[0].id;
    scene = updateElement(scene, id, { title: "Captura de contexto v2", semantic_type: "task" });
    expect(scene.semantic_layer.nodes[0].key).toBe("A1");
    expect(scene.semantic_layer.nodes[0].title).toBe("Captura de contexto v2");
    const resolved = resolveKey(scene, "a1");
    expect(resolved.found).toBe(true);
    expect(resolved.retired).toBe(false);
    expect(resolved.element_id).toBe(id);
    expect(aliasesFor(scene, "a1")).toEqual([]);
  });

  it("duplicate key allocates a new key with derives_from to the original", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const originalId = scene.semantic_layer.nodes[0].id;
    scene = addNode(scene, "A1", "copy");
    const copy = scene.semantic_layer.nodes[1];
    expect(copy.key).not.toBe("A1");
    expect(copy.key).toMatch(/^[A-Z]{1,2}[0-9]{1,4}$/);
    expect(copy.derives_from).toEqual([originalId]);
    expect(resolveKey(scene, "A1").element_id).toBe(originalId);
  });

  it("key patch is rejected (immutable while alive)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const id = scene.semantic_layer.nodes[0].id;
    expect(() => updateElement(scene, id, { key: "A9" } as never)).toThrow(FathomKeyError);
    expect(() => updateElement(scene, id, { bogus_field: 1 } as never)).toThrow(FathomIntegrityError);
    expect(() => updateElement(scene, "el:does-not-exist", { title: "x" })).toThrow(FathomIntegrityError);
  });
});

describe("referential integrity", () => {
  it("edges must point at existing elements", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    scene = addNode(scene, "A2");
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    expect(() =>
      addElement(scene, "edges", {
        semantic_type: "dependency",
        title: "bad edge",
        provenance: HUMAN,
        source: a1,
        target: "el:missing",
      }),
    ).toThrow(FathomIntegrityError);
    scene = addElement(scene, "edges", {
      semantic_type: "dependency",
      title: "A1 depends on A2",
      provenance: HUMAN,
      source: a1,
      target: a2,
    });
    expect(scene.semantic_layer.edges).toHaveLength(1);
  });

  it("contains and derives_from must stay acyclic", () => {
    let scene = makeScene();
    scene = addElement(scene, "containers", {
      semantic_type: "group",
      title: "c1",
      provenance: HUMAN,
    });
    scene = addElement(scene, "containers", {
      semantic_type: "group",
      title: "c2",
      provenance: HUMAN,
    });
    const c1 = scene.semantic_layer.containers[0].id;
    const c2 = scene.semantic_layer.containers[1].id;
    scene = updateElement(scene, c1, { contains: [c2] });
    expect(() => updateElement(scene, c2, { contains: [c1] })).toThrow(FathomIntegrityError);

    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "d1", provenance: HUMAN, key: "A1" });
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "d2", provenance: HUMAN, key: "A2" });
    const d1 = scene.semantic_layer.nodes.find((n) => n.title === "d1")!.id;
    const d2 = scene.semantic_layer.nodes.find((n) => n.title === "d2")!.id;
    scene = updateElement(scene, d2, { derives_from: [d1] });
    expect(() => updateElement(scene, d1, { derives_from: [d2] })).toThrow(FathomIntegrityError);
  });

  it("comments must anchor at an existing element", () => {
    const scene = makeScene();
    expect(() =>
      addElement(scene, "comments", {
        semantic_type: "note",
        title: "note",
        provenance: HUMAN,
        anchor: "el:missing",
      }),
    ).toThrow(FathomIntegrityError);
  });
});

describe("removeElement", () => {
  it("leaves a key tombstone, retires the visual, and the key is never reused", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const id = scene.semantic_layer.nodes[0].id;
    scene = setVisual(scene, id, { shape: "rectangle", x: 0, y: 0, w: 10, h: 10 });
    expect(scene.visual_layer.elements[id]).toBeDefined();

    const removed = removeElement(scene, id);
    expect(removed.semantic_layer.nodes).toHaveLength(0);
    expect(removed.visual_layer.elements[id]).toBeUndefined();

    const resolution = resolveKey(removed, "A1");
    expect(resolution.found).toBe(true);
    expect(resolution.retired).toBe(true);
    expect(resolution.element_id).toBe(id);

    const history = aliasesFor(removed, "A1");
    expect(history.length).toBeGreaterThan(0);
    expect(history[0].key).toBe("A1");
    expect(history[0].element_id).toBe(id);

    // the retired key is never reallocated to another element
    const again = addNode(removed, "A1");
    const newNode = again.semantic_layer.nodes[0];
    expect(newNode.key).not.toBe("A1");
    expect(newNode.derives_from).toEqual([id]);
  });

  it("refuses to remove an element that other elements reference", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    scene = addNode(scene, "A2");
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    scene = addElement(scene, "edges", {
      semantic_type: "dependency",
      title: "edge",
      provenance: HUMAN,
      source: a1,
      target: a2,
    });
    expect(() => removeElement(scene, a2)).toThrow(FathomIntegrityError);
    expect(() => removeElement(scene, "el:nope")).toThrow(FathomIntegrityError);
  });
});

describe("setVisual", () => {
  it("attaches visual representation without touching semantics", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const id = scene.semantic_layer.nodes[0].id;
    const before = structuredClone(scene.semantic_layer);
    const withVisual = setVisual(scene, id, { shape: "diamond", x: 5, y: 6, w: 7, h: 8, z: 2 });
    expect(withVisual.visual_layer.elements[id]).toMatchObject({ shape: "diamond", x: 5, z: 2 });
    expect(withVisual.semantic_layer).toEqual(before);
    expect(() => setVisual(scene, "el:missing", { shape: "text", x: 0, y: 0, w: 1, h: 1 })).toThrow(
      FathomIntegrityError,
    );
  });
});

describe("store (atomic + locked)", () => {
  it("sceneFilePath encodes the space_id", () => {
    expect(sceneFilePath("/tmp/scenes", "page:smoke")).toBe(
      join("/tmp/scenes", encodeURIComponent("page:smoke") + ".json"),
    );
  });

  it("save -> get round-trips the semantic layer and visual edits", async () => {
    let scene = makeScene("page:roundtrip");
    scene = addNode(scene, "A1", "Captura de contexto");
    scene = addNode(scene, "A2", "Analisis del agente");
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    scene = addElement(scene, "edges", {
      semantic_type: "sequence",
      title: "A1 then A2",
      provenance: HUMAN,
      source: a1,
      target: a2,
    });
    scene = setVisual(scene, a1, { shape: "sticky", x: 10, y: 20, w: 100, h: 50, style: { fill: "#fff" }, z: 1 });
    scene = setVisual(scene, a2, { shape: "rectangle", x: 200, y: 20, w: 100, h: 50 });

    saveScene(scenesDir, scene);
    const got = getScene(scenesDir, "page:roundtrip");
    expect(got).toEqual(scene);
    expect(got.semantic_layer.nodes[0].key).toBe("A1");
    expect(got.visual_layer.elements[a1].style).toEqual({ fill: "#fff" });
  });

  it("saveScene validates before writing", () => {
    const bad = { ...makeScene("page:bad"), schema_version: "9.9.9" };
    expect(() => saveScene(scenesDir, bad as unknown as Scene)).toThrow(FathomValidationError);
  });

  it("saveScene writes 0.7.0 even when handed a stored 0.1.0 scene", () => {
    let legacy = makeScene("page:legacy-write");
    legacy = addNode(legacy, "A1", "kept");
    const downgraded = { ...legacy, schema_version: "0.1.0" } as unknown as LegacyScene010;
    saveScene(scenesDir, downgraded);
    const raw = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:legacy-write"), "utf8"));
    expect(raw.schema_version).toBe("0.7.0");
    expect(raw.semantic_layer.nodes[0].title).toBe("kept");
  });

  it("getScene on a missing space throws a store error", () => {
    expect(() => getScene(scenesDir, "page:never-saved")).toThrow();
  });

  it("updateScene with an invalid mutate result throws and leaves the file byte-identical", async () => {
    let scene = makeScene("page:atomic");
    scene = addNode(scene, "A1");
    saveScene(scenesDir, scene);
    const file = sceneFilePath(scenesDir, "page:atomic");
    const before = readFileSync(file);

    await expect(
      updateScene(scenesDir, "page:atomic", (s) => ({ ...s, schema_version: "9.9.9" }) as Scene),
    ).rejects.toThrow(FathomValidationError);

    const after = readFileSync(file);
    expect(after.equals(before)).toBe(true);
  });

  it("updateScene applies a valid mutate", async () => {
    let scene = makeScene("page:update");
    scene = addNode(scene, "A1", "old title");
    saveScene(scenesDir, scene);
    const id = scene.semantic_layer.nodes[0].id;
    const updated = await updateScene(scenesDir, "page:update", (s) => updateElement(s, id, { title: "new title" }));
    expect(updated.semantic_layer.nodes[0].title).toBe("new title");
    expect(getScene(scenesDir, "page:update").semantic_layer.nodes[0].title).toBe("new title");
  });

  it("concurrent updateScene calls serialize without losing either write", async () => {
    const scene = makeScene("page:concurrent");
    saveScene(scenesDir, scene);
    const [s1, s2] = await Promise.all([
      updateScene(scenesDir, "page:concurrent", (s) => addNode(s, "A1", "first")),
      updateScene(scenesDir, "page:concurrent", (s) => addNode(s, "A2", "second")),
    ]);
    expect(s1).toBeDefined();
    expect(s2).toBeDefined();
    const final = getScene(scenesDir, "page:concurrent");
    const titles = final.semantic_layer.nodes.map((n) => n.title).sort();
    expect(titles).toEqual(["first", "second"]);
    const keys = final.semantic_layer.nodes.map((n) => n.key).sort();
    expect(keys).toEqual(["A1", "A2"]);
  });
});

describe("proposals (ADR 0005)", () => {
  function sceneWithNode(): { scene: Scene; nodeId: string } {
    let scene = makeScene("page:proposals");
    scene = addNode(scene, "A1", "Captura de contexto");
    return { scene, nodeId: scene.semantic_layer.nodes[0].id };
  }

  it("proposeAction appends a pending agent_action and never mutates content", () => {
    const { scene, nodeId } = sceneWithNode();
    const before = structuredClone(scene);
    const after = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename A1 to 'Captura de contexto v2'",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Captura de contexto v2" } },
    });
    // content untouched
    expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(after.semantic_layer.edges).toEqual(before.semantic_layer.edges);
    expect(after.semantic_layer.comments).toEqual(before.semantic_layer.comments);
    expect(after.visual_layer).toEqual(before.visual_layer);
    // the input scene is not mutated
    expect(scene).toEqual(before);
    // the proposal itself is recorded as pending
    expect(after.semantic_layer.agent_actions).toHaveLength(1);
    const proposal = after.semantic_layer.agent_actions[0];
    expect(proposal.state).toBe("pending");
    expect(proposal.change_kind).toBe("modify");
    expect(proposal.preview).toContain("Rename A1");
    expect(proposal.origin).toBe("agent:architect");
    expect(proposal.proposal_id).toMatch(/^prp:/);
    expect(validateScene(after).valid).toBe(true);
  });

  it("accepted proposal applies the change and records the decision", () => {
    const { scene, nodeId } = sceneWithNode();
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Captura v2" } },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
      rationale: "looks good",
    });
    const node = decided.semantic_layer.nodes.find((n) => n.id === nodeId)!;
    expect(node.title).toBe("Captura v2");
    expect(node.key).toBe("A1"); // key stable through agent-driven change
    const proposal = decided.semantic_layer.agent_actions[0];
    expect(proposal.state).toBe("accepted");
    expect(proposal.decision).toBeDefined();
    expect(proposal.decision!.proposal_id).toBe(proposal.proposal_id);
    expect(proposal.decision!.outcome).toBe("accepted");
    expect(proposal.decision!.actor).toBe("operator");
    expect(proposal.decision!.rationale).toBe("looks good");
    expect(typeof proposal.decision!.decision_id).toBe("string");
    expect(typeof proposal.decision!.timestamp).toBe("string");
    expect(validateScene(decided).valid).toBe(true);
  });

  it("modified outcome applies the decision patch over the payload patch", () => {
    const { scene, nodeId } = sceneWithNode();
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:flow",
      payload: { element_id: nodeId, patch: { title: "proposed title" } },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "modified",
      actor: "operator",
      patch: { title: "human edited title" },
    });
    expect(decided.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("human edited title");
    expect(decided.semantic_layer.agent_actions[0].state).toBe("modified");
  });

  it("rejected proposal leaves content untouched but records the decision", () => {
    const { scene } = sceneWithNode();
    const before = structuredClone(scene.semantic_layer.nodes);
    const proposed = proposeAction(scene, {
      change_kind: "create",
      target: "new node",
      preview: "Create A2",
      origin: "agent:brainstorm",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "rejected",
      actor: "operator",
      rationale: "not now",
    });
    expect(decided.semantic_layer.nodes).toEqual(before);
    expect(decided.semantic_layer.agent_actions[0].state).toBe("rejected");
    expect(decided.semantic_layer.agent_actions[0].decision!.outcome).toBe("rejected");
    expect(decided.semantic_layer.agent_actions[0].decision!.rationale).toBe("not now");
  });

  it("rejects unknown proposal_id, terminal re-decisions and missing actor", () => {
    const { scene } = sceneWithNode();
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename",
      origin: "agent:architect",
      payload: { element_id: scene.semantic_layer.nodes[0].id, patch: { title: "x" } },
    });
    const proposalId = proposed.semantic_layer.agent_actions[0].proposal_id;
    expect(() =>
      decideProposal(proposed, { proposal_id: "prp:unknown", outcome: "accepted", actor: "op" }),
    ).toThrow(FathomProposalError);
    const decided = decideProposal(proposed, { proposal_id: proposalId, outcome: "accepted", actor: "op" });
    expect(() =>
      decideProposal(decided, { proposal_id: proposalId, outcome: "rejected", actor: "op" }),
    ).toThrow(FathomProposalError);
    expect(() =>
      decideProposal(proposed, { proposal_id: proposalId, outcome: "accepted", actor: "" }),
    ).toThrow(FathomProposalError);
  });

  it("proposals validate against the scene schema and pending ones never change keys", () => {
    const { scene } = sceneWithNode();
    const keysBefore = scene.semantic_layer.nodes.map((n) => n.key);
    const proposed = proposeAction(scene, {
      change_kind: "create",
      target: "A2",
      preview: "Create A2",
      origin: "agent:flow",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" } },
    });
    expect(proposed.semantic_layer.nodes.map((n) => n.key)).toEqual(keysBefore);
    expect(validateScene(proposed).valid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// v0.2 additions (odd/tasks/fathom-core-v0.2.md, T1)
// ---------------------------------------------------------------------------

describe("upgrade (0.1.0 / 0.2.0 / 0.3.0 / 0.4.0 / 0.5.0 / 0.6.0 -> 0.7.0)", () => {
  function legacyScene(spaceId = "page:legacy"): LegacyScene010 {
    let scene = makeScene(spaceId);
    scene = addNode(scene, "A1", "kept through upgrade");
    return { ...scene, schema_version: "0.1.0" } as unknown as LegacyScene010;
  }

  it("lifts a 0.1.0 scene to 0.7.0 without losing anything", () => {
    const legacy = legacyScene();
    const upgraded = upgradeScene(legacy);
    expect(upgraded.schema_version).toBe("0.7.0");
    expect(upgraded.space_id).toBe(legacy.space_id);
    expect(upgraded.semantic_layer.nodes).toEqual(legacy.semantic_layer.nodes);
    expect(upgraded.semantic_layer.keys).toEqual(legacy.semantic_layer.keys);
    expect(upgraded.visual_layer).toEqual(legacy.visual_layer);
    expect(validateScene(upgraded).valid).toBe(true);
    // the input is not mutated
    expect(legacy.schema_version).toBe("0.1.0");
  });

  it("passes a 0.7.0 scene through and lifts a 0.2.0 scene", () => {
    const scene = addNode(makeScene("page:pass-through"), "A1");
    const passed = upgradeScene(scene);
    expect(passed.schema_version).toBe("0.7.0");
    expect(passed).toEqual(scene);
    expect(validateScene(passed).valid).toBe(true);
    const as020 = { ...structuredClone(scene), schema_version: "0.2.0" } as unknown as LegacyScene020;
    const lifted = upgradeScene(as020);
    expect(lifted.schema_version).toBe("0.7.0");
    expect(lifted.semantic_layer.nodes).toEqual(scene.semantic_layer.nodes);
    expect(validateScene(lifted).valid).toBe(true);
    expect(as020.schema_version).toBe("0.2.0"); // input not mutated
  });

  it("rejects other versions with a typed error", () => {
    for (const bad of ["0.1.0x", "0.7.1", "1.0.0", "nonsense"]) {
      const bogus = { ...makeScene("page:bogus"), schema_version: bad } as unknown as LegacyScene010;
      let thrown: unknown;
      try {
        upgradeScene(bogus);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code).toBe("unsupported_schema_version");
    }
    expect(() => upgradeScene(null as unknown as LegacyScene010)).toThrow(FathomValidationError);
  });

  it("getScene upgrades a stored 0.1.0 scene on read", () => {
    const legacy = legacyScene("page:stored-legacy");
    const file = sceneFilePath(scenesDir, "page:stored-legacy");
    writeFileSync(file, JSON.stringify(legacy, null, 2), "utf8");
    const got = getScene(scenesDir, "page:stored-legacy");
    expect(got.schema_version).toBe("0.7.0");
    expect(got.semantic_layer.nodes[0].title).toBe("kept through upgrade");
  });

  it("updateScene upgrades a stored 0.1.0 scene and writes 0.7.0", async () => {
    const legacy = legacyScene("page:legacy-mutate");
    const file = sceneFilePath(scenesDir, "page:legacy-mutate");
    writeFileSync(file, JSON.stringify(legacy, null, 2), "utf8");
    const id = legacy.semantic_layer.nodes[0].id;
    const updated = await updateScene(scenesDir, "page:legacy-mutate", (s) =>
      updateElement(s, id, { title: "edited after upgrade" }),
    );
    expect(updated.schema_version).toBe("0.7.0");
    expect(updated.semantic_layer.nodes[0].title).toBe("edited after upgrade");
    const raw = JSON.parse(readFileSync(file, "utf8"));
    expect(raw.schema_version).toBe("0.7.0");
  });
});

describe("board document", () => {
  it("createBoard produces the frozen empty board and validates", () => {
    const board = createBoard();
    expect(BOARD_ID).toBe("board:main");
    expect(board.board_id).toBe("board:main");
    expect(board.schema_version).toBe("0.3.0");
    expect(board.spaces).toEqual([]);
    expect(board.derivation_links).toEqual([]);
    expect(board.branches).toEqual([]);
    expect(board.versions).toEqual([]);
    expect(board.harness_adapters).toEqual([]);
    expect(board.work_sessions).toEqual([]);
    expect(board.agent_contexts).toEqual([]);
    expect(board.results).toEqual([]);
    expect(validateBoard(board).valid).toBe(true);
  });

  it("save -> get round-trips the board at board.json", () => {
    const board = createBoard();
    board.spaces.push({ space_id: "page:board-rt", kind: "primary", title: "Main", status: "open" });
    saveBoard(scenesDir, board);
    const got = getBoard(scenesDir);
    expect(got).toEqual(board);
    expect(readFileSync(join(scenesDir, BOARD_FILE), "utf8")).toContain('"board:main"');
  });

  it("getBoard on a missing board file throws a store error", () => {
    expect(() => getBoard(join(scenesDir, "missing-dir"))).toThrow();
  });

  it("saveBoard rejects a schema-invalid board", () => {
    const bad = { ...createBoard(), schema_version: "0.1.0" } as unknown as Board;
    expect(() => saveBoard(scenesDir, bad)).toThrow(FathomValidationError);
    const bad020 = { ...createBoard(), schema_version: "0.2.0" } as unknown as Board;
    expect(() => saveBoard(scenesDir, bad020)).toThrow(FathomValidationError);
  });

  it("INV-10: an exploration space requires at least one derivation_link", () => {
    const board = createBoard();
    board.spaces.push({ space_id: "page:inv10", kind: "primary", title: "Main", status: "open" });
    board.spaces.push({
      space_id: "xspace:orphan",
      kind: "exploration",
      parent_space_id: "page:inv10",
      title: "Orphan",
      status: "open",
    });
    // no derivation_link -> integrity violation
    let thrown: unknown;
    try {
      saveBoard(scenesDir, board);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    // with a derivation_link it is integral
    board.derivation_links.push({
      derivation_id: "drv:inv10",
      from_space_id: "xspace:orphan",
      to_space_id: "page:inv10",
      to_element_keys: ["A1"],
      label: "orphan link",
    });
    saveBoard(scenesDir, board);
    expect(getBoard(scenesDir).derivation_links).toHaveLength(1);
  });

  it("INV-11: the parent chain must be acyclic", () => {
    const board = createBoard();
    board.spaces.push({ space_id: "xspace:a", kind: "exploration", parent_space_id: "xspace:b", title: "A", status: "open" });
    board.spaces.push({ space_id: "xspace:b", kind: "exploration", parent_space_id: "xspace:a", title: "B", status: "open" });
    board.derivation_links.push(
      { derivation_id: "drv:a", from_space_id: "xspace:a", to_space_id: "xspace:b", to_element_keys: ["A1"], label: "a->b" },
      { derivation_id: "drv:b", from_space_id: "xspace:b", to_space_id: "xspace:a", to_element_keys: ["A1"], label: "b->a" },
    );
    expect(() => saveBoard(scenesDir, board)).toThrow(FathomIntegrityError);
  });

  it("updateBoard mutates atomically under the board lock", async () => {
    saveBoard(scenesDir, createBoard());
    const updated = await updateBoard(scenesDir, (board) => {
      board.spaces.push({ space_id: "page:upd-board", kind: "primary", title: "Updated", status: "open" });
      return board;
    });
    expect(updated.spaces.some((s) => s.space_id === "page:upd-board")).toBe(true);
    expect(getBoard(scenesDir).spaces).toHaveLength(1);
    // an invalid mutate leaves the stored board byte-identical
    const file = join(scenesDir, BOARD_FILE);
    const before = readFileSync(file);
    await expect(
      updateBoard(scenesDir, (board) => ({ ...board, schema_version: "9.9.9" }) as Board),
    ).rejects.toThrow(FathomValidationError);
    const after = readFileSync(file);
    expect(after.equals(before)).toBe(true);
  });
});

describe("spaces (ADR 0009)", () => {
  function boardWithMain(): Board {
    const board = createBoard();
    board.spaces.push({ space_id: "page:spaces-main", kind: "primary", title: "Main", status: "open" });
    return board;
  }

  it("deriveSpace creates the xspace entry and its derivation_link", () => {
    const board = boardWithMain();
    const next = deriveSpace(board, {
      from_space_id: "page:spaces-main",
      space_id: "xspace:derived",
      title: "Derived exploration",
      element_keys: ["A1", "A2"],
      label: "development of A1 -> A2",
    });
    const space = next.spaces.find((s) => s.space_id === "xspace:derived");
    expect(space).toMatchObject({ kind: "exploration", parent_space_id: "page:spaces-main", status: "open" });
    const link = next.derivation_links.find((l) => l.from_space_id === "xspace:derived");
    expect(link).toMatchObject({ to_space_id: "page:spaces-main", to_element_keys: ["A1", "A2"] });
    expect(link!.derivation_id).toMatch(/^drv:/);
    // pure: the input board is untouched
    expect(board.spaces).toHaveLength(1);
    expect(validateBoard(next).valid).toBe(true);
  });

  it("deriveSpace rejects invalid ids, missing parent, self/cyclic parents and missing keys", () => {
    const board = boardWithMain();
    const base = {
      from_space_id: "page:spaces-main",
      title: "T",
      element_keys: ["A1"],
      label: "L",
    };
    expect(() =>
      deriveSpace(board, { ...base, space_id: "page:not-an-xspace" }),
    ).toThrow(FathomValidationError);
    expect(() =>
      deriveSpace(board, { ...base, space_id: "xspace:bad id!" }),
    ).toThrow(FathomValidationError);
    expect(() =>
      deriveSpace(board, { ...base, from_space_id: "page:missing", space_id: "xspace:child" }),
    ).toThrow(FathomIntegrityError);
    expect(() =>
      deriveSpace(board, { ...base, from_space_id: "xspace:child", space_id: "xspace:child" }),
    ).toThrow(FathomIntegrityError);
    expect(() =>
      deriveSpace(board, { ...base, space_id: "xspace:child", element_keys: [] }),
    ).toThrow(FathomValidationError);
    expect(() =>
      deriveSpace(board, { ...base, space_id: "xspace:child", element_keys: ["not a key"] }),
    ).toThrow(FathomKeyError);
    // duplicate space id
    const first = deriveSpace(board, { ...base, space_id: "xspace:child" });
    expect(() => deriveSpace(first, { ...base, space_id: "xspace:child" })).toThrow(FathomIntegrityError);
  });

  it("addBranch creates an active branch and validates its references", () => {
    const board = boardWithMain();
    const next = addBranch(board, { space_id: "page:spaces-main", label: "Alternative execution" });
    const branch = next.branches[0];
    expect(branch.branch_id).toMatch(/^brn:/);
    expect(branch.status).toBe("active");
    expect(branch.label).toBe("Alternative execution");
    expect(() => addBranch(board, { space_id: "page:missing", label: "x" })).toThrow(FathomIntegrityError);
    expect(() =>
      addBranch(board, { space_id: "page:spaces-main", label: "x", base_version_id: "ver:missing" }),
    ).toThrow(FathomIntegrityError);
    expect(() =>
      addBranch(board, { space_id: "page:spaces-main", label: "x", alternative_of: "brn:missing" }),
    ).toThrow(FathomIntegrityError);
  });

  it("setBranchVerdict records the human decision and isolates the branch", () => {
    const board = boardWithMain();
    const withBranch = addBranch(board, { space_id: "page:spaces-main", label: "Alt" });
    const discarded = setBranchVerdict(withBranch, {
      branch_id: withBranch.branches[0].branch_id,
      verdict: "discarded",
      actor: "operator",
      rationale: "not this one",
    });
    const branch = discarded.branches[0];
    expect(branch.verdict).toBe("discarded");
    expect(branch.status).toBe("discarded");
    expect(branch.decision).toBeDefined();
    expect(branch.decision!.actor).toBe("operator");
    expect(branch.decision!.rationale).toBe("not this one");
    // verdict is one-shot
    expect(() =>
      setBranchVerdict(discarded, {
        branch_id: branch.branch_id,
        verdict: "kept",
        actor: "operator",
      }),
    ).toThrow(FathomProposalError);
    // kept keeps the branch active
    const kept = setBranchVerdict(withBranch, {
      branch_id: branch.branch_id,
      verdict: "kept",
      actor: "operator",
    });
    expect(kept.branches[0].status).toBe("active");
    expect(kept.branches[0].verdict).toBe("kept");
    // actor required
    expect(() =>
      setBranchVerdict(withBranch, { branch_id: branch.branch_id, verdict: "kept", actor: "" }),
    ).toThrow(FathomProposalError);
  });
});

describe("consolidate (INV-04/07/12: accepted vs rejected)", () => {
  async function setupConsolidate(tag: string): Promise<{
    parentFile: string;
    childFile: string;
    boardFile: string;
    proposalId: string;
    childNodeId: string;
  }> {
    const parentSpace = `page:cons-${tag}-main`;
    const childSpace = `xspace:cons-${tag}-child`;
    // board with parent + derived exploration space
    let board = createBoard();
    board.spaces.push({ space_id: parentSpace, kind: "primary", title: "Main", status: "open" });
    board = deriveSpace(board, {
      from_space_id: parentSpace,
      space_id: childSpace,
      title: "Child exploration",
      element_keys: ["A1"],
      label: "develop A1",
    });
    saveBoard(scenesDir, board);

    // parent scene with a pending integrate proposal
    let parent = makeScene(parentSpace);
    parent = addNode(parent, "A1", "parent node");
    parent = proposeAction(parent, {
      change_kind: "integrate",
      target: "C1, C2",
      preview: "Integrate C1 and C2 into the main canvas",
      origin: "agent:flow",
      payload: { source_space_id: childSpace, element_keys: ["C1", "C2"] },
    });
    saveScene(scenesDir, parent);

    // child scene with the chosen elements
    let child = makeScene(childSpace);
    child = addNode(child, "C1", "child concept one");
    child = addNode(child, "C2", "child concept two");
    saveScene(scenesDir, child);

    return {
      parentFile: sceneFilePath(scenesDir, parentSpace),
      childFile: sceneFilePath(scenesDir, childSpace),
      boardFile: join(scenesDir, BOARD_FILE),
      proposalId: parent.semantic_layer.agent_actions[0].proposal_id,
      childNodeId: child.semantic_layer.nodes[0].id,
    };
  }

  it("accepted: copies the chosen elements into the parent and records the decision", async () => {
    const setup = await setupConsolidate("accept");
    const result = await consolidate(scenesDir, {
      space_id: "page:cons-accept-main",
      proposal_id: setup.proposalId,
      actor: "operator",
      outcome: "accepted",
      rationale: "this is the design we keep",
    });

    // parent scene gained both elements with cross-space lineage
    const parents = result.parentScene.semantic_layer.nodes.filter((n) =>
      ["C1", "C2"].includes(n.key as string),
    );
    expect(parents).toHaveLength(2);
    for (const node of parents) {
      expect(node.derives_from).toEqual([`xspace:cons-accept-child/${node.key}`]);
      expect(node.provenance.kind).toBe("agent");
    }
    // new keys were allocated in the parent registry (monotonic)
    expect(result.parentScene.semantic_layer.keys.counters.C).toBeGreaterThanOrEqual(2);

    // the proposal is decided with the human decision recorded
    const proposal = result.parentScene.semantic_layer.agent_actions[0];
    expect(proposal.state).toBe("accepted");
    expect(proposal.decision).toMatchObject({ outcome: "accepted", actor: "operator", rationale: "this is the design we keep" });

    // the space is incorporated and the decision is on disk
    const board = getBoard(scenesDir);
    expect(board.spaces.find((s) => s.space_id === "xspace:cons-accept-child")!.status).toBe("incorporated");
    const savedParent = getScene(scenesDir, "page:cons-accept-main");
    expect(savedParent.semantic_layer.nodes).toHaveLength(3);
    expect(validateScene(savedParent).valid).toBe(true);

    // the child scene is untouched (isolation, INV-04)
    const child = getScene(scenesDir, "xspace:cons-accept-child");
    expect(child.semantic_layer.nodes).toHaveLength(2);
  });

  it("rejected: records only the decision; design content stays byte-identical", async () => {
    const setup = await setupConsolidate("reject");
    const parentBefore = readFileSync(setup.parentFile);
    const childBefore = readFileSync(setup.childFile);
    const boardBefore = readFileSync(setup.boardFile);

    const result = await consolidate(scenesDir, {
      space_id: "page:cons-reject-main",
      proposal_id: setup.proposalId,
      actor: "operator",
      outcome: "rejected",
      rationale: "not now",
    });

    // the decision is recorded on the proposal
    const proposal = result.parentScene.semantic_layer.agent_actions[0];
    expect(proposal.state).toBe("rejected");
    expect(proposal.decision).toMatchObject({ outcome: "rejected", actor: "operator" });
    // no design change
    expect(result.parentScene.semantic_layer.nodes).toHaveLength(1);
    expect(readFileSync(setup.parentFile).equals(parentBefore)).toBe(false); // decision recorded
    const savedParent = JSON.parse(readFileSync(setup.parentFile, "utf8"));
    expect(savedParent.semantic_layer.nodes).toHaveLength(1); // design content untouched
    // board and child files byte-identical
    expect(readFileSync(setup.childFile).equals(childBefore)).toBe(true);
    expect(readFileSync(setup.boardFile).equals(boardBefore)).toBe(true);
    expect(getBoard(scenesDir).spaces.find((s) => s.space_id === "xspace:cons-reject-child")!.status).toBe("open");
  });

  it("pre-validation failure leaves every file byte-identical", async () => {
    const setup = await setupConsolidate("preflight");
    // a proposal whose element_keys do not resolve in the child scene
    let parent = getScene(scenesDir, "page:cons-preflight-main");
    parent = proposeAction(parent, {
      change_kind: "integrate",
      target: "C9",
      preview: "Integrate C9",
      origin: "agent:flow",
      payload: { source_space_id: "xspace:cons-preflight-child", element_keys: ["C9"] },
    });
    saveScene(scenesDir, parent);
    const badProposalId = parent.semantic_layer.agent_actions[1].proposal_id;

    const parentBefore = readFileSync(setup.parentFile);
    const childBefore = readFileSync(setup.childFile);
    const boardBefore = readFileSync(setup.boardFile);

    await expect(
      consolidate(scenesDir, {
        space_id: "page:cons-preflight-main",
        proposal_id: badProposalId,
        actor: "operator",
        outcome: "accepted",
      }),
    ).rejects.toThrow(FathomIntegrityError);

    expect(readFileSync(setup.parentFile).equals(parentBefore)).toBe(true);
    expect(readFileSync(setup.childFile).equals(childBefore)).toBe(true);
    expect(readFileSync(setup.boardFile).equals(boardBefore)).toBe(true);
  });

  it("rejects a missing actor and an unknown proposal", async () => {
    const setup = await setupConsolidate("guards");
    await expect(
      consolidate(scenesDir, {
        space_id: "page:cons-guards-main",
        proposal_id: setup.proposalId,
        actor: "",
        outcome: "accepted",
      }),
    ).rejects.toThrow(FathomProposalError);
    await expect(
      consolidate(scenesDir, {
        space_id: "page:cons-guards-main",
        proposal_id: "prp:unknown",
        actor: "operator",
        outcome: "accepted",
      }),
    ).rejects.toThrow(FathomProposalError);
  });
});

describe("agent context (INV-08/INV-14: semantic only, no pixels, no secrets)", () => {
  function richScene(): Scene {
    let scene = makeScene("page:ctx");
    scene = addNode(scene, "A1", "Captura de contexto");
    scene = addNode(scene, "A2", "Analisis del agente");
    scene = addElement(scene, "documents", { semantic_type: "spec", title: "Especificacion", provenance: HUMAN, key: "D1" });
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    const d1 = scene.semantic_layer.documents[0].id;
    scene = addElement(scene, "edges", {
      semantic_type: "sequence",
      title: "A1 then A2",
      provenance: HUMAN,
      source: a1,
      target: a2,
    });
    scene = addElement(scene, "edges", {
      semantic_type: "references",
      title: "A1 references D1",
      provenance: HUMAN,
      source: a1,
      target: d1,
    });
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "note on A1",
      provenance: HUMAN,
      anchor: a1,
      body: "careful here",
    });
    scene = setVisual(scene, a1, { shape: "sticky", x: 11, y: 22, w: 33, h: 44, style: { fill: "#abc" }, z: 3 });
    return scene;
  }

  it("travels semantic identity, relations, references and anchored comments of the scope", () => {
    const scene = richScene();
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    const d1 = scene.semantic_layer.documents[0].id;
    const commentId = scene.semantic_layer.comments[0].id;
    const context = buildAgentContext(scene, { scope_keys: ["A1"] });
    expect(context.context_id).toMatch(/^ctx:/);
    expect(context.space_id).toBe("page:ctx");
    expect(context.scope_keys).toEqual(["A1"]);
    expect(context.included).toHaveLength(1);
    const entry = context.included[0];
    expect(entry.element_id).toBe(a1);
    expect(entry.key).toBe("A1");
    expect(entry.category).toBe("nodes");
    expect(entry.title).toBe("Captura de contexto");
    // relations: both edges touching A1
    const targets = (entry.relations ?? []).map((r) => r.target_element_id);
    expect(targets).toContain(a2);
    expect(targets).toContain(d1);
    // referenced Documents/Media
    expect((entry.references ?? []).map((r) => r.element_id)).toContain(d1);
    // anchored comments
    expect((entry.comments ?? []).map((c) => c.element_id)).toContain(commentId);
    // the unselected element does not travel as an entry
    expect(context.included.map((i) => i.element_id)).not.toContain(a2);
  });

  it("carries zero visual_layer data, no geometry/styles/pixels/viewport and no secrets", () => {
    const scene = richScene();
    const context = buildAgentContext(scene, { scope_keys: ["A1"] });
    // the excluded whitelist names what does not travel; the payload itself
    // must carry none of it (assert outside the excluded list)
    expect(context.excluded).toContain("visual_layer");
    expect(context.excluded).toContain("unselected_elements");
    expect(context.redaction_policy).toContain("no_secrets");
    const payload = JSON.stringify({ ...context, excluded: [] });
    expect(payload).not.toContain("visual_layer");
    expect(payload).not.toContain('"x"');
    expect(payload).not.toContain('"y"');
    expect(payload).not.toContain('"w"');
    expect(payload).not.toContain('"h"');
    expect(payload).not.toContain("style");
    expect(payload).not.toContain("viewport");
    expect(payload).not.toContain("#abc");
    expect(payload).not.toContain("sticky");
    // unselected element titles do not travel
    expect(payload).not.toContain("Analisis del agente");
    // no credential material anywhere
    expect(payload).not.toContain("credential");
  });

  it("includes parent lineage elements for an exploration space", () => {
    let parent = makeScene("page:ctx-parent");
    parent = addNode(parent, "P1", "parent element");
    let child = makeScene("xspace:ctx-child");
    child = addNode(child, "C1", "child element");
    const context = buildAgentContext(child, {
      scope_keys: ["C1"],
      derivation: {
        parent_space_id: "page:ctx-parent",
        parent_scene: parent,
        parent_element_keys: ["P1"],
      },
    });
    const ids = context.included.map((i) => i.element_id);
    expect(ids).toContain(child.semantic_layer.nodes[0].id);
    expect(ids).toContain(parent.semantic_layer.nodes[0].id);
    const parentEntry = context.included.find((i) => i.element_id === parent.semantic_layer.nodes[0].id);
    expect(parentEntry!.derivation_origin).toBe(true);
  });

  it("rejects unknown scope keys", () => {
    const scene = richScene();
    expect(() => buildAgentContext(scene, { scope_keys: ["Z9"] })).toThrow(FathomIntegrityError);
    expect(() => buildAgentContext(scene, { scope_keys: [] })).toThrow(FathomValidationError);
  });
});

describe("sessions (ADR 0011)", () => {
  const ADAPTER_INPUT = {
    adapter_id: "adp:reference",
    kind: "mcp" as const,
    endpoint: "http://127.0.0.1:8000/mcp",
    capabilities: ["propose", "decide"],
    owner: "operator",
    permissions: ["read:documents"],
    credential_ref: "env:FATHOM_TOKEN",
  };

  function sessionScene(): Scene {
    let scene = makeScene("page:sessions");
    scene = addNode(scene, "A1", "scope node");
    scene = setVisual(scene, scene.semantic_layer.nodes[0].id, { shape: "text", x: 1, y: 2, w: 3, h: 4 });
    return scene;
  }

  function boardWithAdapterAndSpace(): Board {
    let board = addAdapter(createBoard(), ADAPTER_INPUT);
    board.spaces.push({ space_id: "page:sessions", kind: "primary", title: "Main", status: "open" });
    return board;
  }

  it("addAdapter validates kind and rejects raw secret material in credential_ref", () => {
    const board = addAdapter(createBoard(), ADAPTER_INPUT);
    expect(board.harness_adapters).toHaveLength(1);
    expect(validateBoard(board).valid).toBe(true);
    expect(() => addAdapter(board, { ...ADAPTER_INPUT, adapter_id: "adp:other", kind: "carrier-pigeon" as never })).toThrow(
      FathomValidationError,
    );
    // credential_ref must be an indirect reference, never the secret (INV-08)
    expect(() =>
      addAdapter(board, { ...ADAPTER_INPUT, adapter_id: "adp:leaky", credential_ref: "sk-live-0123456789" }),
    ).toThrow(FathomValidationError);
    expect(() =>
      addAdapter(board, { ...ADAPTER_INPUT, adapter_id: "adp:leaky2", credential_ref: "Bearer abc.def.ghi" }),
    ).toThrow(FathomValidationError);
    // duplicate adapter id
    expect(() => addAdapter(board, ADAPTER_INPUT)).toThrow(FathomValidationError);
  });

  it("openSession snapshots the adapter, builds its context and starts requested", () => {
    const board = boardWithAdapterAndSpace();
    const scene = sessionScene();
    const { board: next, session } = openSession(board, {
      adapter_id: "adp:reference",
      originating_space_id: "page:sessions",
      scope_keys: ["a1"],
      goal: "develop the scope",
      scene,
    });
    expect(session.session_id).toMatch(/^ses:/);
    expect(session.state).toBe("requested");
    expect(session.scope_keys).toEqual(["A1"]);
    expect(session.adapter_snapshot).toEqual(board.harness_adapters[0]);
    expect(session.harness_adapter_id).toBe("adp:reference");
    expect(session.context_id).toMatch(/^ctx:/);
    expect(next.work_sessions).toHaveLength(1);
    expect(next.agent_contexts).toHaveLength(1);
    const context = next.agent_contexts[0];
    expect(context.scope_keys).toEqual(["A1"]);
    // the attached context carries no visual data (assert outside the excluded whitelist)
    expect(JSON.stringify({ ...context, excluded: [] })).not.toContain("visual_layer");
    expect(JSON.stringify({ ...context, excluded: [] })).not.toContain('"x"');
    // unknown adapter / space / empty scope rejected
    expect(() =>
      openSession(board, { adapter_id: "adp:missing", originating_space_id: "page:sessions", scope_keys: ["A1"], goal: "g" }),
    ).toThrow(FathomIntegrityError);
    expect(() =>
      openSession(board, { adapter_id: "adp:reference", originating_space_id: "page:missing", scope_keys: ["A1"], goal: "g" }),
    ).toThrow(FathomIntegrityError);
    expect(() =>
      openSession(board, { adapter_id: "adp:reference", originating_space_id: "page:sessions", scope_keys: [], goal: "g" }),
    ).toThrow(FathomValidationError);
    // the input board is untouched
    expect(board.work_sessions).toHaveLength(0);
  });

  it("transitionSession enforces requested -> running -> completed|failed|cancelled", () => {
    const board = boardWithAdapterAndSpace();
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:reference",
      originating_space_id: "page:sessions",
      scope_keys: ["A1"],
      goal: "g",
    });
    const running = transitionSession(opened, session.session_id, "running");
    expect(running.work_sessions[0].state).toBe("running");
    const completed = transitionSession(running, session.session_id, "completed");
    expect(completed.work_sessions[0].state).toBe("completed");
    // invalid transitions
    expect(() => transitionSession(opened, session.session_id, "completed")).toThrow(FathomProposalError);
    expect(() => transitionSession(completed, session.session_id, "running")).toThrow(FathomProposalError);
    expect(() => transitionSession(opened, "ses:missing", "running")).toThrow(FathomIntegrityError);
  });

  it("removeAdapter keeps past sessions resolvable via their snapshot", () => {
    const board = boardWithAdapterAndSpace();
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:reference",
      originating_space_id: "page:sessions",
      scope_keys: ["A1"],
      goal: "g",
    });
    const removed = removeAdapter(opened, "adp:reference");
    expect(removed.harness_adapters).toHaveLength(0);
    expect(removed.work_sessions).toHaveLength(1);
    expect(removed.work_sessions[0].adapter_snapshot).toEqual(board.harness_adapters[0]);
    expect(validateBoard(removed).valid).toBe(true);
    expect(() => removeAdapter(removed, "adp:reference")).toThrow(FathomIntegrityError);
  });

  it("recordResult returns state 'returned' and never mutates the design", async () => {
    const board = boardWithAdapterAndSpace();
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:reference",
      originating_space_id: "page:sessions",
      scope_keys: ["A1"],
      goal: "g",
    });
    // pin a scene file to prove the design stays untouched
    saveScene(scenesDir, sessionScene());
    const file = sceneFilePath(scenesDir, "page:sessions");
    const before = readFileSync(file);

    // v0.3 advisory: recordResult only accepts running/completed sessions
    const running = transitionSession(opened, session.session_id, "running");
    const withResult = recordResult(running, {
      session_id: session.session_id,
      kind: "code",
      summary: "implementation draft",
      artifact_refs: ["artifacts/impl-01.diff"],
    });
    expect(withResult.results).toHaveLength(1);
    const result = withResult.results[0];
    expect(result.result_id).toMatch(/^res:/);
    expect(result.state).toBe("returned");
    expect(result.kind).toBe("code");
    expect(result.session_id).toBe(session.session_id);
    expect(readFileSync(file).equals(before)).toBe(true);
    // unknown session rejected
    expect(() =>
      recordResult(withResult, { session_id: "ses:missing", kind: "report", summary: "x" }),
    ).toThrow(FathomIntegrityError);
  });

  it("decideResult is a human decision and integration stays a proposal", () => {
    const board = boardWithAdapterAndSpace();
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:reference",
      originating_space_id: "page:sessions",
      scope_keys: ["A1"],
      goal: "g",
    });
    const running = transitionSession(opened, session.session_id, "running");
    const withResult = recordResult(running, { session_id: session.session_id, kind: "report", summary: "findings" });
    const resultId = withResult.results[0].result_id;
    const accepted = decideResult(withResult, { result_id: resultId, outcome: "accepted", actor: "operator", rationale: "ship it" });
    expect(accepted.results[0].state).toBe("accepted");
    expect(accepted.results[0].decision).toMatchObject({ actor: "operator", rationale: "ship it" });
    // one-shot: terminal results cannot be re-decided
    expect(() =>
      decideResult(accepted, { result_id: resultId, outcome: "discarded", actor: "operator" }),
    ).toThrow(FathomProposalError);
    // actor required
    const withResult2 = recordResult(accepted, { session_id: session.session_id, kind: "report", summary: "again" });
    expect(() =>
      decideResult(withResult2, { result_id: withResult2.results[1].result_id, outcome: "accepted", actor: "" }),
    ).toThrow(FathomProposalError);
  });
});

describe("proposals v0.2 change kinds", () => {
  function sceneWithNode(): Scene {
    let scene = makeScene("page:v02-kinds");
    return addNode(scene, "A1", "node");
  }

  it("accepts derive_space and discard_branch payloads at propose time and stays pending", () => {
    const scene = sceneWithNode();
    const before = structuredClone(scene.semantic_layer.nodes);
    const proposed = proposeAction(scene, {
      change_kind: "derive_space",
      target: "xspace:derived",
      preview: "Derive an exploration space from A1",
      origin: "agent:architect",
      payload: {
        from_space_id: "page:v02-kinds",
        space_id: "xspace:derived",
        title: "Derived",
        element_keys: ["A1"],
        label: "develop A1",
      },
    });
    expect(proposed.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(proposed.semantic_layer.nodes).toEqual(before);
    expect(() =>
      proposeAction(scene, {
        change_kind: "derive_space",
        target: "x",
        preview: "p",
        origin: "a",
        payload: { from_space_id: "page:v02-kinds", space_id: "xspace:d", title: "T", element_keys: [], label: "L" },
      }),
    ).toThrow(FathomProposalError);
    expect(() =>
      proposeAction(scene, {
        change_kind: "discard_branch",
        target: "brn:x",
        preview: "p",
        origin: "a",
        payload: {},
      }),
    ).toThrow(FathomProposalError);
  });

  it("routes board-level kinds to their board-level appliers on accepted/modified", () => {
    const scene = sceneWithNode();
    const integrate = proposeAction(scene, {
      change_kind: "integrate",
      target: "C1",
      preview: "Integrate C1",
      origin: "agent:flow",
      payload: { source_space_id: "xspace:child", element_keys: ["C1"] },
    });
    const integrateId = integrate.semantic_layer.agent_actions[0].proposal_id;
    let thrown: unknown;
    try {
      decideProposal(integrate, { proposal_id: integrateId, outcome: "accepted", actor: "operator" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomProposalError);
    expect((thrown as FathomProposalError).code).toBe("board_level_apply_required");
    // rejected still records the decision without applying anything
    const rejected = decideProposal(integrate, {
      proposal_id: integrateId,
      outcome: "rejected",
      actor: "operator",
    });
    expect(rejected.semantic_layer.agent_actions[0].state).toBe("rejected");
    expect(rejected.semantic_layer.agent_actions[0].decision!.outcome).toBe("rejected");
    expect(rejected.semantic_layer.nodes).toHaveLength(1);
  });

  it("split/merge stay record-only (v0.1 behavior preserved)", () => {
    const scene = sceneWithNode();
    const split = proposeAction(scene, {
      change_kind: "split",
      target: "A1",
      preview: "Split A1",
      origin: "agent:flow",
      payload: { element_id: scene.semantic_layer.nodes[0].id },
    });
    let thrown: unknown;
    try {
      decideProposal(split, { proposal_id: split.semantic_layer.agent_actions[0].proposal_id, outcome: "accepted", actor: "op" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomProposalError);
    expect((thrown as FathomProposalError).code).toBe("unsupported_change_kind");
  });
});

// ---------------------------------------------------------------------------
// v0.3.0 additions (odd/tasks/fathom-core-v0.3.md, T1 — ADR 0013/0014 + advisories)
// ---------------------------------------------------------------------------

describe("contract v0.3.0: version lift and store", () => {
  it("upgradeScene lifts a stored 0.2.0 scene to 0.7.0 without losing anything", () => {
    let scene = makeScene("page:lift-020");
    scene = addNode(scene, "A1", "kept through upgrade");
    const as020 = { ...structuredClone(scene), schema_version: "0.2.0" } as unknown as LegacyScene020;
    const upgraded = upgradeScene(as020);
    expect(upgraded.schema_version).toBe("0.7.0");
    expect(upgraded.space_id).toBe("page:lift-020");
    expect(upgraded.semantic_layer.nodes).toEqual(scene.semantic_layer.nodes);
    expect(upgraded.semantic_layer.keys).toEqual(scene.semantic_layer.keys);
    expect(upgraded.visual_layer).toEqual(scene.visual_layer);
    expect(validateScene(upgraded).valid).toBe(true);
    expect(as020.schema_version).toBe("0.2.0"); // input not mutated
  });

  it("saveScene writes 0.7.0 even when handed a stored 0.2.0 scene", () => {
    const scene = addNode(makeScene("page:write-020"), "A1", "kept");
    const as020 = { ...scene, schema_version: "0.2.0" } as unknown as LegacyScene020;
    saveScene(scenesDir, as020);
    const raw = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:write-020"), "utf8"));
    expect(raw.schema_version).toBe("0.7.0");
    expect(raw.semantic_layer.nodes[0].title).toBe("kept");
  });

  it("getScene upgrades a stored 0.2.0 scene on read", () => {
    let scene = makeScene("page:stored-020");
    scene = addNode(scene, "A1", "kept on read");
    const as020 = { ...structuredClone(scene), schema_version: "0.2.0" };
    writeFileSync(sceneFilePath(scenesDir, "page:stored-020"), JSON.stringify(as020, null, 2), "utf8");
    const got = getScene(scenesDir, "page:stored-020");
    expect(got.schema_version).toBe("0.7.0");
    expect(got.semantic_layer.nodes[0].title).toBe("kept on read");
  });
});

describe("batches (ADR 0013)", () => {
  function batchScene(): Scene {
    let scene = makeScene("page:batches");
    return addNode(scene, "A1", "node");
  }

  it("proposeAction records batch_id and pending never mutates content", () => {
    const scene = batchScene();
    const before = structuredClone(scene);
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "rename",
      origin: "agent:flow",
      batch_id: "btc:refactor-01",
      payload: { element_id: nodeId, patch: { title: "renamed" } },
    });
    expect(proposed.semantic_layer.agent_actions[0].batch_id).toBe("btc:refactor-01");
    expect(proposed.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(proposed.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(scene).toEqual(before);
    expect(validateScene(proposed).valid).toBe(true);
  });

  it("rejects batch ids outside the frozen grammar", () => {
    const scene = batchScene();
    const nodeId = scene.semantic_layer.nodes[0].id;
    const base = {
      change_kind: "modify" as const,
      target: "A1",
      preview: "rename",
      origin: "agent:flow",
      payload: { element_id: nodeId, patch: { title: "x" } },
    };
    for (const bad of ["btc:", "btc:-lead", "btc:UPPER", "btcx:one", `btc:${"a".repeat(65)}`]) {
      let thrown: unknown;
      try {
        proposeAction(scene, { ...base, batch_id: bad });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(FathomProposalError);
      expect((thrown as FathomProposalError).code).toBe("invalid_batch_id");
    }
    // the grammar accepts the maximum length
    const maxed = proposeAction(scene, { ...base, batch_id: `btc:${"a".repeat(64)}` });
    expect(validateScene(maxed).valid).toBe(true);
  });

  it("listBatch returns the actions of one batch, across states", () => {
    let scene = batchScene();
    const nodeId = scene.semantic_layer.nodes[0].id;
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p-one",
      origin: "agent:flow",
      batch_id: "btc:one",
      payload: { element_id: nodeId, patch: { title: "one" } },
    });
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p-two",
      origin: "agent:flow",
      batch_id: "btc:two",
      payload: { element_id: nodeId, patch: { title: "two" } },
    });
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p-unbatched",
      origin: "agent:flow",
      payload: { element_id: nodeId, patch: { title: "unbatched" } },
    });
    expect(listBatch(scene, "btc:one")).toHaveLength(1);
    expect(listBatch(scene, "btc:one")[0].preview).toBe("p-one");
    expect(listBatch(scene, "btc:two")).toHaveLength(1);
    expect(listBatch(scene, "btc:empty")).toEqual([]);
    // decided actions stay listed
    const decided = decideProposal(scene, {
      proposal_id: listBatch(scene, "btc:one")[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    const listed = listBatch(decided, "btc:one");
    expect(listed).toHaveLength(1);
    expect(listed[0].state).toBe("accepted");
    expect(() => listBatch(scene, "btc:BAD")).toThrow(FathomValidationError);
    expect(() => listBatch(scene, "")).toThrow(FathomValidationError);
  });

  it("recordBatchVersion appends a version anchored to the batch", () => {
    let board = createBoard();
    board.spaces.push({ space_id: "page:bv", kind: "primary", title: "Main", status: "open" });
    board = addBranch(board, { space_id: "page:bv", label: "main line" });
    const next = recordBatchVersion(board, { space_id: "page:bv", batch_id: "btc:refactor-01", actor: "operator" });
    expect(next.versions).toHaveLength(1);
    const version = next.versions[0];
    expect(version.version_id).toMatch(/^ver:/);
    expect(version.batch_id).toBe("btc:refactor-01");
    expect(version.author).toBe("operator");
    expect(version.space_id).toBe("page:bv");
    expect(version.branch_id).toBe(board.branches[0].branch_id);
    expect(validateBoard(next).valid).toBe(true);
    saveBoard(scenesDir, next);
    expect(getBoard(scenesDir).versions).toHaveLength(1);
    // pure: the input board is untouched
    expect(board.versions).toHaveLength(0);
  });

  it("recordBatchVersion validates space, batch grammar, actor and branch references", () => {
    let board = createBoard();
    board.spaces.push({ space_id: "page:bv", kind: "primary", title: "Main", status: "open" });
    board.spaces.push({ space_id: "page:other", kind: "primary", title: "Other", status: "open" });
    board = addBranch(board, { space_id: "page:bv", label: "main line" });
    const withTwo = addBranch(board, { space_id: "page:other", label: "other line" });
    // invalid batch grammar
    expect(() =>
      recordBatchVersion(withTwo, { space_id: "page:bv", batch_id: "btc:BAD", actor: "op" }),
    ).toThrow(FathomValidationError);
    // unknown space
    expect(() =>
      recordBatchVersion(withTwo, { space_id: "page:missing", batch_id: "btc:one", actor: "op" }),
    ).toThrow(FathomIntegrityError);
    // empty actor
    expect(() =>
      recordBatchVersion(withTwo, { space_id: "page:bv", batch_id: "btc:one", actor: "" }),
    ).toThrow(FathomValidationError);
    // explicit branch of the same space
    const withBranch = recordBatchVersion(withTwo, {
      space_id: "page:other",
      batch_id: "btc:one",
      actor: "op",
      branch_id: withTwo.branches[1].branch_id,
    });
    expect(withBranch.versions[0].branch_id).toBe(withTwo.branches[1].branch_id);
    // branch of another space
    expect(() =>
      recordBatchVersion(withTwo, {
        space_id: "page:bv",
        batch_id: "btc:one",
        actor: "op",
        branch_id: withTwo.branches[1].branch_id,
      }),
    ).toThrow(FathomIntegrityError);
    // a space without any branch needs an explicit branch_id
    const noBranch = createBoard();
    noBranch.spaces.push({ space_id: "page:nb", kind: "primary", title: "Main", status: "open" });
    expect(() =>
      recordBatchVersion(noBranch, { space_id: "page:nb", batch_id: "btc:one", actor: "op" }),
    ).toThrow(FathomIntegrityError);
    // duplicate version id
    const first = recordBatchVersion(withTwo, { space_id: "page:bv", batch_id: "btc:one", actor: "op" });
    expect(() =>
      recordBatchVersion(first, {
        space_id: "page:bv",
        batch_id: "btc:two",
        actor: "op",
        version_id: first.versions[0].version_id,
      }),
    ).toThrow(FathomValidationError);
  });
});

describe("candidate-set variants (ADR 0014)", () => {
  function variantScene(): { scene: Scene; nodeId: string } {
    let scene = makeScene("page:variants");
    scene = addNode(scene, "A1", "node");
    return { scene, nodeId: scene.semantic_layer.nodes[0].id };
  }

  function twoVariants(nodeId: string): AgentActionVariant[] {
    return [
      { variant_id: "v-min", label: "Minimal", payload: { element_id: nodeId, patch: { title: "minimal" } } },
      {
        variant_id: "v-full",
        label: "Full",
        payload: { element_id: nodeId, patch: { title: "full", semantic_type: "task" } },
      },
    ];
  }

  it("proposeAction validates variants and pending never mutates content", () => {
    const { scene, nodeId } = variantScene();
    const before = structuredClone(scene);
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "two candidates",
      origin: "agent:flow",
      batch_id: "btc:candidates",
      variants: twoVariants(nodeId),
    });
    const action = proposed.semantic_layer.agent_actions[0];
    expect(action.variants).toHaveLength(2);
    expect(action.state).toBe("pending");
    expect(proposed.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(validateScene(proposed).valid).toBe(true);
  });

  it("rejects malformed variant sets", () => {
    const { scene, nodeId } = variantScene();
    const base = { change_kind: "modify" as const, target: "A1", preview: "p", origin: "agent:flow" };
    // fewer than 2 entries
    expect(() =>
      proposeAction(scene, { ...base, variants: twoVariants(nodeId).slice(0, 1) }),
    ).toThrow(FathomProposalError);
    // more than 5 entries
    expect(() =>
      proposeAction(scene, {
        ...base,
        variants: Array.from({ length: 6 }, (_, i) => ({
          variant_id: `v${i}`,
          label: "l",
          payload: { element_id: nodeId, patch: { title: "x" } },
        })),
      }),
    ).toThrow(FathomProposalError);
    // duplicate variant_id
    expect(() =>
      proposeAction(scene, { ...base, variants: [twoVariants(nodeId)[0], twoVariants(nodeId)[0]] }),
    ).toThrow(FathomProposalError);
    // entry without payload
    expect(() =>
      proposeAction(scene, {
        ...base,
        variants: [{ variant_id: "v1", label: "l" }, twoVariants(nodeId)[1]] as never,
      }),
    ).toThrow(FathomProposalError);
    // non-array
    expect(() => proposeAction(scene, { ...base, variants: "nope" as never })).toThrow(FathomProposalError);
  });

  it("accepted/modified with variants require selected_variant", () => {
    const { scene, nodeId } = variantScene();
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p",
      origin: "agent:flow",
      variants: twoVariants(nodeId),
    });
    const proposalId = proposed.semantic_layer.agent_actions[0].proposal_id;
    let thrown: unknown;
    try {
      decideProposal(proposed, { proposal_id: proposalId, outcome: "accepted", actor: "operator" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomProposalError);
    expect((thrown as FathomProposalError).code).toBe("invalid_input");
    let thrown2: unknown;
    try {
      decideProposal(proposed, {
        proposal_id: proposalId,
        outcome: "accepted",
        actor: "operator",
        selected_variant: "v-nope",
      });
    } catch (error) {
      thrown2 = error;
    }
    expect(thrown2).toBeInstanceOf(FathomProposalError);
    expect((thrown2 as FathomProposalError).code).toBe("invalid_variant");
  });

  it("applies the selected variant payload, discards the rest and records the choice", () => {
    const { scene, nodeId } = variantScene();
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p",
      origin: "agent:flow",
      variants: twoVariants(nodeId),
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v-full",
    });
    const node = decided.semantic_layer.nodes.find((n) => n.id === nodeId)!;
    expect(node.title).toBe("full");
    expect(node.semantic_type).toBe("task");
    const action = decided.semantic_layer.agent_actions[0];
    expect(action.state).toBe("accepted");
    expect(action.variants).toBeUndefined(); // the other variants are discarded
    expect(action.payload).toEqual({ element_id: nodeId, patch: { title: "full", semantic_type: "task" } });
    expect(action.decision!.selected_variant).toBe("v-full");
    expect(validateScene(decided).valid).toBe(true);
  });

  it("modified outcome merges the decision patch over the selected variant payload", () => {
    const { scene, nodeId } = variantScene();
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p",
      origin: "agent:flow",
      variants: twoVariants(nodeId),
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "modified",
      actor: "operator",
      selected_variant: "v-min",
      patch: { title: "human edited" },
    });
    expect(decided.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("human edited");
    expect(decided.semantic_layer.agent_actions[0].decision!.selected_variant).toBe("v-min");
  });

  it("rejected with variants records only the decision; content stays untouched", () => {
    const { scene, nodeId } = variantScene();
    const before = structuredClone(scene.semantic_layer.nodes);
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p",
      origin: "agent:flow",
      variants: twoVariants(nodeId),
    });
    const rejected = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "rejected",
      actor: "operator",
    });
    expect(rejected.semantic_layer.nodes).toEqual(before);
    expect(rejected.semantic_layer.agent_actions[0].state).toBe("rejected");
    expect(rejected.semantic_layer.agent_actions[0].decision!.outcome).toBe("rejected");
  });

  it("without variants the behavior is unchanged: selected_variant is ignored", () => {
    const { scene, nodeId } = variantScene();
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "p",
      origin: "agent:flow",
      payload: { element_id: nodeId, patch: { title: "plain" } },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
      selected_variant: "v-ghost",
    });
    expect(decided.semantic_layer.nodes.find((n) => n.id === nodeId)!.title).toBe("plain");
    expect(decided.semantic_layer.agent_actions[0].decision!.selected_variant).toBeUndefined();
  });
});

describe("proposalFromComment (ADR 0014)", () => {
  function commentedScene(): { scene: Scene; commentId: string; anchorId: string } {
    let scene = makeScene("page:from-comment");
    scene = addNode(scene, "A1", "node");
    const anchorId = scene.semantic_layer.nodes[0].id;
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "refactor request",
      provenance: HUMAN,
      anchor: anchorId,
      body: "please refactor",
    });
    return { scene, commentId: scene.semantic_layer.comments[0].id, anchorId };
  }

  it("appends a pending proposal carrying source_comment_id and the anchor-derived target", () => {
    const { scene, commentId, anchorId } = commentedScene();
    const before = structuredClone(scene);
    const next = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "modify",
      payload: { element_id: anchorId, patch: { title: "refactored" } },
      batch_id: "btc:comments-01",
    });
    const action = next.semantic_layer.agent_actions[0];
    expect(action.state).toBe("pending");
    expect(action.source_comment_id).toBe(commentId);
    expect(action.target).toBe("A1"); // the anchored element is keyed: its key is the target
    expect(action.batch_id).toBe("btc:comments-01");
    expect(next.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(next.semantic_layer.comments).toEqual(before.semantic_layer.comments);
    expect(next.visual_layer).toEqual(before.visual_layer);
    expect(validateScene(next).valid).toBe(true);
  });

  it("derives the target from the anchor id when the anchored element has no key", () => {
    let scene = makeScene("page:from-comment-keyless");
    scene = addElement(scene, "documents", { semantic_type: "spec", title: "doc", provenance: HUMAN });
    const docId = scene.semantic_layer.documents[0].id;
    scene = addElement(scene, "comments", { semantic_type: "note", title: "n", provenance: HUMAN, anchor: docId });
    const commentId = scene.semantic_layer.comments[0].id;
    const next = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "modify",
      payload: { element_id: docId, patch: { title: "doc v2" } },
    });
    expect(next.semantic_layer.agent_actions[0].target).toBe(docId);
    expect(next.semantic_layer.agent_actions[0].origin).toBe(`comment:${commentId}`);
  });

  it("rejects an unknown comment with a typed error", () => {
    const { scene } = commentedScene();
    let thrown: unknown;
    try {
      proposalFromComment(scene, { comment_id: "el:nope", change_kind: "modify", payload: {} });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomProposalError);
    expect((thrown as FathomProposalError).code).toBe("unknown_comment");
  });
});

describe("question/answer channel (ADR 0014)", () => {
  const ADAPTER_QA = {
    adapter_id: "adp:qa",
    kind: "mcp" as const,
    endpoint: "http://127.0.0.1:8000/mcp",
    capabilities: [],
    owner: "operator",
    permissions: [],
  };

  function runningBoard(): { board: Board; sessionId: string } {
    let board = addAdapter(createBoard(), ADAPTER_QA);
    board.spaces.push({ space_id: "page:qa", kind: "primary", title: "Main", status: "open" });
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:qa",
      originating_space_id: "page:qa",
      scope_keys: ["A1"],
      goal: "g",
    });
    const running = transitionSession(opened, session.session_id, "running");
    return { board: running, sessionId: session.session_id };
  }

  it("questionSession opens awaiting_input with the question attached", () => {
    const { board, sessionId } = runningBoard();
    const asked = questionSession(board, { session_id: sessionId, prompt: "Which variant?", options: ["a", "b"] });
    const session = asked.work_sessions[0];
    expect(session.state).toBe("awaiting_input");
    expect(session.question).toMatchObject({ prompt: "Which variant?", options: ["a", "b"] });
    expect(typeof session.question!.asked_at).toBe("string");
    expect(validateBoard(asked).valid).toBe(true);
    // pure: the input board is untouched
    expect(board.work_sessions[0].state).toBe("running");
    expect(board.work_sessions[0].question).toBeUndefined();
  });

  it("questionSession is only allowed from running", () => {
    let board = addAdapter(createBoard(), ADAPTER_QA);
    board.spaces.push({ space_id: "page:qa2", kind: "primary", title: "Main", status: "open" });
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:qa",
      originating_space_id: "page:qa2",
      scope_keys: ["A1"],
      goal: "g",
    });
    let thrown: unknown;
    try {
      questionSession(opened, { session_id: session.session_id, prompt: "p" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_session_state");
    expect(() => questionSession(opened, { session_id: "ses:missing", prompt: "p" })).toThrow(FathomIntegrityError);
  });

  it("answerSessionQuestion returns to running, records the answer and clears the question", () => {
    const { board, sessionId } = runningBoard();
    const asked = questionSession(board, { session_id: sessionId, prompt: "Which variant?", options: ["a", "b"] });
    const answered = answerSessionQuestion(asked, { session_id: sessionId, answer: "b" });
    const session = answered.work_sessions[0];
    expect(session.state).toBe("running");
    expect(session.question).toBeUndefined();
    expect(session.answers).toHaveLength(1);
    expect(session.answers![0]).toMatchObject({ prompt: "Which variant?", answer: "b" });
    expect(typeof session.answers![0].answered_at).toBe("string");
    expect(validateBoard(answered).valid).toBe(true);
    // pure
    expect(asked.work_sessions[0].state).toBe("awaiting_input");
  });

  it("answerSessionQuestion requires awaiting_input with a question", () => {
    const { board, sessionId } = runningBoard();
    let thrown: unknown;
    try {
      answerSessionQuestion(board, { session_id: sessionId, answer: "x" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_session_state");
    const asked = questionSession(board, { session_id: sessionId, prompt: "p" });
    expect(() => answerSessionQuestion(asked, { session_id: sessionId, answer: "" })).toThrow(FathomValidationError);
    expect(() => answerSessionQuestion(asked, { session_id: "ses:missing", answer: "x" })).toThrow(FathomIntegrityError);
  });

  it("the transition machine covers awaiting_input", () => {
    const { board, sessionId } = runningBoard();
    const awaiting = transitionSession(board, sessionId, "awaiting_input");
    expect(awaiting.work_sessions[0].state).toBe("awaiting_input");
    const back = transitionSession(awaiting, sessionId, "running");
    expect(back.work_sessions[0].state).toBe("running");
  });
});

describe("advisory fixes (reviews of c2bb118 and 6d148d2)", () => {
  const ADAPTER_ADV = {
    adapter_id: "adp:adv",
    kind: "mcp" as const,
    endpoint: "http://127.0.0.1:8000/mcp",
    capabilities: [],
    owner: "operator",
    permissions: [],
  };

  function advBoard(): { board: Board; sessionId: string } {
    let board = addAdapter(createBoard(), ADAPTER_ADV);
    board.spaces.push({ space_id: "page:adv", kind: "primary", title: "Main", status: "open" });
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:adv",
      originating_space_id: "page:adv",
      scope_keys: ["A1"],
      goal: "g",
    });
    return { board: opened, sessionId: session.session_id };
  }

  it("normalizeScopeKeys trims, uppercases and dedupes; bad input is typed", () => {
    expect(normalizeScopeKeys([" a1 ", "A1", "b2"])).toEqual(["A1", "B2"]);
    expect(() => normalizeScopeKeys([])).toThrow(FathomValidationError);
    expect(() => normalizeScopeKeys("A1" as unknown as string[])).toThrow(FathomValidationError);
    expect(() => normalizeScopeKeys([""])).toThrow(FathomValidationError);
    expect(() => normalizeScopeKeys([42] as unknown as string[])).toThrow(FathomValidationError);
  });

  it("openSession and buildAgentContext share the scope-key normalization", () => {
    let board = addAdapter(createBoard(), ADAPTER_ADV);
    board.spaces.push({ space_id: "page:adv", kind: "primary", title: "Main", status: "open" });
    const { board: next, session } = openSession(board, {
      adapter_id: "adp:adv",
      originating_space_id: "page:adv",
      scope_keys: ["a1", "A1", " a1 "],
      goal: "g",
    });
    expect(session.scope_keys).toEqual(["A1"]);
    expect(next.agent_contexts[0].scope_keys).toEqual(["A1"]);
    let scene = makeScene("page:norm-scope");
    scene = addNode(scene, "A1");
    const context = buildAgentContext(scene, { scope_keys: ["a1", "A1"] });
    expect(context.scope_keys).toEqual(["A1"]);
    expect(context.included).toHaveLength(1);
  });

  it("openSession returns a session independent of the board copy (no aliasing)", () => {
    const { board } = advBoard();
    const { board: next, session } = openSession(board, {
      adapter_id: "adp:adv",
      originating_space_id: "page:adv",
      scope_keys: ["A1"],
      goal: "develop the scope",
    });
    // advBoard() already opened one session; the fresh one is the last entry
    const boardCopy = next.work_sessions[next.work_sessions.length - 1];
    expect(boardCopy).not.toBe(session);
    expect(session).toEqual(boardCopy);
    session.goal = "mutated";
    session.state = "completed";
    expect(boardCopy.goal).toBe("develop the scope");
    expect(boardCopy.state).toBe("requested");
  });

  it("recordResult requires a running or completed session", () => {
    const { board: opened, sessionId } = advBoard();
    let thrown: unknown;
    try {
      recordResult(opened, { session_id: sessionId, kind: "report", summary: "s" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_session_state");
    const running = transitionSession(opened, sessionId, "running");
    const withRunning = recordResult(running, { session_id: sessionId, kind: "report", summary: "s" });
    expect(withRunning.results).toHaveLength(1);
    const completed = transitionSession(running, sessionId, "completed");
    const withCompleted = recordResult(completed, { session_id: sessionId, kind: "report", summary: "s2" });
    expect(withCompleted.results).toHaveLength(1);
    const failed = transitionSession(transitionSession(opened, sessionId, "running"), sessionId, "failed");
    expect(() => recordResult(failed, { session_id: sessionId, kind: "report", summary: "s" })).toThrow(
      FathomValidationError,
    );
  });

  it("decideResult validates outcome and actor before the state check", () => {
    const { board: opened, sessionId } = advBoard();
    const running = transitionSession(opened, sessionId, "running");
    const withResult = recordResult(running, { session_id: sessionId, kind: "report", summary: "s" });
    const resultId = withResult.results[0].result_id;
    const accepted = decideResult(withResult, { result_id: resultId, outcome: "accepted", actor: "operator" });
    // already decided, but the invalid input is still reported as such
    let thrown: unknown;
    try {
      decideResult(accepted, { result_id: resultId, outcome: "nonsense", actor: "operator" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomProposalError);
    expect((thrown as FathomProposalError).code).toBe("invalid_outcome");
    let thrown2: unknown;
    try {
      decideResult(accepted, { result_id: resultId, outcome: "accepted", actor: "" });
    } catch (error) {
      thrown2 = error;
    }
    expect(thrown2).toBeInstanceOf(FathomProposalError);
    expect((thrown2 as FathomProposalError).code).toBe("invalid_actor");
    // an unknown result is still reported as such with valid input
    expect(() =>
      decideResult(accepted, { result_id: "res:nope", outcome: "accepted", actor: "op" }),
    ).toThrow(FathomProposalError);
  });

  it("buildAgentContext guards a non-object derivation with a typed error", () => {
    let scene = makeScene("page:deriv-guard");
    scene = addNode(scene, "A1");
    let thrown: unknown;
    try {
      buildAgentContext(scene, { scope_keys: ["A1"], derivation: null as never });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_derivation");
    expect(() =>
      buildAgentContext(scene, {
        scope_keys: ["A1"],
        derivation: { parent_space_id: "page:x", parent_scene: null, parent_element_keys: ["P1"] } as never,
      }),
    ).toThrow(FathomValidationError);
  });

  it("scrubs secret-shaped material from titles, comment bodies and provenance origin", () => {
    let scene = makeScene("page:redact");
    scene = addNode(scene, "A1", "deploy task");
    const a1 = scene.semantic_layer.nodes[0].id;
    const pem = "-----BEGIN PRIVATE KEY-----\nMIIEvq\n-----END PRIVATE KEY-----";
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "secret note",
      provenance: HUMAN,
      anchor: a1,
      body: `use sk-proj-ABCdef123456789 and ghp_${"a".repeat(36)} and AKIAIOSFODNN7EXAMPLE in CI\n${pem}`,
    });
    const context = buildAgentContext(scene, { scope_keys: ["A1"], origin: "agent:sk-live-zz9yy8xx77ww66" });
    const payload = JSON.stringify(context);
    expect(payload).not.toContain("sk-proj-ABCdef123456789");
    expect(payload).not.toContain("ghp_");
    expect(payload).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(payload).not.toContain("-----BEGIN");
    expect(payload).not.toContain("sk-live-zz9yy8xx77ww66");
    expect(payload).toContain("[redacted]");
    const body = context.included[0].comments![0].body!;
    expect(body).toContain("[redacted]");
    expect(context.provenance.origin).toBe("agent:[redacted]");
  });

  it("does not redact ordinary words that merely contain a pattern fragment", () => {
    let scene = makeScene("page:redact2");
    scene = addNode(scene, "A1", "task-management notes");
    const context = buildAgentContext(scene, { scope_keys: ["A1"] });
    expect(context.included[0].title).toBe("task-management notes");
  });

  it("addAdapter stores the normalized validated credential_ref", () => {
    const board = addAdapter(createBoard(), {
      ...ADAPTER_ADV,
      adapter_id: "adp:trim",
      credential_ref: "  env:FATHOM_TOKEN  ",
    });
    expect(board.harness_adapters[0].credential_ref).toBe("env:FATHOM_TOKEN");
    expect(validateBoard(board).valid).toBe(true);
  });
});

describe("contract v0.3.0: board read backward-compatibility (0.2.0 -> 0.3.0)", () => {
  // Native review of commit 70c0091 (findings R3-board-020-rejection and
  // R2-BOARD-NO-MIGRATION): stored v0.2 boards must stay readable, exactly
  // like stored 0.1.0/0.2.0 scenes.
  function legacy020Board(spaceId: string): Board {
    const board = createBoard();
    board.spaces.push({ space_id: spaceId, kind: "primary", title: "Legacy main", status: "open" });
    return { ...board, schema_version: "0.2.0" } as unknown as Board;
  }

  it("upgradeBoard lifts a 0.2.0 board to 0.3.0 without losing anything", () => {
    const legacy = legacy020Board("page:lift-020-board");
    const upgraded = upgradeBoard(legacy);
    expect(upgraded.schema_version).toBe("0.3.0");
    expect(upgraded.board_id).toBe(legacy.board_id);
    expect(upgraded.spaces).toEqual(legacy.spaces);
    expect(validateBoard(upgraded).valid).toBe(true);
    expect(legacy.schema_version).toBe("0.2.0"); // input not mutated
  });

  it("getBoard lifts a stored 0.2.0 board on read without rewriting the file", () => {
    const legacy = legacy020Board("page:stored-020-board-smoke");
    const file = join(scenesDir, BOARD_FILE);
    writeFileSync(file, JSON.stringify(legacy, null, 2), "utf8");
    const before = readFileSync(file);
    const got = getBoard(scenesDir);
    expect(got.schema_version).toBe("0.3.0");
    expect(got.spaces).toEqual(legacy.spaces);
    expect(readFileSync(file).equals(before)).toBe(true); // not rewritten on read
  });

  it("updateBoard on a stored 0.2.0 board writes 0.3.0 with the mutation", async () => {
    const legacy = legacy020Board("page:legacy-update-smoke");
    const file = join(scenesDir, BOARD_FILE);
    writeFileSync(file, JSON.stringify(legacy, null, 2), "utf8");
    const updated = await updateBoard(scenesDir, (board) => {
      const cloned = structuredClone(board);
      cloned.spaces.push({ space_id: "page:added-smoke", kind: "primary", title: "Added", status: "open" });
      return cloned;
    });
    expect(updated.schema_version).toBe("0.3.0");
    expect(updated.spaces).toHaveLength(2);
    const raw = JSON.parse(readFileSync(file, "utf8")) as { schema_version: string };
    expect(raw.schema_version).toBe("0.3.0");
  });

  it("upgradeBoard rejects other versions with a typed error", () => {
    for (const bad of ["0.1.0", "0.4.0", "1.0.0", "nonsense"]) {
      const bogus = { ...createBoard(), schema_version: bad } as unknown as Board;
      let thrown: unknown;
      try {
        upgradeBoard(bogus);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code).toBe("unsupported_schema_version");
    }
    expect(() => upgradeBoard(null as unknown as Board)).toThrow(FathomValidationError);
  });
});

describe("createPrimarySpace (v0.4: page:<slug> primary spaces)", () => {
  it("adds a primary space entry to a free page:<slug> and validates the board", () => {
    const board = createBoard();
    const frozen = structuredClone(board);
    const next = createPrimarySpace(board, { space_id: "page:demo", title: "Demo canvas" });
    expect(next.spaces).toEqual([{ space_id: "page:demo", kind: "primary", title: "Demo canvas", status: "open" }]);
    expect(next.spaces[0]).not.toHaveProperty("parent_space_id");
    expect(validateBoard(next).valid).toBe(true);
    expect(next).not.toBe(board);
    expect(board).toEqual(frozen); // pure: the input board is untouched
    // several primaries coexist
    const two = createPrimarySpace(next, { space_id: "page:other", title: "Other" });
    expect(two.spaces).toHaveLength(2);
    expect(validateBoard(two).valid).toBe(true);
  });

  it("rejects an xspace: id with a typed error pointing at deriveSpace", () => {
    let thrown: unknown;
    try {
      createPrimarySpace(createBoard(), { space_id: "xspace:dev", title: "Dev" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_space_id");
    expect((thrown as FathomValidationError).message).toContain("deriveSpace");
  });

  it("rejects a duplicate space id with duplicate_space", () => {
    const board = createBoard();
    board.spaces.push({ space_id: "page:demo", kind: "primary", title: "Demo", status: "open" });
    let thrown: unknown;
    try {
      createPrimarySpace(board, { space_id: "page:demo", title: "Again" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expect((thrown as FathomIntegrityError).code).toBe("duplicate_space");
  });

  it("rejects space ids outside the page:<slug> grammar", () => {
    for (const bad of ["nope", "Page:Upper", "page:", "page:-lead", "page:UPPER", "page:spa ce", ""]) {
      let thrown: unknown;
      try {
        createPrimarySpace(createBoard(), { space_id: bad, title: "T" });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, bad).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code, bad).toBe("invalid_space_id");
    }
  });

  it("rejects an empty or missing title", () => {
    for (const title of ["", "   ", undefined]) {
      let thrown: unknown;
      try {
        createPrimarySpace(createBoard(), { space_id: "page:t", title: title as string });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, String(title)).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code).toBe("invalid_input");
    }
  });
});

describe("proposalFromComment v0.4 hardening (grammar passthrough + target_mismatch)", () => {
  function anchoredScene(): { scene: Scene; commentId: string; anchorId: string; otherId: string; thirdId: string } {
    let scene = makeScene("page:anchor-hard");
    scene = addNode(scene, "A1", "anchored");
    scene = addNode(scene, "A2", "other");
    scene = addNode(scene, "A3", "third");
    const anchorId = scene.semantic_layer.nodes[0].id;
    const otherId = scene.semantic_layer.nodes[1].id;
    const thirdId = scene.semantic_layer.nodes[2].id;
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "note",
      provenance: HUMAN,
      anchor: anchorId,
    });
    return { scene, commentId: scene.semantic_layer.comments[0].id, anchorId, otherId, thirdId };
  }

  it("passes source_comment_id through proposeAction input: an invalid grammar is rejected as invalid_input", () => {
    const { scene, anchorId } = anchoredScene();
    // hand-built comment whose id violates the element-id grammar (el:<slug>)
    const broken = structuredClone(scene);
    broken.semantic_layer.comments[0].id = "bad-comment-id";
    let thrown: unknown;
    try {
      proposalFromComment(broken, {
        comment_id: "bad-comment-id",
        change_kind: "modify",
        payload: { element_id: anchorId, patch: { title: "x" } },
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomProposalError);
    expect((thrown as FathomProposalError).code).toBe("invalid_input");
  });

  it("rejects a modify/discard payload targeting an element other than the anchor", () => {
    const { scene, commentId, otherId } = anchoredScene();
    for (const change_kind of ["modify", "discard"] as const) {
      const payload =
        change_kind === "modify" ? { element_id: otherId, patch: { title: "x" } } : { element_id: otherId };
      let thrown: unknown;
      try {
        proposalFromComment(scene, { comment_id: commentId, change_kind, payload });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, change_kind).toBeInstanceOf(FathomProposalError);
      expect((thrown as FathomProposalError).code, change_kind).toBe("target_mismatch");
    }
  });

  it("rejects a connect payload that touches neither endpoint of the anchor", () => {
    const { scene, commentId, otherId, thirdId } = anchoredScene();
    let thrown: unknown;
    try {
      proposalFromComment(scene, {
        comment_id: commentId,
        change_kind: "connect",
        payload: { source: otherId, target: thirdId },
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomProposalError);
    expect((thrown as FathomProposalError).code).toBe("target_mismatch");
  });

  it("accepts a connect payload whose source is the anchor (the other endpoint is free)", () => {
    const { scene, commentId, anchorId, otherId } = anchoredScene();
    const next = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "connect",
      payload: { source: anchorId, target: otherId },
    });
    const action = next.semantic_layer.agent_actions[0];
    expect(action.state).toBe("pending");
    expect(action.target).toBe("A1");
    expect(action.source_comment_id).toBe(commentId);
    expect(validateScene(next).valid).toBe(true);
  });

  it("accepts payloads without a concrete element reference of this scene (create)", () => {
    const { scene, commentId } = anchoredScene();
    const next = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "create",
      payload: {
        category: "documents",
        input: { semantic_type: "spec", title: "doc", provenance: HUMAN },
      },
    });
    expect(next.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(next.semantic_layer.agent_actions[0].source_comment_id).toBe(commentId);
  });
});

describe("question/answer channel bounds (v0.4 advisory of 9f38201)", () => {
  const ADAPTER_BOUNDS = {
    adapter_id: "adp:bounds",
    kind: "mcp" as const,
    endpoint: "http://127.0.0.1:8000/mcp",
    capabilities: [],
    owner: "operator",
    permissions: [],
  };

  function runningBoard(): { board: Board; sessionId: string } {
    let board = addAdapter(createBoard(), ADAPTER_BOUNDS);
    board.spaces.push({ space_id: "page:bounds", kind: "primary", title: "Main", status: "open" });
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:bounds",
      originating_space_id: "page:bounds",
      scope_keys: ["A1"],
      goal: "g",
    });
    const running = transitionSession(opened, session.session_id, "running");
    return { board: running, sessionId: session.session_id };
  }

  it("questionSession enforces prompt <= 2000 and options <= 20 entries of <= 200 chars", () => {
    const { board, sessionId } = runningBoard();
    // prompt over the bound
    let thrown: unknown;
    try {
      questionSession(board, { session_id: sessionId, prompt: "p".repeat(2001) });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_input");
    // prompt at the bound is fine
    const okPrompt = questionSession(board, { session_id: sessionId, prompt: "p".repeat(2000) });
    expect(okPrompt.work_sessions[0].question?.prompt).toHaveLength(2000);
    // too many options
    expect(() =>
      questionSession(board, { session_id: sessionId, prompt: "p", options: Array.from({ length: 21 }, (_, i) => `o${i}`) }),
    ).toThrow(FathomValidationError);
    // an option over 200 chars
    expect(() =>
      questionSession(board, { session_id: sessionId, prompt: "p", options: ["o".repeat(201)] }),
    ).toThrow(FathomValidationError);
    // an empty option entry (previous behavior preserved)
    expect(() =>
      questionSession(board, { session_id: sessionId, prompt: "p", options: [""] }),
    ).toThrow(FathomValidationError);
    // 20 options of exactly 200 chars are fine
    const okOptions = questionSession(board, {
      session_id: sessionId,
      prompt: "p",
      options: Array.from({ length: 20 }, () => "x".repeat(200)),
    });
    expect(okOptions.work_sessions[0].question?.options).toHaveLength(20);
    // every violation left the input board untouched: still running, no question
    expect(board.work_sessions[0].state).toBe("running");
    expect(board.work_sessions[0].question).toBeUndefined();
  });

  it("answerSessionQuestion enforces answer <= 4000 chars", () => {
    const { board, sessionId } = runningBoard();
    const asked = questionSession(board, { session_id: sessionId, prompt: "q" });
    let thrown: unknown;
    try {
      answerSessionQuestion(asked, { session_id: sessionId, answer: "a".repeat(4001) });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_input");
    // the rejected answer leaves the open question in place
    expect(asked.work_sessions[0].state).toBe("awaiting_input");
    expect(asked.work_sessions[0].question).toBeDefined();
    expect(asked.work_sessions[0].answers).toBeUndefined();
    // an answer at the bound is accepted
    const answered = answerSessionQuestion(asked, { session_id: sessionId, answer: "a".repeat(4000) });
    expect(answered.work_sessions[0].state).toBe("running");
    expect(answered.work_sessions[0].answers).toHaveLength(1);
    expect(answered.work_sessions[0].answers![0].answer).toHaveLength(4000);
  });
});

describe("recordContext (v0.4: validated context append)", () => {
  function contextBoard(): { board: Board; context: AgentContext } {
    const scene = addNode(makeScene("page:ctx"), "A1");
    const board = createBoard();
    board.spaces.push({ space_id: "page:ctx", kind: "primary", title: "Ctx", status: "open" });
    const context = buildAgentContext(scene, { scope_keys: ["A1"] });
    return { board, context };
  }

  it("appends a built context to its board, pure, cloned and validated", () => {
    const { board, context } = contextBoard();
    const frozen = structuredClone(board);
    const next = recordContext(board, context);
    expect(next.agent_contexts).toHaveLength(1);
    expect(next.agent_contexts[0].context_id).toBe(context.context_id);
    expect(validateBoard(next).valid).toBe(true);
    expect(board).toEqual(frozen); // pure: the input board is untouched
    // the recorded context is a copy: mutating it never touches the input
    next.agent_contexts[0].scope_keys.push("A9");
    expect(context.scope_keys).toEqual(["A1"]);
  });

  it("rejects a context whose space is not on the board", () => {
    const { context } = contextBoard();
    let thrown: unknown;
    try {
      recordContext(createBoard(), context);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expect((thrown as FathomIntegrityError).code).toBe("dangling_reference");
  });

  it("rejects a duplicate context_id", () => {
    const { board, context } = contextBoard();
    const once = recordContext(board, context);
    let thrown: unknown;
    try {
      recordContext(once, context);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expect((thrown as FathomIntegrityError).code).toBe("duplicate_id");
  });

  it("rejects a malformed context with invalid_input", () => {
    const { board, context } = contextBoard();
    const bad: unknown[] = [
      null,
      undefined,
      "ctx",
      {},
      { ...context, context_id: "" },
      { ...context, space_id: "" },
      { ...context, scope_keys: [] },
      { ...context, included: undefined },
      { ...context, redaction_policy: "" },
      { ...context, provenance: null },
    ];
    for (const value of bad) {
      let thrown: unknown;
      try {
        recordContext(board, value as AgentContext);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, JSON.stringify(value)).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code).toBe("invalid_input");
    }
  });
});

describe("recordBatchVersion board validation (v0.4 advisory)", () => {
  it("validates the resulting board: a pre-existing integrity violation surfaces", () => {
    let board = createBoard();
    board.spaces.push({ space_id: "page:brv", kind: "primary", title: "Main", status: "open" });
    board = addBranch(board, { space_id: "page:brv", label: "main line" });
    // pre-existing dangling reference: a result whose session does not exist
    board.results.push({
      result_id: "res:ghost",
      session_id: "ses:ghost",
      kind: "report",
      summary: "ghost",
      artifact_refs: [],
      state: "returned",
    });
    let thrown: unknown;
    try {
      recordBatchVersion(board, { space_id: "page:brv", batch_id: "btc:check", actor: "op" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expect((thrown as FathomIntegrityError).code).toBe("dangling_reference");
  });
});

describe("v0.5 hardening (odd/tasks/fathom-core-v0.5.md, T1)", () => {
  const ADAPTER_V05 = {
    adapter_id: "adp:v05",
    kind: "mcp" as const,
    endpoint: "http://127.0.0.1:8000/mcp",
    capabilities: [],
    owner: "operator",
    permissions: [],
  };

  function runningBoardV05(): { board: Board; sessionId: string } {
    let board = addAdapter(createBoard(), ADAPTER_V05);
    board.spaces.push({ space_id: "page:v05", kind: "primary", title: "Main", status: "open" });
    const { board: opened, session } = openSession(board, {
      adapter_id: "adp:v05",
      originating_space_id: "page:v05",
      scope_keys: ["A1"],
      goal: "g",
    });
    const running = transitionSession(opened, session.session_id, "running");
    return { board: running, sessionId: session.session_id };
  }

  function ctxBoardV05(): { board: Board; context: AgentContext } {
    const scene = addNode(makeScene("page:v05ctx"), "A1");
    const board = createBoard();
    board.spaces.push({ space_id: "page:v05ctx", kind: "primary", title: "Ctx", status: "open" });
    const context = buildAgentContext(scene, { scope_keys: ["A1"] });
    return { board, context };
  }

  it("code-point bounds: a 2000-emoji prompt is accepted, a 2001-emoji prompt rejected", () => {
    const { board, sessionId } = runningBoardV05();
    // 2000 emoji = 4000 UTF-16 units but 2000 code points: accepted
    const ok = questionSession(board, { session_id: sessionId, prompt: "\u{1F9E0}".repeat(2000) });
    const question = ok.work_sessions[0].question;
    expect(question).toBeDefined();
    expect(Array.from(question!.prompt)).toHaveLength(2000);
    // 2001 code points: rejected
    let thrown: unknown;
    try {
      questionSession(board, { session_id: sessionId, prompt: "\u{1F9E0}".repeat(2001) });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_input");
    // the rejected prompt left the board untouched
    expect(board.work_sessions[0].state).toBe("running");
    expect(board.work_sessions[0].question).toBeUndefined();
  });

  it("code-point bounds: a 200-emoji option is accepted, a 201-emoji option rejected", () => {
    const { board, sessionId } = runningBoardV05();
    const ok = questionSession(board, { session_id: sessionId, prompt: "p", options: ["\u{1F9E0}".repeat(200)] });
    expect(Array.from(ok.work_sessions[0].question!.options![0])).toHaveLength(200);
    expect(() =>
      questionSession(board, { session_id: sessionId, prompt: "p", options: ["\u{1F9E0}".repeat(201)] }),
    ).toThrow(FathomValidationError);
  });

  it("code-point bounds: a 4000-emoji answer is accepted, a 4001-emoji answer rejected", () => {
    const { board, sessionId } = runningBoardV05();
    const asked = questionSession(board, { session_id: sessionId, prompt: "q" });
    const answered = answerSessionQuestion(asked, { session_id: sessionId, answer: "\u{1F9E0}".repeat(4000) });
    expect(Array.from(answered.work_sessions[0].answers![0].answer)).toHaveLength(4000);
    // 4001 code points: rejected, open question stays in place
    const asked2 = questionSession(board, { session_id: sessionId, prompt: "q2" });
    let thrown: unknown;
    try {
      answerSessionQuestion(asked2, { session_id: sessionId, answer: "\u{1F9E0}".repeat(4001) });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_input");
    expect(asked2.work_sessions[0].question).toBeDefined();
    expect(asked2.work_sessions[0].answers).toBeUndefined();
  });

  it("recordContext rejects malformed scope_keys/included/excluded members with invalid_input", () => {
    const { board, context } = ctxBoardV05();
    const bad: unknown[] = [
      { ...context, included: [1] },
      { ...context, included: ["el:x"] },
      { ...context, included: [{ ...context.included[0], title: "" }] },
      { ...context, included: [{ ...context.included[0], element_id: undefined }] },
      { ...context, excluded: [1] },
      { ...context, scope_keys: [1] },
    ];
    for (const value of bad) {
      let thrown: unknown;
      try {
        recordContext(board, value as AgentContext);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, JSON.stringify(value)).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code).toBe("invalid_input");
    }
    // every rejection left the board without appended contexts
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("recordContext validates provenance kind/origin as non-empty strings", () => {
    const { board, context } = ctxBoardV05();
    const bad: unknown[] = [
      { ...context, provenance: {} },
      { ...context, provenance: { kind: "agent" } },
      { ...context, provenance: { kind: "", origin: "op" } },
      { ...context, provenance: { kind: "agent", origin: "" } },
      { ...context, provenance: [] },
    ];
    for (const value of bad) {
      let thrown: unknown;
      try {
        recordContext(board, value as AgentContext);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, JSON.stringify(value)).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code).toBe("invalid_input");
    }
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("recordContext never leaks a raw DataCloneError for non-cloneable members", () => {
    const { board, context } = ctxBoardV05();
    const bad: unknown[] = [
      { ...context, hook: () => "no" },
      { ...context, included: [{ ...context.included[0], extra: function () {} }] },
    ];
    for (const value of bad) {
      let thrown: unknown;
      try {
        recordContext(board, value as AgentContext);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, JSON.stringify(Object.keys(value as object))).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code).toBe("invalid_input");
      expect(thrown).not.toBeInstanceOf(DOMException);
    }
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("PRESERVE: the page/xspace grammar still accepts and rejects the same ids", () => {
    expect(SPACE_ID_PATTERN.test("page:my-canvas")).toBe(true);
    expect(SPACE_ID_PATTERN.test("xspace:dev-a1-a2")).toBe(true);
    expect(SPACE_ID_PATTERN.test("page:Bad")).toBe(false);
    expect(SPACE_ID_PATTERN.test("page:a b")).toBe(false);
    expect(SPACE_ID_PATTERN.test("xspace:")).toBe(false);
    // createPrimarySpace / deriveSpace keep the same accept/reject behaviour
    let board = createPrimarySpace(createBoard(), { space_id: "page:kept", title: "T" });
    expect(board.spaces[0].space_id).toBe("page:kept");
    expect(() => createPrimarySpace(board, { space_id: "xspace:kept", title: "T" })).toThrow(FathomValidationError);
    expect(() => createPrimarySpace(board, { space_id: "page:bad id!", title: "T" })).toThrow(FathomValidationError);
    board = deriveSpace(board, {
      from_space_id: "page:kept",
      space_id: "xspace:kept",
      title: "T",
      element_keys: ["A1"],
      label: "l",
    });
    expect(board.spaces[1].space_id).toBe("xspace:kept");
    expect(() =>
      deriveSpace(board, {
        from_space_id: "page:kept",
        space_id: "page:other",
        title: "T",
        element_keys: ["A1"],
        label: "l",
      }),
    ).toThrow(FathomValidationError);
  });
});

