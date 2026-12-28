/**
 * Agent Inbox (v0.6, odd/tasks/fathom-core-v0.6.md T1): the board-wide
 * decision queue. A pure domain query over the scene files and the board
 * document — no MCP imports, no writes, no new gates: it only aggregates
 * what already needs a human decision (the proposal → decision discipline of
 * ADR 0005 stays the real gate).
 *
 * Four item kinds:
 * - `proposal`: pending agent_action proposals from the scene files of every
 *   space (queue age from the proposal's stored `created_at`);
 * - `question`: sessions in `awaiting_input` with their open question
 *   (queue age from `question.asked_at`);
 * - `result`: session results in `returned` state not yet decided (queue age
 *   from the additive `recorded_at` stamped by `recordResult` since v0.6;
 *   stored results predating the field report a null age, never a guess);
 * - `event` (v0.8 T4 tiered event channel): OPEN high-severity board events
 *   (queue age from the event's `published_at`; origin = the publishing
 *   adapter). High events interrupt the inbox until actioned — the inbox
 *   discipline, like pending proposals; low/medium events batch into the
 *   pulse and never surface here (additive item kind, S3).
 *
 * Telemetry stays cheap (S4): queue age + counts only, never a model judge
 * per item.
 */
import { readdirSync } from "node:fs";
import { basename } from "node:path";

import { getBoard } from "./board.js";
import { FathomStoreError, FathomValidationError } from "./errors.js";
import { getScene } from "./store.js";
import { SPACE_ID_PATTERN, type Board } from "./types.js";

/** Limit bounds, mirroring the frozen `_scene_search` convention (integer 1..500). */
export const INBOX_LIMIT_MIN = 1;
export const INBOX_LIMIT_MAX = 500;
/** Default page size when the caller omits `limit`. */
export const INBOX_LIMIT_DEFAULT = 100;

/** The four decision kinds the inbox aggregates (v0.8 T4 adds `event`). */
export type InboxItemKind = "proposal" | "question" | "result" | "event";

/** One item of the decision queue. */
export interface InboxItem {
  kind: InboxItemKind;
  /** Space of a pending proposal. */
  space_id?: string;
  /** Session behind a question or a result. */
  session_id?: string;
  /** Decision handle: proposal_id, session_id (question) or result_id. */
  id: string;
  /** Proposal preview / question prompt / result summary. */
  preview: string;
  /** Proposal origin / the session's harness adapter. */
  origin: string;
  /** The stored timestamp the age is computed from (null when absent). */
  queued_at: string | null;
  /** Queue age in milliseconds vs the query clock (null when queued_at is null). */
  queued_age_ms: number | null;
}

/** Per-kind counts of the full queue (before limit truncation). */
export interface InboxTotals {
  proposals: number;
  questions: number;
  results: number;
  /** Open high-severity board events (v0.8 T4 additive kind). */
  events: number;
  total: number;
}

export interface InboxListInput {
  /** Optional space filter: proposals by space, sessions/results by originating space. */
  space_id?: string;
  /** Page size, integer 1..500, default 100. */
  limit?: number;
}

export interface InboxListResult {
  /** Oldest-first page of items (null ages last). */
  items: InboxItem[];
  /** Per-kind counts of the FULL queue (before limit truncation). */
  totals: InboxTotals;
  /** Present (true) only when `limit` dropped items. */
  truncated?: boolean;
}

/** Queue age from a stored timestamp vs the query clock; null when absent or unparseable. */
function ageFrom(
  queuedAt: string | undefined,
  nowMs: number,
): { queued_at: string | null; queued_age_ms: number | null } {
  if (queuedAt === undefined) {
    return { queued_at: null, queued_age_ms: null };
  }
  const parsed = Date.parse(queuedAt);
  if (Number.isNaN(parsed)) {
    return { queued_at: queuedAt, queued_age_ms: null };
  }
  // v0.7 hardening: clamp at 0 — a stored timestamp ahead of the query clock
  // (clock skew, hand-edited scene) yields a zero queue age, never a
  // negative one. The oldest-first ordering keeps null ages last.
  return { queued_at: queuedAt, queued_age_ms: Math.max(0, nowMs - parsed) };
}

/**
 * The space ids of the scene files under scenesDir, in stable order. Same
 * discipline as the scene resource listing: `.json` files whose decoded
 * basename matches the frozen space-id grammar (board.json, lock and temp
 * files never match).
 *
 * v0.7 hardening: an unreadable scenes directory is a typed error, never a
 * successful empty inbox. Error-code choice: no existing code is
 * semantically honest (`scene_not_found` is per-scene, `board_not_found` is
 * the board document), so this adds the additive code `scenes_dir_unreadable`
 * on FathomStoreError. The store convention is that a missing location is a
 * typed error, never a silent empty (getScene -> `scene_not_found`,
 * getBoard -> `board_not_found`); via listInbox a missing scenesDir already
 * surfaces as `board_not_found` before this scan runs.
 */
function listSceneSpaceIds(scenesDir: string): string[] {
  let fileNames: string[];
  try {
    fileNames = readdirSync(scenesDir);
  } catch (error) {
    const errno = (error as NodeJS.ErrnoException).code;
    throw new FathomStoreError(
      `the scenes directory cannot be read${errno ? ` (${errno})` : ""}; the inbox cannot enumerate scene files`,
      "scenes_dir_unreadable",
    );
  }
  const spaceIds: string[] = [];
  for (const name of fileNames) {
    if (!name.endsWith(".json")) continue;
    let spaceId: string;
    try {
      // decodeURIComponent throws on a malformed percent-escaped filename;
      // a single bad entry must never fail the whole listing.
      spaceId = decodeURIComponent(basename(name, ".json"));
    } catch {
      continue;
    }
    if (!SPACE_ID_PATTERN.test(spaceId)) continue;
    spaceIds.push(spaceId);
  }
  return spaceIds.sort();
}

/** One pending proposal captured by the single scene scan (v0.36). */
export interface ScannedProposal {
  space_id: string;
  proposal_id: string;
  preview: string;
  origin: string;
  created_at?: string;
}

/** One validated scene's proposal summary from the single scene scan (v0.36). */
export interface ScannedSceneProposals {
  space_id: string;
  /** Pending proposals in stored order (the inbox item source). */
  pending: ScannedProposal[];
  /** Decided proposals (`state !== "pending"`) — the pulse applied side. */
  decided_proposals: number;
}

/** The single scene scan result: each scene file read and validated once. */
export interface SceneScan {
  /** One entry per scene file on disk, in stable space-id order. */
  scenes: ScannedSceneProposals[];
}

/** The result of one scan + inbox aggregation (v0.36 additive export). */
export interface InboxScanResult {
  inbox: InboxListResult;
  scan: SceneScan;
}

/** Resolve and validate the page limit (the frozen integer 1..500 grammar). */
function validateLimit(input: InboxListInput): number {
  // Limit validation runs BEFORE any filesystem access, mirroring the frozen
  // _scene_search convention: an invalid limit is a domain invalid_input
  // error, never a silently empty page. Explicit undefined check (the
  // codebase convention for optional fields): an explicit null limit is
  // invalid input, never the default (v0.7 hardening — the MCP zod boundary
  // already rejects null; this keeps the domain guard uniform for library
  // callers).
  const limit = input.limit === undefined ? INBOX_LIMIT_DEFAULT : input.limit;
  if (!Number.isInteger(limit) || limit < INBOX_LIMIT_MIN || limit > INBOX_LIMIT_MAX) {
    throw new FathomValidationError(
      `invalid limit '${input.limit}' (expected an integer between ${INBOX_LIMIT_MIN} and ${INBOX_LIMIT_MAX})`,
      "invalid_input",
    );
  }
  return limit;
}

/**
 * Read and validate every scene file ONCE (scene files are the proposal
 * source; a space the board does not list still contributes its proposals).
 * With a `space_id` filter, only the matching space's scene is read/validated:
 * non-matching spaces are skipped BEFORE getScene, so an unrelated corrupt
 * scene file is never touched (the baseline listInbox filter semantics —
 * O(1) scene reads under a filter). Returns per-space pending proposal
 * records and decided-proposal counts from the same scan, so consumers never
 * re-read/validate a scene per derived view (v0.36 S4: `_board_pulse` reads
 * each scene at most once per call).
 */
export function scanSceneProposals(scenesDir: string, spaceId?: string): SceneScan {
  const scenes: ScannedSceneProposals[] = [];
  for (const scannedSpaceId of listSceneSpaceIds(scenesDir)) {
    if (spaceId !== undefined && scannedSpaceId !== spaceId) continue;
    const scene = getScene(scenesDir, scannedSpaceId);
    const pending: ScannedProposal[] = [];
    let decided = 0;
    for (const action of scene.semantic_layer.agent_actions) {
      if (action.state !== "pending") {
        decided += 1;
        continue;
      }
      pending.push({
        space_id: scannedSpaceId,
        proposal_id: action.proposal_id,
        preview: action.preview,
        origin: action.origin,
        ...(action.created_at !== undefined ? { created_at: action.created_at } : {}),
      });
    }
    scenes.push({ space_id: scannedSpaceId, pending, decided_proposals: decided });
  }
  return { scenes };
}

/**
 * Assemble the inbox aggregation from an already-scanned snapshot and board —
 * no filesystem reads. Pure: `items`, `totals` and the page keep the exact
 * listInbox semantics (oldest first, null ages last, deterministic tie-break).
 */
function buildInboxResult(
  board: Board,
  scan: SceneScan,
  input: InboxListInput,
  limit: number,
  nowMs: number,
): InboxListResult {
  const items: InboxItem[] = [];

  // Proposals: every scanned scene (filtered by space when requested).
  for (const scanned of scan.scenes) {
    if (input.space_id !== undefined && scanned.space_id !== input.space_id) continue;
    for (const action of scanned.pending) {
      items.push({
        kind: "proposal",
        space_id: action.space_id,
        id: action.proposal_id,
        preview: action.preview,
        origin: action.origin,
        ...ageFrom(action.created_at, nowMs),
      });
    }
  }

  // Questions: sessions awaiting input with their open question. A session
  // awaiting input without a question (hand-edited board) carries nothing to
  // display and is skipped.
  for (const session of board.work_sessions) {
    if (session.state !== "awaiting_input") continue;
    if (input.space_id !== undefined && session.originating_space_id !== input.space_id) continue;
    if (session.question === undefined) continue;
    items.push({
      kind: "question",
      session_id: session.session_id,
      id: session.session_id,
      preview: session.question.prompt,
      origin: session.harness_adapter_id,
      ...ageFrom(session.question.asked_at, nowMs),
    });
  }

  // Results: returned results not yet decided (a decided result carries
  // accepted/changes_requested/discarded). Board integrity guarantees the
  // originating session exists; the defensive lookup keeps the origin honest.
  for (const result of board.results) {
    if (result.state !== "returned") continue;
    const session = board.work_sessions.find((s) => s.session_id === result.session_id);
    if (input.space_id !== undefined && session?.originating_space_id !== input.space_id) continue;
    items.push({
      kind: "result",
      session_id: result.session_id,
      id: result.result_id,
      preview: result.summary,
      origin: session?.harness_adapter_id ?? "unknown",
      ...ageFrom(result.recorded_at, nowMs),
    });
  }

  // Events (v0.8 T4 tiered event channel): OPEN high-severity board events
  // join the decision queue with their age (origin = the publishing adapter).
  // The space filter narrows events by their optional space_id; an event
  // without one cannot be attributed to a space and is excluded under a
  // filter (documented). Batched/expired/actioned events never surface.
  for (const event of board.events ?? []) {
    if (event.state !== "open") continue;
    if (input.space_id !== undefined && event.space_id !== input.space_id) continue;
    items.push({
      kind: "event",
      ...(event.space_id !== undefined ? { space_id: event.space_id } : {}),
      id: event.event_id,
      preview: event.summary,
      origin: event.adapter_id,
      ...ageFrom(event.published_at, nowMs),
    });
  }

  // Totals count the FULL queue, before limit truncation (S4: cheap counts).
  const totals: InboxTotals = {
    proposals: items.filter((item) => item.kind === "proposal").length,
    questions: items.filter((item) => item.kind === "question").length,
    results: items.filter((item) => item.kind === "result").length,
    events: items.filter((item) => item.kind === "event").length,
    total: items.length,
  };

  // Oldest first; null ages last; deterministic kind/id tie-break.
  items.sort((a, b) => {
    const ageA = a.queued_age_ms;
    const ageB = b.queued_age_ms;
    if (ageA !== null && ageB !== null && ageA !== ageB) return ageB - ageA;
    if (ageA !== null && ageB === null) return -1;
    if (ageA === null && ageB !== null) return 1;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const out = items.slice(0, limit);
  const truncated = items.length > limit;
  return truncated ? { items: out, totals, truncated: true } : { items: out, totals };
}

/**
 * Aggregate everything on the board that needs a human decision (v0.6 Agent
 * Inbox): pending proposals from the scene files, `awaiting_input` sessions
 * with their open question, `returned` results not yet decided and (v0.8 T4)
 * open high-severity board events. Read-only:
 * the board and the scenes are never written. Items are ordered oldest-first
 * (null ages last, deterministic kind/id tie-break); `limit` (integer
 * 1..500, default 100) truncates after aggregation and `truncated` reports
 * dropped items; `totals` count the full queue per kind. A missing board is
 * the typed `board_not_found`; a corrupt scene file surfaces as its typed
 * error instead of silently hiding the space's proposals.
 */
export function listInbox(
  scenesDir: string,
  input: InboxListInput = {},
  nowMs: number = Date.now(),
): InboxListResult {
  const limit = validateLimit(input);
  const board = getBoard(scenesDir);
  // The space filter skips non-matching spaces before getScene (baseline
  // semantics: unrelated scenes are never read/validated, O(1) reads).
  const scan = scanSceneProposals(scenesDir, input.space_id);
  return buildInboxResult(board, scan, input, limit, nowMs);
}

/**
 * Scan the scene files ONCE and aggregate the inbox in the same pass (v0.36
 * additive export): returns both the inbox result and the scene scan, so the
 * pulse derives decided counts and the unfiltered scheduling snapshot without
 * re-reading any scene file. Under a space_id filter only the matching
 * space's scene is scanned (baseline listInbox semantics).
 */
export function scanAndListInbox(
  scenesDir: string,
  input: InboxListInput = {},
  nowMs: number = Date.now(),
): InboxScanResult {
  const limit = validateLimit(input);
  const board = getBoard(scenesDir);
  const scan = scanSceneProposals(scenesDir, input.space_id);
  return { inbox: buildInboxResult(board, scan, input, limit, nowMs), scan };
}

/**
 * Aggregate the inbox from an existing scene scan and board without touching
 * the filesystem (v0.36 additive export — the pulse's unfiltered scheduling
 * snapshot under a space filter, zero extra scene reads).
 */
export function listInboxFromScan(
  scan: SceneScan,
  board: Board,
  input: InboxListInput = {},
  nowMs: number = Date.now(),
): InboxListResult {
  const limit = validateLimit(input);
  return buildInboxResult(board, scan, input, limit, nowMs);
}
