/**
 * v0.8 contract: the typed relation layer (odd/tasks/fathom-core-v0.8.md T2,
 * S1-S4), guided by the FATHOM ontology (docs/ai/ontologia-fathom.md).
 *
 * Covers the pure domain module `core/src/relations.ts` and the contract
 * pieces it rides on:
 *
 * - the relation MODEL (parent-approved, L3): first-class typed semantic
 *   records in a separate `semantic_layer.relations[]` array — NOT a typed
 *   field on edge elements. A relation is `{ relation_id, rel_type, source,
 *   target, provenance, created_at, updated_at?, label? }`: `rel_type` follows
 *   the `rel:<slug>` grammar (the batch_id/command convention), endpoints are
 *   LIVING element ids of the scene (a dangling relation is the typed
 *   `dangling_reference` integrity error, the existing convention).
 * - the schema bump 0.3.0 -> 0.4.0 with upgrade on read: stored 0.1.0/0.2.0/
 *   0.3.0 scenes stay readable — `upgradeScene` lifts them and the lift adds
 *   the new relation structure as empty (`relations: []`); `validateScene`
 *   accepts the current version (relations required, additionalProperties
 *   discipline intact). v0.9 T1 (odd/tasks/fathom-core-v0.9.md) bumped the
 *   contract 0.4.0 -> 0.5.0 (the additive optional `provenance_trace`) and
 *   v0.9 T3 bumped it 0.5.0 -> 0.6.0 (the additive optional
 *   `crystallization` record); the lift chain now ends at 0.6.0 and writes
 *   store 0.6.0 (pinned in v09-provenance.test.ts,
 *   v09-crystallization.test.ts and v02-upgrade.test.ts).
 * - the proposal->decision flow (ADR 0005): `relate`/`unrelate` change_kinds
 *   carry relation edits as proposals; only an accepted/modified human decision
 *   reaches scene content; rejected leaves content untouched.
 * - S4: cheap state, no model calls, no new gates — the command log stays
 *   append-only and the relation command kinds follow the T1 `cmd:` grammar.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMMAND_KIND_PATTERN,
  RELATION_ID_PATTERN,
  RELATION_TYPE_PATTERN,
  SCHEMA_VERSION,
  addElement,
  addRelation,
  assertSceneIntegrity,
  createScene,
  decideProposal,
  listRelations,
  proposeAction,
  proposalFromComment,
  removeElement,
  removeRelation,
  upgradeScene,
  validateScene,
  FathomIntegrityError,
  FathomProposalError,
  FathomValidationError,
  type LegacyScene010,
  type LegacyScene020,
  type LegacyScene030,
  type Relation,
  type Scene,
} from "../../src/index.js";
import { HUMAN, addNode, deepFreeze, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v08-rel-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** A scene with three keyed nodes A1, A2, A3 (in-memory; not stored). */
function sceneWithNodes(): Scene {
  let scene = makeScene("page:rel");
  scene = addNode(scene, "A1", "claim");
  scene = addNode(scene, "A2", "evidence");
  scene = addNode(scene, "A3", "decision");
  return scene;
}

/** A true stored legacy scene: content-bearing, WITHOUT the v0.8 relations field. */
function legacyFixture(
  spaceId: string,
  version: "0.1.0" | "0.2.0" | "0.3.0",
): LegacyScene010 | LegacyScene020 | LegacyScene030 {
  let scene = makeScene(spaceId);
  scene = addNode(scene, "A1", "legacy node");
  const { relations: _relations, ui_surfaces: _ui, ...semanticLayer } = scene.semantic_layer;
  return {
    ...scene,
    schema_version: version,
    semantic_layer: semanticLayer,
  } as unknown as LegacyScene010 | LegacyScene020 | LegacyScene030;
}

/** A space-id-safe label for a version string (dots are not in the slug grammar). */
function versionLabel(version: string): string {
  return version.replace(/\./g, "-");
}

/** Assert the typed error code of an already-caught error (callers pin the class). */
function expectCode(error: unknown, code: string, label: string): void {
  expect((error as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

describe("the 0.7.0 contract: createScene and the relations collection", () => {
  it("createScene produces a 0.7.0 scene with empty relations and ui_surfaces collections", () => {
    expect(SCHEMA_VERSION).toBe("0.7.0");
    const scene = createScene("page:rel-empty");
    expect(scene.schema_version).toBe("0.7.0");
    expect(scene.semantic_layer.relations).toEqual([]);
    expect(scene.semantic_layer.ui_surfaces).toEqual([]);
    expect(validateScene(scene).valid).toBe(true);
  });

  it("the relation grammars follow the batch_id/command convention (single source)", () => {
    // rel:<slug> — same shape as btc:<slug> / cmd:<slug>.
    expect(RELATION_TYPE_PATTERN.source).toBe("^rel:[a-z0-9][a-z0-9-]{0,63}$");
    expect(RELATION_ID_PATTERN.source).toBe("^relrec:[a-z0-9][a-z0-9_-]*$");
    expect(RELATION_TYPE_PATTERN.test("rel:evidence-for")).toBe(true);
    expect(RELATION_TYPE_PATTERN.test("rel:a")).toBe(true);
    expect(RELATION_TYPE_PATTERN.test(`rel:${"a".repeat(64)}`)).toBe(true);
    expect(RELATION_TYPE_PATTERN.test("evidence")).toBe(false);
    expect(RELATION_TYPE_PATTERN.test("rel:")).toBe(false);
    expect(RELATION_TYPE_PATTERN.test("REL:x")).toBe(false);
    expect(RELATION_TYPE_PATTERN.test("rel:X")).toBe(false);
    expect(RELATION_TYPE_PATTERN.test("rel:-lead")).toBe(false);
    expect(RELATION_TYPE_PATTERN.test(`rel:${"a".repeat(65)}`)).toBe(false);
    expect(RELATION_ID_PATTERN.test("relrec:abc-123")).toBe(true);
    expect(RELATION_ID_PATTERN.test("rel:abc")).toBe(false);
  });

  it("the relation command kinds follow the frozen T1 cmd: grammar", () => {
    expect(COMMAND_KIND_PATTERN.test("cmd:relation-added")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:relation-removed")).toBe(true);
  });
});

describe("addRelation: the pure typed-relation builder", () => {
  it("appends a typed relation record with the exact frozen shape", () => {
    const scene = sceneWithNodes();
    const before = structuredClone(scene);
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");

    const next = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: a1,
      target: a2,
      provenance: HUMAN,
      label: "A1 evidences A2",
    });

    expect(next.semantic_layer.relations).toHaveLength(1);
    const rel = next.semantic_layer.relations[0];
    // The exact record shape (S1: the frozen per-record contract).
    expect(Object.keys(rel).sort()).toEqual([
      "created_at",
      "label",
      "provenance",
      "rel_type",
      "relation_id",
      "source",
      "target",
    ]);
    expect(rel.relation_id).toMatch(RELATION_ID_PATTERN);
    expect(rel.rel_type).toBe("rel:evidence-for");
    expect(rel.source).toBe(a1);
    expect(rel.target).toBe(a2);
    expect(rel.label).toBe("A1 evidences A2");
    expect(rel.provenance).toEqual(HUMAN);
    expect(Number.isNaN(Date.parse(rel.created_at))).toBe(false);
    // updated_at is absent until the record is touched.
    expect(rel.updated_at).toBeUndefined();

    // Purity: the input scene is never mutated; the result is a new scene.
    expect(scene).toEqual(before);
    expect(next).not.toBe(scene);
    // The result validates and is referentially integral.
    expect(validateScene(next).valid).toBe(true);
    assertSceneIntegrity(next);
  });

  it("omits the optional label when not provided and accepts a bare record", () => {
    const scene = sceneWithNodes();
    const next = addRelation(scene, {
      rel_type: "rel:decides",
      source: nodeIdByKey(scene, "A2"),
      target: nodeIdByKey(scene, "A3"),
      provenance: { kind: "agent", origin: "agent:architect" },
    });
    const rel = next.semantic_layer.relations[0];
    expect(rel.label).toBeUndefined();
    expect(Object.keys(rel).sort()).toEqual([
      "created_at",
      "provenance",
      "rel_type",
      "relation_id",
      "source",
      "target",
    ]);
  });

  it("rejects a rel_type outside the grammar with invalid_relation_type, writing nothing", () => {
    const scene = sceneWithNodes();
    const before = structuredClone(scene);
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    for (const bad of ["evidence", "rel:", "REL:x", "rel:X", "rel:-lead", `rel:${"a".repeat(65)}`, 42, null, undefined]) {
      let caught: unknown;
      try {
        addRelation(scene, { rel_type: bad as string, source: a1, target: a2, provenance: HUMAN });
      } catch (error) {
        caught = error;
      }
      expect(caught, `rel_type ${String(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_relation_type", `rel_type ${String(bad)}`);
    }
    // Nothing was written: the input scene is untouched.
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.relations).toEqual([]);
  });

  it("rejects a relation whose endpoint does not exist with dangling_reference", () => {
    const scene = sceneWithNodes();
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    for (const bad of [
      { source: "el:ghost", target: a2 },
      { source: a1, target: "el:ghost" },
      { source: "el:ghost", target: "el:phantom" },
    ]) {
      let caught: unknown;
      try {
        addRelation(scene, { rel_type: "rel:x", source: bad.source, target: bad.target, provenance: HUMAN });
      } catch (error) {
        caught = error;
      }
      expect(caught, `endpoint ${JSON.stringify(bad)} must be rejected`).toBeInstanceOf(FathomIntegrityError);
      expectCode(caught, "dangling_reference", `endpoint ${JSON.stringify(bad)}`);
    }
    expect(scene.semantic_layer.relations).toEqual([]);
  });

  it("rejects a missing or malformed provenance with invalid_provenance", () => {
    const scene = sceneWithNodes();
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    // Shape failures carry invalid_provenance (the scene builders' validator).
    for (const bad of [undefined, null, { kind: "robot", origin: "x" }]) {
      let caught: unknown;
      try {
        addRelation(scene, {
          rel_type: "rel:x",
          source: a1,
          target: a2,
          provenance: bad as never,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught, `provenance ${JSON.stringify(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_provenance", `provenance ${JSON.stringify(bad)}`);
    }
    // An empty origin is the builders' non-empty-string convention: invalid_input.
    let emptyOrigin: unknown;
    try {
      addRelation(scene, {
        rel_type: "rel:x",
        source: a1,
        target: a2,
        provenance: { kind: "human", origin: "" },
      });
    } catch (error) {
      emptyOrigin = error;
    }
    expect(emptyOrigin).toBeInstanceOf(FathomValidationError);
    expectCode(emptyOrigin, "invalid_input", "empty provenance origin");
  });

  it("rejects a blank label with invalid_input", () => {
    const scene = sceneWithNodes();
    let caught: unknown;
    try {
      addRelation(scene, {
        rel_type: "rel:x",
        source: nodeIdByKey(scene, "A1"),
        target: nodeIdByKey(scene, "A2"),
        provenance: HUMAN,
        label: "   ",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FathomValidationError);
    expectCode(caught, "invalid_input", "blank label");
  });

  it("never mutates a deep-frozen input scene (purity by construction)", () => {
    const scene = deepFreeze(sceneWithNodes());
    expect(() =>
      addRelation(scene, {
        rel_type: "rel:x",
        source: nodeIdByKey(scene, "A1"),
        target: nodeIdByKey(scene, "A2"),
        provenance: HUMAN,
      }),
    ).not.toThrow();
  });
});

describe("removeRelation and listRelations: the pure read/remove surface", () => {
  it("removeRelation removes the record by id, refuses unknown ids with unknown_relation and stays pure", () => {
    let scene = sceneWithNodes();
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: nodeIdByKey(scene, "A2"),
      provenance: HUMAN,
    });
    const relId = scene.semantic_layer.relations[0].relation_id;
    const before = structuredClone(scene);

    const next = removeRelation(scene, relId);
    expect(next.semantic_layer.relations).toEqual([]);
    // Purity: the input is untouched; the result is a new scene.
    expect(scene).toEqual(before);
    expect(next).not.toBe(scene);

    let caught: unknown;
    try {
      removeRelation(next, relId);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FathomIntegrityError);
    expectCode(caught, "unknown_relation", "removing an already-removed relation");
    for (const bad of ["", "  ", 42, null]) {
      let badCaught: unknown;
      try {
        removeRelation(next, bad as never);
      } catch (error) {
        badCaught = error;
      }
      expect(badCaught, `relation_id ${String(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(badCaught, "invalid_input", `relation_id ${String(bad)}`);
    }
  });

  it("listRelations returns clones filtered by exact rel_type and by endpoint (either side)", () => {
    let scene = sceneWithNodes();
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    const a3 = nodeIdByKey(scene, "A3");
    scene = addRelation(scene, { rel_type: "rel:evidence-for", source: a1, target: a2, provenance: HUMAN });
    scene = addRelation(scene, { rel_type: "rel:decides", source: a2, target: a3, provenance: HUMAN });
    const before = structuredClone(scene);

    expect(listRelations(scene)).toHaveLength(2);
    expect(listRelations(scene, { rel_type: "rel:evidence-for" })).toHaveLength(1);
    expect(listRelations(scene, { rel_type: "rel:decides" })).toHaveLength(1);
    // A2 is the target of the first relation and the source of the second.
    expect(listRelations(scene, { element_id: a2 })).toHaveLength(2);
    expect(listRelations(scene, { element_id: a1 })).toHaveLength(1);
    expect(listRelations(scene, { element_id: a3 })).toHaveLength(1);
    // Combined filters intersect.
    expect(listRelations(scene, { rel_type: "rel:decides", element_id: a1 })).toHaveLength(0);
    // An unknown element matches nothing (never an error).
    expect(listRelations(scene, { element_id: "el:ghost" })).toEqual([]);
    // An unknown rel_type matches nothing.
    expect(listRelations(scene, { rel_type: "rel:never" })).toEqual([]);

    // Clones: mutating a result cannot rewrite the scene.
    const listed = listRelations(scene);
    listed[0].rel_type = "rel:tampered";
    expect(scene).toEqual(before);
    // Purity of the query itself.
    expect(scene).toEqual(before);
  });

  it("listRelations rejects an invalid rel_type filter with invalid_relation_type", () => {
    const scene = sceneWithNodes();
    for (const bad of ["evidence", "rel:", "REL:x", 42]) {
      let caught: unknown;
      try {
        listRelations(scene, { rel_type: bad as never });
      } catch (error) {
        caught = error;
      }
      expect(caught, `rel_type filter ${String(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_relation_type", `rel_type filter ${String(bad)}`);
    }
  });
});

describe("relation integrity: living endpoints and removal guards", () => {
  it("assertSceneIntegrity rejects a hand-built scene with a dangling relation endpoint", () => {
    let scene = sceneWithNodes();
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: nodeIdByKey(scene, "A2"),
      provenance: HUMAN,
    });
    const mutated = structuredClone(scene);
    mutated.semantic_layer.relations.push({
      relation_id: "relrec:dangling",
      rel_type: "rel:x",
      source: nodeIdByKey(scene, "A1"),
      target: "el:ghost",
      provenance: HUMAN,
      created_at: new Date().toISOString(),
    });
    let caught: unknown;
    try {
      assertSceneIntegrity(mutated);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FathomIntegrityError);
    expectCode(caught, "dangling_reference", "dangling relation target");
  });

  it("a relation endpoint must be a LIVING element: a retired one is dangling", () => {
    // A1 is removed (tombstoned); a relation pointing at its retired id must
    // not resolve — unlike derives_from, relations never point at retired ids.
    let scene = makeScene("page:rel-retired");
    scene = addNode(scene, "A1", "doomed");
    scene = addNode(scene, "A2", "keeper");
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    scene = removeElement(scene, a1);
    const mutated = structuredClone(scene);
    mutated.semantic_layer.relations.push({
      relation_id: "relrec:to-retired",
      rel_type: "rel:x",
      source: a2,
      target: a1,
      provenance: HUMAN,
      created_at: new Date().toISOString(),
    });
    let caught: unknown;
    try {
      assertSceneIntegrity(mutated);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FathomIntegrityError);
    expectCode(caught, "dangling_reference", "relation to a retired element");
  });

  it("removeElement refuses to remove an element a relation references, and allows it once the relation is gone", () => {
    let scene = sceneWithNodes();
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: nodeIdByKey(scene, "A2"),
      provenance: HUMAN,
    });
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    for (const id of [a1, a2]) {
      let caught: unknown;
      try {
        removeElement(scene, id);
      } catch (error) {
        caught = error;
      }
      expect(caught, `removing ${id} must be refused while a relation references it`).toBeInstanceOf(FathomIntegrityError);
      expectCode(caught, "dangling_reference", `removing ${id}`);
    }
    // Once the relation is removed, the element is removable again.
    const relId = scene.semantic_layer.relations[0].relation_id;
    const freed = removeElement(removeRelation(scene, relId), a1);
    expect(freed.semantic_layer.nodes.map((n) => n.key)).toEqual(["A2", "A3"]);
  });
});

describe("the 0.7.0 upgrade: stored scenes stay readable (S3)", () => {
  it("lifts stored 0.1.0, 0.2.0 and 0.3.0 scenes to 0.7.0, gaining relations: [] and ui_surfaces: [] with content preserved", () => {
    for (const version of ["0.1.0", "0.2.0", "0.3.0"] as const) {
      const legacy = legacyFixture(`page:lift-${versionLabel(version)}`, version);
      const before = structuredClone(legacy);
      const upgraded = upgradeScene(legacy);

      expect(upgraded.schema_version, `lift from ${version}`).toBe("0.7.0");
      // The new relation structure is gained as EMPTY (S3: empty/absent).
      expect(upgraded.semantic_layer.relations, `lift from ${version}`).toEqual([]);
      expect(upgraded.semantic_layer.ui_surfaces, `lift from ${version}`).toEqual([]);
      // Content preserved: every stored field survives the lift.
      expect(upgraded.semantic_layer.nodes, `lift from ${version}`).toEqual(before.semantic_layer.nodes);
      expect(upgraded.semantic_layer.keys, `lift from ${version}`).toEqual(before.semantic_layer.keys);
      expect(upgraded.visual_layer, `lift from ${version}`).toEqual(before.visual_layer);
      expect(upgraded.scene_id, `lift from ${version}`).toBe(before.scene_id);
      expect(upgraded.space_id, `lift from ${version}`).toBe(before.space_id);
      // The lift validates under the 0.7.0 contract.
      expect(validateScene(upgraded).valid, `lift from ${version}`).toBe(true);
      // Purity: the input is untouched — it never carried the field.
      expect(legacy).toEqual(before);
      expect((legacy.semantic_layer as { relations?: unknown }).relations).toBeUndefined();
    }
  });

  it("passes a 0.7.0 scene through as a validated clone", () => {
    const scene = sceneWithNodes();
    const before = structuredClone(scene);
    const passed = upgradeScene(scene);
    expect(passed.schema_version).toBe("0.7.0");
    expect(passed).toEqual(before);
    expect(passed).not.toBe(scene);
    expect(scene).toEqual(before);
  });

  it("rejects any other version with unsupported_schema_version", () => {
    const scene = sceneWithNodes();
    // C5 (v0.10 T6): out-of-domain values only — the old loop pinned
    // "0.9.0" (a plausible-looking version) instead of values that can never
    // be a contract version (the T3 C5 pin's OUT_OF_DOMAIN list, plus the
    // missing-version case).
    for (const bad of ["1.0.0", "nonsense", "", "0.1", "v6", "abc", undefined]) {
      const candidate = { ...scene, schema_version: bad } as unknown as Scene;
      let caught: unknown;
      try {
        upgradeScene(candidate);
      } catch (error) {
        caught = error;
      }
      expect(caught, `version '${String(bad)}'`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "unsupported_schema_version", `version '${String(bad)}`);
    }
  });
});

describe("the 0.7.0 schema: the relations structure (S3 additionalProperties discipline)", () => {
  /** A schema-valid scene carrying one well-formed relation (existence is code, not schema). */
  function sceneWithHandBuiltRelation(): Scene {
    const scene = sceneWithNodes();
    const mutated = structuredClone(scene);
    mutated.semantic_layer.relations.push({
      relation_id: "relrec:hand-built",
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: "el:does-not-exist", // structurally valid: existence is enforced in code
      provenance: HUMAN,
      created_at: new Date().toISOString(),
    });
    return mutated;
  }

  it("accepts the relations structure and a structurally valid record with a dangling endpoint (existence is code)", () => {
    expect(validateScene(sceneWithHandBuiltRelation()).valid).toBe(true);
  });

  it("requires the relations collection on a 0.7.0 scene", () => {
    const scene = sceneWithNodes();
    const { relations: _relations, ...semanticLayer } = scene.semantic_layer;
    const missing = { ...scene, semantic_layer: semanticLayer } as unknown as Scene;
    const result = validateScene(missing);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === "/semantic_layer" && /relations/.test(e.message))).toBe(true);
  });

  it("rejects malformed relation records: bad rel_type, bad relation_id, unknown fields", () => {
    const base = sceneWithHandBuiltRelation();
    const relPath = "/semantic_layer/relations/0";

    // Bad rel_type grammar.
    for (const badType of ["evidence", "rel:", "REL:x", "rel:X"]) {
      const mutated = structuredClone(base);
      mutated.semantic_layer.relations[0].rel_type = badType;
      const result = validateScene(mutated);
      expect(result.valid, `rel_type '${badType}' must be rejected`).toBe(false);
      expect(result.errors.some((e) => e.path === `${relPath}/rel_type`)).toBe(true);
    }
    // Bad relation_id grammar.
    for (const badId of ["rel:abc", "el:abc", "relrec:", "RELREC:x"]) {
      const mutated = structuredClone(base);
      mutated.semantic_layer.relations[0].relation_id = badId;
      const result = validateScene(mutated);
      expect(result.valid, `relation_id '${badId}' must be rejected`).toBe(false);
      expect(result.errors.some((e) => e.path === `${relPath}/relation_id`)).toBe(true);
    }
    // Unknown field on a relation record (additionalProperties: false).
    const mutated = structuredClone(base);
    (mutated.semantic_layer.relations[0] as Record<string, unknown>).weight = 3;
    const result = validateScene(mutated);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === relPath)).toBe(true);
  });
});

describe("relate/unrelate proposals: relation edits reach content ONLY through the decision flow (ADR 0005)", () => {
  it("proposeAction accepts a valid relate payload as pending and never mutates relation content", () => {
    const scene = sceneWithNodes();
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    const next = proposeAction(scene, {
      change_kind: "relate",
      target: "A1 -> A2",
      preview: "Link A1 as evidence for A2",
      origin: "agent:architect",
      payload: { rel_type: "rel:evidence-for", source: a1, target: a2, label: "evidence" },
    });
    expect(next.semantic_layer.agent_actions).toHaveLength(1);
    expect(next.semantic_layer.agent_actions[0].state).toBe("pending");
    expect(next.semantic_layer.agent_actions[0].change_kind).toBe("relate");
    // Pending never mutates content (INV-12).
    expect(next.semantic_layer.relations).toEqual([]);
  });

  it("rejects a relate payload with a bad rel_type (invalid_relation_type) or an unknown endpoint (unknown_target)", () => {
    const scene = sceneWithNodes();
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");

    let badType: unknown;
    try {
      proposeAction(scene, {
        change_kind: "relate",
        target: "t",
        preview: "p",
        origin: "o",
        payload: { rel_type: "evidence", source: a1, target: a2 },
      });
    } catch (error) {
      badType = error;
    }
    expect(badType).toBeInstanceOf(FathomProposalError);
    expectCode(badType, "invalid_relation_type", "bad rel_type payload");

    let unknownSource: unknown;
    try {
      proposeAction(scene, {
        change_kind: "relate",
        target: "t",
        preview: "p",
        origin: "o",
        payload: { rel_type: "rel:x", source: "el:ghost", target: a2 },
      });
    } catch (error) {
      unknownSource = error;
    }
    expect(unknownSource).toBeInstanceOf(FathomProposalError);
    expectCode(unknownSource, "unknown_target", "unknown source payload");

    let unknownTarget: unknown;
    try {
      proposeAction(scene, {
        change_kind: "relate",
        target: "t",
        preview: "p",
        origin: "o",
        payload: { rel_type: "rel:x", source: a1, target: "el:ghost" },
      });
    } catch (error) {
      unknownTarget = error;
    }
    expect(unknownTarget).toBeInstanceOf(FathomProposalError);
    expectCode(unknownTarget, "unknown_target", "unknown target payload");
  });

  it("rejects an unrelate payload with an unknown relation_id (unknown_target)", () => {
    const scene = sceneWithNodes();
    let caught: unknown;
    try {
      proposeAction(scene, {
        change_kind: "unrelate",
        target: "relrec:ghost",
        preview: "p",
        origin: "o",
        payload: { relation_id: "relrec:ghost" },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FathomProposalError);
    expectCode(caught, "unknown_target", "unknown relation_id payload");
  });

  it("an accepted decision applies the relation with agent provenance; a rejected one leaves content untouched", () => {
    const scene = sceneWithNodes();
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    const proposed = proposeAction(scene, {
      change_kind: "relate",
      target: "A1 -> A2",
      preview: "Link A1 as evidence for A2",
      origin: "agent:architect",
      payload: { rel_type: "rel:evidence-for", source: a1, target: a2, label: "evidence" },
    });
    const proposalId = proposed.semantic_layer.agent_actions[0].proposal_id;

    // Accepted: the relation reaches content with the proposal's origin as provenance.
    const accepted = decideProposal(proposed, {
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(accepted.semantic_layer.relations).toHaveLength(1);
    const rel = accepted.semantic_layer.relations[0];
    expect(rel.rel_type).toBe("rel:evidence-for");
    expect(rel.source).toBe(a1);
    expect(rel.target).toBe(a2);
    expect(rel.label).toBe("evidence");
    expect(rel.provenance).toEqual({ kind: "agent", origin: "agent:architect" });
    expect(rel.relation_id).toMatch(RELATION_ID_PATTERN);
    const decided = accepted.semantic_layer.agent_actions[0];
    expect(decided.state).toBe("accepted");
    expect(decided.decision?.actor).toBe("operator");

    // Rejected: content untouched, the decision is recorded.
    const rejected = decideProposal(proposed, {
      proposal_id: proposalId,
      outcome: "rejected",
      actor: "operator",
      rationale: "not this one",
    });
    expect(rejected.semantic_layer.relations).toEqual([]);
    const rejectedAction = rejected.semantic_layer.agent_actions[0];
    expect(rejectedAction.state).toBe("rejected");
    expect(rejectedAction.decision?.outcome).toBe("rejected");
    expect(rejectedAction.decision?.rationale).toBe("not this one");
  });

  it("a modified decision applies the relation too (the decision patch does not touch relation payloads)", () => {
    const scene = sceneWithNodes();
    const proposed = proposeAction(scene, {
      change_kind: "relate",
      target: "A1 -> A2",
      preview: "p",
      origin: "agent:architect",
      payload: { rel_type: "rel:decides", source: nodeIdByKey(scene, "A1"), target: nodeIdByKey(scene, "A3") },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "modified",
      actor: "operator",
    });
    expect(decided.semantic_layer.relations).toHaveLength(1);
    expect(decided.semantic_layer.relations[0].rel_type).toBe("rel:decides");
    expect(decided.semantic_layer.agent_actions[0].state).toBe("modified");
  });

  it("an accepted unrelate decision removes the relation", () => {
    let scene = sceneWithNodes();
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: nodeIdByKey(scene, "A2"),
      provenance: HUMAN,
    });
    const relId = scene.semantic_layer.relations[0].relation_id;
    const proposed = proposeAction(scene, {
      change_kind: "unrelate",
      target: relId,
      preview: "Drop the evidence link",
      origin: "agent:architect",
      payload: { relation_id: relId },
    });
    const decided = decideProposal(proposed, {
      proposal_id: proposed.semantic_layer.agent_actions[0].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.semantic_layer.relations).toEqual([]);
    expect(decided.semantic_layer.agent_actions.find((a) => a.change_kind === "unrelate")?.state).toBe("accepted");
  });

  it("proposalFromComment with relate must touch the comment anchor (target_mismatch)", () => {
    let scene = sceneWithNodes();
    const a1 = nodeIdByKey(scene, "A1");
    const a2 = nodeIdByKey(scene, "A2");
    const a3 = nodeIdByKey(scene, "A3");
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "Link these",
      provenance: HUMAN,
      anchor: a1,
      body: "A1 evidences A2",
    });
    const commentId = scene.semantic_layer.comments[0].id;

    // A relation that does not touch the anchor is refused.
    let mismatch: unknown;
    try {
      proposalFromComment(scene, {
        comment_id: commentId,
        change_kind: "relate",
        payload: { rel_type: "rel:x", source: a2, target: a3 },
      });
    } catch (error) {
      mismatch = error;
    }
    expect(mismatch).toBeInstanceOf(FathomProposalError);
    expectCode(mismatch, "target_mismatch", "relate payload not touching the anchor");

    // A relation touching the anchor becomes a pending proposal.
    const proposed = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "relate",
      payload: { rel_type: "rel:evidence-for", source: a1, target: a2 },
    });
    const action = proposed.semantic_layer.agent_actions[0];
    expect(action.state).toBe("pending");
    expect(action.source_comment_id).toBe(commentId);
    expect(proposed.semantic_layer.relations).toEqual([]);
  });
});