/**
 * T2 contract: stable element keys (ADR 0010, docs/ai/adr/0010-stable-element-keys.md;
 * ontology §3 grammar/stability/alias history; frozen key rules in
 * odd/tasks/fathom-core-oneshot.md «Claves v0.1»).
 *
 * Pinned: deterministic allocation, stability on retitle/reorganize, tombstones
 * and never-reuse (INV-03), monotonic per-prefix counters, duplicate -> new key
 * with derives_from, case-insensitive deterministic resolution, uniqueness
 * within the scene (INV-02, scope v0.1).
 */
import { describe, expect, it } from "vitest";

import {
  FathomKeyError,
  KEY_PATTERN,
  SEED_PREFIXES,
  addElement,
  aliasesFor,
  normalizeKey,
  removeElement,
  resolveKey,
  setVisual,
  updateElement,
} from "../../src/index.js";
import type { Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

describe("keys: grammar and public constants", () => {
  it("exposes the frozen grammar and seed prefixes", () => {
    expect(KEY_PATTERN.source).toBe("^[A-Z]{1,2}[0-9]{1,4}$");
    expect(SEED_PREFIXES).toEqual(["A", "H", "P"]);
    expect(normalizeKey("  a1 ")).toBe("A1");
    for (const good of ["A1", "H12", "P9999", "AB12"]) {
      expect(KEY_PATTERN.test(good), `${good} must match`).toBe(true);
    }
    for (const bad of ["a1", "A12345", "1A", "A", "A1_2", "", "ABC1"]) {
      expect(KEY_PATTERN.test(bad), `${bad} must not match`).toBe(false);
    }
  });

  it("resolveKey rejects malformed keys with FathomKeyError", () => {
    const scene = makeScene();
    for (const bad of ["a12345", "1A", "A", "", "A1_2"]) {
      expect(() => resolveKey(scene, bad)).toThrow(FathomKeyError);
    }
  });
});

describe("keys: deterministic allocation (A1 -> A2 -> H1)", () => {
  it("allocates A1, A2, H1 deterministically with per-prefix counters", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "Captura de contexto");
    scene = addNode(scene, "A2", "Analisis del agente");
    scene = addNode(scene, "H1", "Validacion humana");
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    const h1 = nodeIdByKey(scene, "H1");

    expect(scene.semantic_layer.keys.counters).toEqual({ A: 2, H: 1 });
    expect(scene.semantic_layer.keys.tombstones).toEqual({});
    expect(scene.semantic_layer.keys.aliases).toEqual([]);

    for (const [key, id] of [["A1", a1], ["A2", a2], ["H1", h1]] as const) {
      const resolution = resolveKey(scene, key);
      expect(resolution.found).toBe(true);
      expect(resolution.retired).toBe(false);
      expect(resolution.element_id).toBe(id);
      expect(resolution.key).toBe(key);
    }

    // The same creation sequence in a fresh scene yields the same keys.
    let again = makeScene();
    again = addNode(again, "A1", "Captura de contexto");
    again = addNode(again, "A2", "Analisis del agente");
    again = addNode(again, "H1", "Validacion humana");
    expect(again.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2", "H1"]);
    expect(again.semantic_layer.keys.counters).toEqual({ A: 2, H: 1 });
  });

  it("nodes require a key; other categories allocate only on request", () => {
    const scene = makeScene();
    expect(() =>
      addElement(scene, "nodes", { semantic_type: "concept", title: "no key", provenance: HUMAN }),
    ).toThrow(FathomKeyError);
    const doc = addElement(scene, "documents", {
      semantic_type: "spec",
      title: "spec",
      provenance: HUMAN,
    });
    expect((doc.semantic_layer.documents[0] as { key?: string }).key).toBeUndefined();
    expect(doc.semantic_layer.keys.counters).toEqual({});

    const keyedDoc = addElement(doc, "documents", {
      semantic_type: "spec",
      title: "keyed spec",
      provenance: HUMAN,
      key: "P1",
    });
    expect(keyedDoc.semantic_layer.documents[1].key).toBe("P1");
    expect(keyedDoc.semantic_layer.keys.counters).toEqual({ P: 1 });
  });

  it("a requested key above the counter is accepted and advances the counter", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    scene = addNode(scene, "P7", "process phase 7");
    expect(scene.semantic_layer.keys.counters).toEqual({ A: 1, P: 7 });
    expect(resolveKey(scene, "P7").found).toBe(true);
  });

  it("a requested key never allocated is accepted even below the counter (pinned observation)", () => {
    // Pinned behavior of allocateKey: the counter tracks the last allocated
    // number; a key that was never allocated is free even if below it. Only
    // collisions (living / tombstone / alias) advance via nextFreeKey.
    let scene = makeScene();
    scene = addNode(scene, "P7");
    scene = addNode(scene, "P3", "lower number, never allocated");
    expect(scene.semantic_layer.nodes[1].key).toBe("P3");
    expect(scene.semantic_layer.keys.counters.P).toBe(7);
    // Re-requesting the living P7 collides -> next free is one past the max.
    const again = addNode(scene, "P7", "duplicate");
    expect(again.semantic_layer.nodes[2].key).toBe("P8");
  });

  it("exhausts a prefix at 4 digits with counter_exhausted", () => {
    let scene = makeScene();
    scene = addNode(scene, "A9999");
    expect(() => addNode(scene, "A9999", "duplicate at the ceiling")).toThrow(FathomKeyError);
    try {
      addNode(scene, "A9999", "duplicate at the ceiling");
    } catch (error) {
      expect((error as FathomKeyError).code).toBe("counter_exhausted");
    }
  });
});

describe("keys: stability (INV-01)", () => {
  it("retitle keeps the key and keeps it resolvable", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "Captura de contexto");
    const id = nodeIdByKey(scene, "A1");
    scene = updateElement(scene, id, { title: "Captura de contexto v2", semantic_type: "task" });
    expect(scene.semantic_layer.nodes[0].key).toBe("A1");
    expect(scene.semantic_layer.nodes[0].title).toBe("Captura de contexto v2");
    expect(resolveKey(scene, "a1").element_id).toBe(id);
  });

  it("reorganizing (moving the visual) keeps the key", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const id = nodeIdByKey(scene, "A1");
    scene = setVisual(scene, id, { shape: "sticky", x: 0, y: 0, w: 10, h: 10 });
    scene = setVisual(scene, id, { shape: "sticky", x: 999, y: 999, w: 10, h: 10 });
    expect(scene.semantic_layer.nodes[0].key).toBe("A1");
    expect(resolveKey(scene, "A1").element_id).toBe(id);
  });

  it("patching the key is rejected (immutable while the element lives)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const id = nodeIdByKey(scene, "A1");
    expect(() => updateElement(scene, id, { key: "A9" } as never)).toThrow(FathomKeyError);
    // The scene is untouched by the rejected patch.
    expect(scene.semantic_layer.nodes[0].key).toBe("A1");
  });
});

describe("keys: delete leaves a tombstone, the key is never reused (INV-03)", () => {
  it("delete tombstones the key, records an alias, and resolution reports it retired", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "to delete");
    scene = addNode(scene, "A2", "stays");
    const a1 = nodeIdByKey(scene, "A1");
    scene = removeElement(scene, a1);

    expect(scene.semantic_layer.nodes.map((n) => n.key)).toEqual(["A2"]);
    expect(scene.semantic_layer.keys.tombstones).toEqual({ A1: a1 });
    const history = aliasesFor(scene, "a1");
    expect(history).toHaveLength(1);
    expect(history[0].key).toBe("A1");
    expect(history[0].element_id).toBe(a1);
    expect(typeof history[0].valid_from).toBe("string");
    expect(history[0].reason).toBe("deleted");

    const resolution = resolveKey(scene, "A1");
    expect(resolution.found).toBe(true);
    expect(resolution.retired).toBe(true);
    expect(resolution.element_id).toBe(a1);
  });

  it("the retired key is never reallocated: a duplicate request gets a new key with derives_from", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "to delete");
    const a1 = nodeIdByKey(scene, "A1");
    scene = removeElement(scene, a1);

    const again = addNode(scene, "A1", "new element asking for the retired key");
    const newNode = again.semantic_layer.nodes[0];
    expect(newNode.key).not.toBe("A1");
    expect(KEY_PATTERN.test(newNode.key!)).toBe(true);
    expect(newNode.derives_from).toEqual([a1]);
    // The tombstone still resolves to the deleted element, not the new one.
    expect(resolveKey(again, "A1")).toMatchObject({ retired: true, element_id: a1 });
    // The living key still resolves to the new element.
    expect(resolveKey(again, newNode.key!).element_id).toBe(newNode.id);
  });

  it("the per-prefix counter stays monotonic after a delete", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    scene = addNode(scene, "A2");
    const a2 = nodeIdByKey(scene, "A2");
    const counterBefore = scene.semantic_layer.keys.counters.A;
    expect(counterBefore).toBe(2);

    scene = removeElement(scene, a2);
    expect(scene.semantic_layer.keys.counters.A).toBeGreaterThanOrEqual(counterBefore);

    const again = addNode(scene, "A2", "asks for the retired key");
    const newNode = again.semantic_layer.nodes[1];
    expect(newNode.key).toBe("A3"); // one past the maximum ever allocated
    expect(again.semantic_layer.keys.counters.A).toBe(3);
    expect(again.semantic_layer.keys.counters.A).toBeGreaterThan(counterBefore);
    // Monotonic again after yet another duplicate.
    const third = addNode(again, "A3", "asks for the living key");
    expect(third.semantic_layer.nodes[2].key).toBe("A4");
    expect(third.semantic_layer.keys.counters.A).toBe(4);
  });
});

describe("keys: duplicates allocate a new key with derives_from", () => {
  it("a duplicate create collides with the living key, not the tombstone", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "original");
    const originalId = nodeIdByKey(scene, "A1");
    scene = addNode(scene, "A1", "copy");
    const copy = scene.semantic_layer.nodes[1];
    expect(copy.key).not.toBe("A1");
    expect(copy.derives_from).toEqual([originalId]);
    expect(resolveKey(scene, "A1").element_id).toBe(originalId);
    // The copy's own key resolves to the copy.
    expect(resolveKey(scene, copy.key!).element_id).toBe(copy.id);
  });

  it("the copy's derives_from accumulates the collision origin without duplicating it", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1", "original");
    const originalId = nodeIdByKey(scene, "A1");
    // Caller already records derives_from; the collision origin must not be added twice.
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "copy with lineage",
      provenance: HUMAN,
      key: "A1",
      derives_from: [originalId],
    });
    const copy = scene.semantic_layer.nodes[1];
    expect(copy.derives_from).toEqual([originalId]);
  });
});

describe("keys: resolution is deterministic and case-insensitive", () => {
  it("resolveKey accepts lowercase and mixed case", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const id = nodeIdByKey(scene, "A1");
    for (const requested of ["A1", "a1", "A1 "]) {
      const resolution = resolveKey(scene, requested);
      expect(resolution.key).toBe("A1");
      expect(resolution.found).toBe(true);
      expect(resolution.element_id).toBe(id);
    }
    expect(aliasesFor(scene, "a1")).toEqual([]);
  });

  it("an unknown key resolves to nothing (found: false, no element_id)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const resolution = resolveKey(scene, "Z9");
    expect(resolution.found).toBe(false);
    expect(resolution.element_id).toBeUndefined();
    expect(typeof resolution.reason).toBe("string");
  });

  it("aliasesFor is case-insensitive and returns copies (append-only history)", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const id = nodeIdByKey(scene, "A1");
    scene = removeElement(scene, id);
    const history = aliasesFor(scene, "a1");
    expect(history).toHaveLength(1);
    expect(history[0].element_id).toBe(id);
    // Mutating the returned history must not touch the scene.
    history[0].reason = "hacked";
    expect(aliasesFor(scene, "A1")[0].reason).toBe("deleted");
  });
});

describe("keys: uniqueness within the scene (INV-02, scope v0.1)", () => {
  it("two living elements can never share a key through the public builders", () => {
    let scene = makeScene();
    scene = addNode(scene, "A1");
    scene = addNode(scene, "A1");
    const keys = scene.semantic_layer.nodes.map((n) => n.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(["A1", "A2"]);
  });

  it("a hand-built scene with two living elements sharing a key fails integrity", () => {
    // The builders prevent duplicates; the integrity check in finalize pins
    // the invariant for any caller-owned scene mutation path.
    let scene = makeScene();
    scene = addNode(scene, "A1");
    const mutated = structuredClone(scene);
    const clone = {
      ...mutated,
      semantic_layer: {
        ...mutated.semantic_layer,
        nodes: [
          ...mutated.semantic_layer.nodes,
          { ...mutated.semantic_layer.nodes[0], id: "el:second-owner" },
        ],
      },
    };
    // Any public operation that re-validates the scene must reject it
    // (duplicate living key -> FathomKeyError code duplicate_key).
    expect(() =>
      setVisual(clone as Scene, "el:second-owner", { shape: "text", x: 0, y: 0, w: 1, h: 1 }),
    ).toThrow(FathomKeyError);
  });
});