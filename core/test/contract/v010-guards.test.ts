/**
 * v0.10 T2 contract: read-path guards (odd/tasks/fathom-core-v0.10.md T2,
 * S3-S4) — the jump-queue bugs B1-B5 plus the A5 ordering fix routed here by
 * the parent (the T1 file escalated A5: the fix lives in
 * core/src/provenance.ts, outside the T1 surfaces).
 *
 * Every fix is pinned here test-first (RED observed before the fix landed):
 *
 * - A5 (buildSceneHistory ordering): the sort used
 *   `created_at.localeCompare` — locale-dependent and non-deterministic
 *   across environments. The fix is a deterministic comparator: created_at
 *   compared by code point, then record_id for a stable total order when
 *   timestamps are equal. Pinned as a FIXED expected order, independent of
 *   the collection order (the in-process ICU locale cannot be switched, so
 *   locale-independence is structural — no localeCompare — plus the fixed
 *   order pin; the old code keeps collection order for equal timestamps and
 *   fails the tie-break pin).
 * - B1 (_scene_history spine matcher): the payload dereference threw on a
 *   null payload. The fix is null-safe: a null/absent payload matches no
 *   payload reference and never throws. Pinned through the pure domain
 *   (buildSceneHistory is the public API; the MCP read path validates the
 *   payload shape, so a null payload is only reachable here).
 * - B2 (_priority_set prp: pre-check): one corrupt scene file aborted the
 *   whole scan (getScene unguarded). The fix skips-and-reports per scene:
 *   the scan completes over the readable scenes, the skipped scenes are
 *   reported (additive `skipped_scenes` output on success; the
 *   unknown_proposal message when the proposal is not found among the
 *   readable scenes). Pinned deterministically through the corrupt-only
 *   scan (the old code leaks the raw store error; the new code completes
 *   the scan and reports unknown_proposal + the skipped scene).
 * - B3 (0.4.0 upgrade lift): the lift dereferenced `semantic_layer` without
 *   a shape check — a stored legacy scene lacking the layer crashed with a
 *   raw TypeError. The fix guards the dereference; the malformed scene is
 *   then rejected by the v0.6 schema gate with the TYPED invalid_scene
 *   error (the existing convention for legacy-shaped scenes that fail the
 *   schema — the lift never fabricates the missing structure: absence stays
 *   absence, the no-backfill discipline). Pinned: a layer-less legacy scene
 *   fails with the typed error, never a native TypeError.
 * - B4 (recordCommand): a non-cloneable payload leaked the native untyped
 *   DataCloneError. The fix maps it to the typed invalid_input code — and
 *   the clone runs in the validation phase, BEFORE any filesystem access
 *   (the frozen convention: an invalid payload never creates or touches the
 *   log). Pinned: typed error + the absent scenesDir is not created.
 * - B5 (setPriority evt: path): the lazy expiration sweep never ran on the
 *   priority-set path (the other event mutations sweep inside the domain).
 *   The fix runs the sweep before the lookup/state guard (the actionEvent
 *   precedent — expiry wins), and the MCP layer records each transition as
 *   cmd:event-expired (the _event_publish/_event_action discipline). Pinned
 *   at the domain (an expired event is swept when its priority is set; the
 *   classification of the expired event itself errors invalid_event_state)
 *   and through _priority_set (the sweep persists + the transition is
 *   recorded).
 *
 * S4 discipline: the ADR 0005 proposal→decision gate is untouched; the frozen
 * 40-tool surface keeps exact input properties and annotations (the v0.9 MCP
 * suite pins them; this file only exercises behavior — the additive
 * `skipped_scenes` output field is the only output change, and it is present
 * only when the scan skipped a scene).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  EVENT_TTL_BATCHED_MS,
  addAdapter,
  addElement,
  buildSceneHistory,
  commandLogFilePath,
  createBoard,
  createScene,
  FathomValidationError,
  getBoard,
  listCommands,
  proposeAction,
  recordCommand,
  saveBoard,
  saveScene,
  sceneFilePath,
  setPriority,
  upgradeScene,
  type Board,
  type CommandLogEntry,
  type Scene,
} from "../../src/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

/** A valid `create` proposal payload (the _scene_propose shape). */
const CREATE_PAYLOAD = {
  category: "nodes",
  input: {
    semantic_type: "concept",
    title: "Proposed node",
    provenance: HUMAN,
    key: "B1",
  },
} as const;

// ---------------------------------------------------------------------------
// MCP harness (the v010-atomicity.test.ts pattern: in-memory transport, one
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

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

beforeEach(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v010-guards-"));
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v010-guards", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Seed a board with one primary space and one adapter. */
function seedBoard(spaceId = "page:guards"): Board {
  let board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Guards", status: "open" });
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

/** Seed a scene with one keyed node. */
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

/** Seed a scene with one PENDING proposal and return its id. */
function seedPendingProposal(spaceId: string): string {
  let scene = seedScene(spaceId);
  scene = proposeAction(scene, {
    change_kind: "create",
    target: "B1",
    preview: "add a node",
    origin: "agent:architect",
    payload: CREATE_PAYLOAD,
  });
  saveScene(scenesDir, scene);
  return scene.semantic_layer.agent_actions[0].proposal_id;
}

// ---------------------------------------------------------------------------
// A5: buildSceneHistory ordering — deterministic (code point + record_id
// tie-break), fixed expected order, independent of the collection order.
// ---------------------------------------------------------------------------

/**
 * A scene with four nodes carrying FIXED ids and timestamps: the collection
 * order (zeta, alpha, mid, beta) deliberately differs from the expected
 * chronological order, and mid/zeta share a timestamp (the tie-break case).
 */
function historyScene(): Scene {
  let scene = createScene("page:history");
  scene = addElement(scene, "nodes", { semantic_type: "concept", title: "Zeta", provenance: HUMAN, key: "A1" });
  scene = addElement(scene, "nodes", { semantic_type: "concept", title: "Alpha", provenance: HUMAN, key: "A2" });
  scene = addElement(scene, "nodes", { semantic_type: "concept", title: "Mid", provenance: HUMAN, key: "A3" });
  scene = addElement(scene, "nodes", { semantic_type: "concept", title: "Beta", provenance: HUMAN, key: "A4" });
  const nodes = scene.semantic_layer.nodes;
  nodes[0].id = "el:zeta";
  nodes[0].created_at = "2024-03-01T00:00:00.000Z";
  nodes[1].id = "el:alpha";
  nodes[1].created_at = "2024-01-01T00:00:00.000Z";
  nodes[2].id = "el:mid";
  nodes[2].created_at = "2024-03-01T00:00:00.000Z";
  nodes[3].id = "el:beta";
  nodes[3].created_at = "2024-02-01T00:00:00.000Z";
  return scene;
}

/** The fixed expected order: chronological, record_id tie-break on ties. */
const FIXED_HISTORY_ORDER = ["el:alpha", "el:beta", "el:mid", "el:zeta"];

describe("v0.10 T2 A5: buildSceneHistory orders deterministically (code point + record_id tie-break)", () => {
  it("orders by created_at then record_id — the fixed expected order", () => {
    const history = buildSceneHistory(historyScene(), []);
    expect(history.entries.map((entry) => entry.record_id)).toEqual(FIXED_HISTORY_ORDER);
    expect(history.total).toBe(4);
  });

  it("the order is independent of the collection order (a stable total order)", () => {
    // A different collection permutation (zeta, beta, mid, alpha): the same
    // fixed expected order. The old localeCompare sort kept the COLLECTION
    // order for the equal mid/zeta timestamps (zeta first), so this order
    // diverged from the fixed one.
    const shuffled = historyScene();
    const [zeta, alpha, mid, beta] = shuffled.semantic_layer.nodes;
    shuffled.semantic_layer.nodes = [zeta, beta, mid, alpha];
    const history = buildSceneHistory(shuffled, []);
    expect(history.entries.map((entry) => entry.record_id)).toEqual(FIXED_HISTORY_ORDER);
  });

  it("PRESERVE: distinct timestamps still order oldest-first (chronological)", () => {
    const scene = historyScene();
    // All distinct timestamps: the chronological order is the collection
    // order here (the old code agreed on this case).
    const nodes = scene.semantic_layer.nodes;
    nodes[0].created_at = "2024-04-01T00:00:00.000Z"; // zeta
    nodes[1].created_at = "2024-01-01T00:00:00.000Z"; // alpha
    nodes[2].created_at = "2024-02-01T00:00:00.000Z"; // mid
    nodes[3].created_at = "2024-03-01T00:00:00.000Z"; // beta
    const history = buildSceneHistory(scene, []);
    expect(history.entries.map((entry) => entry.record_id)).toEqual([
      "el:alpha",
      "el:mid",
      "el:beta",
      "el:zeta",
    ]);
  });
});

// ---------------------------------------------------------------------------
// B1: buildSceneHistory is null-safe on the command payload (the spine
// matcher never dereferences a null payload).
// ---------------------------------------------------------------------------
describe("v0.10 T2 B1: the _scene_history spine matcher is null-safe on the payload", () => {
  it("a command entry with a null payload renders without throwing (trace links still resolve)", () => {
    let scene = createScene("page:spine");
    scene = addElement(
      scene,
      "nodes",
      { semantic_type: "concept", title: "Traced", provenance: HUMAN, key: "A1" },
      {
        source_kind: "command",
        source_id: "clog:null-payload",
        created_at: "2024-01-01T00:00:00.000Z",
      },
    );
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "Plain", provenance: HUMAN, key: "A2" });
    scene.semantic_layer.nodes[0].id = "el:traced";
    scene.semantic_layer.nodes[1].id = "el:plain";

    const entries: CommandLogEntry[] = [
      {
        command_id: "clog:null-payload",
        kind: "cmd:relate",
        actor: "operator",
        // The defect: a null payload (a hand-edited log; the pure domain
        // never trusts its input — the MCP read path validates the shape).
        payload: null as unknown as Record<string, unknown>,
        recorded_at: "2024-01-02T00:00:00.000Z",
      },
      {
        command_id: "clog:ok",
        kind: "cmd:relate",
        actor: "operator",
        payload: { source: "el:plain" },
        recorded_at: "2024-01-03T00:00:00.000Z",
      },
    ];

    // B1: renders without throwing.
    const history = buildSceneHistory(scene, entries);
    expect(history.total).toBe(2);
    const traced = history.entries.find((entry) => entry.record_id === "el:traced")!;
    const plain = history.entries.find((entry) => entry.record_id === "el:plain")!;
    // The null-payload entry still links through the trace reference.
    expect(traced.commands).toEqual([
      {
        command_id: "clog:null-payload",
        kind: "cmd:relate",
        recorded_at: "2024-01-02T00:00:00.000Z",
      },
    ]);
    // The null-payload entry matches NO payload reference; the healthy entry
    // links through payload.source.
    expect(plain.commands).toEqual([
      {
        command_id: "clog:ok",
        kind: "cmd:relate",
        recorded_at: "2024-01-03T00:00:00.000Z",
      },
    ]);
  });
});

// ---------------------------------------------------------------------------
// B2: the _priority_set prp: pre-check scan skips-and-reports a corrupt
// scene instead of aborting the whole scan.
// ---------------------------------------------------------------------------
describe("v0.10 T2 B2: the prp: pre-check scan survives a corrupt scene (skip-and-report)", () => {
  it("a corrupt-only scan completes: unknown_proposal (not the raw store error), the skipped scene is reported", async () => {
    seedBoard();
    // The only scene is corrupt: the old code aborted the scan with the raw
    // store error (invalid_json); the fixed code skips it, completes the
    // scan and reports the typed unknown_proposal + the skipped scene.
    writeFileSync(sceneFilePath(scenesDir, "page:bad"), "{ not json", "utf8");

    const result = await call("_priority_set", {
      entity_id: "prp:ghost",
      priority: "soft",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("unknown_proposal");
    expect(text).not.toContain("invalid_json");
    expect(text).toContain("page:bad");
  });

  it("a corrupt scene among good ones does not abort the scan: the proposal resolves and the skip is reported (additive output)", async () => {
    seedBoard();
    const proposalId = seedPendingProposal("page:good");
    writeFileSync(sceneFilePath(scenesDir, "page:bad"), "{ not json", "utf8");

    const result = await call("_priority_set", {
      entity_id: proposalId,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{
      entity_id: string;
      priority: string;
      command_id?: string;
      skipped_scenes?: string[];
    }>(result);
    expect(body.command_id).toMatch(/^clog:/);
    // The skipped scene is reported (additive output, present when the scan
    // skipped something).
    expect(body.skipped_scenes).toContain("page:bad");
    // The committed change: the registry entry + the strict log record.
    const board = getBoard(scenesDir);
    expect(board.proposal_priorities).toEqual([
      { proposal_id: proposalId, priority: "realtime", set_at: expect.any(String) },
    ]);
    const log = listCommands(scenesDir, { kind: "cmd:priority-set", limit: 10 });
    expect(log.total).toBe(1);
  });

  it("PRESERVE: a clean scan succeeds without the skipped_scenes field; an unknown prp: errors unknown_proposal without the skip suffix", async () => {
    seedBoard();
    const proposalId = seedPendingProposal("page:good");

    const ok = await call("_priority_set", {
      entity_id: proposalId,
      priority: "soft",
      actor: "operator",
    });
    expect(ok.isError).toBeFalsy();
    const body = jsonOf<{ command_id?: string; skipped_scenes?: string[] }>(ok);
    expect(body.command_id).toMatch(/^clog:/);
    // No skip happened: the additive field is absent (the truncated-only
    // convention).
    expect("skipped_scenes" in body).toBe(false);

    const unknown = await call("_priority_set", {
      entity_id: "prp:ghost",
      priority: "soft",
      actor: "operator",
    });
    expect(unknown.isError).toBe(true);
    const text = textOf(unknown);
    expect(text).toContain("unknown_proposal");
    expect(text).not.toContain("skipped");
  });
});

// ---------------------------------------------------------------------------
// B3: the upgrade lift guards the semantic_layer dereference — a layer-less
// legacy scene fails with the TYPED invalid_scene error, never a raw
// TypeError (the lift never fabricates the missing structure).
// ---------------------------------------------------------------------------
describe("v0.10 T2 B3: the 0.4.0 lift shape-guards semantic_layer (typed error, never a raw TypeError)", () => {
  it("a legacy 0.3.0 scene without semantic_layer fails with the typed invalid_scene error", () => {
    const layerless = {
      scene_id: "scene:layerless",
      schema_version: "0.3.0",
      space_id: "page:layerless",
      visual_layer: {},
    } as unknown as Scene;
    let error: unknown;
    try {
      upgradeScene(layerless);
    } catch (caught) {
      error = caught;
    }
    // B3: the typed error (the old code threw a native TypeError on the
    // unguarded dereference).
    expect(error).toBeInstanceOf(FathomValidationError);
    expect((error as FathomValidationError).code).toBe("invalid_scene");
  });

  it("a legacy 0.1.0 scene with a null semantic_layer fails with the typed invalid_scene error", () => {
    const nullLayer = {
      scene_id: "scene:null-layer",
      schema_version: "0.1.0",
      space_id: "page:null-layer",
      visual_layer: {},
      semantic_layer: null,
    } as unknown as Scene;
    let error: unknown;
    try {
      upgradeScene(nullLayer);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(FathomValidationError);
    expect((error as FathomValidationError).code).toBe("invalid_scene");
  });

  it("PRESERVE: a well-formed legacy scene still lifts (relations and ui_surfaces added empty, content preserved)", () => {
    let scene = seedScene("page:lift");
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "Legacy node", provenance: HUMAN, key: "A2" });
    const { relations: _relations, ui_surfaces: _ui, ...semanticLayer } = scene.semantic_layer;
    const legacy = {
      ...scene,
      schema_version: "0.3.0",
      semantic_layer: semanticLayer,
    } as unknown as Scene;
    const upgraded = upgradeScene(legacy);
    expect(upgraded.schema_version).toBe("0.7.0");
    expect(upgraded.semantic_layer.relations).toEqual([]);
    expect(upgraded.semantic_layer.ui_surfaces).toEqual([]);
    expect(upgraded.semantic_layer.nodes).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// B4: recordCommand maps a non-cloneable payload to the typed error — in
// the validation phase, BEFORE any filesystem access.
// ---------------------------------------------------------------------------
describe("v0.10 T2 B4: recordCommand maps a non-cloneable payload to a typed error (no native DataCloneError leak)", () => {
  it("a payload carrying a function errors the typed invalid_input code and never touches the filesystem", () => {
    const parent = mkdtempSync(join(tmpdir(), "fathom-v010-guards-b4-"));
    const absentDir = join(parent, "absent-scenes");
    try {
      let error: unknown;
      try {
        recordCommand(absentDir, {
          kind: "cmd:test",
          actor: "operator",
          payload: { fn: () => 1 },
        });
      } catch (caught) {
        error = caught;
      }
      // B4: the typed error (the old code leaked the native untyped
      // DataCloneError from the deep copy inside the lock).
      expect(error).toBeInstanceOf(FathomValidationError);
      expect((error as FathomValidationError).code).toBe("invalid_input");
      expect(String((error as Error).message)).toContain("cloneable");
      // Validation before filesystem access: the absent directory is NOT
      // created (the old code mkdir'd before the clone threw).
      expect(existsSync(absentDir)).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("PRESERVE: a cloneable payload still records (deep copy — later caller mutation cannot rewrite stored history)", () => {
    const payload = { source: "el:a" };
    const entry = recordCommand(scenesDir, {
      kind: "cmd:test",
      actor: "operator",
      payload,
    });
    expect(entry.command_id).toMatch(/^clog:/);
    payload.source = "el:mutated";
    const log = listCommands(scenesDir, { limit: 10 });
    expect(log.total).toBe(1);
    expect(log.entries[0].payload).toEqual({ source: "el:a" });
  });
});

// ---------------------------------------------------------------------------
// B5: setPriority runs the lazy expiration sweep on the evt: path (the
// actionEvent precedent — expiry wins), and _priority_set records each
// transition as cmd:event-expired.
// ---------------------------------------------------------------------------
const NOW = Date.parse("2026-06-01T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;

/** A board with one expired-lifetime batched event and one live open event. */
function eventBoard(): Board {
  const board = seedBoard("page:events");
  board.events = [
    {
      event_id: "evt:old",
      adapter_id: "adp:alpha",
      severity: "low",
      kind: "evk:task",
      summary: "old batched event",
      published_at: new Date(NOW - EVENT_TTL_BATCHED_MS - HOUR).toISOString(),
      state: "batched",
    },
    {
      event_id: "evt:live",
      adapter_id: "adp:alpha",
      severity: "high",
      kind: "evk:task",
      summary: "live open event",
      published_at: new Date(NOW).toISOString(),
      state: "open",
    },
  ];
  saveBoard(scenesDir, board);
  return board;
}

describe("v0.10 T2 B5: setPriority sweeps expired events on the evt: path (like the other event mutations)", () => {
  it("classifying an expired batched event errors invalid_event_state (expiry wins over the classification)", () => {
    const board = eventBoard();
    let error: unknown;
    try {
      setPriority(board, { entity_id: "evt:old", priority: "realtime" }, NOW);
    } catch (caught) {
      error = caught;
    }
    // B5: the sweep expires evt:old first — the terminal-state guard sees it
    // (the old code saw the stored `batched` state and classified it).
    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: string }).code).toBe("invalid_event_state");
  });

  it("an expired event is swept when a live event's priority is set (the sweep persists on the returned board)", () => {
    const board = eventBoard();
    const next = setPriority(board, { entity_id: "evt:live", priority: "deferred" }, NOW);
    // B5: the sweep ran — the expired-lifetime event transitioned.
    expect(next.events!.find((event) => event.event_id === "evt:old")!.state).toBe("expired");
    // The classification committed.
    const live = next.events!.find((event) => event.event_id === "evt:live")!;
    expect(live.priority).toBe("deferred");
    expect(live.state).toBe("open");
    // Purity: the input board was not mutated.
    expect(board.events!.find((event) => event.event_id === "evt:old")!.state).toBe("batched");
  });

  it("PRESERVE: a fresh batched event is not swept; an open event is never expired by the sweep", () => {
    const board = eventBoard();
    const fresh = structuredClone(board);
    fresh.events![0].published_at = new Date(NOW - HOUR).toISOString(); // 1h old: within the lifetime
    const next = setPriority(fresh, { entity_id: "evt:old", priority: "realtime" }, NOW);
    expect(next.events!.find((event) => event.event_id === "evt:old")!.state).toBe("batched");
    expect(next.events!.find((event) => event.event_id === "evt:old")!.priority).toBe("realtime");
    // The open (high) event is untouched by the sweep.
    expect(next.events!.find((event) => event.event_id === "evt:live")!.state).toBe("open");
  });

  it("_priority_set persists the sweep and records cmd:event-expired for the transition", async () => {
    eventBoard();
    const result = await call("_priority_set", {
      entity_id: "evt:live",
      priority: "deferred",
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ command_id?: string }>(result);
    expect(body.command_id).toMatch(/^clog:/);
    // The sweep persisted on the committed board.
    const board = getBoard(scenesDir);
    expect(board.events!.find((event) => event.event_id === "evt:old")!.state).toBe("expired");
    expect(board.events!.find((event) => event.event_id === "evt:live")!.priority).toBe("deferred");
    // The transition is recorded (the _event_publish/_event_action discipline).
    const expiredLog = listCommands(scenesDir, { kind: "cmd:event-expired", limit: 10 });
    expect(expiredLog.total).toBe(1);
    expect(expiredLog.entries[0].payload).toMatchObject({ event_id: "evt:old" });
    // The strict priority-set record is intact (v0.10 T1 A2).
    const priorityLog = listCommands(scenesDir, { kind: "cmd:priority-set", limit: 10 });
    expect(priorityLog.total).toBe(1);
  });
});