/**
 * v0.9 contract: provenance and version chain (odd/tasks/fathom-core-v0.9.md
 * T1, S1-S4).
 *
 * Covers the pure domain surface of the provenance layer:
 * - `validateProvenanceTrace` + the stamp helpers (`manualProvenanceTrace`,
 *   `proposalProvenanceTrace`, `sessionProvenanceTrace`,
 *   `commandProvenanceTrace`) — the additive optional `provenance_trace`
 *   record `{ source_kind, source_id?, created_at }` every scene element and
 *   typed relation can carry (S2: additive optional field; stored scenes and
 *   boards stay valid).
 * - `buildSceneHistory` — the navigable version chain: provenance entries in
 *   chronological order, each linked to its command-log entry where one exists
 *   (the command log is the spine), read-only, bounded (limit 1..500, the v0.8
 *   convention).
 * - The scene contract bump 0.4.0 -> 0.5.0 with upgrade-on-read: stored 0.4.0
 *   scenes (and older) lift additively; elements without provenance stay valid
 *   (the lift does NOT backfill — absence is the documented choice: a stored
 *   element predates the provenance era and backfilling `manual` would
 *   fabricate production history).
 * - The schema accepts well-formed traces on every element category and on
 *   typed relations, and rejects malformed ones (S3: additive optional fields
 *   only; the frozen surface keeps its shape).
 *
 * No model calls anywhere (S4): provenance is metadata, never a gate.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMMAND_TRACE_SOURCE_PATTERN,
  PROPOSAL_ID_PATTERN,
  PROVENANCE_SOURCE_KINDS,
  PROVENANCE_TRACE_LIMIT_DEFAULT,
  PROVENANCE_TRACE_LIMIT_MAX,
  PROVENANCE_TRACE_LIMIT_MIN,
  SCHEMA_VERSION,
  SESSION_ID_PATTERN,
  addElement,
  buildSceneHistory,
  createScene,
  getScene,
  manualProvenanceTrace,
  proposeAction,
  proposalProvenanceTrace,
  saveScene,
  sceneFilePath,
  sessionProvenanceTrace,
  commandProvenanceTrace,
  updateElement,
  upgradeScene,
  validateProvenanceTrace,
  validateScene,
  type CommandLogEntry,
  type LegacyScene010,
  type LegacyScene020,
  type LegacyScene030,
  type LegacyScene040,
  type ProvenanceTrace,
  type Scene,
} from "../../src/index.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v09-prov-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

const HUMAN = { kind: "human", origin: "operator" } as const;

function expectInvalidTrace(action: () => unknown, label: string): void {
  let thrown: unknown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, `${label} must throw`).toBeInstanceOf(Error);
  expect((thrown as { code?: string }).code, `${label} must carry the typed code`).toBe(
    "invalid_provenance_trace",
  );
}

/** A hand-built scene with explicit created_at values (deterministic ordering). */
function handScene(): Scene {
  const scene = createScene("page:prov");
  scene.semantic_layer.nodes = [
    {
      id: "el:old",
      category: "nodes",
      semantic_type: "concept",
      title: "Old node",
      provenance: HUMAN,
      key: "A1",
      created_at: "2026-01-01T00:00:00.000Z",
      provenance_trace: { source_kind: "manual", created_at: "2026-01-01T00:00:00.000Z" },
    },
    {
      id: "el:new",
      category: "nodes",
      semantic_type: "concept",
      title: "New node",
      provenance: HUMAN,
      key: "A2",
      created_at: "2026-02-01T00:00:00.000Z",
      // No provenance_trace: a stored element predating the provenance era.
    },
  ];
  scene.semantic_layer.relations = [
    {
      relation_id: "relrec:r1",
      rel_type: "rel:claims",
      source: "el:old",
      target: "el:new",
      provenance: HUMAN,
      created_at: "2026-01-15T00:00:00.000Z",
      provenance_trace: {
        source_kind: "proposal",
        source_id: "prp:abc",
        created_at: "2026-01-15T00:00:00.000Z",
      },
    },
  ];
  return scene;
}

function commandEntry(
  overrides: Partial<CommandLogEntry> & Pick<CommandLogEntry, "command_id" | "kind" | "payload">,
): CommandLogEntry {
  return {
    actor: "operator",
    recorded_at: "2026-01-16T00:00:00.000Z",
    ...overrides,
  };
}

describe("provenance trace contract (v0.9 T1)", () => {
  it("PROVENANCE_SOURCE_KINDS is the frozen enum session|proposal|command|manual", () => {
    expect([...PROVENANCE_SOURCE_KINDS]).toEqual(["session", "proposal", "command", "manual"]);
  });

  it("the source-id grammars are the single-source patterns", () => {
    expect(SESSION_ID_PATTERN.test("ses:abc-1")).toBe(true);
    expect(SESSION_ID_PATTERN.test("prp:abc")).toBe(false);
    expect(PROPOSAL_ID_PATTERN.test("prp:abc")).toBe(true);
    expect(PROPOSAL_ID_PATTERN.test("ses:abc")).toBe(false);
    expect(COMMAND_TRACE_SOURCE_PATTERN.test("cmd:relation-added")).toBe(true);
    expect(COMMAND_TRACE_SOURCE_PATTERN.test("clog:550e8400-e29b-41d4-a716-446655440000")).toBe(
      true,
    );
    expect(COMMAND_TRACE_SOURCE_PATTERN.test("el:abc")).toBe(false);
  });

  it("validateProvenanceTrace accepts every source kind with its source_id grammar", () => {
    expect(
      validateProvenanceTrace({ source_kind: "manual", created_at: "2026-01-01T00:00:00.000Z" }),
    ).toEqual({ source_kind: "manual", created_at: "2026-01-01T00:00:00.000Z" });
    expect(
      validateProvenanceTrace({
        source_kind: "session",
        source_id: "ses:abc",
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    ).toEqual({
      source_kind: "session",
      source_id: "ses:abc",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    expect(
      validateProvenanceTrace({
        source_kind: "proposal",
        source_id: "prp:abc",
        created_at: "2026-01-01T00:00:00.000Z",
      }).source_id,
    ).toBe("prp:abc");
    expect(
      validateProvenanceTrace({
        source_kind: "command",
        source_id: "cmd:relation-added",
        created_at: "2026-01-01T00:00:00.000Z",
      }).source_id,
    ).toBe("cmd:relation-added");
    expect(
      validateProvenanceTrace({
        source_kind: "command",
        source_id: "clog:abc",
        created_at: "2026-01-01T00:00:00.000Z",
      }).source_id,
    ).toBe("clog:abc");
  });

  it("validateProvenanceTrace rejects malformed traces with the typed code", () => {
    const cases: Array<[unknown, string]> = [
      [undefined, "undefined"],
      [null, "null"],
      ["manual", "a string"],
      [[], "an array"],
      [{ created_at: "2026-01-01T00:00:00.000Z" }, "missing source_kind"],
      [{ source_kind: "robot", created_at: "2026-01-01T00:00:00.000Z" }, "unknown source_kind"],
      [{ source_kind: "manual" }, "missing created_at"],
      [{ source_kind: "manual", created_at: "" }, "empty created_at"],
      [{ source_kind: "session", created_at: "2026-01-01T00:00:00.000Z" }, "session without source_id"],
      [
        { source_kind: "session", source_id: "prp:abc", created_at: "2026-01-01T00:00:00.000Z" },
        "session with a proposal id",
      ],
      [
        { source_kind: "proposal", source_id: "ses:abc", created_at: "2026-01-01T00:00:00.000Z" },
        "proposal with a session id",
      ],
      [
        { source_kind: "proposal", created_at: "2026-01-01T00:00:00.000Z" },
        "proposal without source_id",
      ],
      [
        { source_kind: "command", source_id: "el:abc", created_at: "2026-01-01T00:00:00.000Z" },
        "command with an element id",
      ],
      [
        { source_kind: "command", created_at: "2026-01-01T00:00:00.000Z" },
        "command without source_id",
      ],
      [
        { source_kind: "manual", source_id: "ses:abc", created_at: "2026-01-01T00:00:00.000Z" },
        "manual carrying a source_id",
      ],
    ];
    for (const [value, label] of cases) {
      expectInvalidTrace(() => validateProvenanceTrace(value), label);
    }
  });

  it("the stamp helpers produce validated traces and reject foreign ids", () => {
    const manual = manualProvenanceTrace();
    expect(manual.source_kind).toBe("manual");
    expect(manual.source_id).toBeUndefined();
    expect(Date.parse(manual.created_at)).not.toBeNaN();

    const proposal = proposalProvenanceTrace("prp:abc");
    expect(proposal).toMatchObject({ source_kind: "proposal", source_id: "prp:abc" });

    const session = sessionProvenanceTrace("ses:abc");
    expect(session).toMatchObject({ source_kind: "session", source_id: "ses:abc" });

    const command = commandProvenanceTrace("cmd:relation-added");
    expect(command).toMatchObject({ source_kind: "command", source_id: "cmd:relation-added" });

    expectInvalidTrace(() => proposalProvenanceTrace("ses:abc"), "proposal stamp with a session id");
    expectInvalidTrace(() => sessionProvenanceTrace("prp:abc"), "session stamp with a proposal id");
    expectInvalidTrace(() => commandProvenanceTrace("el:abc"), "command stamp with an element id");
  });
});

describe("builder stamping (addElement / updateElement)", () => {
  it("addElement stamps a manual provenance_trace by default (direct writes)", () => {
    const scene = addElement(createScene("page:prov"), "nodes", {
      semantic_type: "concept",
      title: "Direct write",
      provenance: HUMAN,
      key: "A1",
    });
    const node = scene.semantic_layer.nodes[0];
    expect(node.provenance_trace?.source_kind).toBe("manual");
    expect(node.provenance_trace?.source_id).toBeUndefined();
    expect(Date.parse(node.provenance_trace?.created_at ?? "")).not.toBeNaN();
  });

  it("addElement honors an explicit trace (the applier paths stamp their acting context)", () => {
    const trace: ProvenanceTrace = {
      source_kind: "proposal",
      source_id: "prp:abc",
      created_at: "2026-01-01T00:00:00.000Z",
    };
    const scene = addElement(
      createScene("page:prov"),
      "nodes",
      { semantic_type: "concept", title: "Proposed", provenance: HUMAN, key: "A1" },
      trace,
    );
    expect(scene.semantic_layer.nodes[0].provenance_trace).toEqual(trace);
  });

  it("updateElement re-stamps the trace (latest production wins); the input is never mutated", () => {
    const scene = addElement(createScene("page:prov"), "nodes", {
      semantic_type: "concept",
      title: "First",
      provenance: HUMAN,
      key: "A1",
    });
    const frozen = structuredClone(scene);
    const patched = updateElement(scene, scene.semantic_layer.nodes[0].id, { title: "Second" });
    const node = patched.semantic_layer.nodes[0];
    expect(node.provenance_trace?.source_kind).toBe("manual");
    expect(node.updated_at).toBeDefined();
    // Purity: the input scene is untouched.
    expect(scene).toEqual(frozen);

    const proposalTrace: ProvenanceTrace = {
      source_kind: "proposal",
      source_id: "prp:xyz",
      created_at: "2026-03-01T00:00:00.000Z",
    };
    const reStamped = updateElement(patched, node.id, { title: "Third" }, proposalTrace);
    expect(reStamped.semantic_layer.nodes[0].provenance_trace).toEqual(proposalTrace);
  });
});

describe("buildSceneHistory (the version chain)", () => {
  it("returns every record oldest-first with its trace (null when absent) and totals", () => {
    const history = buildSceneHistory(handScene(), []);
    expect(history.space_id).toBe("page:prov");
    expect(history.total).toBe(3);
    expect(history.truncated).toBeUndefined();
    expect(history.entries.map((entry) => entry.record_id)).toEqual([
      "el:old",
      "relrec:r1",
      "el:new",
    ]);
    expect(history.entries[0].provenance_trace).toEqual({
      source_kind: "manual",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    // An element without a trace stays valid: the entry reports null, never a guess.
    expect(history.entries[2].provenance_trace).toBeNull();
    expect(history.entries[2].category).toBe("nodes");
    expect(history.entries[1].category).toBe("relation");
    expect(history.entries[1].rel_type).toBe("rel:claims");
    expect(history.entries[1].provenance_trace).toMatchObject({
      source_kind: "proposal",
      source_id: "prp:abc",
    });
  });

  it("narrows to one element by element_id; an unknown element matches nothing, never an error", () => {
    const history = buildSceneHistory(handScene(), [], { element_id: "el:old" });
    expect(history.entries).toHaveLength(1);
    expect(history.entries[0].record_id).toBe("el:old");
    expect(history.total).toBe(1);

    const unknown = buildSceneHistory(handScene(), [], { element_id: "el:ghost" });
    expect(unknown.entries).toEqual([]);
    expect(unknown.total).toBe(0);
  });

  it("bounds the page with limit (1..500, default 100) and reports truncated", () => {
    expect(PROVENANCE_TRACE_LIMIT_MIN).toBe(1);
    expect(PROVENANCE_TRACE_LIMIT_MAX).toBe(500);
    expect(PROVENANCE_TRACE_LIMIT_DEFAULT).toBe(100);

    const paged = buildSceneHistory(handScene(), [], { limit: 2 });
    expect(paged.entries).toHaveLength(2);
    expect(paged.total).toBe(3);
    expect(paged.truncated).toBe(true);

    for (const bad of [0, 501, 1.5, -1]) {
      let thrown: unknown;
      try {
        buildSceneHistory(handScene(), [], { limit: bad });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, `limit ${bad} must throw`).toBeInstanceOf(Error);
      expect((thrown as { code?: string }).code).toBe("invalid_input");
    }

    let thrown: unknown;
    try {
      buildSceneHistory(handScene(), [], { element_id: "not-an-id" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as { code?: string }).code).toBe("invalid_input");
  });

  it("links command-log spine entries by payload reference, by command kind and by exact command id", () => {
    const scene = handScene();
    // A relation command referencing the endpoints of el:old.
    const byPayload = commandEntry({
      command_id: "clog:one",
      kind: "cmd:relation-added",
      payload: { relation_id: "relrec:r1", rel_type: "rel:claims", source: "el:old", target: "el:new" },
    });
    // A command of the kind a command-sourced trace references.
    const byKind = commandEntry({
      command_id: "clog:two",
      kind: "cmd:relation-removed",
      payload: { relation_id: "relrec:r1" },
    });
    // An exact command-log entry id a command-sourced trace references.
    const byId = commandEntry({
      command_id: "clog:three",
      kind: "cmd:relation-added",
      payload: { relation_id: "relrec:r1" },
    });

    const traced = structuredClone(scene);
    traced.semantic_layer.nodes[0].provenance_trace = {
      source_kind: "command",
      source_id: "cmd:relation-removed",
      created_at: "2026-01-01T00:00:00.000Z",
    };
    traced.semantic_layer.nodes[1].provenance_trace = {
      source_kind: "command",
      source_id: "clog:three",
      created_at: "2026-02-01T00:00:00.000Z",
    };

    const history = buildSceneHistory(traced, [byPayload, byKind, byId]);
    const old = history.entries.find((entry) => entry.record_id === "el:old");
    const fresh = history.entries.find((entry) => entry.record_id === "el:new");
    const relation = history.entries.find((entry) => entry.record_id === "relrec:r1");

    // el:old: payload reference (byPayload) + kind reference (byKind), deduped.
    expect(old?.commands).toEqual([
      { command_id: "clog:one", kind: "cmd:relation-added", recorded_at: byPayload.recorded_at },
      { command_id: "clog:two", kind: "cmd:relation-removed", recorded_at: byKind.recorded_at },
    ]);
    // el:new: payload reference (byPayload) + exact id reference (byId).
    expect(fresh?.commands).toEqual([
      { command_id: "clog:one", kind: "cmd:relation-added", recorded_at: byPayload.recorded_at },
      { command_id: "clog:three", kind: "cmd:relation-added", recorded_at: byId.recorded_at },
    ]);
    // The relation links by its own id in the payload.
    expect(relation?.commands.map((link) => link.command_id)).toEqual([
      "clog:one",
      "clog:two",
      "clog:three",
    ]);
    // Links are link-only (no payload): cheap and bounded (S4).
    for (const entry of history.entries) {
      for (const link of entry.commands) {
        expect(Object.keys(link).sort()).toEqual(["command_id", "kind", "recorded_at"]);
      }
    }
  });

  it("never mutates the scene or the command entries", () => {
    const scene = handScene();
    const entries = [
      commandEntry({ command_id: "clog:one", kind: "cmd:relation-added", payload: { source: "el:old" } }),
    ];
    const sceneBefore = structuredClone(scene);
    const entriesBefore = structuredClone(entries);
    buildSceneHistory(scene, entries);
    expect(scene).toEqual(sceneBefore);
    expect(entries).toEqual(entriesBefore);
  });
});

describe("scene contract 0.7.0 (schema + upgrade-on-read)", () => {
  it("SCHEMA_VERSION is frozen at 0.7.0 and a built scene validates with no errors", () => {
    expect(SCHEMA_VERSION).toBe("0.7.0");
    const scene = createScene("page:prov");
    expect(scene.schema_version).toBe("0.7.0");
    expect(validateScene(scene).valid).toBe(true);
  });

  it("the schema accepts a well-formed provenance_trace on every element category and on relations", () => {
    const scene = handScene();
    const trace: ProvenanceTrace = {
      source_kind: "proposal",
      source_id: "prp:abc",
      created_at: "2026-01-01T00:00:00.000Z",
    };
    for (const category of [
      "nodes",
      "edges",
      "containers",
      "documents",
      "media",
      "comments",
    ] as const) {
      const withTrace = addElement(
        scene,
        category,
        category === "edges"
          ? { semantic_type: "relation", title: "e", provenance: HUMAN, source: "el:old", target: "el:new" }
          : category === "containers"
            ? { semantic_type: "group", title: "c", provenance: HUMAN, contains: [] }
            : category === "comments"
              ? { semantic_type: "note", title: "m", provenance: HUMAN, anchor: "el:old" }
              : { semantic_type: "concept", title: "n", provenance: HUMAN, ...(category === "nodes" ? { key: `A${category.length}` } : {}) },
        trace,
      );
      expect(validateScene(withTrace).valid, `category ${category}`).toBe(true);
    }
    expect(validateScene(scene).valid).toBe(true);
    // C4 (v0.10 T6): `agent_actions` is the seventh semantic category — the
    // one addElement refuses (immutable_category), so the loop above cannot
    // cover it (the v0.9 L3 advisory the T3 C4 pin recorded). The schema
    // covers it through the proposal path (the T3 C4 pin's mechanism): a
    // well-formed provenance_trace on an agent_action record validates.
    const proposed = proposeAction(scene, {
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "agent:architect",
      payload: {
        category: "nodes",
        input: { semantic_type: "concept", title: "n", provenance: HUMAN, key: "B1" },
      },
    });
    const action = proposed.semantic_layer.agent_actions[0];
    action.provenance_trace = {
      source_kind: "proposal",
      source_id: action.proposal_id,
      created_at: "2026-01-01T00:00:00.000Z",
    };
    expect(validateScene(proposed).valid, "agent_actions provenance_trace").toBe(true);
  });

  it("the schema rejects malformed provenance_trace records", () => {
    const scene = handScene();
    const base = scene.semantic_layer.nodes[0];
    // The schema enforces the per-kind source_id pairing with if/then (the
    // board schema's event-pairing precedent); the domain guard
    // (validateProvenanceTrace) enforces the same pairing on the write path.
    const malformed: unknown[] = [
      { source_kind: "robot", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "manual" },
      { source_kind: "manual", created_at: "not-a-date" },
      { source_kind: "session", source_id: "prp:abc", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "proposal", source_id: "ses:abc", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "command", source_id: "el:abc", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "manual", source_id: "ses:abc", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "session", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "manual", created_at: "2026-01-01T00:00:00.000Z", extra: true },
    ];
    for (const trace of malformed) {
      const broken = structuredClone(scene);
      broken.semantic_layer.nodes[0] = { ...base, provenance_trace: trace };
      const result = validateScene(broken);
      expect(result.valid, `trace ${JSON.stringify(trace)} must be rejected`).toBe(false);
    }
  });

  it("upgradeScene lifts 0.4.0 to 0.7.0 additively: no backfill, content preserved, input untouched", () => {
    // A stored 0.4.0 scene: relations present, no ui_surfaces, no provenance_trace anywhere.
    const stored = handScene();
    delete stored.semantic_layer.nodes[0].provenance_trace;
    delete stored.semantic_layer.relations[0].provenance_trace;
    const { ui_surfaces: _ui, ...legacySemantic } = stored.semantic_layer;
    const legacy = {
      ...structuredClone(stored),
      schema_version: "0.4.0",
      semantic_layer: legacySemantic,
    } as unknown as LegacyScene040;
    const before = structuredClone(legacy);

    const upgraded = upgradeScene(legacy);
    expect(upgraded.schema_version).toBe("0.7.0");
    expect(upgraded.semantic_layer.ui_surfaces).toEqual([]);
    // The documented choice: the lift does NOT backfill — absence stays absence.
    expect(upgraded.semantic_layer.nodes[0].provenance_trace).toBeUndefined();
    expect(upgraded.semantic_layer.nodes[1].provenance_trace).toBeUndefined();
    expect(upgraded.semantic_layer.relations[0].provenance_trace).toBeUndefined();
    // Content preserved.
    expect(upgraded.semantic_layer.nodes).toHaveLength(2);
    expect(upgraded.semantic_layer.relations).toHaveLength(1);
    expect(upgraded.semantic_layer.nodes[0].key).toBe("A1");
    // Purity.
    expect(legacy).toEqual(before);
  });

  it("upgradeScene still lifts 0.1.0/0.2.0/0.3.0 (relations and ui_surfaces empty) and passes 0.7.0 through", () => {
    const base = handScene();
    const { relations: _relations, ui_surfaces: _ui, ...layer010 } = base.semantic_layer;
    const legacy010 = {
      ...structuredClone(base),
      schema_version: "0.1.0",
      semantic_layer: layer010,
    } as unknown as LegacyScene010;
    const legacy020 = { ...legacy010, schema_version: "0.2.0" } as LegacyScene020;
    const legacy030 = { ...legacy010, schema_version: "0.3.0" } as LegacyScene030;
    for (const legacy of [legacy010, legacy020, legacy030]) {
      const upgraded = upgradeScene(legacy);
      expect(upgraded.schema_version).toBe("0.7.0");
      expect(upgraded.semantic_layer.relations).toEqual([]);
      expect(upgraded.semantic_layer.ui_surfaces).toEqual([]);
      expect(upgraded.semantic_layer.nodes).toHaveLength(2);
    }
    const current = upgradeScene(base);
    expect(current.schema_version).toBe("0.7.0");
    expect(current).toEqual(base);

    let thrown: unknown;
    try {
      upgradeScene({ ...structuredClone(base), schema_version: "9.9.9" } as unknown as Scene);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as { code?: string }).code).toBe("unsupported_schema_version");
  });

  it("the store lifts a stored 0.4.0 file on read and always writes 0.7.0", () => {
    const scene = handScene();
    delete scene.semantic_layer.nodes[0].provenance_trace;
    const { ui_surfaces: _ui, ...legacySemantic } = scene.semantic_layer;
    const stored040 = {
      ...structuredClone(scene),
      schema_version: "0.4.0",
      semantic_layer: legacySemantic,
    };
    writeFileSync(sceneFilePath(scenesDir, "page:prov"), JSON.stringify(stored040, null, 2));

    const read = getScene(scenesDir, "page:prov");
    expect(read.schema_version).toBe("0.7.0");
    expect(read.semantic_layer.ui_surfaces).toEqual([]);
    expect(read.semantic_layer.nodes[0].provenance_trace).toBeUndefined();
    // The read does not rewrite the file (upgrade-on-read, not migration).
    expect(
      (JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:prov"), "utf8")) as Scene)
        .schema_version,
    ).toBe("0.4.0");

    saveScene(scenesDir, read);
    const written = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:prov"), "utf8")) as Scene;
    expect(written.schema_version).toBe("0.7.0");
  });
});