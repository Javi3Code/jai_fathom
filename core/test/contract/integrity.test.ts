/**
 * T2 contract: referential integrity, cycles, no-cascade removal, patch
 * refusals and builder purity (INV-10, INV-11, frozen integrity rules in
 * odd/tasks/fathom-core-oneshot.md «Integridad»; T1 interpretations L4).
 *
 * Every rejection is pinned through the public interface, and a rejected
 * operation leaves the input scene deep-equal to its pre-call snapshot.
 */
import { describe, expect, it } from "vitest";

import {
  FathomIntegrityError,
  FathomKeyError,
  FathomValidationError,
  addElement,
  decideProposal,
  proposeAction,
  removeElement,
  setVisual,
  updateElement,
  validateScene,
} from "../../src/index.js";
import type { Scene } from "../../src/index.js";
import { HUMAN, addNode, deepFreeze, makeScene, nodeIdByKey } from "./helpers.js";

describe("integrity: dangling references throw (FathomIntegrityError)", () => {
  it("edge source/target must exist", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    const before = structuredClone(scene);
    expect(() =>
      addElement(scene, "edges", {
        semantic_type: "dependency",
        title: "bad source",
        provenance: HUMAN,
        source: "el:missing",
        target: a1,
      }),
    ).toThrow(FathomIntegrityError);
    expect(() =>
      addElement(scene, "edges", {
        semantic_type: "dependency",
        title: "bad target",
        provenance: HUMAN,
        source: a1,
        target: "el:missing",
      }),
    ).toThrow(FathomIntegrityError);
    expect(scene).toEqual(before); // rejected input leaves stored data unchanged
    expect(scene.semantic_layer.edges).toEqual([]);
  });

  it("comment anchor must exist", () => {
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

  it("container contains must point at existing elements", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    expect(() =>
      addElement(scene, "containers", {
        semantic_type: "group",
        title: "c",
        provenance: HUMAN,
        contains: ["el:missing"],
      }),
    ).toThrow(FathomIntegrityError);
    // Patching contains onto a living container with a dangling id also throws.
    const c = addElement(scene, "containers", {
      semantic_type: "group",
      title: "c",
      provenance: HUMAN,
    });
    const cId = c.semantic_layer.containers[0].id;
    expect(() => updateElement(c, cId, { contains: ["el:missing"] })).toThrow(FathomIntegrityError);
  });

  it("derives_from must point at a living element (or a retired one, see below)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "parent");
    const before = structuredClone(scene);
    expect(() =>
      addElement(scene, "nodes", {
        semantic_type: "concept",
        title: "child",
        provenance: HUMAN,
        key: "A2",
        derives_from: ["el:missing"],
      }),
    ).toThrow(FathomIntegrityError);
    expect(scene).toEqual(before);
  });

  it("setVisual refuses an unknown element", () => {
    const scene = makeScene();
    expect(() =>
      setVisual(scene, "el:missing", { shape: "text", x: 0, y: 0, w: 1, h: 1 }),
    ).toThrow(FathomIntegrityError);
  });
});

describe("integrity: cycles throw (INV-10 derives_from, INV-11 contains)", () => {
  it("cyclic contains throws contains_cycle", () => {
    let scene = makeScene();
    scene = addElement(scene, "containers", { semantic_type: "group", title: "c1", provenance: HUMAN });
    scene = addElement(scene, "containers", { semantic_type: "group", title: "c2", provenance: HUMAN });
    const c1 = scene.semantic_layer.containers[0].id;
    const c2 = scene.semantic_layer.containers[1].id;
    scene = updateElement(scene, c1, { contains: [c2] });
    expect(() => updateElement(scene, c2, { contains: [c1] })).toThrow(FathomIntegrityError);
    try {
      updateElement(scene, c2, { contains: [c1] });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FathomIntegrityError);
      expect((error as FathomIntegrityError).code).toBe("contains_cycle");
    }
    // The scene is unchanged by the rejected patch.
    expect(scene.semantic_layer.containers.find((c) => c.id === c2)!.contains).toEqual([]);
  });

  it("self-containing a container throws contains_cycle", () => {
    let scene = makeScene();
    scene = addElement(scene, "containers", { semantic_type: "group", title: "c1", provenance: HUMAN });
    const c1 = scene.semantic_layer.containers[0].id;
    expect(() => updateElement(scene, c1, { contains: [c1] })).toThrow(FathomIntegrityError);
  });

  it("cyclic derives_from throws derives_from_cycle", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "d1");
    scene = addNode(scene, "A2", "d2");
    const d1 = nodeIdByKey(scene, "A1");
    const d2 = nodeIdByKey(scene, "A2");
    scene = updateElement(scene, d2, { derives_from: [d1] });
    expect(() => updateElement(scene, d1, { derives_from: [d2] })).toThrow(FathomIntegrityError);
    try {
      updateElement(scene, d1, { derives_from: [d2] });
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("derives_from_cycle");
    }
  });

  it("self-deriving throws derives_from_cycle", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    expect(() => updateElement(scene, a1, { derives_from: [a1] })).toThrow(FathomIntegrityError);
  });

  it("edge cycles are allowed (feedback loops, ontology §4)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    scene = addNode(scene, "A2");
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    scene = addElement(scene, "edges", {
      semantic_type: "dependency",
      title: "a1 -> a2",
      provenance: HUMAN,
      source: a1,
      target: a2,
    });
    scene = addElement(scene, "edges", {
      semantic_type: "feedback",
      title: "a2 -> a1",
      provenance: HUMAN,
      source: a2,
      target: a1,
    });
    expect(validateScene(scene).valid).toBe(true);
    expect(scene.semantic_layer.edges).toHaveLength(2);
  });
});

describe("integrity: removeElement never cascades (T1 interpretation L4)", () => {
  it("removing an element referenced by an edge throws and removes nothing", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    scene = addNode(scene, "A2");
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    scene = addElement(scene, "edges", {
      semantic_type: "dependency",
      title: "edge",
      provenance: HUMAN,
      source: a1,
      target: a2,
    });
    const before = structuredClone(scene);
    expect(() => removeElement(scene, a2)).toThrow(FathomIntegrityError);
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.nodes).toHaveLength(2);
    expect(scene.semantic_layer.edges).toHaveLength(1);
  });

  it("removing an element referenced by a comment anchor throws", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "note",
      provenance: HUMAN,
      anchor: a1,
    });
    expect(() => removeElement(scene, a1)).toThrow(FathomIntegrityError);
  });

  it("removing an element contained by a container throws", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    scene = addElement(scene, "containers", {
      semantic_type: "group",
      title: "c",
      provenance: HUMAN,
      contains: [a1],
    });
    expect(() => removeElement(scene, a1)).toThrow(FathomIntegrityError);
  });

  it("removing an element another element derives_from throws", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "parent");
    scene = addNode(scene, "A2", "child");
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    scene = updateElement(scene, a2, { derives_from: [a1] });
    expect(() => removeElement(scene, a1)).toThrow(FathomIntegrityError);
    expect(scene.semantic_layer.nodes).toHaveLength(2);
  });

  it("removing an unreferenced element succeeds: tombstone + visual retired", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    scene = setVisual(scene, a1, { shape: "rectangle", x: 0, y: 0, w: 10, h: 10 });
    const removed = removeElement(scene, a1);
    expect(removed.semantic_layer.nodes).toHaveLength(0);
    expect(removed.visual_layer.elements[a1]).toBeUndefined();
    expect(removed.semantic_layer.keys.tombstones.A1).toBe(a1);
    expect(() => removeElement(removed, a1)).toThrow(FathomIntegrityError); // unknown element
  });
});

describe("integrity: lineage may point at a tombstoned element (T1 interpretation L4)", () => {
  it("derives_from at a deleted element is allowed", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "parent");
    const a1 = nodeIdByKey(scene, "A1");
    scene = removeElement(scene, a1); // no references yet, so removal succeeds
    // A new element may record lineage to the retired one (alias history keeps
    // retired elements resolvable, INV-03).
    const child = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "child of retired A1",
      provenance: HUMAN,
      key: "A2",
      derives_from: [a1],
    });
    expect(child.semantic_layer.nodes[0].derives_from).toEqual([a1]);
    expect(validateScene(child).valid).toBe(true);
    // But a truly unknown id (living or retired) still throws.
    expect(() =>
      addElement(child, "nodes", {
        semantic_type: "concept",
        title: "child of nothing",
        provenance: HUMAN,
        key: "A3",
        derives_from: ["el:never-existed"],
      }),
    ).toThrow(FathomIntegrityError);
  });
});

describe("integrity: updateElement patch refusals", () => {
  it("refuses key patches (FathomKeyError, immutable while alive)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    expect(() => updateElement(scene, a1, { key: "A9" } as never)).toThrow(FathomKeyError);
    try {
      updateElement(scene, a1, { key: "A9" } as never);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomKeyError).code).toBe("key_immutable");
    }
  });

  it("refuses id and category patches (invalid_patch)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    for (const patch of [{ id: "el:hacked" }, { category: "documents" }] as never[]) {
      expect(() => updateElement(scene, a1, patch)).toThrow(FathomIntegrityError);
      try {
        updateElement(scene, a1, patch);
        expect.unreachable();
      } catch (error) {
        expect((error as FathomIntegrityError).code).toBe("invalid_patch");
      }
    }
    expect(scene.semantic_layer.nodes[0].id).toBe(a1);
    expect(scene.semantic_layer.nodes[0].category).toBe("nodes");
  });

  it("refuses category-specific fields on the wrong category", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    // "source" is an edge field; nodes do not have it.
    expect(() => updateElement(scene, a1, { source: "el:x" } as never)).toThrow(FathomIntegrityError);
  });

  it("refuses patches on agent_actions (proposals resolve only through decideProposal)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "rename",
      origin: "agent:x",
      payload: { element_id: nodeIdByKey(scene, "A1"), patch: { title: "y" } },
    });
    const actionId = scene.semantic_layer.agent_actions[0].id;
    expect(() => updateElement(scene, actionId, { title: "hacked" })).toThrow(FathomIntegrityError);
    try {
      updateElement(scene, actionId, { title: "hacked" });
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("immutable_record");
    }
    // Even after the proposal is decided, the record stays immutable.
    const decided = decideProposal(scene, {
      proposal_id: scene.semantic_layer.agent_actions[0].proposal_id,
      outcome: "rejected",
      actor: "operator",
    });
    expect(() => updateElement(decided, actionId, { title: "hacked" })).toThrow(FathomIntegrityError);
  });

  it("refuses unknown elements and non-object patches", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const a1 = nodeIdByKey(scene, "A1");
    expect(() => updateElement(scene, "el:missing", { title: "x" })).toThrow(FathomIntegrityError);
    expect(() => updateElement(scene, a1, null as never)).toThrow(FathomIntegrityError);
    expect(() => updateElement(scene, a1, [] as never)).toThrow(FathomIntegrityError);
  });

  it("addElement refuses unknown categories and agent_actions", () => {
    const scene = makeScene();
    expect(() =>
      addElement(scene, "widgets" as never, { semantic_type: "x", title: "x", provenance: HUMAN }),
    ).toThrow(FathomValidationError);
    expect(() =>
      addElement(scene, "agent_actions", { semantic_type: "proposal", title: "x", provenance: HUMAN }),
    ).toThrow(FathomValidationError);
  });
});

describe("integrity: builders never mutate their input (purity)", () => {
  it("deep-frozen inputs pass through every builder untouched", () => {
    let scene = makeScene("page:purity");
    scene = addNode(scene, "A1", "Captura de contexto");
    scene = addNode(scene, "A2", "Analisis del agente");
    const a1 = nodeIdByKey(scene, "A1");
    scene = setVisual(scene, a1, { shape: "sticky", x: 0, y: 0, w: 10, h: 10 });
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "rename",
      origin: "agent:x",
      payload: { element_id: a1, patch: { title: "proposed" } },
    });
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;
    const snapshot = structuredClone(scene);

    // Freeze every object in the input scene. Any mutation of the input by a
    // builder would throw here (strict mode) instead of silently corrupting.
    const frozen = deepFreeze(structuredClone(scene));
    expect(Object.isFrozen(frozen)).toBe(true);

    const withNode = addElement(frozen, "nodes", {
      semantic_type: "concept",
      title: "A3",
      provenance: HUMAN,
      key: "A3",
    });
    expect(withNode.semantic_layer.nodes).toHaveLength(3);

    // A frozen input that actually contains A3, for the visual/removal checks.
    const sceneWithA3 = addNode(snapshot, "A3", "A3");
    const frozenWithA3 = deepFreeze(structuredClone(sceneWithA3));
    const a3 = nodeIdByKey(sceneWithA3, "A3");

    const withVisual = setVisual(frozenWithA3, a3, {
      shape: "text",
      x: 1,
      y: 2,
      w: 3,
      h: 4,
    });
    expect(withVisual.visual_layer.elements[a3]).toMatchObject({ x: 1 });

    const retitled = updateElement(frozen, a1, { title: "renamed" });
    expect(retitled.semantic_layer.nodes.find((n) => n.id === a1)!.title).toBe("renamed");

    const decided = decideProposal(frozen, {
      proposal_id: proposalId,
      outcome: "rejected",
      actor: "operator",
    });
    expect(decided.semantic_layer.agent_actions[0].state).toBe("rejected");

    // removeElement over a frozen input that actually contains the target.
    const removed = removeElement(frozenWithA3, a3);
    expect(removed.semantic_layer.nodes).toHaveLength(2);

    // The frozen inputs are still deep-equal to the snapshots they were made from.
    expect(frozen).toEqual(snapshot);
    expect(frozenWithA3).toEqual(sceneWithA3);
    // And every derived scene is still valid.
    for (const derived of [withNode, withVisual, retitled, decided, removed]) {
      expect(validateScene(derived).valid).toBe(true);
    }
  });

  it("rejected operations leave the input scene deep-equal (clone comparison)", () => {
    let scene = makeScene("page:purity-reject");
    scene = addNode(scene, "A1");
    const snapshot = structuredClone(scene);
    expect(() => addElement(scene, "nodes", { semantic_type: "concept", title: "no key", provenance: HUMAN })).toThrow();
    expect(() => addElement(scene, "edges", { semantic_type: "x", title: "x", provenance: HUMAN, source: "el:a", target: "el:b" })).toThrow();
    expect(() => removeElement(scene, "el:missing")).toThrow();
    expect(() => setVisual(scene, "el:missing", { shape: "text", x: 0, y: 0, w: 1, h: 1 })).toThrow();
    expect(scene).toEqual(snapshot);
  });
});