/**
 * Agent org chart (v0.8 T3, odd/tasks/fathom-core-v0.8.md): delegation links
 * and handoffs as first-class board state — the topology of who works with
 * whom and the handoffs of work between harness adapters and sessions.
 *
 * The LINK MODEL: a delegation link is board TOPOLOGY, not scene content —
 * `{ link_id, from, to, kind?, created_at }` where the endpoints are harness
 * adapters (`adp:<slug>`) or work sessions (`ses:<slug>`) that must exist on
 * the board. Links are drawn/removed through a human-actor operation (the
 * `_adapter_add`/`_adapter_remove` convention), NEVER through the proposal
 * flow: the proposal→decision discipline of ADR 0005 gates scene content and
 * board design writes, while the adapter registry itself is direct
 * human-actor board state — delegation links belong to that same class (S4:
 * delegation only through drawn links, no orchestration code).
 *
 * The HANDOFF MODEL: a handoff of work (scope + goal) between two org chart
 * members travels as a PROPOSAL — `proposeHandoff` appends a `pending`
 * record (never a silent write) and only a human decision via `decideHandoff`
 * reaches a terminal state (`accepted`/`rejected`), the board-level twin of
 * the results discipline (`recordResult` + `decideResult`). The MCP layer
 * records the lifecycle in the append-only command log
 * (`cmd:handoff-proposed` / `cmd:handoff-accepted` / `cmd:handoff-rejected`,
 * the T1 `cmd:` grammar); these pure builders are the domain appliers, the
 * human decision is the gate.
 *
 * Purity and integrity follow the board mutators (sessions.ts): every
 * function returns a NEW board and never mutates its input. Endpoints must
 * exist on the board (the typed `unknown_adapter` / `unknown_session`
 * integrity codes, the existing convention). The invariant the mutators keep:
 * delegation links and PENDING handoffs always resolve to living members;
 * decided handoffs are historical records whose endpoints may outlive them
 * (like a session's `adapter_snapshot`), and `removeAdapter` cascades the
 * removal of the adapter's links and pending handoffs so nothing dangles
 * (the INV-09 spirit: a removed adapter never orphans live state).
 *
 * v0.10 T4 (E6) — ATTRIBUTION in the team view: `buildOrgChart` counts a
 * delegation link or a handoff only when BOTH endpoints are living members,
 * in the member rows AND in the totals, so the totals equal the sum of the
 * member rows by construction. The cascade keeps decided handoffs as
 * historical records whose endpoints may be gone; counting them in the totals
 * while the member rows cannot show them broke the reconciliation. The
 * records stay on the board (history) and in the command log (audit) — the
 * team view simply stops counting the ones a removed endpoint orphaned.
 *
 * S3: `board.delegation_links` / `board.handoffs` are additive OPTIONAL
 * fields — boards without them have no org chart state and stored 0.3.0
 * documents stay valid; every reader treats a missing field as empty.
 * S4: cheap state — records and counts only, no model calls, no new gates
 * beyond the existing proposal→decision discipline for handoffs.
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomProposalError, FathomValidationError } from "./errors.js";
import {
  DELEGATION_ENDPOINT_PATTERN,
  type Board,
  type DelegationLink,
  type Handoff,
  type HandoffState,
  type SessionState,
} from "./types.js";

/**
 * Bound of the handoff scope/goal fields (the steering-instruction bound
 * convention, v0.6 T2): at most 2000 code points, counted the v0.5 way. A
 * violation throws FathomValidationError code `invalid_input` and leaves the
 * board untouched.
 */
const HANDOFF_TEXT_MAX = 2000;

/**
 * Bound of the delegation link `kind` label (the question-option bound
 * convention, v0.4): at most 200 code points. A violation throws
 * FathomValidationError code `invalid_input` and leaves the board untouched.
 */
const DELEGATION_KIND_MAX = 200;

/** Session states that are still live (the draft side of the team view). */
const ACTIVE_SESSION_STATES: readonly SessionState[] = [
  "requested",
  "running",
  "awaiting_input",
];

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
 * Resolve one org chart endpoint: the grammar gate first (`invalid_input`
 * outside `adp:<slug>` / `ses:<slug>`), then existence against the collection
 * the prefix selects (the typed `unknown_adapter` / `unknown_session`
 * integrity codes, the existing convention).
 */
function resolveEndpoint(board: Board, endpoint: unknown, field: string): void {
  if (typeof endpoint !== "string" || !DELEGATION_ENDPOINT_PATTERN.test(endpoint)) {
    throw new FathomValidationError(
      `${field} must be an org chart endpoint matching ${DELEGATION_ENDPOINT_PATTERN.source} (an adapter id adp:<slug> or a session id ses:<slug>)`,
      "invalid_input",
    );
  }
  if (endpoint.startsWith("adp:")) {
    if (!board.harness_adapters.some((a) => a.adapter_id === endpoint)) {
      throw new FathomIntegrityError(`harness_adapter '${endpoint}' does not exist`, "unknown_adapter");
    }
    return;
  }
  if (!board.work_sessions.some((s) => s.session_id === endpoint)) {
    throw new FathomIntegrityError(`work_session '${endpoint}' does not exist`, "unknown_session");
  }
}

export interface AddDelegationLinkInput {
  /** Source member: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  from: string;
  /** Target member: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  to: string;
  /** Optional human-readable label (non-empty after trim, at most 200 code points); stored trimmed. */
  kind?: string;
}

/**
 * Draw a delegation link (v0.8 T3): a human-actor board topology operation
 * (the `_adapter_add` convention), never a proposal. Pure: returns a new
 * board.
 *
 * Validation precedence: endpoint grammar (`invalid_input`), endpoint
 * existence (`unknown_adapter` / `unknown_session`), the self-link guard
 * (`invalid_input` — a link needs two distinct members), the optional `kind`
 * bounds (non-empty after trim, at most 200 code points, `invalid_input`;
 * stored trimmed) and the duplicate guard (`duplicate_link` — the same
 * directed `(from, to)` pair exists; the reverse direction is different
 * topology and allowed). A violation leaves the board untouched.
 */
export function addDelegationLink(board: Board, input: AddDelegationLinkInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("addDelegationLink input must be an object", "invalid_input");
  }
  resolveEndpoint(board, input.from, "from");
  resolveEndpoint(board, input.to, "to");
  if (input.from === input.to) {
    throw new FathomValidationError(
      `a delegation link needs two distinct members (from and to are both '${input.from}')`,
      "invalid_input",
    );
  }
  let kind: string | undefined;
  if (input.kind !== undefined) {
    const trimmed = requireNonEmptyString(input.kind, "kind").trim();
    const kindLength = codePointLength(trimmed, DELEGATION_KIND_MAX);
    if (kindLength > DELEGATION_KIND_MAX) {
      throw new FathomValidationError(
        `delegation link kind must be at most ${DELEGATION_KIND_MAX} characters (got ${kindLength})`,
        "invalid_input",
      );
    }
    kind = trimmed;
  }
  const links = board.delegation_links ?? [];
  if (links.some((l) => l.from === input.from && l.to === input.to)) {
    throw new FathomValidationError(
      `a delegation link from '${input.from}' to '${input.to}' already exists`,
      "duplicate_link",
    );
  }
  const link: DelegationLink = {
    link_id: `dlg:${randomUUID()}`,
    from: input.from,
    to: input.to,
    ...(kind !== undefined ? { kind } : {}),
    created_at: new Date().toISOString(),
  };
  const next = structuredClone(board);
  (next.delegation_links ??= []).push(link);
  return next;
}

/**
 * Remove a delegation link by id (v0.8 T3): the human-actor topology
 * operation twin of `addDelegationLink`. Pure: returns a new board. Throws
 * FathomValidationError code `invalid_input` for a non-string/blank id and
 * FathomIntegrityError code `unknown_link` for an unknown id.
 */
export function removeDelegationLink(board: Board, linkId: string): Board {
  if (typeof linkId !== "string" || linkId.trim() === "") {
    throw new FathomValidationError("link_id must be a non-empty string", "invalid_input");
  }
  const links = board.delegation_links ?? [];
  if (!links.some((l) => l.link_id === linkId)) {
    throw new FathomIntegrityError(`delegation link '${linkId}' does not exist`, "unknown_link");
  }
  const next = structuredClone(board);
  next.delegation_links = (next.delegation_links ?? []).filter((l) => l.link_id !== linkId);
  return next;
}

export interface ProposeHandoffInput {
  /** Proposing member: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  from: string;
  /** Receiving member: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  to: string;
  /** The scope of work handed off (non-empty after trim, at most 2000 code points); stored trimmed. */
  scope: string;
  /** The goal of the handoff (non-empty after trim, at most 2000 code points); stored trimmed. */
  goal: string;
}

/**
 * Propose a handoff of work (v0.8 T3): appends a `pending` record to the
 * board's additive `handoffs[]` collection — never a silent write (the
 * proposal→decision discipline, the board-level twin of `recordResult`). Pure:
 * returns a new board.
 *
 * Validation precedence: endpoint grammar (`invalid_input`), endpoint
 * existence (`unknown_adapter` / `unknown_session`), the self-handoff guard
 * (`invalid_input`) and the scope/goal bounds (non-empty after trim, at most
 * 2000 code points each — the steering-instruction convention, `invalid_input`;
 * stored trimmed). Several pending handoffs between the same pair are allowed:
 * handoffs are events, not topology. A violation leaves the board untouched.
 */
export function proposeHandoff(board: Board, input: ProposeHandoffInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("proposeHandoff input must be an object", "invalid_input");
  }
  resolveEndpoint(board, input.from, "from");
  resolveEndpoint(board, input.to, "to");
  if (input.from === input.to) {
    throw new FathomValidationError(
      `a handoff needs two distinct members (from and to are both '${input.from}')`,
      "invalid_input",
    );
  }
  const scope = requireNonEmptyString(input.scope, "scope").trim();
  const scopeLength = codePointLength(scope, HANDOFF_TEXT_MAX);
  if (scopeLength > HANDOFF_TEXT_MAX) {
    throw new FathomValidationError(
      `handoff scope must be at most ${HANDOFF_TEXT_MAX} characters (got ${scopeLength})`,
      "invalid_input",
    );
  }
  const goal = requireNonEmptyString(input.goal, "goal").trim();
  const goalLength = codePointLength(goal, HANDOFF_TEXT_MAX);
  if (goalLength > HANDOFF_TEXT_MAX) {
    throw new FathomValidationError(
      `handoff goal must be at most ${HANDOFF_TEXT_MAX} characters (got ${goalLength})`,
      "invalid_input",
    );
  }
  const handoff: Handoff = {
    handoff_id: `hnd:${randomUUID()}`,
    from: input.from,
    to: input.to,
    scope,
    goal,
    state: "pending",
    proposed_at: new Date().toISOString(),
  };
  const next = structuredClone(board);
  (next.handoffs ??= []).push(handoff);
  return next;
}

export interface DecideHandoffInput {
  /** The `hnd:` id of the pending handoff. */
  handoff_id: string;
  /** Human outcome: `accepted` or `rejected` (a handoff is a transfer decision; there is no `modified`). */
  outcome: "accepted" | "rejected";
  /** Human actor; only a human decides (INV-07). */
  actor: string;
  /** Optional human rationale, recorded with the decision. */
  rationale?: string;
}

/**
 * Human decision on a pending handoff (v0.8 T3): `accepted` | `rejected`
 * (binary — a handoff is a transfer decision, there is no `modified` outcome;
 * the results discipline keeps `changes_requested` because a result is content
 * to rework, a handoff is a routing decision). The decision is recorded on
 * the handoff (`state`, `decided_at`, `decision`; INV-07). Pure: returns a
 * new board.
 *
 * Validation precedence follows `decideResult` exactly: the outcome enum
 * (`invalid_outcome`) and the actor (`invalid_actor`) are validated BEFORE the
 * handoff lookup (`unknown_handoff`), and only a `pending` handoff can be
 * decided (`already_decided`). A violation leaves the board untouched.
 */
export function decideHandoff(board: Board, input: DecideHandoffInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("decideHandoff input must be an object", "invalid_input");
  }
  if (input.outcome !== "accepted" && input.outcome !== "rejected") {
    throw new FathomProposalError(
      `invalid outcome '${String(input.outcome)}' (expected accepted or rejected)`,
      "invalid_outcome",
    );
  }
  if (typeof input.actor !== "string" || input.actor.trim() === "") {
    throw new FathomProposalError("actor must be a non-empty string (only a human decides)", "invalid_actor");
  }
  const handoffs = board.handoffs ?? [];
  const handoff = handoffs.find((h) => h.handoff_id === input.handoff_id);
  if (!handoff) {
    throw new FathomProposalError(`unknown handoff_id: '${String(input.handoff_id)}'`, "unknown_handoff");
  }
  if (handoff.state !== "pending") {
    throw new FathomProposalError(
      `handoff '${handoff.handoff_id}' is already '${handoff.state}' (only pending handoffs can be decided)`,
      "already_decided",
    );
  }
  const now = new Date().toISOString();
  const next = structuredClone(board);
  const target = (next.handoffs ?? []).find((h) => h.handoff_id === input.handoff_id)!;
  target.state = input.outcome as HandoffState;
  target.decided_at = now;
  target.decision = {
    actor: input.actor,
    timestamp: now,
    ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
  };
  return next;
}

/**
 * Cascade an adapter removal through the org chart (v0.8 T3, the INV-09
 * spirit): delegation links touching the adapter are removed with it (topology
 * is meaningless without its endpoint) and PENDING handoffs proposing from or
 * addressed to the adapter are removed too (a live directive that can never
 * resolve). Decided handoffs stay as historical records — their endpoints may
 * outlive them, like a session's `adapter_snapshot` — and the command log
 * keeps the audit trail. Pure: returns a new board; called by `removeAdapter`
 * (sessions.ts) so no removal path can leave a dangling org chart trace.
 */
export function removeAdapterOrgChartTraces(board: Board, adapterId: string): Board {
  const next = structuredClone(board);
  if (next.delegation_links !== undefined) {
    next.delegation_links = next.delegation_links.filter(
      (l) => l.from !== adapterId && l.to !== adapterId,
    );
  }
  if (next.handoffs !== undefined) {
    next.handoffs = next.handoffs.filter(
      (h) => !(h.state === "pending" && (h.from === adapterId || h.to === adapterId)),
    );
  }
  return next;
}

/** One member of the org chart team view (v0.8 T3). */
export interface OrgChartMember {
  /** The member id: an adapter id (`adp:<slug>`) or a session id (`ses:<slug>`). */
  member_id: string;
  /** The member kind: `adapter` or `session`. */
  member_kind: "adapter" | "session";
  /** Adapters only: how many of their sessions are still live (requested/running/awaiting_input). */
  active_sessions?: number;
  /** Sessions only: the session's lifecycle state. */
  state?: SessionState;
  /** Delegation links addressed to this member from a living member (topology — neither draft nor applied). */
  delegation_links_in: number;
  /** Delegation links drawn from this member to a living member. */
  delegation_links_out: number;
  /** Draft side: pending handoffs addressed to this member from a living member. */
  pending_handoffs_in: number;
  /** Draft side: pending handoffs proposed by this member to a living member. */
  pending_handoffs_out: number;
  /** Applied side: decided handoffs addressed to this member between living members. */
  decided_handoffs_in: number;
  /** Applied side: decided handoffs proposed by this member between living members. */
  decided_handoffs_out: number;
}

/** Board-level org chart totals (cheap telemetry, S4). */
export interface OrgChartTotals {
  members: number;
  adapters: number;
  sessions: number;
  delegation_links: number;
  pending_handoffs: number;
  decided_handoffs: number;
}

/** The org chart team view: one member per adapter and session, plus totals. */
export interface OrgChart {
  /** Adapters in board order, then sessions in board order. */
  members: OrgChartMember[];
  totals: OrgChartTotals;
}

/**
 * Build the org chart team view (v0.8 T3, the `_board_pulse` dimension): one
 * member per harness adapter and per work session — who works (active session
 * counts / session states), who delegates to whom (delegation links in/out)
 * and the handoff state (pending = draft, decided = applied; the draft vs
 * applied separation of the pulse stays intact). Delegation links are
 * topology, drawn by a human actor: they are neither draft nor applied and
 * sit outside the separation. Pure read: the board is never mutated; cheap
 * counts only (S4 — no model calls).
 *
 * v0.10 T4 (E6) — attribution: a delegation link or a handoff is counted
 * (member rows AND totals) only when BOTH endpoints are living members, so
 * the totals equal the sum of the member rows by construction. Links and
 * pending handoffs are always fully attributable after the `removeAdapter`
 * cascade (the cascade removes them; sessions are never removed), so the rule
 * only ever drops decided handoffs with a removed endpoint — the record stays
 * on the board as history and in the command log as audit; the team view
 * stops counting it.
 *
 * v0.10 T5 (E1) — single-pass indexed build: the v0.8 L8 advisory (the
 * per-member filter rescan was O(members × (links + handoffs + sessions));
 * one pass with indexed counters is linear). OUTPUT-IDENTICAL: the same
 * living-endpoint attribution (v0.10 T4 E6), the same member order
 * (adapters in board order, then sessions), the same counts and totals.
 */
export function buildOrgChart(board: Board): OrgChart {
  // v0.10 T4 (E6): the living-member set the attribution filter resolves
  // against (adapters and sessions on the board).
  const livingMembers = new Set<string>();
  for (const adapter of board.harness_adapters) livingMembers.add(adapter.adapter_id);
  for (const session of board.work_sessions) livingMembers.add(session.session_id);

  // v0.10 T5 (E1): single-pass indexed counters — the v0.8 L8 advisory (the
  // per-member filter rescan was O(members × (links + handoffs + sessions));
  // one pass with indexed counters is linear). OUTPUT-IDENTICAL: the same
  // living-endpoint attribution (v0.10 T4 E6), the same member order, the
  // same counts and totals.
  interface MemberCounters {
    linksIn: number;
    linksOut: number;
    pendingIn: number;
    pendingOut: number;
    decidedIn: number;
    decidedOut: number;
  }
  const counters = new Map<string, MemberCounters>();
  const countersFor = (memberId: string): MemberCounters => {
    let entry = counters.get(memberId);
    if (!entry) {
      entry = { linksIn: 0, linksOut: 0, pendingIn: 0, pendingOut: 0, decidedIn: 0, decidedOut: 0 };
      counters.set(memberId, entry);
    }
    return entry;
  };

  // One pass over the links: a link counts only when BOTH endpoints are
  // living members (the v0.10 T4 E6 attribution).
  let livingLinks = 0;
  for (const link of board.delegation_links ?? []) {
    if (!livingMembers.has(link.from) || !livingMembers.has(link.to)) continue;
    livingLinks += 1;
    countersFor(link.to).linksIn += 1;
    countersFor(link.from).linksOut += 1;
  }

  // One pass over the handoffs: same attribution; pending = draft side,
  // decided = applied side.
  let livingPending = 0;
  let livingDecided = 0;
  for (const handoff of board.handoffs ?? []) {
    if (!livingMembers.has(handoff.from) || !livingMembers.has(handoff.to)) continue;
    const toCounters = countersFor(handoff.to);
    const fromCounters = countersFor(handoff.from);
    if (handoff.state === "pending") {
      livingPending += 1;
      toCounters.pendingIn += 1;
      fromCounters.pendingOut += 1;
    } else {
      livingDecided += 1;
      toCounters.decidedIn += 1;
      fromCounters.decidedOut += 1;
    }
  }

  // One pass over the sessions: the active-session count per adapter.
  const activeSessionsByAdapter = new Map<string, number>();
  for (const session of board.work_sessions) {
    if (ACTIVE_SESSION_STATES.includes(session.state)) {
      activeSessionsByAdapter.set(
        session.harness_adapter_id,
        (activeSessionsByAdapter.get(session.harness_adapter_id) ?? 0) + 1,
      );
    }
  }

  const members: OrgChartMember[] = [];
  for (const adapter of board.harness_adapters) {
    const counts = countersFor(adapter.adapter_id);
    members.push({
      member_id: adapter.adapter_id,
      member_kind: "adapter",
      active_sessions: activeSessionsByAdapter.get(adapter.adapter_id) ?? 0,
      delegation_links_in: counts.linksIn,
      delegation_links_out: counts.linksOut,
      pending_handoffs_in: counts.pendingIn,
      pending_handoffs_out: counts.pendingOut,
      decided_handoffs_in: counts.decidedIn,
      decided_handoffs_out: counts.decidedOut,
    });
  }
  for (const session of board.work_sessions) {
    const counts = countersFor(session.session_id);
    members.push({
      member_id: session.session_id,
      member_kind: "session",
      state: session.state,
      delegation_links_in: counts.linksIn,
      delegation_links_out: counts.linksOut,
      pending_handoffs_in: counts.pendingIn,
      pending_handoffs_out: counts.pendingOut,
      decided_handoffs_in: counts.decidedIn,
      decided_handoffs_out: counts.decidedOut,
    });
  }

  return {
    members,
    totals: {
      members: members.length,
      adapters: board.harness_adapters.length,
      sessions: board.work_sessions.length,
      delegation_links: livingLinks,
      pending_handoffs: livingPending,
      decided_handoffs: livingDecided,
    },
  };
}