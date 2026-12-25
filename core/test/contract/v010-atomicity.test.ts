/**
 * v0.10 T1 contract: atomicity & audit-trail hardening
 * (odd/tasks/fathom-core-v0.10.md T1, S3-S4) — the jump-queue bugs A2/E4 and
 * the advisories A1-A6 from the evaluated RDD backlog.
 *
 * Every fix is pinned here test-first (RED observed before the fix landed):
 *
 * - A1 (_event_action): the proposal commit (scene write) and the event
 *   update (board write) are two transactions with no shared lock — a failure
 *   between them used to leave an orphan proposal without its event reference.
 *   The fix compensates: a failed board write removes the proposal this call
 *   created, so a failure leaves either both or neither observable. Pinned
 *   through the documented race (a batched event past its bounded lifetime:
 *   the pre-check sees the stored state, the lazy sweep inside the action
 *   expires it — the board write fails AFTER the proposal committed).
 * - A2 (_priority_set): the priority-set command record used to be
 *   best-effort — a log store failure committed the priority change WITHOUT
 *   the cmd:priority-set record while reporting success (command_id omitted).
 *   The fix makes the record part of the committed unit: success ALWAYS
 *   carries the command_id; a command-log failure fails the operation and
 *   compensates the board write, so the failure path leaves state unchanged.
 * - A3 (compaction TOCTOU): the anchor scan used to run BEFORE the log lock —
 *   a concurrent scene write committing an anchor between the scan and the
 *   log rewrite would have the anchor erased. The fix scans under the lock;
 *   pinned with a deterministic interleaving (the store's lock): an anchor
 *   committed while compaction holds the log lock survives.
 * - A4 (_proposal_decide routine observation): the observation path used to
 *   isolate only FathomStoreError — any other throw failed the tool AFTER the
 *   decision committed. The fix isolates ALL observation errors (the decision
 *   output shape is unchanged).
 * - E4 (compaction anchor sources): PINNED (defect not present in the current
 *   code) — the board document (board.json) holds NO provenance anchors under
 *   board contract 0.3.0 (no provenance/command-reference fields; the anchor
 *   sources are scene-side: crystallization evidence ids and command-sourced
 *   provenance traces), so the anchor scan's board.json skip is correct under
 *   the current contract. The pin covers the scene-side anchor guarantee
 *   (evidence ids + kind anchors survive compaction) and the board.json skip
 *   (a board document present in scenesDir never breaks compaction).
 * - A6 (org chart determinism): PINNED (defect not present in the current
 *   code) — buildOrgChart is a pure read of a single board snapshot (the
 *   _board_pulse org_chart dimension); the output is identical for the same
 *   board document and the counts/totals are independent of the handoff/link
 *   array order (member order stays the documented board order, pinned by the
 *   v0.8 suite). No execution-order coupling exists in the current code.
 * - A5 (scene-history localeCompare): the defect is verified at
 *   core/src/provenance.ts:358 (buildSceneHistory sorts with
 *   created_at.localeCompare) but the fix lives OUTSIDE this task's allowed
 *   edit surfaces (core/src/provenance.ts is not a T1 surface) — escalated to
 *   the parent; no pin here yet.
 *
 * S4 discipline: the ADR 0005 proposal→decision gate is untouched; the frozen
 * 40-tool surface keeps exact input properties and annotations (the v0.9 MCP
 * suite pins them; this file only exercises behavior).
 *
 * v0.10 T2 (robustness pass, odd/tasks/fathom-robustness-pass.md T2): pins
 * for three untested failure/edge paths of the MCP server — the
 * _event_action compensation-FAILURE branch (the documented residual orphan
 * window: board-write failure + the compensation itself throwing), the
 * _priority_set hnd:/evt: surgical-inverse branches (incl. the lazy-sweep
 * expiry revert and the compensation-failure catch around the inverse board
 * write), and the _space_derive empty-element_keys ordering (the check runs
 * AFTER key resolution — pinned as-is, not reordered).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  addAdapter,
  addDelegationLink,
  addElement,
  addRelation,
  boardFilePath,
  buildOrgChart,
  commandLogFilePath,
  compactCommandLog,
  createBoard,
  createScene,
  getBoard,
  getScene,
  listCommands,
  proposeAction,
  proposeHandoff,
  saveBoard,
  saveScene,
  sceneFilePath,
  type Board,
  type Scene,
} from "../../src/index.js";
// The store module is mocked below (the A3 lock probe); documentLockPath is
// re-exported through the mock untouched.
import { documentLockPath } from "../../src/store.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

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

// ---------------------------------------------------------------------------
// A3 probe: a deterministic interleaving through the store's lock. When armed,
// the FIRST acquireLockSync on the command-log lock path fires `onFire` (the
// simulated concurrent scene write committing an anchor) BEFORE the real lock
// is taken. Old code (scan before the lock): the anchor is committed after
// the scan already ran → erased. Fixed code (scan under the lock): the anchor
// is committed before the scan → preserved.
// ---------------------------------------------------------------------------
const lockProbe = vi.hoisted(() => ({
  armed: false,
  fired: false,
  logLockPath: "",
  onFire: null as null | (() => void),
}));

vi.mock("../../src/store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/store.js")>();
  const realAcquireLockSync = original.lockHelpers.acquireLockSync;
  const realAcquireLock = original.lockHelpers.acquireLock;
  const probe = (lockPath: string) => {
    if (lockProbe.armed && !lockProbe.fired && lockPath === lockProbe.logLockPath) {
      lockProbe.fired = true;
      lockProbe.onFire?.();
    }
  };
  return {
    ...original,
    lockHelpers: {
      ...original.lockHelpers,
      acquireLockSync: (lockPath: string) => {
        probe(lockPath);
        return realAcquireLockSync(lockPath);
      },
      // v0.10 T2 (robustness pass T2): the ASYNC form is probed too — the
      // _event_action compensation-failure pin injects between the proposal
      // commit (async scene write) and the board write (async board lock).
      acquireLock: async (lockPath: string) => {
        probe(lockPath);
        return realAcquireLock(lockPath);
      },
    },
  };
});

// ---------------------------------------------------------------------------
// MCP harness (the mcp/server.test.ts pattern: in-memory transport, one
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
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v010-atomicity-"));
  lockProbe.armed = false;
  lockProbe.fired = false;
  lockProbe.onFire = null;
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v010-atomicity", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Seed a board with one primary space and one adapter. */
function seedBoard(spaceId = "page:atomic"): Board {
  let board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Atomicity", status: "open" });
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
function seedScene(spaceId = "page:atomic"): Scene {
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
// A1: _event_action two-write atomicity (proposal commit + event update).
// ---------------------------------------------------------------------------
describe("v0.10 T1 A1: _event_action leaves no orphan proposal on a failed event write", () => {
  it("a failure between the proposal commit and the event write leaves no orphan (both or neither)", async () => {
    seedBoard();
    seedScene();
    // The documented race, made deterministic from stored state: a `batched`
    // event past its bounded lifetime (24h) passes the pre-check (the stored
    // state is `batched`, not `expired`), the proposal commits, then the lazy
    // sweep inside actionEvent expires it and the board write fails with
    // invalid_event_state AFTER the proposal committed.
    let board = getBoard(scenesDir);
    board.events = [
      {
        event_id: "evt:race",
        adapter_id: "adp:alpha",
        severity: "low",
        kind: "evk:task",
        summary: "needs a change",
        published_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
        state: "batched",
      },
    ];
    saveBoard(scenesDir, board);

    const result = await call("_event_action", {
      event_id: "evt:race",
      space_id: "page:atomic",
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      payload: CREATE_PAYLOAD,
    });
    // The action legitimately fails: the event expired before it could be
    // actioned (expiry wins).
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_event_state");
    // A1: the proposal this call created is compensated — NO orphan proposal
    // without its event reference (either both or neither observable).
    const sceneAfter = getScene(scenesDir, "page:atomic");
    expect(sceneAfter.semantic_layer.agent_actions).toHaveLength(0);
    // The event keeps its stored state: the board write failed.
    const boardAfter = getBoard(scenesDir);
    expect(boardAfter.events?.[0].state).toBe("batched");
    expect(boardAfter.events?.[0].proposal_id).toBeUndefined();
  });

  it("PRESERVE: an open event is actioned — proposal + event + command_id unchanged", async () => {
    seedBoard();
    seedScene();
    let board = getBoard(scenesDir);
    board.events = [
      {
        event_id: "evt:open",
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
      event_id: "evt:open",
      space_id: "page:atomic",
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      payload: CREATE_PAYLOAD,
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{
      event: { state: string; proposal_id?: string };
      proposal_id: string;
      command_id?: string;
    }>(result);
    expect(body.event.state).toBe("actioned");
    expect(body.event.proposal_id).toBe(body.proposal_id);
    expect(body.command_id).toMatch(/^clog:/);
    // The proposal is PENDING (ADR 0005: the human decision stays the gate).
    const sceneAfter = getScene(scenesDir, "page:atomic");
    const proposal = sceneAfter.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === body.proposal_id,
    );
    expect(proposal).toBeDefined();
    expect(proposal!.state).toBe("pending");
    // The lifecycle is recorded.
    const log = listCommands(scenesDir, { kind: "cmd:event-actioned" });
    expect(log.total).toBe(1);
    expect(log.entries[0].payload).toMatchObject({
      event_id: "evt:open",
      proposal_id: body.proposal_id,
    });
  });
});

// ---------------------------------------------------------------------------
// A2: _priority_set audit trail — the command record is part of the committed
// unit; success always carries the command_id.
// ---------------------------------------------------------------------------
describe("v0.10 T1 A2: _priority_set commits its cmd:priority-set record or fails", () => {
  /** Seed a board with a pending handoff and return its id. */
  function seedHandoff(): string {
    let board = seedBoard();
    board = addAdapter(board, {
      adapter_id: "adp:beta",
      kind: "mcp",
      endpoint: "http://127.0.0.1:2",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    board = proposeHandoff(board, {
      from: "adp:alpha",
      to: "adp:beta",
      scope: "the scope",
      goal: "the goal",
    });
    saveBoard(scenesDir, board);
    return board.handoffs![board.handoffs!.length - 1].handoff_id;
  }

  it("PRESERVE: success carries the command_id and the cmd:priority-set record", async () => {
    const handoffId = seedHandoff();
    const result = await call("_priority_set", {
      entity_id: handoffId,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ entity_id: string; priority: string; command_id?: string }>(result);
    // A2: success ALWAYS carries the command_id.
    expect(body.command_id).toMatch(/^clog:/);
    // The committed change has its log record.
    const log = listCommands(scenesDir, { kind: "cmd:priority-set", limit: 10 });
    expect(log.total).toBe(1);
    expect(log.entries[0].actor).toBe("operator");
    expect(log.entries[0].payload).toEqual({ entity_id: handoffId, priority: "realtime" });
    // The board carries the class.
    const board = getBoard(scenesDir);
    expect(board.handoffs!.find((h) => h.handoff_id === handoffId)!.priority).toBe("realtime");
  });

  it("a command-log failure fails the operation and leaves the board unchanged", async () => {
    const handoffId = seedHandoff();
    // A corrupt command log: recordCommand surfaces invalid_json.
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");

    const result = await call("_priority_set", {
      entity_id: handoffId,
      priority: "realtime",
      actor: "operator",
    });
    // A2: the operation fails — a committed change never lacks its log record.
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");
    // The failure path leaves state unchanged: the priority change is
    // compensated (the board write is rolled back).
    const board = getBoard(scenesDir);
    expect(board.handoffs!.find((h) => h.handoff_id === handoffId)!.priority).toBeUndefined();
  });

  it("A2 correction (review-f8b72b8c52a07b7e): a concurrent writer's registry entry survives the surgical compensation", async () => {
    // Two pending proposals (prp:A, prp:B) in one scene.
    seedBoard();
    let scene = seedScene();
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "B1",
      preview: "first node",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "B2",
      preview: "second node",
      origin: "agent:architect",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "Second", provenance: HUMAN, key: "B2" } },
    });
    saveScene(scenesDir, scene);
    const proposalA = scene.semantic_layer.agent_actions[0].proposal_id;
    const proposalB = scene.semantic_layer.agent_actions[1].proposal_id;

    // Corrupt log: A's recordCommand fails AFTER its board write. When A's
    // recordCommand takes the log lock, concurrent writer B commits its OWN
    // registry entry (direct board commit); A's compensation must undo ONLY A.
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    lockProbe.logLockPath = documentLockPath(commandLogFilePath(scenesDir));
    lockProbe.fired = false;
    lockProbe.onFire = () => {
      const board = getBoard(scenesDir);
      board.proposal_priorities = [
        ...(board.proposal_priorities ?? []),
        { proposal_id: proposalB, priority: "deferred", set_at: new Date().toISOString() },
      ];
      saveBoard(scenesDir, board);
    };
    lockProbe.armed = true;

    const result = await call("_priority_set", {
      entity_id: proposalA,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");

    // A's compensation removes ONLY A's entry; B's concurrent entry survives
    // (the whole-snapshot restore this corrects clobbered it — lost-update).
    const board = getBoard(scenesDir);
    const registry = board.proposal_priorities ?? [];
    expect(registry.find((entry) => entry.proposal_id === proposalA)).toBeUndefined();
    expect(registry.find((entry) => entry.proposal_id === proposalB)?.priority).toBe("deferred");
  });
});

// ---------------------------------------------------------------------------
// A3: the compaction anchor scan runs under the log lock (TOCTOU fix).
// ---------------------------------------------------------------------------
describe("v0.10 T1 A3: compaction scans anchors under the log lock", () => {
  it("an anchor committed while compaction holds the log lock survives the compaction", () => {
    // A scene with one element (no trace yet) and a 5-entry log; clog:e0 is
    // the oldest entry — outside any keep=1 window unless anchored.
    let scene = createScene("page:anchor");
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "Anchor target",
      provenance: HUMAN,
      key: "A1",
    });
    saveScene(scenesDir, scene);
    const logFile = commandLogFilePath(scenesDir);
    const entries = Array.from({ length: 5 }, (_, i) => ({
      command_id: `clog:e${i}`,
      kind: "cmd:filler",
      actor: "operator",
      payload: {},
      recorded_at: new Date(Date.now() - (5 - i) * 1000).toISOString(),
    }));
    writeFileSync(logFile, JSON.stringify({ schema_version: "0.1.0", entries }), "utf8");

    // The deterministic interleaving (the store's lock): when compaction takes
    // the log lock, a concurrent scene write commits the anchor (a
    // command-sourced trace on clog:e0) BEFORE the scan runs.
    lockProbe.logLockPath = documentLockPath(logFile);
    lockProbe.fired = false;
    lockProbe.onFire = () => {
      let anchored = createScene("page:anchored");
      anchored = addElement(
        anchored,
        "nodes",
        { semantic_type: "concept", title: "Anchored", provenance: HUMAN, key: "B1" },
        { source_kind: "command", source_id: "clog:e0", created_at: new Date().toISOString() },
      );
      saveScene(scenesDir, anchored);
    };
    lockProbe.armed = true;

    const result = compactCommandLog(scenesDir, { keep: 1 });
    expect(lockProbe.fired).toBe(true);
    // A3: the anchor introduced during compaction is preserved — the scan ran
    // under the lock and saw it.
    expect(result.preserved_anchors).toBe(1);
    expect(result.removed).toBe(3); // 5 entries - (1 recent + 1 anchor)
    const after = listCommands(scenesDir, { limit: 500 });
    expect(after.entries.map((entry) => entry.command_id)).toContain("clog:e0");
    expect(after.entries.map((entry) => entry.command_id)).toContain("clog:e4");
  });
});

// ---------------------------------------------------------------------------
// A4: the routine observation after _proposal_decide isolates ALL errors.
// ---------------------------------------------------------------------------
describe("v0.10 T1 A4: a throwing routine observation never fails the committed decision", () => {
  it("a non-store observation failure still returns the decision result unchanged", async () => {
    seedScene("page:obs");
    // A pending proposal (create kind) in the scene.
    let scene = getScene(scenesDir, "page:obs");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
    saveScene(scenesDir, scene);
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    // An invalid board document (missing the required collections): the
    // observation's board write fails with a NON-store error (invalid_board)
    // — the decision has already committed.
    writeFileSync(
      boardFilePath(scenesDir),
      JSON.stringify({ board_id: "board:main", schema_version: "0.3.0" }),
      "utf8",
    );

    const result = await call("_proposal_decide", {
      space_id: "page:obs",
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    // A4: the observation error is isolated — the tool returns the decision
    // result (the decision output shape is unchanged).
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{
      proposal_id: string;
      state: string;
      decision: unknown;
      version_id?: string;
      command_id?: string;
    }>(result);
    expect(body.proposal_id).toBe(proposalId);
    expect(body.state).toBe("accepted");
    expect(body.decision).toBeTruthy();
    expect(body.version_id).toBeUndefined();
    expect(body.command_id).toBeUndefined();
    // The decision is committed (the scene carries the accepted proposal).
    const after = getScene(scenesDir, "page:obs");
    const proposal = after.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposalId,
    );
    expect(proposal!.state).toBe("accepted");
  });
});

// ---------------------------------------------------------------------------
// E4: compaction anchor sources (pin — the defect is not present in the
// current code; board.json holds no provenance anchors under contract 0.3.0).
// ---------------------------------------------------------------------------
describe("v0.10 T1 E4: compaction preserves every anchor source the contract defines", () => {
  it("scene-side anchors (evidence ids + command-kind traces) survive; board.json is skipped without error", () => {
    // A scene with BOTH anchor sources: a relation crystallized on the
    // evidence id clog:old, and an element with a command-sourced trace on
    // the kind cmd:relation-added (keeps EVERY entry of that kind).
    let scene = createScene("page:anchors");
    scene = addElement(
      scene,
      "nodes",
      { semantic_type: "concept", title: "Source", provenance: HUMAN, key: "A1" },
      { source_kind: "command", source_id: "cmd:relation-added", created_at: new Date().toISOString() },
    );
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "Target",
      provenance: HUMAN,
      key: "B1",
    });
    const sourceId = scene.semantic_layer.nodes[0].id;
    const targetId = scene.semantic_layer.nodes[1].id;
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: sourceId,
      target: targetId,
      provenance: HUMAN,
    });
    scene.semantic_layer.relations[0].crystallization = {
      crystallized_at: new Date().toISOString(),
      evidence: [{ command_id: "clog:old" }],
      state: "crystal",
    };
    saveScene(scenesDir, scene);

    // A valid board document present in scenesDir: the anchor scan skips it
    // (board.json is not a space id) and compaction never breaks on it.
    saveBoard(scenesDir, createBoard());

    // The log: the two anchored entries (oldest), three fillers, one recent.
    const logFile = commandLogFilePath(scenesDir);
    const seeds = [
      { command_id: "clog:old", kind: "cmd:relation-added" },
      { command_id: "clog:kind1", kind: "cmd:relation-added" },
      { command_id: "clog:f1", kind: "cmd:filler" },
      { command_id: "clog:f2", kind: "cmd:filler" },
      { command_id: "clog:f3", kind: "cmd:filler" },
      { command_id: "clog:new", kind: "cmd:filler" },
    ];
    const entries = seeds.map((entry, i) => ({
      ...entry,
      actor: "operator",
      payload: {},
      recorded_at: new Date(Date.now() - (seeds.length - i) * 1000).toISOString(),
    }));
    writeFileSync(logFile, JSON.stringify({ schema_version: "0.1.0", entries }), "utf8");

    const result = compactCommandLog(scenesDir, { keep: 1 });
    // The recency window (clog:new) + both anchors survive; the fillers go.
    expect(result.removed).toBe(3);
    expect(result.preserved_anchors).toBe(2);
    const after = listCommands(scenesDir, { limit: 500 });
    const ids = after.entries.map((entry) => entry.command_id);
    expect(ids).toContain("clog:old"); // evidence id anchor
    expect(ids).toContain("clog:kind1"); // kind anchor (cmd:relation-added)
    expect(ids).toContain("clog:new"); // recency window
    expect(ids).not.toContain("clog:f1");
    expect(ids).not.toContain("clog:f2");
    expect(ids).not.toContain("clog:f3");
  });
});

// ---------------------------------------------------------------------------
// A6: org chart determinism (pin — no execution-order coupling in the current
// code; buildOrgChart is a pure read of a single board snapshot).
// ---------------------------------------------------------------------------
describe("v0.10 T1 A6: the org_chart dimension is deterministic, not execution-order coupled", () => {
  function orgBoard(): Board {
    let board = createBoard();
    board.spaces.push({ space_id: "page:org", kind: "primary", title: "Org", status: "open" });
    board = addAdapter(board, {
      adapter_id: "adp:alpha",
      kind: "mcp",
      endpoint: "http://127.0.0.1:1",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    board = addAdapter(board, {
      adapter_id: "adp:beta",
      kind: "mcp",
      endpoint: "http://127.0.0.1:2",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    board = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });
    board = addDelegationLink(board, { from: "adp:beta", to: "adp:alpha" });
    board = proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: "s1", goal: "g1" });
    board = proposeHandoff(board, { from: "adp:beta", to: "adp:alpha", scope: "s2", goal: "g2" });
    return board;
  }

  it("the output is identical for the same board document and independent of handoff/link array order", () => {
    const board = orgBoard();
    const chart = buildOrgChart(board);
    // Member order stays the documented board order (adapters, then sessions).
    expect(chart.members.map((member) => member.member_id)).toEqual(["adp:alpha", "adp:beta"]);
    // Determinism: the same board document always renders the same chart.
    expect(buildOrgChart(structuredClone(board))).toEqual(chart);
    // Order independence: permuting the handoff/link arrays (the same records
    // in a different order — the mutation-order side effect) never changes
    // the counts or totals.
    const permuted = structuredClone(board);
    permuted.handoffs!.reverse();
    permuted.delegation_links!.reverse();
    expect(buildOrgChart(permuted)).toEqual(chart);
  });
});

// ---------------------------------------------------------------------------
// v0.10 T2 (robustness pass T2): the _event_action compensation-FAILURE
// branch — the documented residual orphan window. The A1 pin above proves the
// compensation SUCCEEDS (no orphan). This pin proves the failure-of-
// compensation path: a board-write failure AND a compensation that itself
// throws — the original error still propagates and the orphan proposal is
// left (server.ts: the compensation's catch absorbs its own failure; the
// store failure is the root cause).
// ---------------------------------------------------------------------------
describe("v0.10 T2: _event_action compensation failure leaves the documented residual orphan window", () => {
  it("a board-write failure whose compensation ALSO fails leaves the orphan and propagates the ORIGINAL error", async () => {
    seedBoard();
    seedScene();
    // The documented race (the A1 pin above), made deterministic: a `batched`
    // event past its bounded lifetime (24h) passes the pre-check (the stored
    // state is `batched`), the proposal commits, then the lazy sweep inside
    // actionEvent expires it and the board write fails with invalid_event_state
    // AFTER the proposal committed.
    let board = getBoard(scenesDir);
    board.events = [
      {
        event_id: "evt:race",
        adapter_id: "adp:alpha",
        severity: "low",
        kind: "evk:task",
        summary: "needs a change",
        published_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
        state: "batched",
      },
    ];
    saveBoard(scenesDir, board);

    // The compensation-failure injection: when the board write (step 2) takes
    // the board lock, a concurrent writer corrupts the scene file — valid
    // JSON, referentially integral, but carrying an unknown top-level field
    // (the frozen scene schema is additionalProperties: false). The
    // compensation's updateScene reads it (getScene does NOT schema-validate),
    // its mutate succeeds, and the post-mutate validateScene rejects it
    // (invalid_scene) — the compensation fails and its catch absorbs it.
    lockProbe.logLockPath = documentLockPath(boardFilePath(scenesDir));
    lockProbe.fired = false;
    lockProbe.onFire = () => {
      const sceneFile = sceneFilePath(scenesDir, "page:atomic");
      const parsed = JSON.parse(readFileSync(sceneFile, "utf8")) as Record<string, unknown>;
      parsed.__concurrent_writer = true;
      writeFileSync(sceneFile, JSON.stringify(parsed), "utf8");
    };
    lockProbe.armed = true;

    const result = await call("_event_action", {
      event_id: "evt:race",
      space_id: "page:atomic",
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      payload: CREATE_PAYLOAD,
    });

    // The injection fired (the board write was reached after the commit).
    expect(lockProbe.fired).toBe(true);
    // The ORIGINAL error propagates (invalid_event_state — the board-write
    // failure), NOT the compensation's invalid_scene: the compensation's
    // catch absorbs its own failure (the documented residual window).
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_event_state");
    expect(textOf(result)).not.toContain("invalid_scene");
    // The residual orphan window: the proposal this call created is STILL in
    // the scene file — the failed compensation could not remove it.
    const stored = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:atomic"), "utf8")) as {
      semantic_layer: { agent_actions: Array<{ proposal_id: string }> };
    };
    expect(stored.semantic_layer.agent_actions).toHaveLength(1);
    expect(stored.semantic_layer.agent_actions[0].proposal_id).toMatch(/^prp:/);
    // The event keeps its stored state: the board write failed.
    const boardAfter = getBoard(scenesDir);
    expect(boardAfter.events?.[0].state).toBe("batched");
    expect(boardAfter.events?.[0].proposal_id).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// v0.10 T2 (robustness pass T2): the _priority_set surgical-inverse
// compensation — the hnd: and evt: branches (the A2 pin above covers only
// the prp: registry branch), incl. the lazy-sweep expiry revert and the
// compensation-failure path (the catch around the inverse board write).
// ---------------------------------------------------------------------------
describe("v0.10 T2: _priority_set surgical-inverse compensation — hnd:/evt: branches and the compensation-failure path", () => {
  /** Seed a board with one pending handoff and return its id. */
  function seedHandoff(): string {
    let board = seedBoard();
    board = addAdapter(board, {
      adapter_id: "adp:beta",
      kind: "mcp",
      endpoint: "http://127.0.0.1:2",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    board = proposeHandoff(board, {
      from: "adp:alpha",
      to: "adp:beta",
      scope: "the scope",
      goal: "the goal",
    });
    saveBoard(scenesDir, board);
    return board.handoffs![board.handoffs!.length - 1].handoff_id;
  }

  it("PRESERVE: the hnd: branch commits the class on success and carries the command_id", async () => {
    const handoffId = seedHandoff();
    const result = await call("_priority_set", {
      entity_id: handoffId,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ command_id?: string }>(result);
    expect(body.command_id).toMatch(/^clog:/);
    const board = getBoard(scenesDir);
    expect(board.handoffs!.find((h) => h.handoff_id === handoffId)!.priority).toBe("realtime");
  });

  it("the hnd: branch: a command-log failure reverts the handoff class (surgical inverse)", async () => {
    const handoffId = seedHandoff();
    // A corrupt command log: recordCommand surfaces invalid_json AFTER the
    // board write committed the class.
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");

    const result = await call("_priority_set", {
      entity_id: handoffId,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");
    // The hnd: inverse restores the handoff's previous (absent) class — the
    // failure path leaves the board unchanged.
    const board = getBoard(scenesDir);
    expect(board.handoffs!.find((h) => h.handoff_id === handoffId)!.priority).toBeUndefined();
  });

  it("PRESERVE: the evt: branch commits the class on success and carries the command_id", async () => {
    seedBoard();
    let board = getBoard(scenesDir);
    board.events = [
      {
        event_id: "evt:open",
        adapter_id: "adp:alpha",
        severity: "high",
        kind: "evk:task",
        summary: "needs attention",
        published_at: new Date().toISOString(),
        state: "open",
      },
    ];
    saveBoard(scenesDir, board);

    const result = await call("_priority_set", {
      entity_id: "evt:open",
      priority: "deferred",
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ command_id?: string }>(result);
    expect(body.command_id).toMatch(/^clog:/);
    const boardAfter = getBoard(scenesDir);
    expect(boardAfter.events![0].priority).toBe("deferred");
    // The class never changes the routing tier: a high event stays open.
    expect(boardAfter.events![0].state).toBe("open");
  });

  it("the evt: branch: a command-log failure reverts the event class", async () => {
    seedBoard();
    let board = getBoard(scenesDir);
    board.events = [
      {
        event_id: "evt:open",
        adapter_id: "adp:alpha",
        severity: "high",
        kind: "evk:task",
        summary: "needs attention",
        published_at: new Date().toISOString(),
        state: "open",
      },
    ];
    saveBoard(scenesDir, board);
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");

    const result = await call("_priority_set", {
      entity_id: "evt:open",
      priority: "deferred",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");
    // The evt: inverse restores the event's previous (absent) class.
    const boardAfter = getBoard(scenesDir);
    expect(boardAfter.events![0].priority).toBeUndefined();
    expect(boardAfter.events![0].state).toBe("open");
  });

  it("the evt: branch: the lazy-sweep expiry is reverted with the class on compensation", async () => {
    seedBoard();
    // Two events: the target (open, fresh) and an aged BATCHED event past its
    // bounded lifetime (24h) — the lazy sweep inside setPriority expires the
    // aged event (expiry wins) in the SAME board write that classes the
    // target. The surgical inverse must revert BOTH.
    let board = getBoard(scenesDir);
    board.events = [
      {
        event_id: "evt:target",
        adapter_id: "adp:alpha",
        severity: "high",
        kind: "evk:task",
        summary: "the target",
        published_at: new Date().toISOString(),
        state: "open",
      },
      {
        event_id: "evt:aged",
        adapter_id: "adp:alpha",
        severity: "low",
        kind: "evk:task",
        summary: "the aged batched event",
        published_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
        state: "batched",
      },
    ];
    saveBoard(scenesDir, board);
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");

    const result = await call("_priority_set", {
      entity_id: "evt:target",
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");

    // The inverse reverts this call's changes ONLY: the target's class is
    // removed AND the lazy-sweep expiry is rolled back (the aged event is
    // back to `batched` — the sweep reverted with the board).
    const boardAfter = getBoard(scenesDir);
    const target = boardAfter.events!.find((e) => e.event_id === "evt:target")!;
    const aged = boardAfter.events!.find((e) => e.event_id === "evt:aged")!;
    expect(target.priority).toBeUndefined();
    expect(target.state).toBe("open");
    expect(aged.state).toBe("batched");
  });

  it("the compensation-failure path: the original error propagates when the inverse board write fails", async () => {
    const handoffId = seedHandoff();
    // A corrupt command log: recordCommand surfaces invalid_json AFTER the
    // board write committed the class.
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    // When recordCommand takes the log lock, a concurrent writer replaces the
    // board with a schema-invalid document (valid JSON, missing collections —
    // getBoard surfaces invalid_board). The compensation's updateBoard(inverse)
    // fails on the read; its catch absorbs it and the ORIGINAL invalid_json
    // propagates (the store failure is the root cause).
    lockProbe.logLockPath = documentLockPath(commandLogFilePath(scenesDir));
    lockProbe.fired = false;
    lockProbe.onFire = () => {
      writeFileSync(
        boardFilePath(scenesDir),
        JSON.stringify({ board_id: "board:main", schema_version: "0.3.0" }),
        "utf8",
      );
    };
    lockProbe.armed = true;

    const result = await call("_priority_set", {
      entity_id: handoffId,
      priority: "realtime",
      actor: "operator",
    });
    expect(lockProbe.fired).toBe(true);
    expect(result.isError).toBe(true);
    // The ORIGINAL error (invalid_json from the command log) propagates — the
    // compensation's own failure (invalid_board) is absorbed by the catch.
    expect(textOf(result)).toContain("invalid_json");
    expect(textOf(result)).not.toContain("invalid_board");
  });
});

// ---------------------------------------------------------------------------
// v0.10 T2 (robustness pass T2): the _space_derive empty-element_keys
// ordering — PINNED AS-IS (do not reorder). The empty-array check runs AFTER
// key resolution (the parent-scene read + per-key resolution), inconsistent
// with the "validated before any filesystem access" convention the space_id
// grammar checks follow. The ordering evidence: with a readable parent the
// empty array errors invalid_input; with a MISSING parent the parent read
// fails first (scene_not_found wins over invalid_input).
// ---------------------------------------------------------------------------
describe("v0.10 T2: _space_derive empty element_keys ordering (pin — current behavior)", () => {
  it("an empty element_keys array errors invalid_input once the parent resolves", async () => {
    seedBoard();
    seedScene();
    const result = await call("_space_derive", {
      from_space_id: "page:atomic",
      space_id: "xspace:exploration",
      title: "Exploration",
      element_keys: [],
      label: "derive",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
    expect(textOf(result)).toContain("element_keys must be a non-empty array");
    // Nothing was written: no derived space on the board, no derivation link,
    // no derived scene file (the check throws before the scene/board writes).
    const board = getBoard(scenesDir);
    expect(board.spaces.find((s) => s.space_id === "xspace:exploration")).toBeUndefined();
    expect(board.derivation_links ?? []).toHaveLength(0);
    expect(existsSync(sceneFilePath(scenesDir, "xspace:exploration"))).toBe(false);
  });

  it("the empty-array check runs AFTER the parent-scene read: a missing parent errors scene_not_found, not invalid_input", async () => {
    seedBoard();
    // No scene for page:missing — the parent read fails BEFORE the empty
    // element_keys check (the ordering pin: the check runs after key
    // resolution, not before any filesystem access).
    const result = await call("_space_derive", {
      from_space_id: "page:missing",
      space_id: "xspace:exploration",
      title: "Exploration",
      element_keys: [],
      label: "derive",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
    expect(textOf(result)).not.toContain("element_keys must be a non-empty array");
  });
});