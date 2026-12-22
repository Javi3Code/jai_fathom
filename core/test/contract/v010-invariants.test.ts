/**
 * v0.10 T6 contract: the test-pin sweep + the deferred consistency nits
 * (odd/tasks/fathom-core-v0.10.md T6, S4).
 *
 * This file pins the unpinned invariants of the evaluated RDD backlog (the
 * D-theme advisories recorded in the odd/tasks/fathom-core-v0.8.md /
 * fathom-core-v0.9.md Logs) plus the deferred nits/WARNINGs/advisories the
 * T1-T4 reviews routed here (Log L3-L7). Each pin cites its source entry.
 *
 * Items that are ALREADY pinned elsewhere are NOT re-pinned here; the header
 * of the relevant suite is the pointer (recorded in the T6 handoff):
 * - cascade decided-handoff retention  -> v010-telemetry.test.ts (E6)
 * - org-chart execution-order coupling -> v010-atomicity.test.ts (A6)
 * - scheduling space-filter branch     -> v09-scheduler.test.ts
 * - _priority_set failure branch       -> v010-atomicity.test.ts (A2)
 * - command_id uniqueness (write path) -> v08-command-log.test.ts
 * - post-commit transition recording (_priority_set) -> v010-guards.test.ts (B5)
 *
 * Test-first discipline: the behavioral fixes (the T1 nits) were observed RED
 * before the fix landed; the pin-only items pass against the pre-fix code
 * (the behavior was already correct) and are noted per test.
 *
 * S4 discipline: the ADR 0005 proposal->decision gate is untouched; the frozen
 * 40-tool surface keeps exact input properties and annotations (no tool shape
 * changes here — this file only exercises behavior).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  EVENT_TTL_BATCHED_MS,
  FathomValidationError,
  addAdapter,
  addDelegationLink,
  addElement,
  commandLogFilePath,
  compactCommandLog,
  createBoard,
  createScene,
  decideProposal,
  getBoard,
  getScene,
  listCommands,
  proposeAction,
  proposeHandoff,
  recordCommand,
  removeElement,
  saveBoard,
  saveScene,
  sceneFilePath,
  type Board,
  type Scene,
} from "../../src/index.js";
// The store module is mocked below (the T1-nit lock probe); documentLockPath
// is re-exported through the mock untouched.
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
// Lock probe (the v010-atomicity.test.ts pattern): a deterministic
// interleaving through the store's lock. When armed, the FIRST acquireLockSync
// on the command-log lock path fires `onFire` (the simulated concurrent
// writer) BEFORE the real lock is taken — i.e. AFTER the board write committed
// and BEFORE/DURING the command-log record. Used by the T1-nit pins to drive
// the surgical-inverse compensation path.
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
  return {
    ...original,
    lockHelpers: {
      ...original.lockHelpers,
      acquireLockSync: (lockPath: string) => {
        if (lockProbe.armed && !lockProbe.fired && lockPath === lockProbe.logLockPath) {
          lockProbe.fired = true;
          lockProbe.onFire?.();
        }
        return realAcquireLockSync(lockPath);
      },
    },
  };
});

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
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v010-invariants-"));
  lockProbe.armed = false;
  lockProbe.fired = false;
  lockProbe.onFire = null;
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v010-invariants", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Seed a board with one primary space and one adapter. */
function seedBoard(spaceId = "page:invariants"): Board {
  let board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Invariants", status: "open" });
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
function seedScene(spaceId = "page:invariants"): Scene {
  const scene = addElement(createScene(spaceId), "nodes", {
    semantic_type: "concept",
    title: "Captura A1",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
  return scene;
}

/**
 * A board with one batched event past its bounded lifetime (`evt:old`) and
 * one open high event (`evt:live`). The times are RELATIVE to now so the
 * sweep verdict is independent of the host clock: `evt:old` is always past
 * the TTL, `evt:live` is open (never auto-expires).
 */
function seedEventBoard(): Board {
  const board = seedBoard("page:invariants");
  const now = Date.now();
  board.events = [
    {
      event_id: "evt:old",
      adapter_id: "adp:alpha",
      severity: "low",
      kind: "evk:task",
      summary: "old batched event",
      published_at: new Date(now - EVENT_TTL_BATCHED_MS - 60 * 60 * 1000).toISOString(),
      state: "batched",
    },
    {
      event_id: "evt:live",
      adapter_id: "adp:alpha",
      severity: "high",
      kind: "evk:task",
      summary: "live open event",
      published_at: new Date(now).toISOString(),
      state: "open",
    },
  ];
  saveBoard(scenesDir, board);
  return board;
}

/** Arm the probe to fire `onFire` on the next command-log lock acquisition. */
function armLogProbe(onFire: () => void): void {
  lockProbe.logLockPath = documentLockPath(commandLogFilePath(scenesDir));
  lockProbe.fired = false;
  lockProbe.onFire = onFire;
  lockProbe.armed = true;
}

// ---------------------------------------------------------------------------
// T1-correction nits (deferred from L3): the surgical inverse
// (buildPrioritySetInverse) consistency guards.
// ---------------------------------------------------------------------------
describe("v0.10 T6 T1-nit: the surgical inverse consistency guards", () => {
  it("nit (b): the prp: inverse no-op path does not materialize an empty proposal_priorities registry", async () => {
    // A pending proposal; the board starts WITHOUT a proposal_priorities
    // registry. The command log is corrupt: the strict cmd:priority-set
    // record fails AFTER the board write, triggering the surgical inverse.
    seedBoard();
    seedScene();
    let scene = getScene(scenesDir, "page:invariants");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
    saveScene(scenesDir, scene);
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    // Concurrent writer: when the log lock is taken (after the board write),
    // remove the entry this call created AND the whole registry — so the
    // inverse hits the no-op path (previousCopy === undefined, index === -1)
    // with proposal_priorities undefined.
    armLogProbe(() => {
      const board = getBoard(scenesDir);
      delete board.proposal_priorities;
      saveBoard(scenesDir, board);
    });

    const result = await call("_priority_set", {
      entity_id: proposalId,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");

    // The no-op inverse must NOT materialize an empty registry: the board
    // stays without the field. (Pre-fix the `??=` created
    // `proposal_priorities: []` on this path — RED observed before the fix.)
    const board = getBoard(scenesDir);
    expect(board.proposal_priorities).toBeUndefined();
  });

  it("nit (a): a concurrently removed swept event is not resurrected by the evt: inverse", async () => {
    // _priority_set on the open event sweeps the past-TTL batched event
    // (batched -> expired); the command log is corrupt, so the inverse runs.
    // A concurrent writer REMOVES the swept event before the compensation.
    seedEventBoard();
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    armLogProbe(() => {
      const board = getBoard(scenesDir);
      board.events = board.events!.filter((event) => event.event_id !== "evt:old");
      saveBoard(scenesDir, board);
    });

    const result = await call("_priority_set", {
      entity_id: "evt:live",
      priority: "deferred",
      actor: "operator",
    });
    expect(result.isError).toBe(true);

    // The removed event stays removed — the inverse never resurrects it.
    // (PIN-ONLY: the existing `swept !== undefined` guard already prevents
    // this; the pin makes the no-resurrection invariant explicit.)
    const board = getBoard(scenesDir);
    expect(board.events!.find((event) => event.event_id === "evt:old")).toBeUndefined();
  });

  it("nit (a): a concurrently transitioned swept event is not clobbered by the evt: inverse (state guard)", async () => {
    // Same setup, but the concurrent writer TRANSITIONS the swept event
    // (a direct board write — the A2 interleaving technique) instead of
    // removing it. The inverse must only undo what THIS call did: it reverts
    // a sweep expiry ONLY while the event is still in the swept state
    // ("expired"). A concurrently transitioned event is left alone.
    seedEventBoard();
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    armLogProbe(() => {
      const board = getBoard(scenesDir);
      const swept = board.events!.find((event) => event.event_id === "evt:old")!;
      // A concurrent writer transitions the swept event to a DIFFERENT state
      // (a direct board write — the A2 interleaving technique). "open" keeps
      // the board schema-valid both before and after a hypothetical revert
      // (no proposal_id pairing required), so the only thing under test is
      // whether the inverse clobbers the concurrent transition.
      swept.state = "open";
      saveBoard(scenesDir, board);
    });

    const result = await call("_priority_set", {
      entity_id: "evt:live",
      priority: "deferred",
      actor: "operator",
    });
    expect(result.isError).toBe(true);

    // The state guard: the inverse did NOT clobber the concurrent transition
    // back to "batched". (Pre-fix the inverse reverted it unconditionally —
    // RED observed before the fix; the guard is defense-in-depth for the
    // surgical-inverse discipline.)
    const board = getBoard(scenesDir);
    const swept = board.events!.find((event) => event.event_id === "evt:old")!;
    expect(swept.state).toBe("open");
  });
});

// ---------------------------------------------------------------------------
// T6.1 (L10 regression follow-up): the prp: inverse APPEND semantics — when a
// concurrent writer removed EXACTLY the target's entry, the inverse must
// restore it by APPEND (the pre-T6 `registry.push` semantics), preserving the
// other entities' entries. The whole-array assignment T6 introduced (cbdf3cd)
// replaced the WHOLE registry on this branch — a lost-update class the parent
// confirmed against the cbdf3cd diff.
// ---------------------------------------------------------------------------
describe("v0.10 T6.1: the prp: inverse appends the restored entry when a concurrent writer removed exactly it", () => {
  it("restores the target's previous entry AND preserves the two other entries (appended)", async () => {
    // A pending proposal (the target) whose registry entry EXISTS pre-call,
    // plus TWO other entities' entries. The corrupt command log fails the
    // strict cmd:priority-set record AFTER the board write; when the log lock
    // is taken, a concurrent writer removes EXACTLY the target's entry — so
    // the inverse hits previousCopy !== undefined with the registry defined
    // but index === -1.
    seedBoard();
    seedScene();
    let scene = getScene(scenesDir, "page:invariants");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
    saveScene(scenesDir, scene);
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    // The pre-call registry: two OTHER entries + the target's previous entry.
    const setAt = new Date().toISOString();
    const seeded = getBoard(scenesDir);
    seeded.proposal_priorities = [
      { proposal_id: "prp:other-one", priority: "deferred", set_at: setAt },
      { proposal_id: "prp:other-two", priority: "realtime", set_at: setAt },
      { proposal_id: proposalId, priority: "soft", set_at: setAt },
    ];
    saveBoard(scenesDir, seeded);

    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    // Concurrent writer: remove EXACTLY the target's entry (the registry
    // keeps the two other entries) — the A2 interleaving technique.
    armLogProbe(() => {
      const board = getBoard(scenesDir);
      board.proposal_priorities = board.proposal_priorities!.filter(
        (entry) => entry.proposal_id !== proposalId,
      );
      saveBoard(scenesDir, board);
    });

    const result = await call("_priority_set", {
      entity_id: proposalId,
      priority: "realtime",
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");

    // The inverse restores the target's PREVIOUS entry (soft — not the new
    // realtime) AND preserves the two other entries, APPENDED at the end
    // (the pre-T6 registry.push semantics). The whole-array assignment this
    // replaces discarded the other entries — RED observed before the fix.
    const after = getBoard(scenesDir);
    const registry = after.proposal_priorities ?? [];
    expect(registry).toHaveLength(3);
    expect(registry.find((entry) => entry.proposal_id === "prp:other-one")?.priority).toBe("deferred");
    expect(registry.find((entry) => entry.proposal_id === "prp:other-two")?.priority).toBe("realtime");
    expect(registry.find((entry) => entry.proposal_id === proposalId)?.priority).toBe("soft");
    // Order: appended — the restored entry lands at the end.
    expect(registry[registry.length - 1].proposal_id).toBe(proposalId);
  });
});

// ---------------------------------------------------------------------------
// L11 follow-up (recorded at the T6.1 close): the SHIFTED-INDEX interleaving —
// a concurrent writer's commit lands between this call's board write and its
// command log append and SHIFTS the target's registry index (a pre-target
// entry is removed while the writer appends its own). The surgical inverse
// must re-resolve the target by id on the LATER board (never a stale/captured
// index) and undo ONLY this call's change: the other writer's appended entry
// survives, the target's previous class is restored at the resolved position —
// the failure is attributed to THIS call only (no resurrection, no dropped
// entry).
// ---------------------------------------------------------------------------
describe("v0.10 L11 follow-up: the shifted-index interleaving leaves the registry intact", () => {
  it("a concurrent writer's shifted commit between the board write and the log append does not drop or resurrect entries", async () => {
    // A pending proposal (the target) whose registry entry EXISTS pre-call
    // (the restore path: previousCopy !== undefined), PRECEDED by one other
    // entry. The corrupt command log fails the strict cmd:priority-set
    // record AFTER the board write; when the log lock is taken, concurrent
    // writer B commits: it REMOVES the pre-target entry (shifting the target's
    // index down) and APPENDS its own entry — the compensated registry no
    // longer matches the layout the call saw (the shifted-index interleaving).
    seedBoard();
    seedScene();
    let scene = getScene(scenesDir, "page:invariants");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
    saveScene(scenesDir, scene);
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    // The pre-call registry: one OTHER entry, then the target's previous
    // entry (soft — the class the compensation must restore).
    const setAt = new Date().toISOString();
    const seeded = getBoard(scenesDir);
    seeded.proposal_priorities = [
      { proposal_id: "prp:other-one", priority: "deferred", set_at: setAt },
      { proposal_id: proposalId, priority: "soft", set_at: setAt },
    ];
    saveBoard(scenesDir, seeded);

    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    // Concurrent writer B (a direct board write — the A2 interleaving
    // technique): remove the pre-target entry AND append its own. The target's
    // index shifts from 1 (the layout at build time) to 0 on the compensated
    // board.
    armLogProbe(() => {
      const board = getBoard(scenesDir);
      board.proposal_priorities = [
        ...(board.proposal_priorities ?? []).filter((entry) => entry.proposal_id !== "prp:other-one"),
        { proposal_id: "prp:other-two", priority: "realtime", set_at: new Date().toISOString() },
      ];
      saveBoard(scenesDir, board);
    });

    const result = await call("_priority_set", {
      entity_id: proposalId,
      priority: "realtime",
      actor: "operator",
    });
    // The failure is attributed to THIS call only.
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_json");

    // The registry is intact: B's appended entry survives (never dropped by a
    // stale-index or whole-array restore), the target's PREVIOUS class
    // (soft — not the new realtime) is restored at its RESOLVED position, and
    // this call's entry is not resurrected twice. The exact layout pins the
    // id-resolved surgery on the shifted board.
    const after = getBoard(scenesDir);
    const registry = after.proposal_priorities ?? [];
    expect(registry.map((entry) => [entry.proposal_id, entry.priority])).toEqual([
      [proposalId, "soft"],
      ["prp:other-two", "realtime"],
    ]);
  });
});

// ---------------------------------------------------------------------------
// T2 WARNINGs (deferred from L4): the post-commit event-expired recording.
// ---------------------------------------------------------------------------
describe("v0.10 T6 T2-WARNING: the post-commit event-expired recording", () => {
  it("R3-EVENT-EXPIRED-RECORD-FAILURE-PATH: a failed recording after the commit is absorbed (tool succeeds, transition not recorded, log never clobbered)", async () => {
    // The lazy sweep inside _event_publish expires the past-TTL batched
    // event on the committed board; the cmd:event-expired recording is
    // best-effort. A corrupt command log makes every recordEventCommand hit
    // a FathomStoreError — absorbed (the documented best-effort discipline).
    seedEventBoard();
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");

    const result = await call("_event_publish", {
      adapter_id: "adp:alpha",
      severity: "low",
      kind: "evk:task",
      summary: "new event",
    });
    // The primary effect (the board write) succeeded: the tool is not an error.
    expect(result.isError).toBeFalsy();

    // The committed board carries the new event AND the sweep expired the
    // old batched event (the primary effect is intact).
    const board = getBoard(scenesDir);
    expect(board.events).toHaveLength(3);
    expect(board.events!.find((event) => event.event_id === "evt:old")!.state).toBe("expired");

    // The failed recording never clobbered the corrupt log (no write happened)
    // and the command_id is omitted (the recording failed, best-effort).
    expect(readFileSync(commandLogFilePath(scenesDir), "utf8")).toBe("{ not json");
    const body = jsonOf<{ command_id?: string }>(result);
    expect(body.command_id).toBeUndefined();
  });

  it("R4-postcommit-transition-records: a successful event mutation records each post-commit sweep transition", async () => {
    // The happy path (a valid log): _event_publish expires the past-TTL
    // batched event and records the transition as cmd:event-expired AFTER the
    // board commit (the _event_publish/_event_action discipline). The
    // _priority_set variant is pinned in v010-guards.test.ts (B5).
    seedEventBoard();
    const result = await call("_event_publish", {
      adapter_id: "adp:alpha",
      severity: "low",
      kind: "evk:task",
      summary: "new event",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ command_id?: string }>(result);
    expect(body.command_id).toMatch(/^clog:/);

    // The sweep transition is recorded post-commit.
    const expiredLog = listCommands(scenesDir, { kind: "cmd:event-expired", limit: 10 });
    expect(expiredLog.total).toBe(1);
    expect(expiredLog.entries[0].payload).toMatchObject({ event_id: "evt:old" });
    // The publication itself is recorded too.
    const publishedLog = listCommands(scenesDir, { kind: "cmd:event-published", limit: 10 });
    expect(publishedLog.total).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// D-theme pins: the unpinned invariants of the evaluated RDD backlog, recorded
// in the odd/tasks/fathom-core-v0.8.md / fathom-core-v0.9.md Logs. Each pin
// cites its source entry. Items already pinned elsewhere are NOT re-pinned
// here (the file header records the pointers).
// ---------------------------------------------------------------------------

/** The typed code of a thrown error (the v010 suites' convention). */
function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

describe("v0.10 T6 D-theme: the delegation link kind bound (v0.8 L8 advisory)", () => {
  function twoAdapters(): Board {
    const board = seedBoard();
    return addAdapter(board, {
      adapter_id: "adp:beta",
      kind: "mcp",
      endpoint: "http://127.0.0.1:2",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
  }

  it("bounds the kind label at 200 code points (200 pass, 201 fail), counting astral pairs as one", () => {
    const board = twoAdapters();
    // 200 code points pass.
    const ok = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta", kind: "k".repeat(200) });
    expect(ok.delegation_links![ok.delegation_links!.length - 1].kind).toBe("k".repeat(200));
    // 201 code points fail (invalid_input).
    let over: unknown;
    try {
      addDelegationLink(board, { from: "adp:alpha", to: "adp:beta", kind: "k".repeat(201) });
    } catch (error) {
      over = error;
    }
    expect(codeOf(over)).toBe("invalid_input");
    // Astral: 199 ASCII + 1 emoji = 200 CODE POINTS (201 UTF-16 units) passes.
    const astral200 = "k".repeat(199) + "\u{1F600}";
    const withAstral = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta", kind: astral200 });
    expect(withAstral.delegation_links![withAstral.delegation_links!.length - 1].kind).toBe(astral200);
    // 200 ASCII + 1 emoji = 201 code points fails (the counter counts code
    // points, not UTF-16 units — the astral branch the advisory recorded).
    let astralOver: unknown;
    try {
      addDelegationLink(board, { from: "adp:alpha", to: "adp:beta", kind: "k".repeat(200) + "\u{1F600}" });
    } catch (error) {
      astralOver = error;
    }
    expect(codeOf(astralOver)).toBe("invalid_input");
  });
});

describe("v0.10 T6 D-theme: the handoff scope/goal astral branch (v0.8 L8 advisory)", () => {
  it("counts code points (not UTF-16 units) at the 2000 bound: an astral pair is one", () => {
    const board = addAdapter(seedBoard(), {
      adapter_id: "adp:beta",
      kind: "mcp",
      endpoint: "http://127.0.0.1:2",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    // 1999 ASCII + 1 emoji = 2000 code points (2001 UTF-16 units) passes.
    const astralScope = "s".repeat(1999) + "\u{1F600}";
    const ok = proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: astralScope, goal: "g" });
    expect(ok.handoffs![ok.handoffs!.length - 1].scope).toBe(astralScope);
    // 2000 ASCII + 1 emoji = 2001 code points fails (invalid_input).
    let over: unknown;
    try {
      proposeHandoff(board, {
        from: "adp:alpha",
        to: "adp:beta",
        scope: "s".repeat(2000) + "\u{1F600}",
        goal: "g",
      });
    } catch (error) {
      over = error;
    }
    expect(codeOf(over)).toBe("invalid_input");
  });
});

describe("v0.10 T6 D-theme: the compaction validation-abort branch (v0.9 L9 advisory)", () => {
  it("a scene that PARSES but fails validation aborts the compaction (typed error, log untouched)", () => {
    for (let i = 0; i < 3; i += 1) {
      recordCommand(scenesDir, { kind: "cmd:filler", actor: "operator", payload: { i } });
    }
    // A scene file at a valid scene path whose content is valid JSON but an
    // INVALID scene (schema_version 0.6.0 with the required collections
    // missing): the anchor scan reads it and the validation failure aborts
    // the compaction (the v0.9 L9 advisory: the abort-by-VALIDATION branch,
    // vs the abort-by-PARSE branch pinned in v09-routines.test.ts).
    writeFileSync(
      sceneFilePath(scenesDir, "page:bad"),
      JSON.stringify({ schema_version: "0.6.0" }),
      "utf8",
    );

    let thrown: unknown;
    try {
      compactCommandLog(scenesDir, { keep: 1 });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    // The abort carries the schema-validation typed code (the scene parses
    // but fails the 0.6.0 contract — not invalid_json, the parse branch).
    expect(codeOf(thrown)).toBe("invalid_scene");
    // The log was NOT compacted (the abort happened before the write).
    expect(listCommands(scenesDir, { limit: 500 }).total).toBe(3);
  });
});

describe("v0.10 T6 D-theme: the relate-interleaving invariant (v0.8 L6 advisory)", () => {
  it("a pending relate proposal whose endpoint is removed fails the decision with dangling_reference (not unknown_target)", () => {
    let scene = createScene("page:invariants");
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "A1", provenance: HUMAN, key: "A1" });
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" });
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    // A relate proposal while BOTH endpoints are living (valid at propose
    // time — the payload endpoint check passes).
    const proposed = proposeAction(scene, {
      change_kind: "relate",
      target: "t",
      preview: "p",
      origin: "agent:architect",
      payload: { rel_type: "rel:evidence-for", source: a1, target: a2 },
    });
    const proposalId = proposed.semantic_layer.agent_actions[0].proposal_id;
    // The endpoint is removed WHILE the proposal is pending (the relation
    // does not exist yet, so removeElement does not refuse it).
    const stripped = removeElement(proposed, a2);
    // The decision applies the relate: the endpoint is gone ->
    // dangling_reference (the decide-time code; unknown_target is the
    // PROPOSE-time code — the interleaving the advisory recorded).
    let thrown: unknown;
    try {
      decideProposal(stripped, { proposal_id: proposalId, outcome: "accepted", actor: "operator" });
    } catch (error) {
      thrown = error;
    }
    expect(codeOf(thrown)).toBe("dangling_reference");
  });
});

describe("v0.10 T6 D-theme: the relation-command recording failure path (v0.8 L6 advisory)", () => {
  it("a relate decision with a corrupt command log commits the decision and omits the command_id (best-effort absorbed)", async () => {
    seedBoard();
    let scene = addElement(seedScene(), "nodes", { semantic_type: "concept", title: "A2", provenance: HUMAN, key: "A2" });
    saveScene(scenesDir, scene);
    const a1 = scene.semantic_layer.nodes[0].id;
    const a2 = scene.semantic_layer.nodes[1].id;
    scene = proposeAction(scene, {
      change_kind: "relate",
      target: "t",
      preview: "p",
      origin: "agent:architect",
      payload: { rel_type: "rel:evidence-for", source: a1, target: a2 },
    });
    saveScene(scenesDir, scene);
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    // Corrupt log: the cmd:relation-added recording fails (best-effort).
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");

    const result = await call("_proposal_decide", {
      space_id: "page:invariants",
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    // The decision committed (the scene write succeeded); the tool is not an
    // error (the log store failure is absorbed — the T2/T3 relation-command
    // discipline).
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ command_id?: string; state: string }>(result);
    expect(body.state).toBe("accepted");
    // The relation command recording failed -> no command_id (the audit gap
    // is the documented best-effort behavior; the branch the advisory
    // recorded as untested).
    expect(body.command_id).toBeUndefined();
    // The relation was applied (the decision's primary effect).
    const after = getScene(scenesDir, "page:invariants");
    expect(after.semantic_layer.relations).toHaveLength(1);
  });
});

describe("v0.10 T6 D-theme: the routine observation without a board (v0.9 L9 advisory)", () => {
  it("a decision with no board on disk still commits (the observation is isolated, A4)", async () => {
    // A scene with a proposal but NO board document (seedScene writes only
    // the scene). The routine observation path (updateBoard) hits the missing
    // board and is isolated (A4): the decision still commits.
    seedScene();
    let scene = getScene(scenesDir, "page:invariants");
    scene = proposeAction(scene, {
      change_kind: "create",
      target: "B1",
      preview: "p",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
    saveScene(scenesDir, scene);
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    const result = await call("_proposal_decide", {
      space_id: "page:invariants",
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    // The decision committed despite the missing board.
    expect(result.isError).toBeFalsy();
    const after = getScene(scenesDir, "page:invariants");
    expect(
      after.semantic_layer.agent_actions.find((action) => action.proposal_id === proposalId)!.state,
    ).toBe("accepted");
  });
});