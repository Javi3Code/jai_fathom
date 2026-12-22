/**
 * Tiered event channel (v0.8 T4, odd/tasks/fathom-core-v0.8.md): the board's
 * event channel where harness adapters publish events with severity and the
 * board routes them by tier — the absorbed ambient-agents pattern, keeping
 * the human-decision discipline (S4: escalada por niveles — severidad baja se
 * agrupa y expira, alta interrumpe al inbox).
 *
 * THE ROUTING MODEL (decided at birth by severity):
 * - `high` events are born `open`: they interrupt the Agent Inbox
 *   (`listInbox` surfaces every open event with its age) and stay there until
 *   actioned — the inbox discipline, like pending proposals (the inbox is
 *   exactly the place where things wait for a human). High events never
 *   auto-expire: an interruption that silently ages out is not an
 *   interruption.
 * - `low`/`medium` events are born `batched`: they batch into the control
 *   surface (`boardPulse` events dimension — counts per severity + a bounded
 *   batched summary) and expire after a bounded lifetime
 *   (`EVENT_TTL_BATCHED_MS`, 24 hours).
 *
 * EXPIRY is a state transition (`batched` -> `expired`), cheap, no model
 * calls (S4): the sweep runs inside every event mutation (`publishEvent` /
 * `actionEvent`) — lazy by design, so the read paths (`listInbox`,
 * `boardPulse`) stay read-only (their read-only contract is tested). An
 * expired event keeps its record (the state changes; nothing is deleted) and
 * the MCP layer records the transition in the append-only command log
 * (`cmd:event-expired`, the T1 `cmd:` grammar).
 *
 * ACTION becomes proposal: an event that requires a change becomes a
 * proposal through the existing `_scene_propose` discipline — the MCP layer
 * creates the pending proposal first (the scene write commits), then
 * `actionEvent` records `state: "actioned"` with the `proposal_id` reference
 * (the event→proposal link). Never a silent write: the proposal→human-
 * decision discipline of ADR 0005 stays the real gate for scene content.
 *
 * Purity and integrity follow the board mutators (org-chart.ts): every
 * function returns a NEW board and never mutates its input. The publishing
 * adapter must exist on the board (the typed `unknown_adapter` integrity
 * code, the existing convention). Events are historical records: like decided
 * handoffs, their adapter reference may outlive the adapter (no cascade on
 * `removeAdapter` — the event record is provenance, not live topology).
 *
 * S3: `board.events` is an additive OPTIONAL field — boards without it have
 * no events and stored 0.3.0 documents stay valid; every reader treats a
 * missing field as empty.
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomValidationError } from "./errors.js";
import {
  ADAPTER_ID_PATTERN,
  EVENT_ID_PATTERN,
  EVENT_KIND_PATTERN,
  EVENT_SEVERITIES,
  SPACE_ID_PATTERN,
  type Board,
  type BoardEvent,
  type EventSeverity,
} from "./types.js";

/**
 * The bounded lifetime of a batched (low/medium) event: 24 hours. A batched
 * event older than this expires (`batched` -> `expired`) on the next event
 * mutation (the lazy sweep). Documented constant (S4: cheap state, no model
 * calls). High (`open`) events never auto-expire — they interrupt until
 * actioned.
 */
export const EVENT_TTL_BATCHED_MS = 24 * 60 * 60 * 1000;

/**
 * Bound of the event summary (code points, the v0.5 counting convention):
 * at most 500 — a short human-facing line between the delegation-kind label
 * bound (200) and the handoff/steering text bound (2000). A violation throws
 * FathomValidationError code `invalid_input` and leaves the board untouched.
 */
export const EVENT_SUMMARY_MAX = 500;

/**
 * Cap of the batched summary the pulse events dimension renders: the most
 * recent 5 batched (low/medium) event summaries, newest first. Cheap
 * telemetry (S4): counts and a bounded list, never a model judge.
 */
export const EVENT_BATCH_SUMMARY_MAX = 5;

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new FathomValidationError(`${field} must be a non-empty string`, "invalid_input");
  }
  return value;
}

/** Count code points, not UTF-16 units (the v0.5 convention; bounded scan). */
function codePointLength(text: string, limit: number): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1; // surrogate pair: one code point (a lone surrogate counts 1)
      }
    }
    count += 1;
    if (count > limit) return count; // bounded: stop at limit + 1
  }
  return count;
}

/**
 * The lazy expiry sweep: every `batched` event older than the bounded
 * lifetime (`EVENT_TTL_BATCHED_MS` vs `nowMs`) transitions to `expired`.
 * Cheap state transition (S4): one pass, no model calls, no deletion — the
 * record stays, its state changes. `open` (high) events never auto-expire.
 * Returns the swept board (a new board when anything expired, the input
 * otherwise) and the events that expired (for the command log).
 *
 * v0.10 T3 (B5 single-sourcing): EXPORTED — this is the CANONICAL sweep the
 * scheduler's evt: path reuses (the T2 mirror is gone; the TTL and the sweep
 * predicate live in ONE place). The strict inequality is the contract: an
 * event at EXACTLY the TTL age is not past it.
 */
export function sweepExpired(
  board: Board,
  nowMs: number,
): { board: Board; expired: BoardEvent[] } {
  const events = board.events ?? [];
  const expired = events.filter(
    (event) =>
      event.state === "batched" &&
      nowMs - Date.parse(event.published_at) > EVENT_TTL_BATCHED_MS,
  );
  if (expired.length === 0) {
    return { board, expired: [] };
  }
  const expiredIds = new Set(expired.map((event) => event.event_id));
  const next = structuredClone(board);
  for (const event of next.events ?? []) {
    if (expiredIds.has(event.event_id)) {
      event.state = "expired";
    }
  }
  return { board: next, expired };
}

export interface PublishEventInput {
  /** The publishing harness adapter (`adp:<slug>`); must exist on the board. */
  adapter_id: string;
  /** Severity tier: `low` | `medium` | `high` (EVENT_SEVERITIES). */
  severity: string;
  /** Event kind: `evk:<slug>` (EVENT_KIND_PATTERN). */
  kind: string;
  /** Bounded human-facing summary (non-empty after trim, at most 500 code points); stored trimmed. */
  summary: string;
  /** Optional space the event belongs to (frozen space-id grammar). */
  space_id?: string;
}

/**
 * Publish an event on the board's event channel (v0.8 T4). Pure: returns a
 * new board. The tiered routing is decided at birth by severity: `high` ->
 * `open` (interrupts the inbox), `low`/`medium` -> `batched` (batches into
 * the pulse and expires after the bounded lifetime).
 *
 * Validation precedence: adapter grammar (`invalid_input`), adapter existence
 * (`unknown_adapter`), severity enum (`invalid_input`), kind grammar
 * (`invalid_input`), summary bounds (non-empty after trim, at most 500 code
 * points, `invalid_input`; stored trimmed), space_id grammar (`invalid_input`).
 * The lazy expiry sweep runs before the append (batched events past the
 * bounded lifetime expire; the MCP layer records the transitions in the
 * command log). A violation leaves the board untouched.
 */
export function publishEvent(
  board: Board,
  input: PublishEventInput,
  nowMs: number = Date.now(),
): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("publishEvent input must be an object", "invalid_input");
  }
  // Adapter grammar + existence (the org chart endpoint convention).
  if (typeof input.adapter_id !== "string" || !ADAPTER_ID_PATTERN.test(input.adapter_id)) {
    throw new FathomValidationError(
      `adapter_id must match the adapter id grammar ${ADAPTER_ID_PATTERN.source} (got '${String(input.adapter_id)}')`,
      "invalid_input",
    );
  }
  if (!board.harness_adapters.some((a) => a.adapter_id === input.adapter_id)) {
    throw new FathomIntegrityError(`harness_adapter '${input.adapter_id}' does not exist`, "unknown_adapter");
  }
  // Severity enum (the domain owns the enum, the _scene_search category precedent).
  if (
    typeof input.severity !== "string" ||
    !(EVENT_SEVERITIES as readonly string[]).includes(input.severity)
  ) {
    throw new FathomValidationError(
      `invalid severity '${String(input.severity)}' (expected one of ${EVENT_SEVERITIES.join(", ")})`,
      "invalid_input",
    );
  }
  // Kind grammar (the relation-type convention).
  if (typeof input.kind !== "string" || !EVENT_KIND_PATTERN.test(input.kind)) {
    throw new FathomValidationError(
      `invalid kind '${String(input.kind)}' (expected the event kind grammar ${EVENT_KIND_PATTERN.source})`,
      "invalid_input",
    );
  }
  // Summary bounds (code points, the v0.5 convention; stored trimmed).
  const summary = requireNonEmptyString(input.summary, "summary").trim();
  const summaryLength = codePointLength(summary, EVENT_SUMMARY_MAX);
  if (summaryLength > EVENT_SUMMARY_MAX) {
    throw new FathomValidationError(
      `event summary must be at most ${EVENT_SUMMARY_MAX} characters (got ${summaryLength})`,
      "invalid_input",
    );
  }
  // Optional space_id grammar.
  if (input.space_id !== undefined && (typeof input.space_id !== "string" || !SPACE_ID_PATTERN.test(input.space_id))) {
    throw new FathomValidationError(
      `invalid space_id '${String(input.space_id)}' (expected page:<slug> or xspace:<slug>)`,
      "invalid_input",
    );
  }

  // The lazy expiry sweep runs before the append (batched events past the
  // bounded lifetime expire; the caller records the transitions).
  const swept = sweepExpired(board, nowMs);
  const event: BoardEvent = {
    event_id: `evt:${randomUUID()}`,
    adapter_id: input.adapter_id,
    severity: input.severity as EventSeverity,
    kind: input.kind,
    summary,
    ...(input.space_id !== undefined ? { space_id: input.space_id } : {}),
    published_at: new Date(nowMs).toISOString(),
    // Tiered routing at birth: high interrupts (open), low/medium batch.
    state: input.severity === "high" ? "open" : "batched",
  };
  const next = structuredClone(swept.board);
  (next.events ??= []).push(event);
  return next;
}

export interface ActionEventInput {
  /** The `evt:` id of the event to action. */
  event_id: string;
  /**
   * The proposal the event became (created through the existing
   * `_scene_propose` discipline BEFORE this call — the scene write commits
   * first, then the event records the reference).
   */
  proposal_id: string;
}

/**
 * Record that an event became a proposal (v0.8 T4: action becomes proposal,
 * never a silent write). Pure: returns a new board. The event transitions to
 * `actioned` carrying the `proposal_id` reference; the proposal itself was
 * created through the existing `_scene_propose` discipline (the MCP layer
 * commits the scene write first), so the human decision stays the gate for
 * scene content (ADR 0005).
 *
 * Validation precedence: event_id grammar (`invalid_input`), the lazy expiry
 * sweep (a batched event past its lifetime expires first — expiry wins), the
 * event lookup (`unknown_event`), the state guard (`already_actioned` for an
 * actioned event, `invalid_event_state` for an expired one). Any severity may
 * be actioned (a low/medium event can require a change too). A violation
 * leaves the board untouched.
 */
export function actionEvent(
  board: Board,
  input: ActionEventInput,
  nowMs: number = Date.now(),
): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("actionEvent input must be an object", "invalid_input");
  }
  if (typeof input.event_id !== "string" || !EVENT_ID_PATTERN.test(input.event_id)) {
    throw new FathomValidationError(
      `invalid event_id '${String(input.event_id)}' (expected the event id grammar ${EVENT_ID_PATTERN.source})`,
      "invalid_input",
    );
  }
  if (typeof input.proposal_id !== "string" || input.proposal_id.trim() === "") {
    throw new FathomValidationError("proposal_id must be a non-empty string", "invalid_input");
  }
  // The sweep runs BEFORE the lookup/state guard: a batched event past its
  // bounded lifetime expires first — expiry wins over the action.
  const swept = sweepExpired(board, nowMs);
  const event = (swept.board.events ?? []).find((e) => e.event_id === input.event_id);
  if (!event) {
    throw new FathomIntegrityError(`event '${input.event_id}' does not exist`, "unknown_event");
  }
  if (event.state === "actioned") {
    throw new FathomIntegrityError(
      `event '${event.event_id}' is already actioned (proposal '${event.proposal_id}')`,
      "already_actioned",
    );
  }
  if (event.state === "expired") {
    throw new FathomIntegrityError(
      `event '${event.event_id}' expired before it could be actioned (batched lifetime ${EVENT_TTL_BATCHED_MS} ms elapsed)`,
      "invalid_event_state",
    );
  }
  const next = structuredClone(swept.board);
  const target = (next.events ?? []).find((e) => e.event_id === input.event_id)!;
  target.state = "actioned";
  target.proposal_id = input.proposal_id;
  return next;
}

/**
 * The `_board_pulse` events dimension (v0.8 T4): counts per state and
 * severity plus the bounded batched summary. Cheap telemetry (S4): counts and
 * a bounded list of summaries, never a model judge. Pure read: the board is
 * never mutated.
 */
export interface PulseEvents {
  /** Open high-severity events (they interrupt the `_inbox_list` queue). */
  open_high: number;
  /** Batched low-severity events (they batch into the pulse). */
  batched_low: number;
  /** Batched medium-severity events (they batch into the pulse). */
  batched_medium: number;
  /** Expired events (the bounded lifetime elapsed; state transition). */
  expired: number;
  /** Actioned events (they became a proposal). */
  actioned: number;
  /** Total events on the board. */
  total: number;
  /**
   * Batched summary: the most recent `EVENT_BATCH_SUMMARY_MAX` batched
   * (low/medium) event summaries, newest first (append order).
   */
  batched_summaries: string[];
}

/**
 * Build the pulse events dimension (v0.8 T4): counts per state and severity
 * plus the bounded batched summary (the most recent batched low/medium event
 * summaries, newest first). Board-wide: the space_id filter does not narrow
 * this dimension (the org_chart precedent — events carry no originating
 * space requirement). Pure read: the board is never mutated.
 */
export function buildEventBatch(board: Board): PulseEvents {
  const events = board.events ?? [];
  // v0.10 T4 (E7, documented drop): the `batched` filter below and the
  // `batched_low`/`batched_medium` counters exclude a `batched` event with
  // `high` severity — a state UNREACHABLE through any MCP path: high events
  // are born `open` (the birth routing in publishEvent), no tool transitions
  // an event to `batched` or changes a stored severity (the only transitions
  // are `batched` -> `expired` via the lazy sweep and `open`/`batched` ->
  // `actioned` via actionEvent), and no MCP tool writes `board.events`
  // directly — only a manual board.json edit could produce the combination.
  // Per the v0.10 T4 evaluation this is documented here instead of adding
  // counter code for a state users cannot produce (the feature-doc Log line
  // belongs to the parent). The reachable-state invariant — the counters
  // partition the board — is pinned in test/contract/v010-telemetry.test.ts.
  const batched = events.filter(
    (event) => event.state === "batched" && event.severity !== "high",
  );
  // Newest first (append order), capped.
  const batchedSummaries = batched
    .slice(-EVENT_BATCH_SUMMARY_MAX)
    .reverse()
    .map((event) => event.summary);
  return {
    open_high: events.filter((event) => event.state === "open" && event.severity === "high").length,
    batched_low: events.filter((event) => event.state === "batched" && event.severity === "low").length,
    batched_medium: events.filter((event) => event.state === "batched" && event.severity === "medium").length,
    expired: events.filter((event) => event.state === "expired").length,
    actioned: events.filter((event) => event.state === "actioned").length,
    total: events.length,
    batched_summaries: batchedSummaries,
  };
}