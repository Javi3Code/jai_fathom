/**
 * Control surface (v0.6, odd/tasks/fathom-core-v0.6.md T4): the board's live
 * pulse — a pure read-only query over the board document and the scene files
 * rendering RECOVERABILITY (S4): what is draft and revisable vs what is
 * applied effect. Never a risk score, never a new gate: the proposal →
 * human-decision discipline (ADR 0005) stays the only approval point.
 *
 * The draft/applied separation is the core of the view — every item is
 * classified into exactly one side, never ambiguous:
 *
 * - DRAFT (revisable / awaiting a human decision or still live): pending
 *   proposals, active sessions (`requested`, `running`, `awaiting_input`) with
 *   their state, steering queue depth (`steer_queue.length`), the open question
 *   while `awaiting_input` and variant-request presence, and `returned`
 *   results not yet decided;
 * - APPLIED (effect, decided): decided proposals (`accepted`, `modified`,
 *   `rejected`), terminal sessions (`completed`, `failed`, `cancelled`) and
 *   decided results (`accepted`, `changes_requested`, `discarded`).
 *
 * Board-level pending totals compose on top of the Agent Inbox aggregation
 * (`listInbox` in inbox.ts — the single source of truth for "what needs a
 * human decision"): the pending side is never re-implemented here, so the
 * pulse totals and `_inbox_list` can never diverge. v0.8 T4 adds the additive
 * `events` dimension (the tiered event channel — counts per state and
 * severity of the board's events plus the bounded batched summary, via
 * `buildEventBatch` in events.ts) and the additive `totals.open_events` key
 * (aligned with the inbox events total; `pending_decisions` includes the open
 * high events). Scene files are the proposal source (the inbox discipline): a
 * space the board does not list still feeds the board totals, while the
 * per-space rows cover the spaces on the board. The applied side (decided
 * proposals) is new logic — the inbox never counts decided proposals — read
 * from each board space's scene file; a board space without a scene file
 * holds no proposals (zero counts), while a corrupt scene file surfaces as
 * its typed error (the inbox discipline).
 *
 * Telemetry stays cheap (S4): counts, depths and states only — no model
 * calls, no timestamps beyond what the stored documents already carry.
 * v0.9 T2 (odd/tasks/fathom-core-v0.9.md) adds the additive `scheduling`
 * dimension (the scheduler with priority classes — counts per class, the
 * age-based budget's overdue/aging per class and the next-due hint; board-
 * wide, the proposal side fed from an unfiltered inbox snapshot).
 * Read-only: the board and the scenes are never written.
 */
import { getBoard } from "./board.js";
import { FathomStoreError } from "./errors.js";
import { buildEventBatch, type PulseEvents } from "./events.js";
import { INBOX_LIMIT_MAX, listInbox } from "./inbox.js";
import { buildOrgChart, type OrgChart } from "./org-chart.js";
import { buildSchedulingState, type SchedulingState } from "./scheduler.js";
import { getScene } from "./store.js";
import type { SessionState, WorkSession } from "./types.js";

/** Session states that are still live (the draft side of the view). */
const ACTIVE_SESSION_STATES: readonly SessionState[] = [
  "requested",
  "running",
  "awaiting_input",
];

/** One session line of the pulse (draft side). */
export interface PulseSession {
  session_id: string;
  state: SessionState;
  /** Steering queue depth: `steer_queue.length` (0 when the field is absent). */
  steer_queue_depth: number;
  /** The open question, present only while the session is `awaiting_input`. */
  open_question?: { prompt: string; asked_at: string };
  /** Whether the session carries a variant_request (presence only). */
  has_variant_request: boolean;
}

/** One per-space row of the pulse: the draft vs applied separation. */
export interface SpacePulse {
  space_id: string;
  draft: {
    /** Pending proposals awaiting a human decision. */
    pending_proposals: number;
    /** Active sessions (requested, running, awaiting_input) with their live state. */
    active_sessions: PulseSession[];
    /** Returned results not yet decided. */
    returned_results: number;
  };
  applied: {
    /** Decided proposals (accepted, modified, rejected). */
    decided_proposals: number;
    /** Terminal sessions (completed, failed, cancelled). */
    terminal_sessions: number;
    /** Decided results (accepted, changes_requested, discarded). */
    decided_results: number;
  };
}

export interface BoardPulseInput {
  /** Optional space filter: only that space's row is rendered (the _inbox_list filter semantics). */
  space_id?: string;
}

export interface BoardPulse {
  /** One row per space on the board (the filter narrows it). */
  spaces: SpacePulse[];
  totals: {
    /** Spaces on the board (after the filter). */
    spaces: number;
    /** Pending proposals board-wide (aligned with _inbox_list). */
    pending_proposals: number;
    /** awaiting_input sessions with an open question (aligned with _inbox_list). */
    open_questions: number;
    /** Returned results not yet decided (aligned with _inbox_list). */
    returned_results: number;
    /** Total pending decisions = the three above (aligned with _inbox_list totals.total). */
    pending_decisions: number;
    /** Active sessions across the rendered rows. */
    active_sessions: number;
    /**
     * Open high-severity board events (v0.8 T4 additive): aligned with the
     * `_inbox_list` events total; `pending_decisions` includes them (the
     * pending side is the four kinds above, never re-implemented).
     */
    open_events: number;
  };
  /**
   * The org chart team view (v0.8 T3, odd/tasks/fathom-core-v0.8.md): one
   * member per harness adapter and per work session — active sessions / session
   * states, delegation links in/out and handoff counts split into the draft
   * side (pending) and the applied side (decided), so the draft-vs-applied
   * separation stays intact inside the new dimension. Delegation links are
   * human-actor topology, neither draft nor applied. ADDITIVE output field:
   * the spaces rows and totals keep their exact v0.6 shape. The dimension is
   * board-wide — delegation links and handoffs carry no space, so the
   * space_id filter does not narrow it.
   */
  org_chart: OrgChart;
  /**
   * The tiered event channel dimension (v0.8 T4, odd/tasks/fathom-core-
   * v0.8.md): counts per state and severity of the board's events (open high
   * events interrupt the inbox; batched low/medium events batch here and
   * expire after a bounded lifetime) plus the bounded batched summary. ADDITIVE
   * output field: the spaces rows and the v0.6 totals keys keep their exact
   * shape (`open_events` joins the totals as the additive pending-side key).
   * The dimension is board-wide (the org_chart precedent — the space_id
   * filter does not narrow it). Cheap telemetry (S4): counts and a bounded
   * list of summaries, no model calls.
   */
  events: PulseEvents;
  /**
   * The scheduling dimension (v0.9 T2, odd/tasks/fathom-core-v0.9.md):
   * counts per priority class (pending handoffs, awaiting-action events,
   * pending proposals), overdue/aging items per class (the age-based budget)
   * and the next-due hint — the scheduler's cheap state over the board and
   * the pending-proposal snapshot. ADDITIVE output field: the spaces rows,
   * the totals keys and the org_chart/events dimensions keep their exact
   * shape. The dimension is board-wide (the org_chart/events precedent —
   * handoffs and events carry no space; the proposal side uses an
   * unfiltered inbox snapshot even under a space filter). Cheap telemetry
   * (S4): counts and timestamps already stored, no model calls.
   */
  scheduling: SchedulingState;
}

/** Render one session line: state, steer depth, open question, variant presence. */
function pulseSession(session: WorkSession): PulseSession {
  const line: PulseSession = {
    session_id: session.session_id,
    state: session.state,
    steer_queue_depth: session.steer_queue?.length ?? 0,
    has_variant_request: session.variant_request !== undefined,
  };
  // The open question renders only while the session is awaiting_input.
  if (session.state === "awaiting_input" && session.question !== undefined) {
    line.open_question = {
      prompt: session.question.prompt,
      asked_at: session.question.asked_at,
    };
  }
  return line;
}

/**
 * Count the decided (non-pending) proposals of one space's scene file. A
 * board space without a scene file holds no proposals (zero counts — the
 * inbox discipline: scene files are the proposal source); any other read
 * failure (a corrupt scene file) surfaces as its typed error, never hidden.
 */
function countDecidedProposals(scenesDir: string, spaceId: string): number {
  let scene;
  try {
    scene = getScene(scenesDir, spaceId);
  } catch (error) {
    if (error instanceof FathomStoreError && error.code === "scene_not_found") {
      return 0;
    }
    throw error;
  }
  return scene.semantic_layer.agent_actions.filter((action) => action.state !== "pending").length;
}

/**
 * Render the board's live control-surface state (v0.6 T4): one row per space
 * on the board separating the DRAFT (revisable: pending proposals, active
 * sessions with their steer depth / open question / variant-request presence,
 * returned results) from the APPLIED effect (decided proposals, terminal
 * sessions, decided results), plus board-level totals whose pending side
 * composes on top of the `_inbox_list` aggregation (never re-implemented, so
 * the two can never diverge). Read-only: nothing is ever written. A missing
 * board is the typed `board_not_found` (the existing convention).
 */
export function boardPulse(scenesDir: string, input: BoardPulseInput = {}): BoardPulse {
  const board = getBoard(scenesDir); // missing board -> board_not_found (convention)

  // Board-level pending decisions AND per-space pending proposal counts:
  // ONE inbox aggregation (v0.7 hardening — the previous per-space listInbox
  // re-runs cost S+1 full scans). The single call keeps the row/totals
  // alignment guarantee: rows and totals derive from the same snapshot, so
  // they can never diverge. The space_id filter (when present) narrows the
  // call exactly like _inbox_list; the limit is the maximum page (500) so
  // the derived per-space counts cover the full queue up to that bound
  // (beyond it, rows reflect the page while totals stay full — the same
  // page/totals semantics as _inbox_list).
  const inbox = listInbox(scenesDir, {
    ...(input.space_id !== undefined ? { space_id: input.space_id } : {}),
    limit: INBOX_LIMIT_MAX,
  });
  const inboxTotals = inbox.totals;
  // Per-space pending proposal counts derived from the single aggregation's
  // items (proposal items carry their space_id).
  const pendingProposalsBySpace = new Map<string, number>();
  for (const item of inbox.items) {
    if (item.kind !== "proposal" || item.space_id === undefined) continue;
    pendingProposalsBySpace.set(item.space_id, (pendingProposalsBySpace.get(item.space_id) ?? 0) + 1);
  }

  // Rows: the spaces on the board (the filter narrows them). A space the
  // board does not list has no row — but its scene file still feeds the
  // inbox-aligned totals above (scene files are the proposal source).
  const rows: SpacePulse[] = [];
  let activeSessions = 0;
  for (const space of board.spaces) {
    if (input.space_id !== undefined && space.space_id !== input.space_id) continue;

    // Draft side: the pending proposal count is derived from the single inbox
    // aggregation above (per-space proposal items), so the row and the board
    // totals can never diverge.
    const pendingProposals = pendingProposalsBySpace.get(space.space_id) ?? 0;

    // Sessions: active (draft) vs terminal (applied), in board order.
    const activeSessionsOfSpace = board.work_sessions.filter(
      (session) =>
        session.originating_space_id === space.space_id &&
        ACTIVE_SESSION_STATES.includes(session.state),
    );
    const terminalSessions = board.work_sessions.filter(
      (session) =>
        session.originating_space_id === space.space_id &&
        !ACTIVE_SESSION_STATES.includes(session.state),
    );
    activeSessions += activeSessionsOfSpace.length;

    // Results: returned (draft) vs decided (applied), by originating space.
    const spaceSessionIds = new Set(
      board.work_sessions
        .filter((session) => session.originating_space_id === space.space_id)
        .map((session) => session.session_id),
    );
    let returnedResults = 0;
    let decidedResults = 0;
    for (const result of board.results) {
      if (!spaceSessionIds.has(result.session_id)) continue;
      if (result.state === "returned") returnedResults += 1;
      else decidedResults += 1;
    }

    rows.push({
      space_id: space.space_id,
      draft: {
        pending_proposals: pendingProposals,
        active_sessions: activeSessionsOfSpace.map(pulseSession),
        returned_results: returnedResults,
      },
      applied: {
        decided_proposals: countDecidedProposals(scenesDir, space.space_id),
        terminal_sessions: terminalSessions.length,
        decided_results: decidedResults,
      },
    });
  }

  return {
    spaces: rows,
    totals: {
      spaces: rows.length,
      pending_proposals: inboxTotals.proposals,
      open_questions: inboxTotals.questions,
      returned_results: inboxTotals.results,
      pending_decisions: inboxTotals.total,
      active_sessions: activeSessions,
      // v0.8 T4: the additive pending-side key, aligned with the inbox
      // events total (pending_decisions = the four kinds above).
      open_events: inboxTotals.events,
    },
    // v0.8 T3: the org chart team view (additive output field). Board-wide:
    // delegation links and handoffs carry no space, so the space_id filter
    // does not narrow this dimension.
    org_chart: buildOrgChart(board),
    // v0.8 T4: the tiered event channel dimension (additive output field).
    // Board-wide (the org_chart precedent); cheap counts + bounded summary.
    events: buildEventBatch(board),
    // v0.9 T2: the scheduling dimension (additive output field). Board-wide
    // (the org_chart/events precedent): handoffs and events carry no space.
    // The proposal side needs an unfiltered inbox snapshot; when the space
    // filter is present the single filtered call above cannot serve it, so a
    // second (unfiltered) aggregation runs — one extra full scan under a
    // filter, never per-space (the v0.7 hardening bound).
    scheduling: buildSchedulingState(board, {
      pending_proposals: (input.space_id !== undefined
        ? listInbox(scenesDir, { limit: INBOX_LIMIT_MAX })
        : inbox
      ).items
        .filter((item) => item.kind === "proposal")
        .map((item) => ({ proposal_id: item.id, created_at: item.queued_at })),
    }),
  };
}
