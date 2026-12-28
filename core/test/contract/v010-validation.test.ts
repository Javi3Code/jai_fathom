/**
 * v0.10 T3 contract: validation & grammar unification
 * (odd/tasks/fathom-core-v0.10.md T3, S4) — C1-C9 plus the B5
 * single-sourcing folded in from the T2 review advisories
 * (R3-MIRRORED-SWEEP / R4-mirrored-sweep-duplication, Log L5).
 *
 * Every fix is pinned here test-first (RED observed before the fix landed):
 *
 * - C1 (addRelation relation-id grammar): the id generator
 *   (`relrec:${randomUUID()}`) and the grammar (RELATION_ID_PATTERN) lived
 *   in two places — a grammar change could drift silently into a
 *   schema-invalid id that only the finalize gate would surface as a
 *   confusing invalid_scene. The fix makes the pattern the single grammar
 *   source: the generated id is validated against RELATION_ID_PATTERN at
 *   generation (a drift fails HERE with a typed internal error, never at
 *   write time). The conformance contract is pinned: every generated id
 *   matches RELATION_ID_PATTERN. (The drift guard itself is unreachable
 *   with the current grammar — defense in depth; the pin is the observable
 *   contract.)
 * - C2 (_event_action grammar-before-exact-id): the pre-check matched the
 *   EXACT event id before the grammar, so a malformed id errored
 *   unknown_event instead of invalid_input (the documented contract:
 *   "grammar evt:<slug>; invalid_input otherwise"). The fix validates
 *   EVENT_ID_PATTERN before the exact-id lookup. Pinned: a malformed id is
 *   invalid_input; a well-formed unknown id stays unknown_event (the
 *   pre-check's purpose is unchanged).
 * - C4 (schema loop coverage — agent_actions): the v0.9 T1 schema loop
 *   (core/test/contract/v09-provenance.test.ts, the provenance_trace
 *   category loop) omits `agent_actions` — the one category addElement
 *   refuses (immutable_category), so the loop could not cover it. That
 *   file is outside the T3 edit surfaces; the gap is pinned HERE: the
 *   schema accepts a well-formed provenance_trace on an agent_action
 *   record and rejects a malformed one there (the schema already covers
 *   the category — the loop omission left it unproven).
 * - C5 (version-rejection loop — out-of-domain values): the version
 *   rejection loops (core/test/contract/v02-upgrade.test.ts,
 *   v08-relations.test.ts) pin "0.9.0" — a plausible-looking version —
 *   instead of out-of-domain values. Those files are outside the T3 edit
 *   surfaces; the contract is pinned HERE with out-of-domain values:
 *   upgradeScene rejects them with unsupported_schema_version and
 *   validateScene rejects them at /schema_version.
 * - C6 (validateProvenanceTrace date_time mirror): the domain guard
 *   accepted ANY non-empty created_at string; the schema binds created_at
 *   to `date_time`, so a non-date trace passed the domain and failed
 *   later in the schema with a DIFFERENT code (invalid_scene). The fix
 *   mirrors the schema binding at the domain layer: a non-date created_at
 *   is invalid_provenance_trace, before the write.
 * - C7 (crystallization observed_at date-time): the same split for the
 *   evidence entry — any non-empty observed_at passed the domain
 *   (invalid_crystallization_evidence never fired) and failed later in the
 *   schema with invalid_scene. The fix validates observed_at as an ISO
 *   date-time at the domain layer with the typed
 *   invalid_crystallization_evidence code.
 * - C8 (validateCrystallizationRecord wiring): the record validator was
 *   exported but never wired into any production path. The fix wires it
 *   into the crystallization production path: the record stamped by
 *   crystallizeRelation passes through the canonical record guard before
 *   it is stored (the write path validates with the SAME guard the reads
 *   use — one source). Pinned: the stamped record round-trips through
 *   validateCrystallizationRecord.
 * - C9 (validateLogDocument stored schema_version): the log validator
 *   ignored the stored schema_version and re-pinned every log to "0.1.0"
 *   — a foreign log was silently relabeled on the first append (and on
 *   the first compaction). The fix respects the stored version: a stored
 *   string version survives the append/compaction; a missing/non-string
 *   version defaults to the frozen envelope "0.1.0".
 * - B5 (sweepExpired single-sourcing): the scheduler's evt: path mirrored
 *   the events.ts lazy sweep (the T2 mirror — events.ts was outside that
 *   task's surfaces and its sweepExpired module-private). The fix exports
 *   sweepExpired from events.ts and the scheduler reuses it (the TTL and
 *   the sweep predicate live in ONE place). Pinned: the TTL boundary
 *   (an event exactly EVENT_TTL_BATCHED_MS old is NOT expired — strict >),
 *   invalid published_at values (never expire — the NaN comparison is
 *   honest, never a guess), and equivalence with the canonical sweep
 *   (the same board+clock expires the same events through both paths).
 *
 * S4 discipline: the ADR 0005 proposal→decision gate is untouched; the
 * frozen 40-tool surface keeps exact input properties and annotations
 * (no tool shape changes here — C2 only corrects the error CODE a
 * malformed input receives, matching the tool's own documented contract).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  EVENT_ID_PATTERN,
  EVENT_TTL_BATCHED_MS,
  RELATION_ID_PATTERN,
  addAdapter,
  addElement,
  addRelation,
  compactCommandLog,
  commandLogFilePath,
  createBoard,
  createScene,
  crystallizeRelation,
  FathomValidationError,
  getBoard,
  listCommands,
  proposeAction,
  validateBoard,
  publishEvent,
  recordCommand,
  saveBoard,
  saveScene,
  setPriority,
  upgradeScene,
  validateCrystallizationEvidenceEntry,
  validateCrystallizationRecord,
  validateProvenanceTrace,
  validateScene,
  type Board,
  type CommandLogEntry,
  type Scene,
} from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

/** A valid `create` proposal payload (the _scene_propose/_event_action shape). */
const CREATE_PAYLOAD = {
  category: "nodes",
  input: {
    semantic_type: "concept",
    title: "Proposed node",
    provenance: HUMAN,
    key: "B1",
  },
} as const;

/** Assert the typed error code of an already-caught error. */
function expectCode(error: unknown, code: string, label: string): void {
  expect(error, `${label} must throw`).toBeInstanceOf(FathomValidationError);
  expect((error as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

/** Capture the thrown error of an action (callers pin the class separately). */
function captureThrow(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error("expected the action to throw");
}

// ---------------------------------------------------------------------------
// MCP harness (the v010-guards.test.ts pattern: in-memory transport, one
// server+client per test over a fresh temp scenesDir).
// ---------------------------------------------------------------------------
let scenesDir: string;
let server: McpServer;
let client: Client;

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function textOf(result: CallToolResult): string {
  return (result.content as Array<{ type: string; text?: string }>)
    .map((part) => part.text ?? "")
    .join("\n");
}

beforeEach(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v010-validation-"));
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v010-validation", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Seed a board with one primary space and one adapter. */
function seedBoard(spaceId = "page:validation"): Board {
  let board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Validation", status: "open" });
  board = addAdapter(board, {
    adapter_id: "adp:alpha",
    kind: "mcp",
    endpoint: "http://127.0.0.1:1",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  saveBoard(scenesDir, board);
  return board;
}

/** Seed a scene with one keyed node (the board is seeded separately). */
function seedScene(spaceId: string): Scene {
  const scene = addElement(createScene(spaceId), "nodes", {
    semantic_type: "concept",
    title: "Captura A1",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
  return scene;
}

// ---------------------------------------------------------------------------
// C1: addRelation — the relation-id grammar is the single source.
// ---------------------------------------------------------------------------

describe("v0.10 T3 C1: addRelation consults RELATION_ID_PATTERN (single grammar source)", () => {
  it("the generated relation id conforms to RELATION_ID_PATTERN (the grammar the generator must satisfy)", () => {
    let scene = makeScene("page:c1");
    scene = addNode(scene, "A1", "claim");
    scene = addNode(scene, "A2", "evidence");
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: nodeIdByKey(scene, "A2"),
      provenance: HUMAN,
    });
    const relation = scene.semantic_layer.relations[0];
    // The single grammar source: every generated id matches the pattern the
    // schema and the domain share (the generator is validated against it at
    // generation — a grammar drift fails at the source, never at finalize).
    expect(relation.relation_id).toMatch(RELATION_ID_PATTERN);
    expect(RELATION_ID_PATTERN.test(relation.relation_id)).toBe(true);
  });

  it("PRESERVE: addRelation still appends the record with its frozen shape", () => {
    let scene = makeScene("page:c1-preserve");
    scene = addNode(scene, "A1", "claim");
    scene = addNode(scene, "A2", "evidence");
    const before = scene.semantic_layer.relations.length;
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: nodeIdByKey(scene, "A2"),
      provenance: HUMAN,
      label: "A1 supports A2",
    });
    expect(scene.semantic_layer.relations).toHaveLength(before + 1);
    const relation = scene.semantic_layer.relations[before];
    expect(relation.rel_type).toBe("rel:evidence-for");
    expect(relation.label).toBe("A1 supports A2");
    expect(validateScene(scene).valid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// C2: _event_action — grammar BEFORE the exact-id pre-check.
// ---------------------------------------------------------------------------

describe("v0.10 T3 C2: _event_action validates the event_id grammar before the exact-id lookup", () => {
  it("a malformed event_id is invalid_input (never unknown_event)", async () => {
    seedBoard();
    for (const bad of ["not-an-event-id", "evt:UPPER", "evts:abc", "evt:", "event:abc"]) {
      const result = await call("_event_action", {
        event_id: bad,
        space_id: "page:validation",
        change_kind: "create",
        target: "B1",
        preview: "add a node",
        payload: CREATE_PAYLOAD,
      });
      expect(result.isError, `event_id '${bad}' must error`).toBe(true);
      // The documented contract: "grammar evt:<slug>; invalid_input
      // otherwise" — the grammar fires BEFORE the exact-id lookup, so a
      // malformed id never reaches the unknown_event branch.
      expect(textOf(result), `event_id '${bad}'`).toContain("invalid_input");
      expect(textOf(result), `event_id '${bad}'`).not.toContain("unknown_event");
    }
  });

  it("PRESERVE: a well-formed but unknown event id still errors unknown_event (the pre-check purpose)", async () => {
    seedBoard();
    const result = await call("_event_action", {
      event_id: "evt:ghost",
      space_id: "page:validation",
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      payload: CREATE_PAYLOAD,
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_event");
  });

  it("PRESERVE: a valid open event is still actioned (the happy path is unchanged)", async () => {
    seedBoard();
    seedScene("page:validation");
    let board = getBoard(scenesDir);
    board.events = [
      {
        event_id: "evt:valid",
        adapter_id: "adp:alpha",
        severity: "high",
        kind: "evk:task",
        summary: "needs a change",
        published_at: new Date().toISOString(),
        state: "open",
      },
    ];
    saveBoard(scenesDir, board);
    const result = await call("_event_action", {
      event_id: "evt:valid",
      space_id: "page:validation",
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      payload: CREATE_PAYLOAD,
    });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse(textOf(result)) as { event: { state: string } };
    expect(body.event.state).toBe("actioned");
  });
});

// ---------------------------------------------------------------------------
// C3: the board schema forbids proposal_id on non-actioned events (the
// if/then tightening — parent-approved 2026-12-22, option (a): the fix
// lives in core/schema/board.schema.json, within 0.3.0, no version bump;
// no valid producer writes the forbidden combination — publishEvent never
// sets proposal_id, actionEvent sets state + proposal_id atomically).
// ---------------------------------------------------------------------------

describe("v0.10 T3 C3: the board schema forbids proposal_id on non-actioned events", () => {
  /** A valid board (createBoard) carrying one hand-built event record. */
  function boardWithEvent(event: Record<string, unknown>): ReturnType<typeof createBoard> {
    const board = createBoard();
    board.events = [event as NonNullable<Board["events"]>[number]];
    return board;
  }

  /** A well-formed event record minus state/proposal_id (the pairing fields). */
  const baseEvent = {
    event_id: "evt:c3",
    adapter_id: "adp:alpha",
    severity: "low",
    kind: "evk:task",
    summary: "needs a change",
    published_at: "2026-01-01T00:00:00.000Z",
  };

  it("rejects a non-actioned event carrying proposal_id (open/batched/expired)", () => {
    for (const state of ["open", "batched", "expired"]) {
      const result = validateBoard(
        boardWithEvent({ ...baseEvent, state, proposal_id: "prp:abc" }),
      );
      expect(result.valid, `state '${state}' with proposal_id must be rejected`).toBe(false);
    }
  });

  it("PRESERVE: an actioned event with proposal_id still validates (the if/then pairing)", () => {
    const result = validateBoard(
      boardWithEvent({ ...baseEvent, state: "actioned", proposal_id: "prp:abc" }),
    );
    expect(result.valid, JSON.stringify(result.errors)).toBe(true);
  });

  it("PRESERVE: an actioned event WITHOUT proposal_id is still rejected (the existing then-clause)", () => {
    const result = validateBoard(boardWithEvent({ ...baseEvent, state: "actioned" }));
    expect(result.valid).toBe(false);
  });

  it("PRESERVE: a non-actioned event without proposal_id still validates", () => {
    for (const state of ["open", "batched", "expired"]) {
      const result = validateBoard(boardWithEvent({ ...baseEvent, state }));
      expect(result.valid, `state '${state}' without proposal_id`).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// C4: the schema covers agent_actions provenance_trace (the loop omission
// pinned here — the original loop lives outside the T3 surfaces).
// ---------------------------------------------------------------------------

describe("v0.10 T3 C4: the schema covers provenance_trace on agent_action records", () => {
  /** A scene with one pending proposal (the agent_action record). */
  function sceneWithProposal(): Scene {
    const scene = makeScene("page:c4");
    return proposeAction(scene, {
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
  }

  it("accepts a well-formed provenance_trace on an agent_action record", () => {
    const scene = sceneWithProposal();
    const action = scene.semantic_layer.agent_actions[0];
    action.provenance_trace = {
      source_kind: "proposal",
      source_id: action.proposal_id,
      created_at: "2026-01-01T00:00:00.000Z",
    };
    const result = validateScene(scene);
    expect(result.valid, JSON.stringify(result.errors)).toBe(true);
  });

  it("rejects a malformed provenance_trace on an agent_action record (the category the loop omitted)", () => {
    const malformed: unknown[] = [
      { source_kind: "robot", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "session", source_id: "prp:abc", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "manual", source_id: "ses:abc", created_at: "2026-01-01T00:00:00.000Z" },
      { source_kind: "manual", created_at: "not-a-date" },
    ];
    for (const trace of malformed) {
      const scene = sceneWithProposal();
      const action = scene.semantic_layer.agent_actions[0] as {
        provenance_trace?: unknown;
      };
      action.provenance_trace = trace;
      const result = validateScene(scene);
      expect(result.valid, `trace ${JSON.stringify(trace)} must be rejected`).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// C5: out-of-domain schema versions are rejected with the typed codes (the
// version-rejection loops pinned here with out-of-domain values — the
// original loops live outside the T3 surfaces).
// ---------------------------------------------------------------------------

describe("v0.10 T3 C5: out-of-domain schema versions are rejected (typed codes)", () => {
  // Out-of-domain values only (the C5 advisory: the old loops pinned
  // "0.9.0" — a plausible-looking version — instead of values that can
  // never be a contract version).
  const OUT_OF_DOMAIN = ["1.0.0", "nonsense", "", "0.1", "v6", "abc"];

  it("upgradeScene rejects every out-of-domain version with unsupported_schema_version", () => {
    const scene = makeScene("page:c5");
    for (const bad of OUT_OF_DOMAIN) {
      const candidate = { ...scene, schema_version: bad } as unknown as Scene;
      const thrown = captureThrow(() => upgradeScene(candidate));
      expectCode(thrown, "unsupported_schema_version", `upgradeScene('${bad}')`);
    }
  });

  it("validateScene rejects every out-of-domain version at /schema_version", () => {
    const scene = makeScene("page:c5-schema");
    for (const bad of OUT_OF_DOMAIN) {
      const result = validateScene({ ...scene, schema_version: bad });
      expect(result.valid, `version '${bad}' must be rejected`).toBe(false);
      expect(result.errors.some((error) => error.path === "/schema_version")).toBe(true);
    }
  });

  it("PRESERVE: the stored legacy versions still lift (0.1.0..0.6.0 -> 0.7.0)", () => {
    const scene = makeScene("page:c5-preserve");
    for (const legacy of ["0.1.0", "0.2.0", "0.3.0", "0.4.0", "0.5.0", "0.6.0"]) {
      const candidate = { ...scene, schema_version: legacy } as unknown as Scene;
      const upgraded = upgradeScene(candidate);
      expect(upgraded.schema_version).toBe("0.7.0");
    }
  });
});

// ---------------------------------------------------------------------------
// C6: validateProvenanceTrace mirrors the schema date_time binding.
// ---------------------------------------------------------------------------

describe("v0.10 T3 C6: validateProvenanceTrace validates created_at as a date-time (the schema mirror)", () => {
  it("rejects a non-date created_at with invalid_provenance_trace (the domain layer, not the schema)", () => {
    for (const bad of ["not-a-date", "yesterday", "2026-01-01", "2026-13-01T00:00:00Z", ""]) {
      const thrown = captureThrow(() =>
        validateProvenanceTrace({ source_kind: "manual", created_at: bad }),
      );
      expectCode(thrown, "invalid_provenance_trace", `created_at '${bad}'`);
    }
  });

  it("the builder path fails with invalid_provenance_trace (never the later invalid_scene)", () => {
    const scene = makeScene("page:c6");
    // The trace travels through the public builder: the domain guard fires
    // BEFORE the write (the old code passed the domain and failed at
    // finalize with the DIFFERENT invalid_scene code).
    const thrown = captureThrow(() =>
      addElement(
        scene,
        "nodes",
        { semantic_type: "concept", title: "n", provenance: HUMAN, key: "A1" },
        { source_kind: "manual", created_at: "not-a-date" },
      ),
    );
    expectCode(thrown, "invalid_provenance_trace", "addElement with a non-date trace");
  });

  it("PRESERVE: a valid ISO date-time created_at passes (every source_kind)", () => {
    const createdAt = "2026-01-01T00:00:00.000Z";
    expect(
      validateProvenanceTrace({ source_kind: "manual", created_at: createdAt }).created_at,
    ).toBe(createdAt);
    expect(
      validateProvenanceTrace({
        source_kind: "session",
        source_id: "ses:abc",
        created_at: createdAt,
      }).source_id,
    ).toBe("ses:abc");
    expect(
      validateProvenanceTrace({
        source_kind: "proposal",
        source_id: "prp:abc",
        created_at: createdAt,
      }).source_id,
    ).toBe("prp:abc");
    expect(
      validateProvenanceTrace({
        source_kind: "command",
        source_id: "cmd:relation-added",
        created_at: createdAt,
      }).source_id,
    ).toBe("cmd:relation-added");
  });

  it("PRESERVE: a non-string created_at stays invalid_provenance_trace", () => {
    const thrown = captureThrow(() =>
      validateProvenanceTrace({ source_kind: "manual", created_at: 42 }),
    );
    expectCode(thrown, "invalid_provenance_trace", "created_at 42");
  });
});

// ---------------------------------------------------------------------------
// C7: the crystallization evidence observed_at is a date-time at the domain.
// ---------------------------------------------------------------------------

describe("v0.10 T3 C7: crystallization observed_at is validated as a date-time at the domain layer", () => {
  /** A scene with two nodes and one typed relation (the promotion target). */
  function sceneWithRelation(): { scene: Scene; relationId: string } {
    let scene = makeScene("page:c7");
    scene = addNode(scene, "A1", "claim");
    scene = addNode(scene, "A2", "evidence");
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: nodeIdByKey(scene, "A2"),
      provenance: HUMAN,
    });
    return { scene, relationId: scene.semantic_layer.relations[0].relation_id };
  }

  it("validateCrystallizationEvidenceEntry rejects a non-date observed_at with invalid_crystallization_evidence", () => {
    for (const bad of ["yesterday", "not-a-date", "2026-01-01"]) {
      const thrown = captureThrow(() =>
        validateCrystallizationEvidenceEntry({ command_id: "clog:x", observed_at: bad }),
      );
      expectCode(thrown, "invalid_crystallization_evidence", `observed_at '${bad}'`);
    }
  });

  it("validateCrystallizationRecord rejects a non-date observed_at through the entry guard", () => {
    const thrown = captureThrow(() =>
      validateCrystallizationRecord({
        crystallized_at: "2026-01-01T00:00:00.000Z",
        evidence: [{ command_id: "clog:x", observed_at: "yesterday" }],
        state: "crystal",
      }),
    );
    expectCode(thrown, "invalid_crystallization_evidence", "record with a non-date observed_at");
  });

  it("the promotion path fails with invalid_crystallization_evidence (never the later invalid_scene)", () => {
    const { scene, relationId } = sceneWithRelation();
    const thrown = captureThrow(() =>
      crystallizeRelation(scene, {
        relation_id: relationId,
        evidence: [{ command_id: "clog:x", observed_at: "yesterday" }],
      }),
    );
    expectCode(thrown, "invalid_crystallization_evidence", "crystallizeRelation with a non-date observed_at");
  });

  it("PRESERVE: a valid ISO observed_at passes and absent stays absent", () => {
    const entry = validateCrystallizationEvidenceEntry({
      command_id: "clog:x",
      observed_at: "2025-12-31T00:00:00.000Z",
    });
    expect(entry.observed_at).toBe("2025-12-31T00:00:00.000Z");
    const bare = validateCrystallizationEvidenceEntry({ command_id: "clog:y" });
    expect("observed_at" in bare).toBe(false);
  });

  it("PRESERVE: a blank observed_at stays invalid_crystallization_evidence", () => {
    const thrown = captureThrow(() =>
      validateCrystallizationEvidenceEntry({ command_id: "clog:x", observed_at: "  " }),
    );
    expectCode(thrown, "invalid_crystallization_evidence", "blank observed_at");
  });
});

// ---------------------------------------------------------------------------
// C8: validateCrystallizationRecord is wired into the production path.
// ---------------------------------------------------------------------------

describe("v0.10 T3 C8: the stamped crystallization record round-trips through validateCrystallizationRecord", () => {
  it("the record crystallizeRelation stamps passes the canonical record guard (the write path uses the read guard)", () => {
    let scene = makeScene("page:c8");
    scene = addNode(scene, "A1", "claim");
    scene = addNode(scene, "A2", "evidence");
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIdByKey(scene, "A1"),
      target: nodeIdByKey(scene, "A2"),
      provenance: HUMAN,
    });
    const relationId = scene.semantic_layer.relations[0].relation_id;
    const next = crystallizeRelation(scene, {
      relation_id: relationId,
      evidence: [
        { command_id: "clog:aaaa-bbbb" },
        { command_id: "clog:cccc-dddd", observed_at: "2025-12-31T00:00:00.000Z" },
      ],
    });
    const relation = next.semantic_layer.relations.find((r) => r.relation_id === relationId);
    expect(relation?.crystallization).toBeDefined();
    // The production path validates the stamped record with the SAME guard
    // the reads use (validateCrystallizationRecord — the wired-in canonical
    // validator): the round-trip is lossless.
    const validated = validateCrystallizationRecord(relation!.crystallization);
    expect(validated).toEqual(relation!.crystallization);
    expect(validated.state).toBe("crystal");
    expect(validated.evidence).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// C9: validateLogDocument respects the stored schema_version.
// ---------------------------------------------------------------------------

describe("v0.10 T3 C9: the command log respects the stored schema_version", () => {
  /** A valid stored entry (the frozen per-entry contract). */
  function storedEntry(commandId: string): CommandLogEntry {
    return {
      command_id: commandId,
      kind: "cmd:relation-added",
      actor: "operator",
      payload: { relation_id: "relrec:x" },
      recorded_at: "2026-01-01T00:00:00.000Z",
    };
  }

  function writeLog(schemaVersion: unknown, entries: CommandLogEntry[]): void {
    writeFileSync(
      commandLogFilePath(scenesDir),
      JSON.stringify({ schema_version: schemaVersion, entries }),
      "utf8",
    );
  }

  function readStoredVersion(): unknown {
    const parsed = JSON.parse(readFileSync(commandLogFilePath(scenesDir), "utf8")) as {
      schema_version: unknown;
    };
    return parsed.schema_version;
  }

  it("a foreign stored version survives the first append (never relabeled to 0.1.0)", () => {
    writeLog("0.2.0", [storedEntry("clog:one")]);
    recordCommand(scenesDir, { kind: "cmd:test", actor: "operator", payload: {} });
    expect(readStoredVersion()).toBe("0.2.0");
  });

  it("a foreign stored version survives the compaction rewrite", () => {
    writeLog("9.9.9", [
      storedEntry("clog:one"),
      storedEntry("clog:two"),
      storedEntry("clog:three"),
    ]);
    const result = compactCommandLog(scenesDir, { keep: 1 });
    expect(result.removed).toBe(2);
    expect(readStoredVersion()).toBe("9.9.9");
  });

  it("PRESERVE: a missing log file is created as the 0.1.0 envelope", () => {
    recordCommand(scenesDir, { kind: "cmd:test", actor: "operator", payload: {} });
    expect(readStoredVersion()).toBe("0.1.0");
  });

  it("PRESERVE: a stored 0.1.0 log stays 0.1.0", () => {
    writeLog("0.1.0", [storedEntry("clog:one")]);
    recordCommand(scenesDir, { kind: "cmd:test", actor: "operator", payload: {} });
    expect(readStoredVersion()).toBe("0.1.0");
  });

  it("PRESERVE: a non-string stored version defaults to the frozen 0.1.0 envelope", () => {
    writeLog(42, [storedEntry("clog:one")]);
    recordCommand(scenesDir, { kind: "cmd:test", actor: "operator", payload: {} });
    expect(readStoredVersion()).toBe("0.1.0");
  });
});

// ---------------------------------------------------------------------------
// B5: sweepExpired single-sourcing — the scheduler reuses the canonical sweep.
// ---------------------------------------------------------------------------

describe("v0.10 T3 B5: the scheduler reuses the canonical events.ts sweep (single source)", () => {
  /** A board with one adapter and the given events (pure — no store needed). */
  function boardWithEvents(events: Board["events"]): Board {
    let board = createBoard();
    board = addAdapter(board, {
      adapter_id: "adp:alpha",
      kind: "mcp",
      endpoint: "http://127.0.0.1:1",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    board.events = events;
    return board;
  }

  function batchedEvent(eventId: string, publishedAt: string) {
    return {
      event_id: eventId,
      adapter_id: "adp:alpha",
      severity: "low" as const,
      kind: "evk:task",
      summary: "batched",
      published_at: publishedAt,
      state: "batched" as const,
    };
  }

  it("TTL boundary: an event exactly EVENT_TTL_BATCHED_MS old is NOT expired (strict >)", () => {
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const exactlyOld = batchedEvent(
      "evt:old",
      new Date(now - EVENT_TTL_BATCHED_MS).toISOString(),
    );
    const board = boardWithEvents([exactlyOld]);
    // The sweep runs inside the evt: path (the T2 B5 behavior) — the event
    // at EXACTLY the TTL age is not past it (the strict inequality).
    const next = setPriority(board, { entity_id: "evt:old", priority: "realtime" }, now);
    const event = next.events?.find((e) => e.event_id === "evt:old");
    expect(event?.state).toBe("batched");
  });

  it("TTL boundary: an event one millisecond past the TTL IS expired", () => {
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const pastTtl = batchedEvent(
      "evt:old",
      new Date(now - EVENT_TTL_BATCHED_MS - 1).toISOString(),
    );
    const board = boardWithEvents([pastTtl]);
    // Setting the priority of the expired event itself: the sweep expires it
    // first (expiry wins), then the state guard errors invalid_event_state.
    let thrown: unknown;
    try {
      setPriority(board, { entity_id: "evt:old", priority: "realtime" }, now);
    } catch (error) {
      thrown = error;
    }
    expect(thrown, "the expired event must error").toBeDefined();
    expect((thrown as { code?: string }).code).toBe("invalid_event_state");
    // And through a DIFFERENT event (the sweep still runs):
    const fresh = boardWithEvents([
      pastTtl,
      { ...batchedEvent("evt:fresh", new Date(now).toISOString()), state: "open" as const, severity: "high" as const },
    ]);
    const next = setPriority(fresh, { entity_id: "evt:fresh", priority: "realtime" }, now);
    expect(next.events?.find((e) => e.event_id === "evt:old")?.state).toBe("expired");
  });

  it("an invalid published_at never expires the event (the NaN comparison is honest, never a guess)", () => {
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const board = boardWithEvents([batchedEvent("evt:weird", "garbage")]);
    const next = setPriority(board, { entity_id: "evt:weird", priority: "realtime" }, now);
    expect(next.events?.find((e) => e.event_id === "evt:weird")?.state).toBe("batched");
  });

  it("EQUIVALENCE: the reused sweep expires the same events as the canonical publishEvent sweep (same board + clock)", () => {
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const oldEvent = batchedEvent("evt:old", new Date(now - EVENT_TTL_BATCHED_MS - 1).toISOString());
    const freshEvent = {
      ...batchedEvent("evt:fresh", new Date(now).toISOString()),
      state: "open" as const,
      severity: "high" as const,
    };
    // The canonical path: publishEvent sweeps before the append.
    const canonical = publishEvent(
      boardWithEvents([oldEvent, freshEvent]),
      { adapter_id: "adp:alpha", severity: "high", kind: "evk:task", summary: "new" },
      now,
    );
    // The reused path: setPriority on the evt: branch sweeps before the guard.
    const reused = setPriority(
      boardWithEvents([oldEvent, freshEvent]),
      { entity_id: "evt:fresh", priority: "realtime" },
      now,
    );
    // Equivalence: the same events expired through both paths (the canonical
    // board carries the appended event too — compare the two pre-existing
    // records only).
    const stateOf = (board: Board, eventId: string): string =>
      (board.events ?? []).find((e) => e.event_id === eventId)?.state ?? "<missing>";
    expect(stateOf(canonical, "evt:old")).toBe("expired");
    expect(stateOf(canonical, "evt:fresh")).toBe("open");
    expect(stateOf(reused, "evt:old")).toBe(stateOf(canonical, "evt:old"));
    expect(stateOf(reused, "evt:fresh")).toBe(stateOf(canonical, "evt:fresh"));
  });

  it("PRESERVE: the canonical sweep predicate is unchanged (EVENT_ID_PATTERN still gates the evt: dispatch)", () => {
    // The single-sourcing must not change the grammar gate: a non-evt id
    // never reaches the sweep (the dispatch is the grammar gate).
    const board = boardWithEvents([]);
    let thrown: unknown;
    try {
      setPriority(board, { entity_id: "hnd:ghost", priority: "realtime" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown, "an unknown handoff must error").toBeDefined();
    expect((thrown as { code?: string }).code).toBe("unknown_handoff");
    expect(EVENT_ID_PATTERN.test("evt:abc")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// v0.10 T6: the three T3 review advisories (Log L6) routed to the pin sweep.
// ---------------------------------------------------------------------------

describe("v0.10 T6 T3-advisory R3-DATE-TIME-MIRROR-STRICTNESS: the mirror/schema date-time boundary", () => {
  // The domain mirror (isIsoDateTime, behind validateProvenanceTrace) and the
  // schema `date_time` binding (ajv-formats) AGREE on the FORMAT (both reject
  // a missing seconds, an hour-24, a missing timezone, a single-digit
  // month/day, month 13). The one boundary divergence is CALENDAR validity:
  // the mirror's Date.parse sanity check CLAMPS an impossible day (Feb 30,
  // Feb 29 in a non-leap year, Apr 31) to a valid date, so the mirror ACCEPTS
  // it; the schema's calendar check REJECTS it. The schema is the final
  // authority at finalize: such a value passes the domain guard but can never
  // be stored (the write gate is unchanged — the T3 C6 comment's contract).
  function sceneWithTraceCreatedAt(created: string): Scene {
    const scene = createScene("page:dt-boundary");
    const withEl = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "n",
      provenance: HUMAN,
      key: "A1",
    });
    (withEl.semantic_layer.nodes[0] as { provenance_trace?: unknown }).provenance_trace = {
      source_kind: "manual",
      created_at: created,
    };
    return withEl;
  }

  it("the mirror and the schema AGREE on well-formed date-times (both accept)", () => {
    for (const ok of [
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00+05:30",
      "2024-02-29T00:00:00Z", // a real leap day
    ]) {
      expect(validateProvenanceTrace({ source_kind: "manual", created_at: ok }), ok).toBeDefined();
      expect(validateScene(sceneWithTraceCreatedAt(ok)).valid, ok).toBe(true);
    }
  });

  it("the mirror and the schema AGREE on malformed formats (both reject)", () => {
    for (const bad of [
      "2026-01-01T00:00Z", // no seconds
      "2026-01-01T24:00:00Z", // hour 24
      "2026-01-01T00:00:00", // no timezone
      "2026-13-01T00:00:00Z", // month 13
    ]) {
      let thrown: unknown;
      try {
        validateProvenanceTrace({ source_kind: "manual", created_at: bad });
      } catch (error) {
        thrown = error;
      }
      expect((thrown as { code?: string }).code, bad).toBe("invalid_provenance_trace");
      expect(validateScene(sceneWithTraceCreatedAt(bad)).valid, bad).toBe(false);
    }
  });

  it("the boundary divergence: an impossible calendar day passes the mirror but the schema rejects it (final authority)", () => {
    for (const impossible of [
      "2026-02-30T00:00:00Z",
      "2026-02-29T00:00:00Z", // 2026 is not a leap year
      "2026-04-31T00:00:00Z",
    ]) {
      // The mirror ACCEPTS (Date.parse clamps the impossible day) — the
      // domain guard passes it.
      expect(validateProvenanceTrace({ source_kind: "manual", created_at: impossible }), impossible).toBeDefined();
      // The schema REJECTS it (the calendar check) — invalid_scene at the
      // write gate: the value can never be stored (the schema is final).
      expect(validateScene(sceneWithTraceCreatedAt(impossible)).valid, impossible).toBe(false);
    }
  });
});

describe("v0.10 T6 T3-advisory R3-EVENT-STATE-ELSE-EDGE: the board_event else-clause cannot reject a valid shape", () => {
  function boardWithEvent(event: Record<string, unknown>): Board {
    const board = createBoard();
    board.events = [event as NonNullable<Board["events"]>[number]];
    return board;
  }
  const baseEvent = {
    event_id: "evt:edge",
    adapter_id: "adp:alpha",
    severity: "low",
    kind: "evk:task",
    summary: "s",
    published_at: "2026-01-01T00:00:00.000Z",
  };

  it("a state-less event is rejected by the required-state rule — with AND without proposal_id alike (the else-clause ban is not the differentiator)", () => {
    // No state, no proposal_id: the else-clause `not: required proposal_id`
    // PASSES, but the top-level `required: [..., "state"]` rejects it.
    expect(validateBoard(boardWithEvent({ ...baseEvent })).valid).toBe(false);
    // No state, WITH proposal_id: rejected the same way (the missing state is
    // the cause — both state-less shapes fail identically, so the else-clause
    // proposal_id ban is not what rejects a state-less record).
    expect(validateBoard(boardWithEvent({ ...baseEvent, proposal_id: "prp:abc" })).valid).toBe(false);
  });

  it("the else-clause cannot reject a previously valid shape: every valid stateful event still validates", () => {
    // Non-actioned without proposal_id (the else-clause passes).
    for (const state of ["open", "batched", "expired"]) {
      expect(validateBoard(boardWithEvent({ ...baseEvent, state })).valid, state).toBe(true);
    }
    // Actioned with proposal_id (the then-clause).
    expect(
      validateBoard(boardWithEvent({ ...baseEvent, state: "actioned", proposal_id: "prp:abc" })).valid,
    ).toBe(true);
  });
});

describe("v0.10 T6 T3-advisory R3-LOG-VERSION-NO-GATE: the log schema_version is a trust boundary, not a gate", () => {
  // DECISION (delegated to the writer): DOCUMENT the trust boundary rather
  // than add a known-version rejection gate. The C9 discipline RESPECTS a
  // stored version (a foreign log is never relabeled); a rejection gate would
  // contradict that (it would refuse to read a foreign log the contract says
  // to respect). The envelope `schema_version` is informational metadata; the
  // real integrity contract is the per-entry shape (`assertValidEntry`), which
  // every read enforces regardless of the envelope version.
  function writeForeignLog(): void {
    writeFileSync(
      commandLogFilePath(scenesDir),
      JSON.stringify({
        schema_version: "99.0.0",
        entries: [
          {
            command_id: "clog:one",
            kind: "cmd:test",
            actor: "operator",
            payload: {},
            recorded_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );
  }

  it("a foreign-version log is readable (the read path does not gate on schema_version)", () => {
    writeForeignLog();
    const result = listCommands(scenesDir, { limit: 10 });
    expect(result.total).toBe(1);
    expect(result.entries[0].command_id).toBe("clog:one");
  });

  it("the foreign version is preserved on the next append (the C9 discipline, the trust boundary)", () => {
    writeForeignLog();
    recordCommand(scenesDir, { kind: "cmd:test2", actor: "operator", payload: {} });
    const parsed = JSON.parse(readFileSync(commandLogFilePath(scenesDir), "utf8")) as {
      schema_version: string;
    };
    expect(parsed.schema_version).toBe("99.0.0");
  });
});