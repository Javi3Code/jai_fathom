/**
 * v0.9 contract: the scheduler with priority classes (odd/tasks/fathom-core-
 * v0.9.md T2, S1-S4) — the AOS kernel pattern absorbed: scheduling optimizes
 * goal progress subject to policy, risk and budget constraints, and work
 * carries declared speed classes (arXiv 2607.25076 / 2608.03214).
 *
 * Covers the pure domain module `core/src/scheduler.ts` and the additive
 * contract pieces it rides on:
 *
 * - THE PRIORITY CLASS: an additive optional `priority: realtime|soft|deferred`
 *   on handoffs (`board.handoffs[]`), events (`board.events[]`) and pending
 *   proposals — the proposal class lives in the board-side registry
 *   `board.proposal_priorities[]` (the scene schema is frozen at 0.6.0 with
 *   `additionalProperties: false` and the `_scene_propose` input shape is
 *   frozen, so the proposal record itself cannot carry the class; the
 *   registry keeps the scene untouched and the class joinable at read time).
 *   Default when absent: `soft` (PRIORITY_DEFAULT, documented). Validation:
 *   the enum grammar errors `invalid_input`.
 * - THE BUDGET: an age-based deadline per class (PRIORITY_DUE_MS — the cheap
 *   budget notion, no stored budget state): an item is OVERDUE when its age
 *   exceeds its class's deadline. The scheduling state answers "what is
 *   due/overdue per class" without model calls (S4).
 * - THE SCHEDULING STATE: `buildSchedulingState` — counts per priority class
 *   (pending handoffs, open events, pending proposals), overdue/aging items
 *   per class and the next-due hint; the `_board_pulse` `scheduling`
 *   dimension (additive output; the draft-vs-applied separation and the
 *   existing dimensions stay intact).
 * - SEVERITY COMPOSITION: severity gates the interruption (v0.8 T4 unchanged
 *   — high events interrupt the inbox); the priority class orders the queue
 *   and budgets the deadline. The two are orthogonal: a high-severity event
 *   with class `deferred` still interrupts; a low event with class `realtime`
 *   still batches.
 * - S2/S3: board.json gains additive optional fields only; T2 makes no scene
 *   changes (the scene contract is 0.6.0 since v0.9 T3); stored boards stay
 *   valid; the 35 frozen tools keep their exact shape (`_priority_set` is the
 *   additive 36th).
 * - S4: cheap state — records and counts only, no model calls, no new gates
 *   beyond the existing proposal→decision discipline.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMMAND_KIND_PATTERN,
  PRIORITY_CLASSES,
  PRIORITY_DEFAULT,
  PRIORITY_DUE_MS,
  addAdapter,
  addElement,
  boardPulse,
  buildSchedulingState,
  createBoard,
  createScene,
  decideHandoff,
  getBoard,
  listInbox,
  proposeAction,
  proposeHandoff,
  publishEvent,
  saveBoard,
  saveScene,
  setPriority,
  validateBoard,
  type Board,
  type PriorityClass,
} from "../../src/index.js";
import { deepFreeze } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v09-sched-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Assert the typed error code of an already-caught error. */
function expectCode(error: unknown, code: string, label: string): void {
  expect((error as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

/** Catch the thrown error of an action. */
function catchOf(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** Fixed query clock for deterministic age math. */
const NOW = Date.parse("2026-06-01T00:00:00.000Z");
/** ISO timestamp `msAgo` before NOW. */
function iso(msAgo: number): string {
  return new Date(NOW - msAgo).toISOString();
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A board with one adapter (adp:alpha) and one primary space. */
function schedBoard(): Board {
  let board = createBoard();
  board.spaces.push({ space_id: "page:sched", kind: "primary", title: "Sched", status: "open" });
  board = addAdapter(board, {
    adapter_id: "adp:alpha",
    kind: "mcp",
    endpoint: "http://127.0.0.1:1",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  return board;
}

/** Propose one pending handoff (adp:alpha -> adp:alpha is invalid; use a session endpoint). */
function handoffBoard(): Board {
  const board = schedBoard();
  board.work_sessions.push({
    session_id: "ses:worker",
    harness_adapter_id: "adp:alpha",
    adapter_snapshot: board.harness_adapters[0],
    originating_space_id: "page:sched",
    scope_keys: ["A1"],
    goal: "g",
    state: "running",
    context_id: "ctx:x",
    created_at: iso(0),
    updated_at: iso(0),
  });
  // The session's agent context (board integrity: the context must exist).
  board.agent_contexts.push({
    context_id: "ctx:x",
    space_id: "page:sched",
    scope_keys: ["A1"],
    included: [],
    excluded: [],
    redaction_policy: "no_secrets_inv_08",
    provenance: { kind: "agent", origin: "test" },
  });
  return board;
}

function proposeOneHandoff(board: Board): Board {
  return proposeHandoff(board, {
    from: "adp:alpha",
    to: "ses:worker",
    scope: "the scope",
    goal: "the goal",
  });
}

describe("the priority class grammar and constants (single source, batch_id/command convention)", () => {
  it("PRIORITY_CLASSES is the frozen enum realtime|soft|deferred", () => {
    expect([...PRIORITY_CLASSES]).toEqual(["realtime", "soft", "deferred"]);
  });

  it("the default class when absent is soft (documented)", () => {
    expect(PRIORITY_DEFAULT).toBe("soft");
  });

  it("the per-class budget (age-based deadline) is ordered realtime < soft < deferred", () => {
    expect(PRIORITY_DUE_MS.realtime).toBe(15 * MINUTE);
    expect(PRIORITY_DUE_MS.soft).toBe(24 * HOUR);
    expect(PRIORITY_DUE_MS.deferred).toBe(7 * DAY);
    expect(PRIORITY_DUE_MS.realtime).toBeLessThan(PRIORITY_DUE_MS.soft);
    expect(PRIORITY_DUE_MS.soft).toBeLessThan(PRIORITY_DUE_MS.deferred);
  });

  it("the scheduling lifecycle command kind follows the frozen T1 cmd: grammar", () => {
    expect(COMMAND_KIND_PATTERN.test("cmd:priority-set")).toBe(true);
  });
});

describe("setPriority — handoffs (board.handoffs[].priority)", () => {
  it("sets the class on a pending handoff; the input board is never mutated", () => {
    const board = deepFreeze(proposeOneHandoff(handoffBoard()));
    const next = setPriority(board, { entity_id: board.handoffs![0].handoff_id, priority: "realtime" }, NOW);
    expect(next.handoffs![0].priority).toBe("realtime");
    // Purity: the frozen input is untouched (a mutation would throw on the freeze).
    expect(board.handoffs![0].priority).toBeUndefined();
    // The stored board validates with the additive field.
    expect(validateBoard(next).valid).toBe(true);
  });

  it("re-setting replaces the class (latest wins)", () => {
    let board = proposeOneHandoff(handoffBoard());
    const id = board.handoffs![0].handoff_id;
    board = setPriority(board, { entity_id: id, priority: "realtime" }, NOW);
    board = setPriority(board, { entity_id: id, priority: "deferred" }, NOW + 1000);
    expect(board.handoffs).toHaveLength(1);
    expect(board.handoffs![0].priority).toBe("deferred");
  });

  it("an unknown handoff errors unknown_handoff; a decided one errors already_decided", () => {
    const board = proposeOneHandoff(handoffBoard());
    const id = board.handoffs![0].handoff_id;

    const unknown = catchOf(() => setPriority(board, { entity_id: "hnd:ghost", priority: "soft" }, NOW));
    expect(unknown).toBeInstanceOf(Error);
    expectCode(unknown, "unknown_handoff", "unknown handoff");

    const decided = decideHandoff(board, { handoff_id: id, outcome: "accepted", actor: "operator" });
    const decidedErr = catchOf(() => setPriority(decided, { entity_id: id, priority: "realtime" }, NOW));
    expect(decidedErr).toBeInstanceOf(Error);
    expectCode(decidedErr, "already_decided", "decided handoff");
    // The decided handoff keeps no class (the board is untouched).
    expect(decided.handoffs![0].priority).toBeUndefined();
  });

  it("an invalid priority enum errors invalid_input and leaves the board untouched", () => {
    const board = deepFreeze(proposeOneHandoff(handoffBoard()));
    const before = structuredClone(board);
    const err = catchOf(() => setPriority(board, { entity_id: board.handoffs![0].handoff_id, priority: "critical" }, NOW));
    expect(err).toBeInstanceOf(Error);
    expectCode(err, "invalid_input", "invalid priority");
    expect(board).toEqual(before);
  });

  it("an entity id outside the hnd:/evt:/prp: grammars errors invalid_input", () => {
    const board = deepFreeze(proposeOneHandoff(handoffBoard()));
    for (const bad of ["el:abc", "hnd:", "hnd:UPPER", "btc:x", "ses:worker", "", "not-an-id"]) {
      const err = catchOf(() => setPriority(board, { entity_id: bad, priority: "soft" }, NOW));
      expect(err, `entity_id '${bad}' must error`).toBeInstanceOf(Error);
      expectCode(err, "invalid_input", `entity_id '${bad}'`);
    }
  });
});

describe("setPriority — events (board.events[].priority)", () => {
  function eventBoard(): Board {
    return publishEvent(schedBoard(), {
      adapter_id: "adp:alpha",
      severity: "high",
      kind: "evk:review-requested",
      summary: "a review is requested",
    }, NOW);
  }

  it("sets the class on an open (high) event without changing its routing state", () => {
    const board = deepFreeze(eventBoard());
    const id = board.events![0].event_id;
    const next = setPriority(board, { entity_id: id, priority: "deferred" }, NOW);
    expect(next.events![0].priority).toBe("deferred");
    // Severity composition: the class never changes the routing tier —
    // a high event stays open (it interrupts the inbox) whatever its class.
    expect(next.events![0].state).toBe("open");
    expect(validateBoard(next).valid).toBe(true);
  });

  it("an unknown event errors unknown_event; an expired or actioned one errors invalid_event_state", () => {
    const board = eventBoard();
    const id = board.events![0].event_id;

    const unknown = catchOf(() => setPriority(board, { entity_id: "evt:ghost", priority: "soft" }, NOW));
    expect(unknown).toBeInstanceOf(Error);
    expectCode(unknown, "unknown_event", "unknown event");

    // Terminal events (expired/actioned) are historical records: no class
    // re-assignment. Hand-built terminal states (the lazy sweep needs a real
    // clock; the guard is state-based).
    const expired = structuredClone(board);
    expired.events![0].state = "expired";
    const expiredErr = catchOf(() => setPriority(expired, { entity_id: id, priority: "soft" }, NOW));
    expect(expiredErr).toBeInstanceOf(Error);
    expectCode(expiredErr, "invalid_event_state", "expired event");

    const actionedEvent = structuredClone(board);
    actionedEvent.events![0].state = "actioned";
    actionedEvent.events![0].proposal_id = "prp:x";
    const actionedErr = catchOf(() => setPriority(actionedEvent, { entity_id: id, priority: "soft" }, NOW));
    expect(actionedErr).toBeInstanceOf(Error);
    expectCode(actionedErr, "invalid_event_state", "actioned event");
  });
});

describe("setPriority — pending proposals (the board-side registry board.proposal_priorities[])", () => {
  it("upserts a registry entry for a prp: id (latest wins; set_at stamped)", () => {
    const board = schedBoard();
    const first = setPriority(board, { entity_id: "prp:aaa", priority: "realtime" }, NOW);
    expect(first.proposal_priorities).toEqual([
      { proposal_id: "prp:aaa", priority: "realtime", set_at: iso(0) },
    ]);
    expect(validateBoard(first).valid).toBe(true);

    const second = setPriority(first, { entity_id: "prp:aaa", priority: "deferred" }, NOW + HOUR);
    expect(second.proposal_priorities).toEqual([
      { proposal_id: "prp:aaa", priority: "deferred", set_at: iso(-HOUR) },
    ]);

    // A second proposal appends; entries are keyed by proposal_id.
    const third = setPriority(second, { entity_id: "prp:bbb", priority: "soft" }, NOW + 2 * HOUR);
    expect(third.proposal_priorities).toHaveLength(2);
    expect(third.proposal_priorities!.map((e) => e.proposal_id)).toEqual(["prp:aaa", "prp:bbb"]);
  });

  it("the domain does not check proposal existence (the board store holds no scene data); the scheduler ignores dangling entries", () => {
    const board = setPriority(schedBoard(), { entity_id: "prp:ghost", priority: "realtime" }, NOW);
    // The registry entry is stored (the MCP layer pre-checks existence).
    expect(board.proposal_priorities).toHaveLength(1);
    // With no pending proposals, the scheduling state ignores the dangling entry.
    const state = buildSchedulingState(board, { pending_proposals: [], nowMs: NOW });
    expect(state.totals.pending).toBe(0);
    expect(state.classes.realtime.pending_proposals).toBe(0);
  });

  it("an invalid priority or a malformed prp: id errors invalid_input", () => {
    const board = deepFreeze(schedBoard());
    const badPriority = catchOf(() => setPriority(board, { entity_id: "prp:aaa", priority: "urgent" }, NOW));
    expect(badPriority).toBeInstanceOf(Error);
    expectCode(badPriority, "invalid_input", "invalid priority");
    const badId = catchOf(() => setPriority(board, { entity_id: "prp:", priority: "soft" }, NOW));
    expect(badId).toBeInstanceOf(Error);
    expectCode(badId, "invalid_input", "malformed prp: id");
  });
});

describe("buildSchedulingState — counts, budget (overdue), aging and next-due per class", () => {
  it("an empty board renders three zeroed classes with null hints", () => {
    const state = buildSchedulingState(createBoard(), { nowMs: NOW });
    expect(Object.keys(state.classes)).toEqual(["realtime", "soft", "deferred"]);
    for (const cls of PRIORITY_CLASSES) {
      expect(state.classes[cls]).toEqual({
        pending_handoffs: 0,
        open_events: 0,
        pending_proposals: 0,
        overdue_handoffs: 0,
        overdue_events: 0,
        overdue_proposals: 0,
        oldest_age_ms: null,
        next_due_at: null,
      });
    }
    expect(state.totals).toEqual({ pending: 0, overdue: 0 });
  });

  it("counts pending handoffs, awaiting-action events and pending proposals per class (absent class = soft)", () => {
    let board = handoffBoard();
    // Three pending handoffs: h0 realtime (explicit), h1 deferred (explicit),
    // h2 absent -> the documented default soft.
    board = proposeOneHandoff(board); // h0
    board = proposeOneHandoff(board); // h1
    board = proposeOneHandoff(board); // h2: absent -> soft
    board = setPriority(board, { entity_id: board.handoffs![0].handoff_id, priority: "realtime" }, NOW);
    board = setPriority(board, { entity_id: board.handoffs![1].handoff_id, priority: "deferred" }, NOW);
    // Backdate the handoffs to NOW (proposeHandoff stamps the real clock):
    // age 0 -> nothing is overdue in the counts test.
    for (const handoff of board.handoffs!) handoff.proposed_at = iso(0);
    // Events: one open high (batched? no — high is open), one batched low.
    board = publishEvent(board, { adapter_id: "adp:alpha", severity: "high", kind: "evk:a", summary: "a" }, NOW);
    board = publishEvent(board, { adapter_id: "adp:alpha", severity: "low", kind: "evk:b", summary: "b" }, NOW);
    board = setPriority(board, { entity_id: board.events![0].event_id, priority: "realtime" }, NOW);
    // Proposals: two pending — one registry realtime (fresh: the realtime
    // budget is 15 minutes), one absent (soft).
    const pendingProposals = [
      { proposal_id: "prp:p1", created_at: iso(0) },
      { proposal_id: "prp:p2", created_at: iso(3 * HOUR) },
    ];
    board = setPriority(board, { entity_id: "prp:p1", priority: "realtime" }, NOW);

    const state = buildSchedulingState(board, { pending_proposals: pendingProposals, nowMs: NOW });

    expect(state.classes.realtime).toMatchObject({
      pending_handoffs: 1,
      open_events: 1,
      pending_proposals: 1,
    });
    expect(state.classes.soft).toMatchObject({
      pending_handoffs: 1, // h1 absent -> soft
      open_events: 1, // the low event absent -> soft
      pending_proposals: 1, // prp:p2 absent -> soft
    });
    expect(state.classes.deferred).toMatchObject({
      pending_handoffs: 1, // h2 explicit deferred
      open_events: 0,
      pending_proposals: 0,
    });
    // Terminal events (expired/actioned) never count: hand-build one.
    const withTerminal = structuredClone(board);
    withTerminal.events!.push({
      event_id: "evt:dead",
      adapter_id: "adp:alpha",
      severity: "low",
      kind: "evk:c",
      summary: "c",
      published_at: iso(0),
      state: "expired",
    });
    const state2 = buildSchedulingState(withTerminal, { pending_proposals: pendingProposals, nowMs: NOW });
    expect(state2.classes.soft.open_events).toBe(1);
    // Totals compose the three kinds across the classes.
    expect(state.totals.pending).toBe(3 + 2 + 2);
    expect(state.totals.overdue).toBe(0);
  });

  it("the budget: an item past its class deadline is overdue (strict: age > deadline)", () => {
    let board = handoffBoard();
    board = proposeOneHandoff(board); // h0: realtime, 15min+1ms old -> overdue
    board = proposeOneHandoff(board); // h1: soft (absent), 23h old -> not overdue
    board = setPriority(board, { entity_id: board.handoffs![0].handoff_id, priority: "realtime" }, NOW);
    // Backdate the handoffs past/far from their class budgets.
    board.handoffs![0].proposed_at = iso(15 * MINUTE + 1);
    // h2: soft, 23h old -> not overdue.
    board.handoffs![1].proposed_at = iso(23 * HOUR);
    // A deferred handoff 8 days old -> overdue.
    board = proposeOneHandoff(board);
    board = setPriority(board, { entity_id: board.handoffs![2].handoff_id, priority: "deferred" }, NOW);
    board.handoffs![2].proposed_at = iso(8 * DAY);

    const state = buildSchedulingState(board, { nowMs: NOW });
    expect(state.classes.realtime.overdue_handoffs).toBe(1);
    expect(state.classes.realtime.pending_handoffs).toBe(1);
    expect(state.classes.soft.overdue_handoffs).toBe(0);
    expect(state.classes.deferred.overdue_handoffs).toBe(1);
    expect(state.totals.overdue).toBe(2);
    expect(state.totals.pending).toBe(3);
  });

  it("aging: oldest_age_ms is the oldest live item; next_due_at is the earliest due among non-overdue items", () => {
    let board = handoffBoard();
    board = proposeOneHandoff(board); // h1: soft, 1h old -> due in 23h
    board = proposeOneHandoff(board); // h2: soft, 5h old -> due in 19h (earliest)
    board.handoffs![0].proposed_at = iso(1 * HOUR);
    board.handoffs![1].proposed_at = iso(5 * HOUR);
    // A realtime handoff 1h old -> already overdue (excluded from next_due).
    board = proposeOneHandoff(board);
    board = setPriority(board, { entity_id: board.handoffs![2].handoff_id, priority: "realtime" }, NOW);
    board.handoffs![2].proposed_at = iso(1 * HOUR);

    const state = buildSchedulingState(board, { nowMs: NOW });
    // soft: oldest = 5h; next due = 5h-old item's deadline (created + 24h).
    expect(state.classes.soft.oldest_age_ms).toBe(5 * HOUR);
    expect(state.classes.soft.next_due_at).toBe(new Date(NOW - 5 * HOUR + 24 * HOUR).toISOString());
    // realtime: the only item is overdue -> no next due.
    expect(state.classes.realtime.oldest_age_ms).toBe(1 * HOUR);
    expect(state.classes.realtime.next_due_at).toBeNull();
    // deferred: empty -> null hints.
    expect(state.classes.deferred.oldest_age_ms).toBeNull();
    expect(state.classes.deferred.next_due_at).toBeNull();
  });

  it("a proposal with an unknown age (null created_at) counts but never ages", () => {
    const state = buildSchedulingState(createBoard(), {
      pending_proposals: [{ proposal_id: "prp:x", created_at: null }],
      nowMs: NOW,
    });
    expect(state.classes.soft.pending_proposals).toBe(1);
    expect(state.classes.soft.overdue_proposals).toBe(0);
    expect(state.classes.soft.oldest_age_ms).toBeNull();
    expect(state.classes.soft.next_due_at).toBeNull();
  });

  it("is a pure read: the board and the input are never mutated", () => {
    let board = handoffBoard();
    board = proposeOneHandoff(board);
    board = publishEvent(board, { adapter_id: "adp:alpha", severity: "low", kind: "evk:a", summary: "a" }, NOW);
    const frozenBoard = deepFreeze(structuredClone(board));
    const frozenInput = deepFreeze({
      pending_proposals: [{ proposal_id: "prp:p1", created_at: iso(0) }],
      nowMs: NOW,
    });
    const before = structuredClone(frozenBoard);
    buildSchedulingState(frozenBoard, frozenInput);
    expect(frozenBoard).toEqual(before);
  });
});

describe("severity composition (class orders the queue; severity gates the interruption)", () => {
  it("a high-severity event with class deferred still interrupts the inbox (open)", () => {
    let board = schedBoard();
    board = publishEvent(board, { adapter_id: "adp:alpha", severity: "high", kind: "evk:a", summary: "urgent thing" }, NOW);
    board = setPriority(board, { entity_id: board.events![0].event_id, priority: "deferred" }, NOW);
    saveBoard(scenesDir, board);
    // The inbox still surfaces the open high event (severity gates the interruption).
    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.items.filter((item) => item.kind === "event")).toHaveLength(1);
    // The scheduling dimension budgets it as deferred (the class is orthogonal).
    const state = buildSchedulingState(board, { nowMs: NOW });
    expect(state.classes.deferred.open_events).toBe(1);
  });

  it("a low-severity event with class realtime still batches (never interrupts)", () => {
    let board = schedBoard();
    board = publishEvent(board, { adapter_id: "adp:alpha", severity: "low", kind: "evk:a", summary: "quiet thing" }, NOW);
    board = setPriority(board, { entity_id: board.events![0].event_id, priority: "realtime" }, NOW);
    saveBoard(scenesDir, board);
    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.items.filter((item) => item.kind === "event")).toHaveLength(0);
    const state = buildSchedulingState(board, { nowMs: NOW });
    expect(state.classes.realtime.open_events).toBe(1);
  });
});

describe("_board_pulse scheduling dimension (additive output; existing dimensions intact)", () => {
  it("renders the scheduling dimension over handoffs, events and proposals; draft/applied and the other dimensions stay intact", () => {
    // Scene with one pending proposal.
    let scene = createScene("page:sched");
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "A1",
      provenance: { kind: "human", origin: "operator" },
      key: "A1",
    });
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename A1",
      origin: "agent:architect",
      payload: { element_id: scene.semantic_layer.nodes[0].id, patch: { title: "Renamed" } },
    });
    saveScene(scenesDir, scene);
    const proposalId = scene.semantic_layer.agent_actions[0].proposal_id;

    // Board: the space, the adapter, a session endpoint, one pending handoff
    // (realtime), one open high event (deferred) and the proposal registry.
    let board = handoffBoard();
    board = proposeOneHandoff(board);
    board = setPriority(board, { entity_id: board.handoffs![0].handoff_id, priority: "realtime" }, NOW);
    board = publishEvent(board, { adapter_id: "adp:alpha", severity: "high", kind: "evk:a", summary: "a" }, NOW);
    board = setPriority(board, { entity_id: board.events![0].event_id, priority: "deferred" }, NOW);
    board = setPriority(board, { entity_id: proposalId, priority: "realtime" }, NOW);
    saveBoard(scenesDir, board);

    const pulse = boardPulse(scenesDir);
    // The additive dimension.
    expect(pulse.scheduling.classes.realtime).toMatchObject({
      pending_handoffs: 1,
      open_events: 0,
      pending_proposals: 1,
    });
    expect(pulse.scheduling.classes.deferred).toMatchObject({ open_events: 1 });
    expect(pulse.scheduling.classes.soft).toMatchObject({
      pending_handoffs: 0,
      open_events: 0,
      pending_proposals: 0,
    });
    // The existing dimensions keep their exact shape.
    expect(pulse.spaces).toHaveLength(1);
    expect(pulse.spaces[0].space_id).toBe("page:sched");
    expect(pulse.totals.pending_proposals).toBe(1);
    expect(pulse.totals.open_events).toBe(1);
    expect(pulse.totals.pending_decisions).toBe(2);
    expect(pulse.org_chart.totals.pending_handoffs).toBe(1);
    expect(pulse.events.open_high).toBe(1);
    // Draft vs applied: the pending proposal is draft, nothing applied yet.
    expect(pulse.spaces[0].draft.pending_proposals).toBe(1);
    expect(pulse.spaces[0].applied.decided_proposals).toBe(0);
  });

  it("the scheduling dimension is board-wide: the space_id filter narrows rows/totals but not scheduling", () => {
    let scene = createScene("page:sched");
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "A1",
      provenance: { kind: "human", origin: "operator" },
      key: "A1",
    });
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Rename A1",
      origin: "agent:architect",
      payload: { element_id: scene.semantic_layer.nodes[0].id, patch: { title: "Renamed" } },
    });
    saveScene(scenesDir, scene);
    let board = handoffBoard();
    board = proposeOneHandoff(board);
    saveBoard(scenesDir, board);

    const filtered = boardPulse(scenesDir, { space_id: "page:other" });
    // The filter narrows the rows (no row for an off-board space) and the
    // inbox-aligned totals, but the scheduling dimension stays board-wide
    // (the org_chart/events precedent): the pending handoff still counts.
    expect(filtered.spaces).toHaveLength(0);
    expect(filtered.totals.pending_proposals).toBe(0);
    expect(filtered.scheduling.classes.soft.pending_handoffs).toBe(1);
  });
});

describe("S2/S3: additive optional board fields — stored boards stay valid", () => {
  it("a board without the scheduling fields validates (stored 0.3.0 shape)", () => {
    const board = createBoard();
    expect(board.proposal_priorities).toBeUndefined();
    expect(validateBoard(board).valid).toBe(true);
  });

  it("the schema accepts well-formed priority fields and rejects malformed ones", () => {
    let board = handoffBoard();
    board = proposeOneHandoff(board);
    board = setPriority(board, { entity_id: board.handoffs![0].handoff_id, priority: "realtime" }, NOW);
    board = publishEvent(board, { adapter_id: "adp:alpha", severity: "low", kind: "evk:a", summary: "a" }, NOW);
    board = setPriority(board, { entity_id: board.events![0].event_id, priority: "deferred" }, NOW);
    board = setPriority(board, { entity_id: "prp:aaa", priority: "soft" }, NOW);
    expect(validateBoard(board).valid).toBe(true);

    // Bad priority enum on a handoff.
    const badHandoff = structuredClone(board);
    badHandoff.handoffs![0].priority = "critical" as PriorityClass;
    expect(validateBoard(badHandoff).valid).toBe(false);

    // Bad priority enum on an event.
    const badEvent = structuredClone(board);
    badEvent.events![0].priority = "robot" as PriorityClass;
    expect(validateBoard(badEvent).valid).toBe(false);

    // Malformed registry entries.
    const badEntryId = structuredClone(board);
    badEntryId.proposal_priorities![0].proposal_id = "prp:UPPER";
    expect(validateBoard(badEntryId).valid).toBe(false);
    const badEntryPriority = structuredClone(board);
    badEntryPriority.proposal_priorities![0].priority = "urgent" as PriorityClass;
    expect(validateBoard(badEntryPriority).valid).toBe(false);
    const missingSetAt = structuredClone(board);
    delete (missingSetAt.proposal_priorities![0] as Record<string, unknown>).set_at;
    expect(validateBoard(missingSetAt).valid).toBe(false);
    // Unknown field on a registry entry (additionalProperties: false).
    const extraField = structuredClone(board);
    (extraField.proposal_priorities![0] as Record<string, unknown>).weight = 3;
    expect(validateBoard(extraField).valid).toBe(false);
  });

  it("priority fields and the registry round-trip through the board store", () => {
    let board = handoffBoard();
    board = proposeOneHandoff(board);
    board = setPriority(board, { entity_id: board.handoffs![0].handoff_id, priority: "realtime" }, NOW);
    board = setPriority(board, { entity_id: "prp:aaa", priority: "deferred" }, NOW);
    saveBoard(scenesDir, board);
    const stored = getBoard(scenesDir);
    expect(stored.handoffs![0].priority).toBe("realtime");
    expect(stored.proposal_priorities).toEqual([
      { proposal_id: "prp:aaa", priority: "deferred", set_at: iso(0) },
    ]);
  });
});