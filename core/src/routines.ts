/**
 * Routines (v0.9 T4, odd/tasks/fathom-core-v0.9.md): the MAGMA pattern
 * absorbed — recurring proposal patterns become draft routines promoted
 * after two successful applications. FATHOM routes every scene edit through
 * the proposal→human-decision discipline (ADR 0005) but had no notion of a
 * RECURRING pattern: the same edit shape proposed and accepted over and over
 * was indistinguishable from a one-off. This module adds the board-side
 * routine ledger (`board.routines[]`, additive optional — S3: stored 0.3.0
 * documents stay valid) as cheap state (S4: records and counts only, no
 * model calls).
 *
 * THE PATTERN KEY: `pat:<segment>[:<segment>]*` (ROUTINE_PATTERN_KEY_PATTERN,
 * types.ts). `routinePatternKeyForProposal` derives it deterministically from
 * a decided proposal's EDIT SHAPE: `relate` -> `pat:relate:<rel_type body>`,
 * `create` -> `pat:create:<category>`, `unrelate` -> `pat:unrelate:any`, any
 * other change_kind -> `pat:<change_kind>:any`. Actor and space are
 * deliberately NOT part of the key: a routine that fires once per
 * actor/space is noise, not a pattern (the board is the single workspace
 * scope; the recurring shape is what generalizes).
 *
 * THE OBSERVATION PATH: `observeRoutineSuccess` — a successful proposal
 * application (an accepted/modified decision, recorded by the MCP layer)
 * increments the pattern's success_count. The FIRST observation births the
 * routine as a `draft` (success_count 1); the increment that CROSSES
 * ROUTINE_PROMOTION_THRESHOLD (2 — the MAGMA two-success rule) promotes it to
 * `active` (state transition; the MCP layer records it in the command log as
 * `cmd:routine-promoted`). The crossing rule is exact: promotion fires only
 * when the increment takes a DRAFT routine from below the threshold to at or
 * above it — a manually demoted routine is NOT re-promoted automatically (a
 * human demotion sticks; re-activation is a fresh human decision via
 * `setRoutineState`). Observations themselves are NOT commands (cheap state,
 * S4): the board record carries the count; only state transitions are logged.
 *
 * THE HUMAN-ACTOR OVERRIDE: `setRoutineState` — manual promote/demote (the
 * `_delegation_add` convention, never the proposal flow: the routine ledger
 * is board state, not scene content). Promote stamps `promoted_at` (the
 * success_count is kept); demote clears `promoted_at` and KEEPS the
 * success_count (honest telemetry — the demotion sticks, the count is
 * history). Guards: `unknown_routine` (the removeRelation convention),
 * `already_active` / `already_draft` (the state is a no-op, never a silent
 * rewrite). The MCP layer records the transition (`cmd:routine-promoted` /
 * `cmd:routine-demoted`).
 *
 * THE READ SURFACE: `listRoutines` — the pure board read behind the additive
 * `_routine_list` tool (optional state filter; clones, the listRelations
 * convention).
 *
 * Purity follows the board mutators (org-chart.ts, scheduler.ts): every
 * function returns a NEW board and never mutates its input. The lifecycle is
 * recorded in the append-only command log by the MCP layer (the T1 `cmd:`
 * grammar); no model calls, no new gates (S4) — the ADR 0005
 * proposal→decision discipline stays the only approval point for scene
 * content, and a routine is telemetry about that flow, never a bypass of it.
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomValidationError } from "./errors.js";
import {
  RELATION_TYPE_PATTERN,
  ROUTINE_ID_PATTERN,
  ROUTINE_PATTERN_KEY_PATTERN,
  ROUTINE_STATES,
  SEMANTIC_CATEGORIES,
  type AgentActionElement,
  type Board,
  type ProposalPayloadCreate,
  type ProposalPayloadRelate,
  type Routine,
  type RoutineState,
} from "./types.js";

/**
 * The promotion threshold — the MAGMA two-success rule (documented): a draft
 * routine becomes `active` when a successful observation takes its
 * success_count from below this threshold to at or above it. Two is the
 * absorbed MAGMA value: one success is a coincidence, two is a pattern.
 */
export const ROUTINE_PROMOTION_THRESHOLD = 2;

/**
 * Derive the routine pattern key of a decided proposal — the recurring EDIT
 * SHAPE (documented, deterministic): `relate` -> `pat:relate:<rel_type
 * body>` (the typed relation type IS the pattern: `rel:evidence-for` ->
 * `pat:relate:evidence-for`), `create` -> `pat:create:<category>` (the
 * created category), `unrelate` -> `pat:unrelate:any`, any other change_kind
 * -> `pat:<change_kind>:any`. A payload that carries no usable discriminator
 * (a relate without a valid rel_type, a create without a valid category)
 * falls back to the `any` shape — the derivation never fails on a decided
 * proposal (the decision flow validated the payload already). Pure: reads
 * the proposal's change_kind and payload, mutates nothing.
 */
export function routinePatternKeyForProposal(
  proposal: Pick<AgentActionElement, "change_kind" | "payload">,
): string {
  const kind = proposal.change_kind;
  if (kind === "relate") {
    const relType = (proposal.payload as ProposalPayloadRelate | undefined)?.rel_type;
    if (typeof relType === "string" && RELATION_TYPE_PATTERN.test(relType)) {
      // The rel_type body (the `rel:` prefix stripped) is the pattern segment.
      return `pat:relate:${relType.slice("rel:".length)}`;
    }
    return "pat:relate:any";
  }
  if (kind === "create") {
    const category = (proposal.payload as ProposalPayloadCreate | undefined)?.category;
    if (typeof category === "string" && (SEMANTIC_CATEGORIES as readonly string[]).includes(category)) {
      return `pat:create:${category}`;
    }
    return "pat:create:any";
  }
  if (kind === "unrelate") {
    return "pat:unrelate:any";
  }
  return `pat:${kind}:any`;
}

/** Input of `observeRoutineSuccess`. */
export interface ObserveRoutineSuccessInput {
  /** The recurring edit shape observed: `pat:<segment>[:<segment>]*` (ROUTINE_PATTERN_KEY_PATTERN). */
  pattern_key: string;
}

/**
 * The result of one successful observation (v0.9 T4): the new board, the
 * observed routine (post-increment), and the two lifecycle flags the MCP
 * layer reports — `created` (this observation birthed the draft) and
 * `promoted` (this observation crossed the threshold and promoted draft ->
 * active; the MCP layer records it as cmd:routine-promoted).
 */
export interface RoutineObservation {
  /** The new board carrying the incremented (and possibly promoted) routine. */
  board: Board;
  /** The observed routine after the increment (state, counts and timestamps included). */
  routine: Routine;
  /** True when this observation birthed the routine (the first success of the pattern). */
  created: boolean;
  /** True when this observation promoted the draft to active (the threshold crossing). */
  promoted: boolean;
}

/**
 * Observe one successful application of a recurring pattern (v0.9 T4). Pure:
 * returns a NEW board; the input is never mutated. Validation precedence:
 * the input shape (`invalid_input`) -> the pattern_key grammar
 * (`invalid_input`, ROUTINE_PATTERN_KEY_PATTERN — the domain owns the
 * grammar, the setPriority enum precedent).
 *
 * The ledger is keyed by pattern_key: the first observation births the
 * routine as a `draft` (success_count 1, created_at/last_success_at stamped);
 * every observation increments success_count and stamps last_success_at. The
 * promotion is the CROSSING rule: a DRAFT routine whose increment takes
 * success_count from below ROUTINE_PROMOTION_THRESHOLD to at or above it
 * becomes `active` (promoted_at stamped). An ACTIVE routine never changes
 * state on observation (the count is telemetry), and a demoted DRAFT routine
 * above the threshold is NOT re-promoted (a human demotion sticks — the
 * increment does not cross the threshold it is already above).
 */
export function observeRoutineSuccess(
  board: Board,
  input: ObserveRoutineSuccessInput,
  nowMs: number = Date.now(),
): RoutineObservation {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("observeRoutineSuccess input must be an object", "invalid_input");
  }
  if (
    typeof input.pattern_key !== "string" ||
    !ROUTINE_PATTERN_KEY_PATTERN.test(input.pattern_key)
  ) {
    throw new FathomValidationError(
      `invalid pattern_key '${String(input.pattern_key)}' (expected the routine pattern key grammar ${ROUTINE_PATTERN_KEY_PATTERN.source})`,
      "invalid_input",
    );
  }
  const patternKey = input.pattern_key;
  const now = new Date(nowMs).toISOString();

  const next = structuredClone(board);
  const routines = (next.routines ??= []);
  const existing = routines.find((routine) => routine.pattern_key === patternKey);

  if (!existing) {
    // The first observation births the draft (MAGMA: routines start as drafts).
    const routine: Routine = {
      routine_id: `rtn:${randomUUID()}`,
      pattern_key: patternKey,
      state: "draft",
      success_count: 1,
      created_at: now,
      last_success_at: now,
    };
    routines.push(routine);
    return { board: next, routine, created: true, promoted: false };
  }

  // The increment: the count grows, the last-success timestamp updates.
  const before = existing.success_count;
  existing.success_count = before + 1;
  existing.last_success_at = now;
  // The crossing rule: a DRAFT routine promoted exactly when the increment
  // takes it from below the threshold to at or above it (a demoted routine
  // above the threshold is never re-promoted automatically).
  const promoted =
    existing.state === "draft" && before < ROUTINE_PROMOTION_THRESHOLD && existing.success_count >= ROUTINE_PROMOTION_THRESHOLD;
  if (promoted) {
    existing.state = "active";
    existing.promoted_at = now;
  }
  return { board: next, routine: existing, created: false, promoted };
}

/** Input of `setRoutineState` (the human-actor promote/demote override). */
export interface SetRoutineStateInput {
  /** The routine record id (`rtn:<slug>`) to transition. */
  routine_id: string;
  /** The target state: `draft` | `active` (the domain owns the enum). */
  state: string;
}

/**
 * Manually promote or demote a routine (v0.9 T4 — the human-actor override,
 * the `_delegation_add` convention: the routine ledger is board state, never
 * scene content, so this is NOT the proposal flow). Pure: returns a NEW
 * board; the input is never mutated. Validation precedence: the input shape
 * (`invalid_input`) -> the routine_id grammar (`invalid_input`,
 * ROUTINE_ID_PATTERN) -> the state enum (`invalid_input` — the domain owns
 * the enum) -> the routine must exist (`unknown_routine`, the removeRelation
 * convention) -> the state guard (`already_active` / `already_draft` — the
 * transition is a no-op, never a silent rewrite of audited state).
 *
 * Promote (draft -> active): stamps `promoted_at`; the success_count is kept
 * (the manual promotion does not fabricate successes). Demote (active ->
 * draft): clears `promoted_at` and KEEPS the success_count (honest telemetry
 * — the demotion sticks: the crossing rule never re-promotes a routine above
 * the threshold automatically, so re-activation is a fresh human decision).
 * `last_success_at` is history and survives both transitions.
 */
export function setRoutineState(
  board: Board,
  input: SetRoutineStateInput,
  nowMs: number = Date.now(),
): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("setRoutineState input must be an object", "invalid_input");
  }
  if (typeof input.routine_id !== "string" || !ROUTINE_ID_PATTERN.test(input.routine_id)) {
    throw new FathomValidationError(
      `invalid routine_id '${String(input.routine_id)}' (expected the routine id grammar ${ROUTINE_ID_PATTERN.source})`,
      "invalid_input",
    );
  }
  if (
    typeof input.state !== "string" ||
    !(ROUTINE_STATES as readonly string[]).includes(input.state)
  ) {
    throw new FathomValidationError(
      `invalid state '${String(input.state)}' (expected one of ${ROUTINE_STATES.join(", ")})`,
      "invalid_input",
    );
  }
  const routineId = input.routine_id;
  const targetState = input.state as RoutineState;

  const routine = (board.routines ?? []).find((candidate) => candidate.routine_id === routineId);
  if (!routine) {
    throw new FathomIntegrityError(`unknown routine: '${routineId}'`, "unknown_routine");
  }
  if (routine.state === targetState) {
    throw new FathomValidationError(
      `routine '${routineId}' is already '${targetState}' (the state transition is a no-op, never a silent rewrite)`,
      targetState === "active" ? "already_active" : "already_draft",
    );
  }

  const next = structuredClone(board);
  const target = (next.routines ?? []).find((candidate) => candidate.routine_id === routineId)!;
  if (targetState === "active") {
    // Manual promote: the promotion timestamp is stamped; the count is kept.
    target.state = "active";
    target.promoted_at = new Date(nowMs).toISOString();
  } else {
    // Manual demote: the promotion timestamp is cleared; the count stays
    // (honest telemetry — the demotion sticks, the crossing rule never
    // re-promotes automatically).
    target.state = "draft";
    delete target.promoted_at;
  }
  return next;
}

/** Input of `listRoutines` (the pure read behind `_routine_list`). */
export interface ListRoutinesInput {
  /** Optional state filter: `draft` | `active` (the domain owns the enum). */
  state?: RoutineState;
}

/**
 * List the board's routines (v0.9 T4 — the read surface behind the additive
 * `_routine_list` tool). Pure read: returns clones (the listRelations
 * convention); a board without the field reads as empty (S3: absence is the
 * documented empty ledger). Validation: the state filter enum
 * (`invalid_input` — the domain owns the enum, the setPriority precedent).
 */
export function listRoutines(board: Board, input: ListRoutinesInput = {}): Routine[] {
  if (input.state !== undefined && !(ROUTINE_STATES as readonly string[]).includes(input.state)) {
    throw new FathomValidationError(
      `invalid state '${String(input.state)}' (expected one of ${ROUTINE_STATES.join(", ")})`,
      "invalid_input",
    );
  }
  const routines = board.routines ?? [];
  const filtered = input.state !== undefined ? routines.filter((r) => r.state === input.state) : routines;
  return filtered.map((routine) => structuredClone(routine));
}