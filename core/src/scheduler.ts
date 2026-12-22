/**
 * Scheduler with priority classes (v0.9 T2, odd/tasks/fathom-core-v0.9.md):
 * the AOS kernel pattern absorbed — scheduling optimizes goal progress
 * subject to policy, risk and budget constraints, and work carries declared
 * speed classes (arXiv 2607.25076 / 2608.03214). FATHOM routes events by
 * severity (v0.8 T4) but had no urgency class or budget notion; this module
 * adds both as cheap, additive state.
 *
 * THE PRIORITY CLASS: an additive optional `priority: realtime|soft|deferred`
 * on handoffs (`board.handoffs[].priority`), events
 * (`board.events[].priority`) and pending proposals. The proposal class
 * lives in the board-side registry `board.proposal_priorities[]` — the
 * scene schema is frozen at 0.6.0 with `additionalProperties: false` and the
 * `_scene_propose` input shape is frozen (S3), so the proposal record itself
 * cannot carry the class; the registry keeps the scene untouched and the
 * class joinable at read time. The default when absent is `soft`
 * (PRIORITY_DEFAULT — documented). Validation: the enum grammar errors
 * `invalid_input` (the domain owns the enum, the EVENT_SEVERITIES precedent).
 *
 * THE BUDGET: an age-based deadline per class (PRIORITY_DUE_MS — the cheap
 * budget notion: realtime 15 minutes, soft 24 hours, deferred 7 days; no
 * stored budget state, no model calls). An item is OVERDUE when its age
 * exceeds its class's deadline (strict: age > deadline). The scheduling
 * state answers "what is due/overdue per class" without model calls (S4).
 *
 * SEVERITY COMPOSITION (the routing interaction with v0.8 T4): severity
 * GATES THE INTERRUPTION — high events are born `open` and interrupt the
 * Agent Inbox whatever their class; low/medium events batch and expire. The
 * priority class ORDERS THE QUEUE AND BUDGETS THE DEADLINE — within a class,
 * items are scheduled by age and the class's deadline decides overdue. The
 * two axes are orthogonal: a high-severity event with class `deferred` still
 * interrupts (severity wins on routing); a low event with class `realtime`
 * still batches (and its 15-minute budget makes it overdue fast — the
 * control surface sees it aging, the inbox does not interrupt for it).
 *
 * THE SCHEDULING STATE: `buildSchedulingState` is a pure read over the board
 * and the pending-proposal snapshot the `_board_pulse` already aggregates
 * (the single inbox call — never re-implemented, so the pulse totals and the
 * scheduling dimension can never diverge): counts per class (pending
 * handoffs, awaiting-action events, pending proposals), overdue/aging items
 * per class and the next-due hint. It feeds the additive `scheduling`
 * dimension of `_board_pulse`; the draft-vs-applied separation and the
 * existing dimensions stay intact.
 *
 * THE LIFECYCLE: `setPriority` assigns/replaces the class of a LIVE item —
 * a pending handoff (`hnd:`), an awaiting-action event (`evt:`) or a pending
 * proposal (`prp:`, registry upsert). Terminal items are historical records
 * and cannot be re-classed (`already_decided` for a decided handoff or
 * proposal, `invalid_event_state` for an expired/actioned event). The MCP
 * layer records the lifecycle in the append-only command log
 * (`cmd:priority-set`, the T1 `cmd:` grammar). Proposal existence is checked
 * at the MCP layer (the board store holds no scene data — the same split as
 * the `_event_action` pre-check); the domain upserts the registry verbatim
 * and the scheduler ignores dangling entries.
 *
 * Purity follows the board mutators (org-chart.ts): every function returns a
 * NEW board and never mutates its input. S3: board.json gains additive
 * optional fields only; stored 0.3.0 documents stay valid. S4: cheap state —
 * records and counts only, no model calls, no new gates beyond the existing
 * proposal→decision discipline.
 */
import {
  EVENT_ID_PATTERN,
  HANDOFF_ID_PATTERN,
  PRIORITY_CLASSES,
  PROPOSAL_ID_PATTERN,
  type Board,
  type PriorityClass,
  type ProposalPriorityEntry,
} from "./types.js";
import { FathomIntegrityError, FathomProposalError, FathomValidationError } from "./errors.js";
// v0.10 T3 (B5 single-sourcing): the CANONICAL lazy expiry sweep (events.ts
// — the TTL and the sweep predicate live in ONE place; the T2 mirror is
// gone). The scheduler reuses it on the evt: path.
import { sweepExpired } from "./events.js";

/**
 * The default priority class when a record carries no `priority` field
 * (documented, S3): every handoff, event and pending proposal without an
 * explicit class is scheduled as `soft` — the working class. The upgrade
 * lift does NOT backfill: absence is the documented default, never a stored
 * guess.
 */
export const PRIORITY_DEFAULT: PriorityClass = "soft";

/**
 * The per-class budget — the age-based deadline (the cheap budget notion,
 * documented; no stored budget state, no model calls): an item is OVERDUE
 * when its age exceeds its class's deadline (strict: age > deadline).
 * `realtime` demands attention within 15 minutes, `soft` within 24 hours
 * (the batched-event lifetime precedent), `deferred` within 7 days.
 *
 * v0.10 T5 (E8): the record is FROZEN — a runtime rewrite of a budget would
 * silently re-schedule every overdue computation (the v0.9 L5 advisory: the
 * mutable Record was reescritable at runtime). `Object.freeze` + the
 * `Readonly` type make the mutation a typed error at compile time and a
 * runtime TypeError; every consumer is read-only.
 */
export const PRIORITY_DUE_MS: Readonly<Record<PriorityClass, number>> = Object.freeze({
  realtime: 15 * 60 * 1000,
  soft: 24 * 60 * 60 * 1000,
  deferred: 7 * 24 * 60 * 60 * 1000,
});

/**
 * The bounded-retention cap of the proposal-priority registry (v0.10 T5
 * E2): `board.proposal_priorities[]` grows one entry per `_priority_set` on
 * a `prp:` id and keeps entries for decided proposals as history — without
 * a bound it grows monotonically (the v0.9 L5 advisory). The cap follows
 * the COMMAND_LOG_LIMIT_MAX precedent (500). On a NEW-entry upsert at the
 * cap, the oldest entry by `set_at` (ties: insertion order — the
 * earliest-inserted among equal timestamps goes first) is evicted before
 * the push. Eviction drops class METADATA only: an evicted proposal falls
 * back to the documented default class (PRIORITY_DEFAULT) in the scheduling
 * state — never scene content, never a gate (S4).
 */
export const PROPOSAL_PRIORITY_REGISTRY_MAX = 500;

export interface SetPriorityInput {
  /**
   * The entity to classify, dispatched by id prefix: a handoff (`hnd:<slug>`),
   * an event (`evt:<slug>`) or a pending proposal (`prp:<slug>` — the
   * board-side registry upsert; the MCP layer pre-checks the proposal's
   * existence and pending state, the board store holds no scene data).
   */
  entity_id: string;
  /** The priority class: `realtime` | `soft` | `deferred` (the domain owns the enum). */
  priority: string;
}

/**
 * Resolve the effective class of a record: the stored `priority` when
 * present, the documented default `soft` when absent (S3: absence is the
 * default, never a stored guess).
 */
function effectivePriority(stored: PriorityClass | undefined): PriorityClass {
  return stored ?? PRIORITY_DEFAULT;
}

/**
 * Assign or replace the priority class of a LIVE item (v0.9 T2). Pure:
 * returns a new board. The entity is dispatched by id prefix:
 *
 * - `hnd:` — a PENDING handoff gains/replaces `priority` (the handoff
 *   record); an unknown id errors `unknown_handoff` and a decided handoff
 *   errors `already_decided` (a decided handoff is a historical record).
 * - `evt:` — an `open`/`batched` event gains/replaces `priority`; an unknown
 *   id errors `unknown_event` and an `expired`/`actioned` event errors
 *   `invalid_event_state` (terminal records). The class never changes the
 *   routing state (severity gates the interruption — v0.8 T4 untouched).
 *   v0.10 T2 (B5): the lazy expiry sweep runs on this path BEFORE the
 *   lookup/state guard, like every other event mutation (the actionEvent
 *   precedent — a batched event past its bounded lifetime expires first,
 *   expiry wins over the classification).
 * - `prp:` — the board-side registry `proposal_priorities[]` upserts one
 *   entry `{ proposal_id, priority, set_at }` keyed by proposal_id (re-setting
 *   replaces — latest wins). The domain does NOT check the proposal's
 *   existence (the board store holds no scene data — the MCP layer pre-checks
 *   it); the scheduler ignores dangling entries. The registry is BOUNDED
 *   (v0.10 T5 E2): at PROPOSAL_PRIORITY_REGISTRY_MAX a new entry evicts the
 *   oldest by `set_at` — class metadata only, an evicted proposal falls back
 *   to the documented default class.
 *
 * Validation precedence: the entity_id grammar per prefix (`invalid_input`),
 * the priority enum (`invalid_input` — the domain owns the enum), then the
 * existence/state guards above. A violation leaves the board untouched.
 */
export function setPriority(board: Board, input: SetPriorityInput, nowMs: number = Date.now()): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("setPriority input must be an object", "invalid_input");
  }
  // Entity grammar per prefix (the dispatch is the grammar gate: an id
  // outside the three record grammars is invalid input, never a silent no-op).
  const entityId = input.entity_id;
  if (typeof entityId !== "string") {
    throw new FathomValidationError("entity_id must be a string", "invalid_input");
  }
  const isHandoff = HANDOFF_ID_PATTERN.test(entityId);
  const isEvent = EVENT_ID_PATTERN.test(entityId);
  const isProposal = PROPOSAL_ID_PATTERN.test(entityId);
  if (!isHandoff && !isEvent && !isProposal) {
    throw new FathomValidationError(
      `entity_id '${entityId}' must be a handoff (hnd:<slug>), an event (evt:<slug>) or a proposal (prp:<slug>) id`,
      "invalid_input",
    );
  }
  // The priority enum (the domain owns the enum, the EVENT_SEVERITIES precedent).
  if (
    typeof input.priority !== "string" ||
    !(PRIORITY_CLASSES as readonly string[]).includes(input.priority)
  ) {
    throw new FathomValidationError(
      `invalid priority '${String(input.priority)}' (expected one of ${PRIORITY_CLASSES.join(", ")})`,
      "invalid_input",
    );
  }
  const priority = input.priority as PriorityClass;

  if (isHandoff) {
    const handoff = (board.handoffs ?? []).find((h) => h.handoff_id === entityId);
    if (!handoff) {
      throw new FathomProposalError(`unknown handoff_id: '${entityId}'`, "unknown_handoff");
    }
    if (handoff.state !== "pending") {
      throw new FathomProposalError(
        `handoff '${handoff.handoff_id}' is already '${handoff.state}' (only pending handoffs carry a scheduling class)`,
        "already_decided",
      );
    }
    const next = structuredClone(board);
    const target = (next.handoffs ?? []).find((h) => h.handoff_id === entityId)!;
    target.priority = priority;
    return next;
  }

  if (isEvent) {
    // v0.10 T2 (B5): the lazy expiry sweep runs BEFORE the lookup/state
    // guard, like every other event mutation (the actionEvent precedent — a
    // batched event past its bounded lifetime expires first, expiry wins
    // over the classification). v0.10 T3 (B5 single-sourcing): the sweep is
    // the CANONICAL events.ts sweepExpired (reused, not mirrored — the TTL
    // and the predicate live in ONE place; a frozen board with nothing to
    // expire is never cloned or mutated — purity preserved, sweepExpired
    // returns the input board when nothing expired).
    const swept = sweepExpired(board, nowMs);
    const working = swept.board;
    const event = (working.events ?? []).find((e) => e.event_id === entityId);
    if (!event) {
      throw new FathomIntegrityError(`event '${entityId}' does not exist`, "unknown_event");
    }
    if (event.state === "expired" || event.state === "actioned") {
      throw new FathomIntegrityError(
        `event '${event.event_id}' is '${event.state}' (terminal events are historical records; only open/batched events carry a scheduling class)`,
        "invalid_event_state",
      );
    }
    const next = structuredClone(working);
    const target = (next.events ?? []).find((e) => e.event_id === entityId)!;
    target.priority = priority;
    return next;
  }

  // prp: — the board-side registry upsert (latest wins, keyed by proposal_id).
  const next = structuredClone(board);
  const registry = (next.proposal_priorities ??= []);
  const existing = registry.find((entry) => entry.proposal_id === entityId);
  if (existing) {
    existing.priority = priority;
    existing.set_at = new Date(nowMs).toISOString();
  } else {
    // v0.10 T5 (E2): bounded retention — the registry grew monotonically
    // (one entry per prp: set, entries for decided proposals kept forever;
    // the v0.9 L5 advisory). At the cap, a NEW entry evicts the OLDEST by
    // set_at (ties: insertion order — the scan keeps the first minimum, so
    // the earliest-inserted among equal timestamps goes first). Eviction
    // drops class METADATA only: an evicted proposal falls back to the
    // documented default class (soft) in the scheduling state — never scene
    // content, never a gate (S4). The while loop also trims a hand-stored
    // registry that already exceeds the cap.
    while (registry.length >= PROPOSAL_PRIORITY_REGISTRY_MAX) {
      let oldest = 0;
      for (let i = 1; i < registry.length; i += 1) {
        if (registry[i].set_at < registry[oldest].set_at) {
          oldest = i;
        }
      }
      registry.splice(oldest, 1);
    }
    const entry: ProposalPriorityEntry = {
      proposal_id: entityId,
      priority,
      set_at: new Date(nowMs).toISOString(),
    };
    registry.push(entry);
  }
  return next;
}

/** One pending proposal of the scheduling snapshot (the pulse derives it from the single inbox aggregation). */
export interface SchedulingProposalInput {
  /** The pending proposal's `prp:` id. */
  proposal_id: string;
  /**
   * The proposal's stored `created_at` — the inbox item's `queued_at` (null
   * when absent or unparseable: the proposal counts but never ages — a null
   * age is reported honestly, never guessed).
   */
  created_at: string | null;
}

export interface SchedulingInput {
  /**
   * The pending proposals to schedule (the `_board_pulse` derives them from
   * its single inbox aggregation — never re-implemented, so the pulse totals
   * and the scheduling dimension can never diverge). Absent: no proposals
   * are scheduled (the handoff/event side is unaffected).
   */
  pending_proposals?: SchedulingProposalInput[];
  /** Query clock (default `Date.now()`); tests inject a fixed clock. */
  nowMs?: number;
}

/** One priority class of the scheduling state (cheap telemetry, S4). */
export interface SchedulingClassState {
  /** Pending handoffs of this class (state `pending`; absent class = soft). */
  pending_handoffs: number;
  /** Events awaiting action of this class (state `open` or `batched`). */
  open_events: number;
  /** Pending proposals of this class (registry join; absent class = soft). */
  pending_proposals: number;
  /** Pending handoffs past the class budget (age > PRIORITY_DUE_MS[class]). */
  overdue_handoffs: number;
  /** Events awaiting action past the class budget. */
  overdue_events: number;
  /** Pending proposals past the class budget. */
  overdue_proposals: number;
  /**
   * Age (ms) of the OLDEST live item of this class (pending handoff,
   * awaiting-action event or pending proposal); null when the class holds no
   * item with a parseable age (empty, or every age unknown).
   */
  oldest_age_ms: number | null;
  /**
   * The earliest due timestamp (ISO date-time) among the live NON-overdue
   * items of this class (item age + the class budget); null when the class
   * holds no non-overdue item with a parseable age (empty, all overdue, or
   * every age unknown).
   */
  next_due_at: string | null;
}

/** The scheduling state of the board (the additive `_board_pulse` dimension). */
export interface SchedulingState {
  /** One entry per priority class (realtime, soft, deferred). */
  classes: Record<PriorityClass, SchedulingClassState>;
  totals: {
    /** Live items across all classes (pending handoffs + awaiting-action events + pending proposals). */
    pending: number;
    /** Live items past their class budget. */
    overdue: number;
  };
}

/** One live item of a class: its age (null when unknown) and due timestamp. */
interface LiveItem {
  ageMs: number | null;
  dueMs: number | null;
}

/**
 * Age and due of one stored timestamp vs the query clock: the age clamped at
 * 0 (the inbox convention — a stored timestamp ahead of the clock yields a
 * zero age, never a negative one) and the due = the timestamp + the class
 * budget. An absent or unparseable timestamp yields null age AND null due —
 * the item counts but never ages (reported honestly, never guessed).
 */
function ageAndDue(
  timestamp: string | null | undefined,
  nowMs: number,
  budgetMs: number,
): LiveItem {
  if (timestamp === null || timestamp === undefined) {
    return { ageMs: null, dueMs: null };
  }
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) {
    return { ageMs: null, dueMs: null };
  }
  return { ageMs: Math.max(0, nowMs - parsed), dueMs: parsed + budgetMs };
}

/** The live items of one class, split by kind (cheap telemetry, S4). */
interface ClassItems {
  handoffs: LiveItem[];
  events: LiveItem[];
  proposals: LiveItem[];
}

/** Render one class state from its live items (counts, budget, aging, next-due). */
function classState(items: ClassItems, nowMs: number): SchedulingClassState {
  let overdueHandoffs = 0;
  let overdueEvents = 0;
  let overdueProposals = 0;
  let oldestAgeMs: number | null = null;
  let earliestDueMs: number | null = null;
  for (const [live, kind] of [
    ...items.handoffs.map((item) => [item, "handoff"] as const),
    ...items.events.map((item) => [item, "event"] as const),
    ...items.proposals.map((item) => [item, "proposal"] as const),
  ]) {
    const { ageMs, dueMs } = live;
    // The budget: an item is OVERDUE when its deadline (created + the class
    // budget) has passed vs the query clock (strict: due < now). The age is
    // the aging telemetry; the due timestamp is the budget comparison.
    if (dueMs !== null && dueMs < nowMs) {
      if (kind === "handoff") overdueHandoffs += 1;
      else if (kind === "event") overdueEvents += 1;
      else overdueProposals += 1;
    }
    if (ageMs !== null && (oldestAgeMs === null || ageMs > oldestAgeMs)) {
      oldestAgeMs = ageMs;
    }
    // The next-due hint covers live NON-overdue items only (an overdue item
    // is past its deadline; the hint answers "what is due next").
    if (dueMs !== null && dueMs >= nowMs) {
      if (earliestDueMs === null || dueMs < earliestDueMs) {
        earliestDueMs = dueMs;
      }
    }
  }
  return {
    pending_handoffs: items.handoffs.length,
    open_events: items.events.length,
    pending_proposals: items.proposals.length,
    overdue_handoffs: overdueHandoffs,
    overdue_events: overdueEvents,
    overdue_proposals: overdueProposals,
    oldest_age_ms: oldestAgeMs,
    next_due_at: earliestDueMs === null ? null : new Date(earliestDueMs).toISOString(),
  };
}

/**
 * Build the scheduling state (v0.9 T2, the additive `_board_pulse`
 * dimension): counts per priority class (pending handoffs, awaiting-action
 * events, pending proposals), overdue/aging items per class (the age-based
 * budget) and the next-due hint. Pure read: the board and the input are
 * never mutated. Board-wide: handoffs and events carry no space (the
 * org_chart/events precedent); the proposal side is the caller's snapshot
 * (the pulse feeds it from its single inbox aggregation).
 *
 * Live items: PENDING handoffs (decided handoffs are historical records),
 * `open`/`batched` events (expired/actioned are terminal) and the snapshot's
 * pending proposals (the registry join assigns the class; absent = soft;
 * dangling registry entries are ignored). Aging anchors: the handoff's
 * `proposed_at`, the event's `published_at`, the proposal's `created_at`
 * (null ages count but never age — reported honestly, never guessed).
 */
export function buildSchedulingState(board: Board, input: SchedulingInput = {}): SchedulingState {
  const nowMs = input.nowMs ?? Date.now();
  const handoffs = board.handoffs ?? [];
  const events = board.events ?? [];
  const registry = board.proposal_priorities ?? [];
  const proposals = input.pending_proposals ?? [];

  // The registry join: proposal_id -> class (a dangling entry — one that
  // does not match a pending proposal — is ignored; the scheduler never
  // counts it).
  const classByProposalId = new Map<string, PriorityClass>();
  for (const entry of registry) {
    classByProposalId.set(entry.proposal_id, entry.priority);
  }

  const itemsByClass: Record<PriorityClass, ClassItems> = {
    realtime: { handoffs: [], events: [], proposals: [] },
    soft: { handoffs: [], events: [], proposals: [] },
    deferred: { handoffs: [], events: [], proposals: [] },
  };

  // Pending handoffs (the draft side; decided handoffs are historical).
  for (const handoff of handoffs) {
    if (handoff.state !== "pending") continue;
    const cls = effectivePriority(handoff.priority);
    itemsByClass[cls].handoffs.push(
      ageAndDue(handoff.proposed_at, nowMs, PRIORITY_DUE_MS[cls]),
    );
  }

  // Events awaiting action (open interrupts, batched batches; expired and
  // actioned are terminal and never scheduled).
  for (const event of events) {
    if (event.state !== "open" && event.state !== "batched") continue;
    const cls = effectivePriority(event.priority);
    itemsByClass[cls].events.push(
      ageAndDue(event.published_at, nowMs, PRIORITY_DUE_MS[cls]),
    );
  }

  // Pending proposals (the caller's snapshot; the registry join assigns the
  // class; absent = soft).
  for (const proposal of proposals) {
    const cls = classByProposalId.get(proposal.proposal_id) ?? PRIORITY_DEFAULT;
    itemsByClass[cls].proposals.push(
      ageAndDue(proposal.created_at, nowMs, PRIORITY_DUE_MS[cls]),
    );
  }

  const classes = {} as Record<PriorityClass, SchedulingClassState>;
  let pending = 0;
  let overdue = 0;
  for (const cls of PRIORITY_CLASSES) {
    classes[cls] = classState(itemsByClass[cls], nowMs);
    pending += classes[cls].pending_handoffs + classes[cls].open_events + classes[cls].pending_proposals;
    overdue += classes[cls].overdue_handoffs + classes[cls].overdue_events + classes[cls].overdue_proposals;
  }
  return { classes, totals: { pending, overdue } };
}