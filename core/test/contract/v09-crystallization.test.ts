/**
 * v0.9 contract: crystallization with evidence (odd/tasks/fathom-core-v0.9.md
 * T3, S1-S4) — the Nowledge-Mem progressive-disclosure pattern absorbed
 * (Trace -> Unit -> Crystal): observed scene patterns get promoted into typed
 * relations WITH evidence, so the semantic layer accumulates audited knowledge
 * instead of raw edges.
 *
 * Covers the pure domain surface of the crystallization layer:
 * - `validateCrystallizationEvidenceEntry` + `validateCrystallizationRecord`
 *   — the additive optional `crystallization` record
 *   `{ crystallized_at, evidence: [{ command_id, observed_at? }], state }`
 *   every typed relation can carry (S2: additive optional field; stored scenes
 *   and boards stay valid). `state` is `draft|crystal`
 *   (CRYSTALLIZATION_STATES); the only writer is the promotion path, which
 *   stamps `crystal` — a stored record is always a crystal, and the ABSENCE
 *   of the record is the uncrystallized draft (the documented choice, the T1
 *   no-backfill discipline).
 * - `crystallizeRelation` — the pure promotion builder: the relation must
 *   exist (`unknown_relation`, the removeRelation convention), keep its
 *   `rel:<slug>` grammar (`invalid_relation_type`, a stored-state guard) and
 *   promotion is one-way (`already_crystallized` — re-promotion would rewrite
 *   audited metadata). Evidence entries are validated
 *   (`invalid_crystallization_evidence`) and normalized (extra properties
 *   never reach stored history). Purity: a NEW scene, the input never mutated.
 * - The scene contract bump 0.5.0 -> 0.6.0 with upgrade-on-read: stored 0.5.0
 *   scenes lift additively (the version bump alone — relations without
 *   crystallization metadata stay valid, absence = uncrystallized draft, no
 *   backfill); the schema accepts well-formed records and rejects malformed
 *   ones (S3: additive optional fields only; the frozen surface keeps shape).
 * - `getCommand` — the command-log audit lookup behind the evidence
 *   existence check (the MCP boundary owns the IO: a missing log reads as
 *   empty, a corrupt log surfaces its typed error, an unknown id is
 *   undefined — never a silent skip of corruption).
 *
 * No model calls anywhere (S4): crystallization is metadata promotion, never
 * a silent scene write (ADR 0005 discipline) — the lifecycle is recorded in
 * the append-only command log (cmd:relation-crystallized) by the MCP layer.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMMAND_KIND_PATTERN,
  CRYSTALLIZATION_STATES,
  FathomIntegrityError,
  FathomStoreError,
  FathomValidationError,
  SCHEMA_VERSION,
  addElement,
  addRelation,
  createScene,
  crystallizeRelation,
  getCommand,
  getScene,
  recordCommand,
  saveScene,
  sceneFilePath,
  upgradeScene,
  validateCrystallizationEvidenceEntry,
  validateCrystallizationRecord,
  validateScene,
  type CrystallizationRecord,
  type LegacyScene050,
  type Relation,
  type Scene,
} from "../../src/index.js";
import { HUMAN, addNode, deepFreeze, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v09-cryst-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Assert the typed error code of an already-caught error (callers pin the class). */
function expectCode(error: unknown, code: string, label: string): void {
  expect((error as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

/** Capture the thrown error of an action (the test pins the class separately). */
function captureThrow(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error("expected the action to throw");
}

/** A scene with two keyed nodes A1, A2 and one typed relation A1 -> A2. */
function sceneWithRelation(): { scene: Scene; relationId: string } {
  let scene = makeScene("page:cryst");
  scene = addNode(scene, "A1", "claim");
  scene = addNode(scene, "A2", "evidence");
  const a1 = nodeIdByKey(scene, "A1");
  const a2 = nodeIdByKey(scene, "A2");
  scene = addRelation(scene, {
    rel_type: "rel:evidence-for",
    source: a1,
    target: a2,
    provenance: HUMAN,
  });
  const relation = scene.semantic_layer.relations[0];
  return { scene, relationId: relation.relation_id };
}

/** A well-formed crystal record (the only state the promotion path stamps). */
function crystalRecord(): CrystallizationRecord {
  return {
    crystallized_at: "2026-01-01T00:00:00.000Z",
    evidence: [
      { command_id: "clog:aaaa-bbbb" },
      { command_id: "clog:cccc-dddd", observed_at: "2025-12-31T00:00:00.000Z" },
    ],
    state: "crystal",
  };
}

/** A scene whose relation carries a crystallization record (hand-stamped). */
function sceneWithCrystallizedRelation(): { scene: Scene; relationId: string } {
  const { scene, relationId } = sceneWithRelation();
  scene.semantic_layer.relations[0].crystallization = crystalRecord();
  return { scene, relationId };
}

describe("the crystallization record contract (S2: additive optional field)", () => {
  it("CRYSTALLIZATION_STATES is exactly the draft -> crystal lifecycle", () => {
    expect(CRYSTALLIZATION_STATES).toEqual(["draft", "crystal"]);
  });

  it("validateCrystallizationRecord accepts a well-formed crystal record and returns a normalized clone", () => {
    const record = crystalRecord();
    const before = structuredClone(record);
    const validated = validateCrystallizationRecord(record);
    expect(validated).toEqual(record);
    expect(validated).not.toBe(record);
    // The input was not mutated.
    expect(record).toEqual(before);
    // observed_at survives; the entry shape is the frozen one.
    expect(validated.evidence[1].observed_at).toBe("2025-12-31T00:00:00.000Z");
    expect(Object.keys(validated.evidence[0]).sort()).toEqual(["command_id"]);
  });

  it("validateCrystallizationRecord rejects malformed records with the typed codes", () => {
    const cases: Array<[unknown, string, string]> = [
      [null, "null", "invalid_crystallization_record"],
      ["crystal", "a string", "invalid_crystallization_record"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [], state: "crystal" }, "empty evidence", "invalid_crystallization_evidence"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", state: "crystal" }, "missing evidence", "invalid_crystallization_evidence"],
      [{ evidence: [{ command_id: "clog:x" }], state: "crystal" }, "missing crystallized_at", "invalid_crystallization_record"],
      [{ crystallized_at: "  ", evidence: [{ command_id: "clog:x" }], state: "crystal" }, "blank crystallized_at", "invalid_crystallization_record"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "clog:x" }], state: "polished" }, "unknown state", "invalid_crystallization_record"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "clog:x" }] }, "missing state", "invalid_crystallization_record"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: "clog:x", state: "crystal" }, "evidence not an array", "invalid_crystallization_evidence"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: ["clog:x"], state: "crystal" }, "evidence entry not an object", "invalid_crystallization_evidence"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ observed_at: "2026-01-01T00:00:00.000Z" }], state: "crystal" }, "entry missing command_id", "invalid_crystallization_evidence"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "  " }], state: "crystal" }, "blank command_id", "invalid_crystallization_evidence"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "clog:x", observed_at: "  " }], state: "crystal" }, "blank observed_at", "invalid_crystallization_evidence"],
    ];
    for (const [value, label, code] of cases) {
      const thrown = captureThrow(() => validateCrystallizationRecord(value));
      expect(thrown, `${label} must throw`).toBeInstanceOf(FathomValidationError);
      expectCode(thrown, code, `validateCrystallizationRecord(${label})`);
    }
  });

  it("validateCrystallizationRecord normalizes: extra properties never reach stored history (the validateProvenanceTrace convention)", () => {
    const validated = validateCrystallizationRecord({
      ...crystalRecord(),
      extra: "stripped",
    });
    expect(Object.keys(validated).sort()).toEqual(["crystallized_at", "evidence", "state"]);
    expect(validated.evidence).toEqual(crystalRecord().evidence);
  });

  it("validateCrystallizationEvidenceEntry normalizes an entry: only the contract fields survive", () => {
    const entry = validateCrystallizationEvidenceEntry({
      command_id: "clog:x",
      observed_at: "2026-01-01T00:00:00.000Z",
      evil: "stripped",
    });
    expect(entry).toEqual({ command_id: "clog:x", observed_at: "2026-01-01T00:00:00.000Z" });
    expect(Object.keys(entry).sort()).toEqual(["command_id", "observed_at"]);
    // observed_at is optional: absent stays absent.
    const bare = validateCrystallizationEvidenceEntry({ command_id: "clog:y" });
    expect(bare).toEqual({ command_id: "clog:y" });
    expect("observed_at" in bare).toBe(false);
  });
});

describe("crystallizeRelation: the pure promotion builder", () => {
  it("promotes a draft relation to crystal with its evidence, topology untouched", () => {
    const { scene, relationId } = sceneWithRelation();
    const before = structuredClone(scene);
    const evidence = [
      { command_id: "clog:aaaa-bbbb" },
      { command_id: "clog:cccc-dddd", observed_at: "2025-12-31T00:00:00.000Z" },
    ];

    const next = crystallizeRelation(scene, { relation_id: relationId, evidence });

    // The record: state crystal, a parseable crystallized_at, the evidence.
    const relation = next.semantic_layer.relations.find((r) => r.relation_id === relationId) as Relation;
    expect(relation.crystallization).toBeDefined();
    expect(relation.crystallization!.state).toBe("crystal");
    expect(Number.isNaN(Date.parse(relation.crystallization!.crystallized_at))).toBe(false);
    expect(relation.crystallization!.evidence).toEqual(evidence);
    // Topology untouched: the promotion never rewrites the relation itself.
    expect(relation.rel_type).toBe("rel:evidence-for");
    expect(relation.source).toBe(before.semantic_layer.relations[0].source);
    expect(relation.target).toBe(before.semantic_layer.relations[0].target);
    expect(relation.provenance).toEqual(before.semantic_layer.relations[0].provenance);
    // provenance_trace is untouched by crystallization (the production anchor
    // stays; the record carries its own audit trail).
    expect(relation.provenance_trace).toBeUndefined();
    // The result validates under the contract and is a distinct object.
    expect(validateScene(next).valid).toBe(true);
    expect(next).not.toBe(scene);
    // Purity: the input scene was not mutated (it never carried the field).
    expect(scene).toEqual(before);
    expect(scene.semantic_layer.relations[0].crystallization).toBeUndefined();
  });

  it("never mutates a deep-frozen input scene (the purity convention)", () => {
    const { scene, relationId } = sceneWithRelation();
    deepFreeze(scene);
    const next = crystallizeRelation(scene, {
      relation_id: relationId,
      evidence: [{ command_id: "clog:aaaa-bbbb" }],
    });
    expect(next.semantic_layer.relations[0].crystallization!.state).toBe("crystal");
  });

  it("normalizes the evidence: extra entry properties never reach stored history", () => {
    const { scene, relationId } = sceneWithRelation();
    const next = crystallizeRelation(scene, {
      relation_id: relationId,
      evidence: [{ command_id: "clog:aaaa-bbbb", evil: "stripped" } as unknown as { command_id: string }],
    });
    const relation = next.semantic_layer.relations.find((r) => r.relation_id === relationId) as Relation;
    expect(relation.crystallization!.evidence).toEqual([{ command_id: "clog:aaaa-bbbb" }]);
  });

  it("an unknown relation is the typed unknown_relation integrity error", () => {
    const { scene } = sceneWithRelation();
    const thrown = captureThrow(() =>
      crystallizeRelation(scene, { relation_id: "relrec:ghost", evidence: [{ command_id: "clog:x" }] }),
    );
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expectCode(thrown, "unknown_relation", "crystallizeRelation(unknown relation)");
  });

  it("promotion is one-way: a crystallized relation errors already_crystallized and stays untouched", () => {
    const { scene, relationId } = sceneWithCrystallizedRelation();
    const before = structuredClone(scene);
    const thrown = captureThrow(() =>
      crystallizeRelation(scene, { relation_id: relationId, evidence: [{ command_id: "clog:other" }] }),
    );
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expectCode(thrown, "already_crystallized", "crystallizeRelation(already crystallized)");
    // The stored record was not rewritten (the audited metadata stays).
    expect(scene.semantic_layer.relations[0].crystallization).toEqual(crystalRecord());
    expect(scene).toEqual(before);
  });

  it("a stored relation with a broken rel_type grammar is rejected (invalid_relation_type)", () => {
    const { scene, relationId } = sceneWithRelation();
    // Hand-corrupt the stored rel_type (the schema would reject it; the
    // builder guards the stored state anyway — the removeRelation convention).
    (scene.semantic_layer.relations[0] as { rel_type: string }).rel_type = "evidence-for";
    const thrown = captureThrow(() =>
      crystallizeRelation(scene, { relation_id: relationId, evidence: [{ command_id: "clog:x" }] }),
    );
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expectCode(thrown, "invalid_relation_type", "crystallizeRelation(broken rel_type)");
  });

  it("rejects malformed evidence with invalid_crystallization_evidence", () => {
    const { scene, relationId } = sceneWithRelation();
    const cases: Array<[unknown, string]> = [
      [[], "empty evidence array"],
      ["clog:x", "evidence not an array"],
      [[{ command_id: "  " }], "blank command_id"],
      [[{ observed_at: "2026-01-01T00:00:00.000Z" }], "entry missing command_id"],
      [[null], "entry not an object"],
    ];
    for (const [evidence, label] of cases) {
      const thrown = captureThrow(() =>
        crystallizeRelation(scene, { relation_id: relationId, evidence: evidence as never }),
      );
      expect(thrown, `${label} must throw`).toBeInstanceOf(FathomValidationError);
      expectCode(thrown, "invalid_crystallization_evidence", `crystallizeRelation(${label})`);
    }
  });

  it("rejects a blank relation_id and a non-object input with invalid_input", () => {
    const { scene } = sceneWithRelation();
    const blank = captureThrow(() =>
      crystallizeRelation(scene, { relation_id: "  ", evidence: [{ command_id: "clog:x" }] }),
    );
    expect(blank).toBeInstanceOf(FathomValidationError);
    expectCode(blank, "invalid_input", "crystallizeRelation(blank relation_id)");
    const nonObject = captureThrow(() => crystallizeRelation(scene, null as never));
    expect(nonObject).toBeInstanceOf(FathomValidationError);
    expectCode(nonObject, "invalid_input", "crystallizeRelation(non-object input)");
  });
});

describe("scene contract 0.7.0: the crystallization record in the schema (S3)", () => {
  it("SCHEMA_VERSION is frozen at 0.7.0 and a built scene validates with no errors", () => {
    expect(SCHEMA_VERSION).toBe("0.7.0");
    const scene = createScene("page:cryst-schema");
    expect(scene.schema_version).toBe("0.7.0");
    expect(validateScene(scene).valid).toBe(true);
  });

  it("accepts a relation carrying a well-formed crystallization record", () => {
    const { scene, relationId } = sceneWithRelation();
    scene.semantic_layer.relations[0].crystallization = crystalRecord();
    const result = validateScene(scene);
    expect(result.valid, JSON.stringify(result.errors)).toBe(true);
    expect(result.errors).toEqual([]);
    expect(scene.semantic_layer.relations[0].relation_id).toMatch(/^relrec:/);
    expect(relationId).toMatch(/^relrec:/);
  });

  it("a relation WITHOUT crystallization stays valid (absence = uncrystallized draft)", () => {
    const { scene } = sceneWithRelation();
    expect(scene.semantic_layer.relations[0].crystallization).toBeUndefined();
    expect(validateScene(scene).valid).toBe(true);
  });

  it("rejects malformed crystallization records (empty evidence, unknown state, extra properties, bad dates)", () => {
    const { scene } = sceneWithRelation();
    const cases: Array<[unknown, string]> = [
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [], state: "crystal" }, "empty evidence (minItems)"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "clog:x" }], state: "polished" }, "unknown state"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "clog:x" }], state: "crystal", extra: 1 }, "additional properties"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "clog:x", observed_at: "yesterday" }], state: "crystal" }, "observed_at not a date-time"],
      [{ crystallized_at: "not-a-date", evidence: [{ command_id: "clog:x" }], state: "crystal" }, "crystallized_at not a date-time"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "" }], state: "crystal" }, "blank command_id"],
      [{ crystallized_at: "2026-01-01T00:00:00.000Z", evidence: [{ command_id: "clog:x", observed_at: "2026-01-01T00:00:00.000Z", extra: true }], state: "crystal" }, "entry additional properties"],
    ];
    for (const [crystallization, label] of cases) {
      const broken = structuredClone(scene);
      (broken.semantic_layer.relations[0] as { crystallization?: unknown }).crystallization = crystallization;
      const result = validateScene(broken);
      expect(result.valid, `${label} must be rejected`).toBe(false);
      expect(result.errors.length, `${label} must report an error`).toBeGreaterThan(0);
    }
  });
});

describe("upgrade 0.5.0 -> 0.7.0: additive lift, no backfill (S2)", () => {
  /** A true stored 0.5.0 scene: relations present, no ui_surfaces, no crystallization anywhere. */
  function legacy050Scene(spaceId: string): LegacyScene050 {
    void spaceId;
    const { scene } = sceneWithRelation();
    const { ui_surfaces: _ui, ...semanticLayer } = scene.semantic_layer;
    return {
      ...scene,
      schema_version: "0.5.0",
      semantic_layer: semanticLayer,
    } as unknown as LegacyScene050;
  }

  it("lifts a stored 0.5.0 scene to 0.7.0: version bump plus ui_surfaces: [], no crystallization backfill", () => {
    const legacy = legacy050Scene("page:cryst-lift");
    const before = structuredClone(legacy);
    const upgraded = upgradeScene(legacy);

    expect(upgraded.schema_version).toBe("0.7.0");
    expect(upgraded.semantic_layer.ui_surfaces).toEqual([]);
    expect(validateScene(upgraded).valid).toBe(true);
    // The relation survived the lift WITHOUT a crystallization record
    // (absence = uncrystallized draft — the documented choice, no backfill).
    expect(upgraded.semantic_layer.relations).toHaveLength(1);
    expect(upgraded.semantic_layer.relations[0].crystallization).toBeUndefined();
    expect(upgraded.semantic_layer.relations[0].relation_id).toBe(before.semantic_layer.relations[0].relation_id);
    // Content preserved.
    expect(upgraded.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(upgraded.scene_id).toBe(before.scene_id);
    expect(upgraded.space_id).toBe(before.space_id);
    // Purity: the input was not mutated; the result is a distinct object.
    expect(legacy).toEqual(before);
    expect(upgraded).not.toBe(legacy);
  });

  it("passes a 0.7.0 scene through as a validated clone", () => {
    const { scene } = sceneWithCrystallizedRelation();
    const before = structuredClone(scene);
    const passed = upgradeScene(scene);
    expect(passed.schema_version).toBe("0.7.0");
    expect(passed).toEqual(before);
    expect(passed).not.toBe(scene);
  });

  it("still lifts 0.1.0-0.4.0 to 0.7.0 (the chain is intact) and rejects any other version", () => {
    const { scene } = sceneWithRelation();
    const { ui_surfaces: _ui, ...legacySemantic } = scene.semantic_layer;
    for (const version of ["0.1.0", "0.2.0", "0.3.0", "0.4.0"] as const) {
      const legacy = {
        ...scene,
        schema_version: version,
        semantic_layer: legacySemantic,
      } as never;
      const upgraded = upgradeScene(legacy);
      expect(upgraded.schema_version, `lift from ${version}`).toBe("0.7.0");
      expect(upgraded.semantic_layer.ui_surfaces, `lift from ${version}`).toEqual([]);
      expect(validateScene(upgraded).valid, `lift from ${version} validates`).toBe(true);
    }
    for (const version of ["0.5.1", "0.7.1", "9.9.9"]) {
      const thrown = captureThrow(() =>
        upgradeScene({ ...scene, schema_version: version } as never),
      );
      expect(thrown, `${version} must throw`).toBeInstanceOf(FathomValidationError);
      expectCode(thrown, "unsupported_schema_version", `upgradeScene(${version})`);
    }
  });

  it("the store writes 0.7.0 and lifts a stored 0.5.0 file on read without rewriting it", () => {
    // A stored 0.5.0 file on disk (the pre-T3 shape), space_id matching the
    // file name so saveScene writes the same path.
    let scene = makeScene("page:cryst-store");
    scene = addNode(scene, "A1", "claim");
    scene = addNode(scene, "A2", "evidence");
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: scene.semantic_layer.nodes[0].id,
      target: scene.semantic_layer.nodes[1].id,
      provenance: HUMAN,
    });
    const { ui_surfaces: _ui, ...legacySemantic } = scene.semantic_layer;
    const stored = {
      ...scene,
      schema_version: "0.5.0",
      semantic_layer: legacySemantic,
    } as unknown as LegacyScene050;
    const file = sceneFilePath(scenesDir, "page:cryst-store");
    writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
    const bytesBefore = readFileSync(file, "utf8");

    const read = getScene(scenesDir, "page:cryst-store");
    expect(read.schema_version).toBe("0.7.0");
    expect(read.semantic_layer.ui_surfaces).toEqual([]);
    expect(read.semantic_layer.relations[0].crystallization).toBeUndefined();
    // The read did not rewrite the file.
    expect(readFileSync(file, "utf8")).toBe(bytesBefore);

    // A write always stores 0.7.0.
    saveScene(scenesDir, read);
    const written = JSON.parse(readFileSync(file, "utf8")) as Scene;
    expect(written.schema_version).toBe("0.7.0");
  });
});

describe("getCommand: the command-log audit lookup behind crystallization evidence", () => {
  it("a missing log reads as empty (undefined), never an error, and the read never creates the file", () => {
    expect(getCommand(scenesDir, "clog:whatever")).toBeUndefined();
    expect(existsSync(join(scenesDir, "command-log.json"))).toBe(false);
  });

  it("returns the stored entry for a recorded command id", () => {
    const entry = recordCommand(scenesDir, {
      kind: "cmd:relation-added",
      actor: "operator",
      payload: { relation_id: "relrec:x", rel_type: "rel:evidence-for" },
      space_id: "page:cryst-log",
    });
    const found = getCommand(scenesDir, entry.command_id);
    expect(found).toBeDefined();
    expect(found!.command_id).toBe(entry.command_id);
    expect(found!.kind).toBe("cmd:relation-added");
    expect(found!.actor).toBe("operator");
    expect(found!.payload).toEqual({ relation_id: "relrec:x", rel_type: "rel:evidence-for" });
    expect(found!.space_id).toBe("page:cryst-log");
  });

  it("an unknown id is undefined; a blank id is invalid_input", () => {
    recordCommand(scenesDir, { kind: "cmd:x", actor: "operator", payload: {} });
    expect(getCommand(scenesDir, "clog:ghost")).toBeUndefined();
    const thrown = captureThrow(() => getCommand(scenesDir, "  "));
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expectCode(thrown, "invalid_input", "getCommand(blank id)");
  });

  it("a corrupt log surfaces its typed error (an audit lookup never silently skips corruption)", () => {
    mkdirSync(scenesDir, { recursive: true });
    const file = join(scenesDir, "command-log.json");
    writeFileSync(file, "{ not json", "utf8");
    const unparsable = captureThrow(() => getCommand(scenesDir, "clog:x"));
    // The frozen readLogOrEmpty convention: unparsable JSON is the typed
    // invalid_json STORE error (the same class listCommands surfaces).
    expect(unparsable).toBeInstanceOf(FathomStoreError);
    expectCode(unparsable, "invalid_json", "getCommand(corrupt log)");
    writeFileSync(file, JSON.stringify({ schema_version: "0.1.0", entries: [{ command_id: "clog:x" }] }), "utf8");
    const malformed = captureThrow(() => getCommand(scenesDir, "clog:x"));
    expect(malformed).toBeInstanceOf(FathomValidationError);
    expectCode(malformed, "invalid_command_log", "getCommand(malformed entry)");
  });
});

describe("the crystallization command kind follows the frozen T1 cmd: grammar", () => {
  it("cmd:relation-crystallized is a valid command kind", () => {
    expect(COMMAND_KIND_PATTERN.test("cmd:relation-crystallized")).toBe(true);
  });
});