/**
 * Provenance trace and version chain (v0.9 T1, odd/tasks/fathom-core-v0.9.md).
 *
 * The absorbed auditable-memory pattern (GraphRAG-workspace / MemCanvas):
 * every scene record can carry a trace of what produced it, and the history
 * is navigable on the command-log spine.
 *
 * - `validateProvenanceTrace` + the stamp helpers: the additive optional
 *   `provenance_trace` record `{ source_kind, source_id?, created_at }`
 *   (types.ts). The applier paths stamp it from the acting context — the
 *   proposal→decision flow stamps `proposal` (the proposal id), a session
 *   origin stamps `session` (the session id), a command-logged mutation
 *   stamps `command` (the `cmd:` kind or the `clog:` entry id), and direct
 *   writes stamp `manual`. Provenance is metadata, never a gate (S4: the
 *   ADR 0005 proposal→human-decision discipline is untouched; no model
 *   calls, cheap state).
 * - `buildSceneHistory`: the read-only navigable version chain — the scene's
 *   records (every semantic element + every typed relation) in chronological
 *   order, each carrying its provenance trace (null when the record predates
 *   the provenance era — the upgrade lift does NOT backfill) and linked to
 *   its command-log entries where one exists (the command log is the spine):
 *   by payload reference to the record, by the exact command id a
 *   command-sourced trace references, or by the command kind it references.
 *   Bounded like every v0.8 read (limit 1..500, default 100; link-only
 *   command shape — no payload — so the result stays cheap).
 *
 * Purity: every function here is pure — `buildSceneHistory` never mutates the
 * scene or the command entries, and returns clones of the traces it reports.
 */
import { FathomValidationError } from "./errors.js";
import { allElements } from "./elements.js";
import { COMMAND_KIND_PATTERN, type CommandLogEntry } from "./command-log.js";
import { isIsoDateTime } from "./schema.js";
import {
  PROPOSAL_ID_PATTERN,
  PROVENANCE_SOURCE_KINDS,
  SESSION_ID_PATTERN,
  type ProvenanceSourceKind,
  type ProvenanceTrace,
  type Scene,
  type SemanticCategory,
} from "./types.js";

/**
 * Element id grammar (mirrors the scene schema `element_id` def and the
 * proposals.ts convention): `el:<slug-body>`.
 */
const ELEMENT_ID_PATTERN = /^el:[a-z0-9][a-z0-9_-]*$/;

/**
 * Command source-id grammar (v0.9 T1): a command KIND (`cmd:<slug>`, the v0.8
 * T1 grammar — derived from the single-source COMMAND_KIND_PATTERN, anchors
 * stripped) or a command-log ENTRY id (`clog:<slug-body>`, the generated
 * entry grammar). A command-sourced trace references either the kind of the
 * command that produced the record or the exact log entry.
 */
export const COMMAND_TRACE_SOURCE_PATTERN = new RegExp(
  `^(?:${COMMAND_KIND_PATTERN.source.slice(1, -1)}|clog:[a-z0-9][a-z0-9_-]*)$`,
);

/**
 * History limit bounds, mirroring the frozen `_scene_search`/`_inbox_list`/
 * `_command_log` convention (integer 1..500).
 */
export const PROVENANCE_TRACE_LIMIT_MIN = 1;
export const PROVENANCE_TRACE_LIMIT_MAX = 500;
/** Default page size when the caller omits `limit`. */
export const PROVENANCE_TRACE_LIMIT_DEFAULT = 100;

function now(): string {
  return new Date().toISOString();
}

/**
 * Fast-path guard (v0.30 perf pass): a string with NO surrogate code units
 * compares with the UTF-16 code-unit relational operators exactly — code
 * units equal code points below U+10000, so `a < b` IS code-point order.
 * Astral strings (surrogate pairs) fall through to the code-point loop.
 */
const HAS_SURROGATE_CODE_UNIT = /[\uD800-\uDFFF]/;

/**
 * Deterministic string comparison by code point (v0.10 T2 A5): the history
 * order must be a pure function of the stored strings — `localeCompare`
 * orders by the runtime locale (the same input could order differently
 * across environments), so the comparator compares code points directly.
 *
 * v0.30 perf pass: surrogate-free inputs (the overwhelming majority —
 * timestamps and ids) take the exact relational-operator fast path instead
 * of materializing two code-point arrays per comparison; astral inputs fall
 * through to the original loop. OUTPUT-IDENTICAL for every input (pinned by
 * test/contract/v030-provenance-comparator.test.ts).
 */
export function compareCodePoints(a: string, b: string): number {
  if (!HAS_SURROGATE_CODE_UNIT.test(a) && !HAS_SURROGATE_CODE_UNIT.test(b)) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const aChars = Array.from(a);
  const bChars = Array.from(b);
  const shared = Math.min(aChars.length, bChars.length);
  for (let i = 0; i < shared; i += 1) {
    const aCode = aChars[i].codePointAt(0) as number;
    const bCode = bChars[i].codePointAt(0) as number;
    if (aCode !== bCode) {
      return aCode < bCode ? -1 : 1;
    }
  }
  if (aChars.length === bChars.length) {
    return 0;
  }
  return aChars.length < bChars.length ? -1 : 1;
}

/**
 * Validate one provenance trace (the domain guard shared by every stamper):
 * the source_kind enum, the created_at (non-empty AND an ISO date-time —
 * the v0.10 T3 C6 mirror of the schema `date_time` binding), and the
 * per-kind source_id pairing — `session` carries a `ses:<slug>` id,
 * `proposal` a `prp:<slug>` id, `command` a `cmd:<slug>` kind or
 * `clog:<slug>` entry id, `manual` carries NO source_id. Every violation is
 * the typed `invalid_provenance_trace` code. Returns a normalized clone
 * (only the three contract fields), so a caller's extra properties never
 * reach stored history.
 */
export function validateProvenanceTrace(trace: unknown): ProvenanceTrace {
  if (!trace || typeof trace !== "object" || Array.isArray(trace)) {
    throw new FathomValidationError(
      "provenance_trace must be an object { source_kind, source_id?, created_at }",
      "invalid_provenance_trace",
    );
  }
  const record = trace as Record<string, unknown>;
  const sourceKind = record.source_kind;
  if (
    typeof sourceKind !== "string" ||
    !PROVENANCE_SOURCE_KINDS.includes(sourceKind as ProvenanceSourceKind)
  ) {
    throw new FathomValidationError(
      `provenance_trace.source_kind must be one of ${PROVENANCE_SOURCE_KINDS.join(", ")}`,
      "invalid_provenance_trace",
    );
  }
  if (typeof record.created_at !== "string" || record.created_at.trim() === "") {
    throw new FathomValidationError(
      "provenance_trace.created_at must be a non-empty string",
      "invalid_provenance_trace",
    );
  }
  // v0.10 T3 (C6): the domain guard mirrors the schema `date_time` binding
  // for created_at — a non-date value is rejected HERE with the typed code,
  // never passed to the schema to fail later with the different invalid_scene
  // code (one verdict, at the domain layer, before the write).
  if (!isIsoDateTime(record.created_at)) {
    throw new FathomValidationError(
      `provenance_trace.created_at must be an ISO date-time (the schema date_time binding), got '${record.created_at}'`,
      "invalid_provenance_trace",
    );
  }
  const sourceId = record.source_id;
  // The enum membership check above is the guard; the cast narrows the
  // validated string to the union for the per-kind pairing below.
  const kind = sourceKind as ProvenanceSourceKind;
  switch (kind) {
    case "session": {
      if (typeof sourceId !== "string" || !SESSION_ID_PATTERN.test(sourceId)) {
        throw new FathomValidationError(
          `provenance_trace.source_id must be a session id (${SESSION_ID_PATTERN.source}) for source_kind 'session'`,
          "invalid_provenance_trace",
        );
      }
      return { source_kind: "session", source_id: sourceId, created_at: record.created_at };
    }
    case "proposal": {
      if (typeof sourceId !== "string" || !PROPOSAL_ID_PATTERN.test(sourceId)) {
        throw new FathomValidationError(
          `provenance_trace.source_id must be a proposal id (${PROPOSAL_ID_PATTERN.source}) for source_kind 'proposal'`,
          "invalid_provenance_trace",
        );
      }
      return { source_kind: "proposal", source_id: sourceId, created_at: record.created_at };
    }
    case "command": {
      if (typeof sourceId !== "string" || !COMMAND_TRACE_SOURCE_PATTERN.test(sourceId)) {
        throw new FathomValidationError(
          `provenance_trace.source_id must be a command kind (${COMMAND_KIND_PATTERN.source}) or a command-log entry id (clog:<slug>) for source_kind 'command'`,
          "invalid_provenance_trace",
        );
      }
      return { source_kind: "command", source_id: sourceId, created_at: record.created_at };
    }
    case "manual": {
      if (sourceId !== undefined) {
        throw new FathomValidationError(
          "provenance_trace.source_id must be absent for source_kind 'manual'",
          "invalid_provenance_trace",
        );
      }
      return { source_kind: "manual", created_at: record.created_at };
    }
  }
}

/**
 * The direct-write stamp (v0.9 T1): a write with no acting context carries
 * `{ source_kind: "manual" }` — the honest anchor for domain-builder writes
 * that travel through no proposal, session or command.
 */
export function manualProvenanceTrace(): ProvenanceTrace {
  return { source_kind: "manual", created_at: now() };
}

/** The proposal-flow stamp: the applied proposal is the acting context. */
export function proposalProvenanceTrace(proposalId: string): ProvenanceTrace {
  return validateProvenanceTrace({
    source_kind: "proposal",
    source_id: proposalId,
    created_at: now(),
  });
}

/** The session stamp: a work session originated the write. */
export function sessionProvenanceTrace(sessionId: string): ProvenanceTrace {
  return validateProvenanceTrace({
    source_kind: "session",
    source_id: sessionId,
    created_at: now(),
  });
}

/** The command stamp: a command-logged mutation produced the record. */
export function commandProvenanceTrace(commandSourceId: string): ProvenanceTrace {
  return validateProvenanceTrace({
    source_kind: "command",
    source_id: commandSourceId,
    created_at: now(),
  });
}

// ---------------------------------------------------------------------------
// Version chain (the navigable history on the command-log spine)
// ---------------------------------------------------------------------------

/**
 * One command-log spine link (link-only: no payload — cheap and bounded, S4;
 * the full entry stays reachable through `_command_log`).
 */
export interface SceneHistoryCommandLink {
  command_id: string;
  kind: string;
  recorded_at: string;
}

/** One navigable history entry: a scene record with its trace and spine links. */
export interface SceneHistoryEntry {
  /** The record id: an element id (`el:<slug>`) or a relation id (`relrec:<slug>`). */
  record_id: string;
  /** The semantic category, or `"relation"` for typed relation records. */
  category: SemanticCategory | "relation";
  key?: string;
  title?: string;
  /** Typed relation type (relation entries only). */
  rel_type?: string;
  created_at: string;
  updated_at?: string;
  /** The production anchor; null when the record predates the provenance era. */
  provenance_trace: ProvenanceTrace | null;
  /** Command-log spine links (log order, deduped). */
  commands: SceneHistoryCommandLink[];
}

/** Input of `buildSceneHistory` (the `_scene_history` tool query). */
export interface SceneHistoryInput {
  /** Narrow the history to one element; an unknown element matches nothing, never an error (the `_relation_list` convention). */
  element_id?: string;
  /** Page size, integer 1..500, default 100 (the v0.8 bounded-read convention). */
  limit?: number;
}

/** Result of `buildSceneHistory`: an oldest-first page plus the full total. */
export interface SceneHistory {
  space_id: string;
  /** Oldest-first page of history entries (creation order). */
  entries: SceneHistoryEntry[];
  /** Count of the FULL record set (before limit truncation) — cheap telemetry (S4). */
  total: number;
  /** Present (true) only when `limit` dropped entries. */
  truncated?: boolean;
}

/**
 * Validate the history query input BEFORE any read (the frozen
 * `_command_log`/`_scene_search` convention: an invalid query never touches
 * the filesystem). Shared by the MCP boundary and `buildSceneHistory` so the
 * pure API enforces the same bounds.
 */
export function assertSceneHistoryInput(input: {
  element_id?: unknown;
  limit?: unknown;
}): void {
  const limit = input.limit;
  if (limit !== undefined) {
    if (
      typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit < PROVENANCE_TRACE_LIMIT_MIN ||
      limit > PROVENANCE_TRACE_LIMIT_MAX
    ) {
      throw new FathomValidationError(
        `invalid limit '${String(limit)}' (expected an integer between ${PROVENANCE_TRACE_LIMIT_MIN} and ${PROVENANCE_TRACE_LIMIT_MAX})`,
        "invalid_input",
      );
    }
  }
  const elementId = input.element_id;
  if (
    elementId !== undefined &&
    (typeof elementId !== "string" || !ELEMENT_ID_PATTERN.test(elementId))
  ) {
    throw new FathomValidationError(
      `invalid element_id '${String(elementId)}' (expected an element id, el:<slug>)`,
      "invalid_input",
    );
  }
}

/** One collected scene record (pre-link shape). */
interface HistoryRecord {
  record_id: string;
  category: SemanticCategory | "relation";
  key?: string;
  title?: string;
  rel_type?: string;
  created_at: string;
  updated_at?: string;
  provenance_trace: ProvenanceTrace | null;
}

/**
 * Build the navigable version chain of a scene (the read-only query behind
 * `_scene_history`): every scene record — the seven semantic categories and
 * the typed relation collection — in chronological order (oldest-first, the
 * v0.8 convention; a stable sort keeps collection order for equal
 * timestamps), each carrying its provenance trace (null when absent — the
 * upgrade lift does not backfill, so a stored record reports null, never a
 * guess) and linked to its command-log entries where one exists (the command
 * log is the spine):
 *
 * - by PAYLOAD REFERENCE: a command whose payload references the record
 *   (`payload.source`/`payload.target`/`payload.relation_id` — the relation
 *   commands of the `_proposal_decide` discipline);
 * - by EXACT COMMAND ID: a command-sourced trace whose `source_id` is a
 *   `clog:` entry id matches that entry;
 * - by COMMAND KIND: a command-sourced trace whose `source_id` is a `cmd:`
 *   kind matches every entry of that kind.
 *
 * `commandEntries` is the caller's bounded command-log window (the MCP layer
 * reads it through `listCommands` with the frozen space filter and the
 * COMMAND_LOG_LIMIT_MAX bound); links are link-only (no payload) so the
 * result stays cheap (S4). Pure: the scene and the command entries are never
 * mutated; reported traces are clones — a shallow spread is a COMPLETE clone
 * here: the scene schema pins `provenance_trace` to `additionalProperties:
 * false` with three string fields (source_kind/source_id/created_at), so no
 * nested value can alias (v0.30 perf pass: the per-record `structuredClone`
 * was ~10-100x the cost of the spread on flat 3-string objects).
 */
export function buildSceneHistory(
  scene: Scene,
  commandEntries: CommandLogEntry[],
  input: SceneHistoryInput = {},
): SceneHistory {
  // Validation runs BEFORE anything else (the frozen convention).
  assertSceneHistoryInput(input);
  const limit =
    input.limit === undefined ? PROVENANCE_TRACE_LIMIT_DEFAULT : input.limit;

  const records: HistoryRecord[] = [];
  for (const element of allElements(scene)) {
    records.push({
      record_id: element.id,
      category: element.category,
      ...(element.key !== undefined ? { key: element.key } : {}),
      ...(element.title !== undefined ? { title: element.title } : {}),
      created_at: element.created_at,
      ...(element.updated_at !== undefined ? { updated_at: element.updated_at } : {}),
      provenance_trace:
        element.provenance_trace !== undefined
          ? { ...element.provenance_trace }
          : null,
    });
  }
  for (const relation of scene.semantic_layer.relations ?? []) {
    records.push({
      record_id: relation.relation_id,
      category: "relation",
      ...(relation.rel_type !== undefined ? { rel_type: relation.rel_type } : {}),
      created_at: relation.created_at,
      ...(relation.updated_at !== undefined ? { updated_at: relation.updated_at } : {}),
      provenance_trace:
        relation.provenance_trace !== undefined
          ? { ...relation.provenance_trace }
          : null,
    });
  }

  // The element_id filter (the _relation_list convention: an unknown element
  // matches nothing, never an error).
  const selected =
    input.element_id !== undefined
      ? records.filter((record) => record.record_id === input.element_id)
      : records;

  // Chronological order (oldest-first). v0.10 T2 (A5): deterministic
  // comparator — created_at compared by code point (locale-independent;
  // localeCompare orders by the runtime locale, so the same input could
  // order differently across environments), then record_id for a stable
  // total order when timestamps are equal (collection order is not part of
  // the contract).
  const ordered = [...selected].sort((a, b) => {
    const byCreated = compareCodePoints(a.created_at, b.created_at);
    if (byCreated !== 0) {
      return byCreated;
    }
    return compareCodePoints(a.record_id, b.record_id);
  });
  const total = ordered.length;
  const page = ordered.slice(0, limit);
  const truncated = total > limit;

  // v0.18 complexity (O-notation pass): the spine links are built from a
  // ONE-PASS index of the command window instead of a per-record rescan of
  // the whole window. The old step was O(page × C) — every history record
  // re-scanned every command entry to find its matches; the indexed build is
  // O(C + Σ k·log k): one pass over the window (C) to index it, then a
  // per-record merge over only that record's k matches (the sort is over the
  // matched candidates, never over the whole window). OUTPUT-IDENTICAL: the
  // same matches (payload reference / exact command id / command kind), in
  // LOG order (the window position), deduped by command_id (the first
  // occurrence in log order wins), link-only shape — pinned by
  // test/contract/v018-complexity.test.ts (operation-count) and the
  // v09-provenance / v017-consistency spine-matcher pins (behavior).
  /** One window reference: its log position (for the log-order merge) + entry. */
  interface SpineRef {
    pos: number;
    entry: CommandLogEntry;
  }
  /** record_id -> the window positions whose payload references it. */
  const byPayloadReference = new Map<string, SpineRef[]>();
  /** command id / kind -> the window positions a command-sourced trace matches. */
  const byTraceReference = new Map<string, SpineRef[]>();
  const indexRef = (
    index: Map<string, SpineRef[]>,
    key: string,
    pos: number,
    entry: CommandLogEntry,
  ): void => {
    const refs = index.get(key);
    if (refs === undefined) {
      index.set(key, [{ pos, entry }]);
    } else {
      refs.push({ pos, entry });
    }
  };
  const windowSize = commandEntries.length;
  for (let pos = 0; pos < windowSize; pos += 1) {
    const entry = commandEntries[pos];
    // v0.10 T2 (B1): null-safe payload — the pure domain never trusts its
    // input: a stored entry with a null/absent payload (a hand-edited log;
    // the MCP read path validates the payload shape, but buildSceneHistory
    // is a public domain function) renders without throwing — the entry
    // simply matches no payload reference.
    const payload = (entry.payload ?? {}) as Record<string, unknown>;
    // A payload reference matches when the value IS the record id: a
    // non-string value never equals a string record_id (the `===` semantics
    // of the old per-entry scan), so only string values are indexed.
    for (const key of [payload.source, payload.target, payload.relation_id]) {
      if (typeof key === "string") {
        indexRef(byPayloadReference, key, pos, entry);
      }
    }
    // A trace reference matches the entry's exact command id or its kind.
    indexRef(byTraceReference, entry.command_id, pos, entry);
    indexRef(byTraceReference, entry.kind, pos, entry);
  }

  const entries: SceneHistoryEntry[] = page.map((record) => {
    const traceSourceId =
      record.provenance_trace?.source_kind === "command"
        ? record.provenance_trace.source_id
        : undefined;
    // The record's matches: payload references (keyed by the record id)
    // UNION trace references (keyed by the trace's source id), merged in LOG
    // order (the window position) and deduped by command_id — the first
    // occurrence in log order wins, exactly the old per-entry scan's output.
    // Sorting the (small) candidate list by position reconstructs the log
    // order the old single pass over the window produced.
    const candidates: SpineRef[] = [
      ...(byPayloadReference.get(record.record_id) ?? []),
      ...(traceSourceId !== undefined ? byTraceReference.get(traceSourceId) ?? [] : []),
    ];
    candidates.sort((a, b) => a.pos - b.pos);
    const seen = new Set<string>();
    const commands: SceneHistoryCommandLink[] = [];
    for (const { entry } of candidates) {
      if (!seen.has(entry.command_id)) {
        seen.add(entry.command_id);
        commands.push({
          command_id: entry.command_id,
          kind: entry.kind,
          recorded_at: entry.recorded_at,
        });
      }
    }
    return { ...record, commands };
  });

  return truncated
    ? { space_id: scene.space_id, entries, total, truncated: true }
    : { space_id: scene.space_id, entries, total };
}