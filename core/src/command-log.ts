/**
 * Command log (v0.8 T1, odd/tasks/fathom-core-v0.8.md): the append-only log
 * of typed commands the v0.8 features (T2 typed relations, T3 org chart
 * handoffs, T4 events) record their mutations through.
 *
 * Storage decision (parent-constrained): the log lives in its OWN file,
 * `<scenesDir>/command-log.json` (frozen name `COMMAND_LOG_FILE`), NOT as a
 * board.json field. Every board write takes the board lock and rewrites the
 * whole document; the command log grows monotonically, so embedding it in
 * board.json would bloat every board write and couple log growth to
 * board-lock contention. The separate file follows the same INV-13
 * discipline as the scene/board stores: validate before writing, atomic
 * temp+rename under the shared mkdir-based lock (`documentLockPath`/
 * `lockHelpers` from store.ts), typed errors.
 *
 * v0.21 (external review — the log-scene transaction window): compaction and
 * scene writes are NOT one global transaction (scene writes hold the scene
 * lock, compaction the log lock). `compactCommandLog` therefore re-validates
 * its removal set at rewrite time: a second anchor scan runs immediately
 * before the log rewrite, and an entry that gained a reference during the
 * window is restored instead of removed (the orphaning window is closed for
 * writers committing during the scan→rewrite interval; the residual interval
 * between the re-scan and the atomic rename is inherent to the two-lock
 * design and documented at `compactCommandLog`).
 *
 * v0.9 T4 (odd/tasks/fathom-core-v0.9.md) adds the REM compaction
 * (`compactCommandLog`): the bounded retention the append-only log lacked
 * since v0.8 T1 — an EXPLICIT, anchor-preserving operation (keep the last
 * `keep` entries PLUS every provenance anchor: crystallization evidence ids
 * and command-sourced trace references survive regardless of age/position;
 * never blind truncation, S4). The log stays append-only for every mutation
 * path (`recordCommand`); compaction is the single bounded rewrite, under
 * the log's lock, and never destroys an anchor.
 *
 * The log is new: a missing log file means "empty log", never an error
 * (stored boards predate it) — both `recordCommand` (writes an empty
 * envelope) and `listCommands` (reads an empty list) treat it that way.
 * A CORRUPT log file is different: it surfaces as the typed `invalid_json`
 * (unparsable) or `invalid_command_log` (malformed document/entry) error on
 * both the read and the append — an audit log never silently skips
 * corruption and an append never clobbers it.
 *
 * Append-only for every mutation path: this module exposes `recordCommand`
 * (append under the log's lock), `listCommands` (read) and `getCommand`
 * (audit lookup) — the only rewrite is the v0.9 T4 REM compaction
 * (`compactCommandLog`), an explicit anchor-preserving bounded retention
 * that never destroys a provenance anchor. Replay/audit is READ-ONLY (S4):
 * `listCommands` RENDERS the command sequence (oldest-first, cheap filters
 * + a bounded page); it never re-applies the commands. There is no
 * destructive re-execution anywhere in the command-log surface.
 *
 * Entry shape (frozen per-entry contract):
 * `{ command_id, kind, space_id?, actor, payload, recorded_at }` — `kind` is
 * a `cmd:<slug>` string grammar following the batch_id convention
 * (`COMMAND_KIND_PATTERN`); `payload` is an opaque JSON record validated by
 * shape (a plain object) at the boundary; `command_id` is generated
 * (`clog:<uuid>`) unless the caller provides one (unique per log).
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

import { allElements } from "./elements.js";
import { FathomStoreError, FathomValidationError } from "./errors.js";
import { documentLockPath, getScene, lockHelpers } from "./store.js";
import { SPACE_ID_PATTERN } from "./types.js";

/** File name of the command log inside scenesDir (frozen). */
export const COMMAND_LOG_FILE = "command-log.json";

/** Path of the command log document inside a scenes directory. */
export function commandLogFilePath(scenesDir: string): string {
  return join(scenesDir, COMMAND_LOG_FILE);
}

/**
 * Command kind grammar (v0.8): `cmd:<slug>`, following the batch_id grammar
 * convention (`BATCH_ID_PATTERN`): one source for the domain validation and
 * the prose that describes it.
 */
export const COMMAND_KIND_PATTERN = /^cmd:[a-z0-9][a-z0-9-]{0,63}$/;

/** Limit bounds, mirroring the frozen `_scene_search`/`_inbox_list` convention (integer 1..500). */
export const COMMAND_LOG_LIMIT_MIN = 1;
export const COMMAND_LOG_LIMIT_MAX = 500;
/** Default page size when the caller omits `limit`. */
export const COMMAND_LOG_LIMIT_DEFAULT = 100;

/**
 * REM compaction retention bounds (v0.9 T4, odd/tasks/fathom-core-v0.9.md):
 * the keep window is the number of RECENT entries the compaction retains,
 * integer 1..500 (the frozen limit convention), default 100. The retention
 * rule is anchor-preserving (S4): the last `keep` entries PLUS every
 * provenance anchor — entries referenced by a crystallization
 * `evidence[].command_id` or by a command-sourced `provenance_trace.source_id`
 * (a `clog:<slug>` entry id keeps the exact entry; a `cmd:<slug>` kind keeps
 * EVERY entry of that kind) — survive regardless of age/position. Never blind
 * truncation: compaction never destroys an anchor (provenance/crystallization
 * references stay resolvable).
 */
export const COMMAND_LOG_COMPACT_KEEP_MIN = 1;
export const COMMAND_LOG_COMPACT_KEEP_MAX = 500;
/** Default keep window when the caller omits `keep`. */
export const COMMAND_LOG_COMPACT_KEEP_DEFAULT = 100;

/** One append-only command log entry (the frozen per-entry contract). */
export interface CommandLogEntry {
  /** Unique command id: `clog:<uuid>` (generated) or a caller-provided unique id. */
  command_id: string;
  /** Typed command kind: `cmd:<slug>` (COMMAND_KIND_PATTERN). */
  kind: string;
  /** Optional space the command belongs to. */
  space_id?: string;
  /** Actor that recorded the command (non-empty string). */
  actor: string;
  /** Opaque JSON record: validated by shape (a plain object), stored verbatim. */
  payload: Record<string, unknown>;
  /** ISO date-time stamped by `recordCommand` at append time. */
  recorded_at: string;
}

/** The command log document stored at `<scenesDir>/command-log.json`. */
export interface CommandLog {
  /**
   * The log document version. The frozen envelope version is "0.1.0" (a
   * missing log is created with it); a STORED log keeps its own version
   * (v0.10 T3 C9 — `validateLogDocument` respects it: a foreign log is
   * never relabeled by an append or a compaction).
   *
   * TRUST BOUNDARY (v0.10 T6, R3-LOG-VERSION-NO-GATE): this field is
   * informational metadata, NOT a compatibility gate. There is deliberately
   * no known-version check: the read path never refuses a log for an
   * unrecognized `schema_version` (a rejection gate would contradict the C9
   * respect-a-foreign-version discipline), and the real integrity contract is
   * the per-entry shape (`assertValidEntry`), which every read enforces
   * regardless of the envelope version. A foreign-version log is readable and
   * its version is preserved; pinned in
   * test/contract/v010-validation.test.ts (R3-LOG-VERSION-NO-GATE).
   */
  schema_version: string;
  entries: CommandLogEntry[];
}

/** Input of `recordCommand`. */
export interface RecordCommandInput {
  /** Typed command kind: `cmd:<slug>` (COMMAND_KIND_PATTERN). */
  kind: string;
  /** Actor recording the command (non-empty string). */
  actor: string;
  /** Opaque JSON record (a plain object), stored verbatim (deep-copied). */
  payload: Record<string, unknown>;
  /** Optional space the command belongs to (frozen space-id grammar). */
  space_id?: string;
  /** Optional caller-provided unique command id; generated `clog:<uuid>` when absent. */
  command_id?: string;
}

/** Input of `listCommands` (the read-only replay-as-read query). */
export interface CommandLogListInput {
  /** Optional exact kind filter (COMMAND_KIND_PATTERN grammar). */
  kind?: string;
  /** Optional space filter. */
  space_id?: string;
  /** Page size, integer 1..500, default 100. */
  limit?: number;
}

/** Result of `listCommands`: an oldest-first page plus the full filtered total. */
export interface CommandLogListResult {
  /** Oldest-first page of entries (append order). */
  entries: CommandLogEntry[];
  /** Count of the FULL filtered log (before limit truncation) — cheap telemetry (S4). */
  total: number;
  /** Present (true) only when `limit` dropped entries. */
  truncated?: boolean;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new FathomValidationError(`${field} must be a non-empty string`, "invalid_input");
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate one stored entry (the read-side audit guard): every field must
 * carry its frozen shape, or the whole log read fails — an audit log never
 * silently skips corruption. Every violation is the typed
 * `invalid_command_log` code (the stored document is malformed; this is not
 * caller-input validation, so `invalid_input` never leaks from here).
 */
function assertValidEntry(entry: unknown, index: number): void {
  const path = `command log entry ${index}`;
  if (!isPlainObject(entry)) {
    throw new FathomValidationError(`${path} must be an object`, "invalid_command_log");
  }
  if (typeof entry.command_id !== "string" || entry.command_id.trim() === "") {
    throw new FathomValidationError(`${path}.command_id must be a non-empty string`, "invalid_command_log");
  }
  if (typeof entry.kind !== "string" || !COMMAND_KIND_PATTERN.test(entry.kind)) {
    throw new FathomValidationError(
      `${path}.kind must match the command kind grammar (${COMMAND_KIND_PATTERN.source})`,
      "invalid_command_log",
    );
  }
  if (typeof entry.actor !== "string" || entry.actor.trim() === "") {
    throw new FathomValidationError(`${path}.actor must be a non-empty string`, "invalid_command_log");
  }
  if (!isPlainObject(entry.payload)) {
    throw new FathomValidationError(`${path}.payload must be a plain object`, "invalid_command_log");
  }
  if (typeof entry.recorded_at !== "string" || entry.recorded_at.trim() === "") {
    throw new FathomValidationError(`${path}.recorded_at must be a non-empty string`, "invalid_command_log");
  }
  if (entry.space_id !== undefined && (typeof entry.space_id !== "string" || !SPACE_ID_PATTERN.test(entry.space_id))) {
    throw new FathomValidationError(`${path}.space_id must match the space-id grammar`, "invalid_command_log");
  }
}

/** Validate the stored log document (shape + every entry). */
function validateLogDocument(parsed: unknown): CommandLog {
  if (!isPlainObject(parsed) || !Array.isArray(parsed.entries)) {
    throw new FathomValidationError(
      "the command log document must be an object with an entries array",
      "invalid_command_log",
    );
  }
  const entries = parsed.entries as unknown[];
  entries.forEach(assertValidEntry);
  // v0.10 T3 (C9): respect the STORED schema_version — a foreign log keeps
  // its version on the first append and on the first compaction (the old
  // code re-pinned every log to "0.1.0", silently relabeling a foreign
  // document). A missing/non-string/blank version defaults to the frozen
  // envelope version "0.1.0" (the version a log this package creates carries).
  const storedVersion = parsed.schema_version;
  const schema_version =
    typeof storedVersion === "string" && storedVersion !== "" ? storedVersion : "0.1.0";
  return { schema_version, entries: entries as CommandLogEntry[] };
}

/**
 * Read the log document, or the empty envelope when the file is missing (a
 * missing log means "empty log", never an error — stored boards predate it).
 * Unparsable JSON is the typed `invalid_json` store error; a malformed
 * document/entry is `invalid_command_log`.
 */
function readLogOrEmpty(logFile: string): CommandLog {
  if (!existsSync(logFile)) {
    return { schema_version: "0.1.0", entries: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(logFile, "utf8"));
  } catch {
    throw new FathomStoreError(`command log file is not valid JSON: ${logFile}`, "invalid_json");
  }
  return validateLogDocument(parsed);
}

/**
 * Append one typed command to the log under the log's lock (the INV-13
 * discipline: validate before writing, atomic temp+rename under the shared
 * mkdir-based lock). Validation runs BEFORE any filesystem access: an
 * invalid kind/actor/payload/space_id/command_id never creates or touches
 * the log. A caller-provided `command_id` must be unique in the log
 * (`duplicate_command_id`); absent one, `clog:<uuid>` is generated. The
 * payload is deep-copied, so later mutation of the caller's object cannot
 * rewrite stored history; a non-cloneable payload errors the typed
 * `invalid_input` code in the validation phase, before any filesystem
 * access (v0.10 T2 B4 — the native DataCloneError never leaks). A missing
 * log file is created as an empty envelope; a corrupt one surfaces its
 * typed error (the append never clobbers it).
 */
export function recordCommand(scenesDir: string, input: RecordCommandInput): CommandLogEntry {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("recordCommand input must be an object", "invalid_input");
  }
  // Validate everything BEFORE any filesystem access (the frozen convention).
  if (typeof input.kind !== "string" || !COMMAND_KIND_PATTERN.test(input.kind)) {
    throw new FathomValidationError(
      `invalid kind '${String(input.kind)}' (expected the command kind grammar ${COMMAND_KIND_PATTERN.source})`,
      "invalid_input",
    );
  }
  const actor = requireNonEmptyString(input.actor, "actor");
  if (!isPlainObject(input.payload)) {
    throw new FathomValidationError("payload must be a plain object", "invalid_input");
  }
  // v0.10 T2 (B4): the payload deep-copy is part of validation — a
  // non-cloneable payload (a function, a symbol, a DOM node) is invalid
  // input: the native DataCloneError is mapped to the typed code HERE, in
  // the validation phase, BEFORE any filesystem access (the frozen
  // convention: an invalid payload never creates or touches the log).
  let clonedPayload: Record<string, unknown>;
  try {
    clonedPayload = structuredClone(input.payload);
  } catch (error) {
    throw new FathomValidationError(
      `payload must be a cloneable JSON record (structuredClone failed: ${
        error instanceof Error ? error.message : String(error)
      })`,
      "invalid_input",
    );
  }
  if (input.space_id !== undefined && (typeof input.space_id !== "string" || !SPACE_ID_PATTERN.test(input.space_id))) {
    throw new FathomValidationError(
      `invalid space_id '${String(input.space_id)}' (expected page:<slug> or xspace:<slug>)`,
      "invalid_input",
    );
  }
  if (input.command_id !== undefined) {
    requireNonEmptyString(input.command_id, "command_id");
  }

  mkdirSync(scenesDir, { recursive: true });
  const logFile = commandLogFilePath(scenesDir);
  const lock = documentLockPath(logFile);
  const lease = lockHelpers.acquireLockSync(lock);
  // Renewal heartbeat (v0.16): uniform lease discipline across every write
  // path. The append body is synchronous (a timer cannot preempt it), so the
  // heartbeat is a bounded no-op here; it renews if the operation ever yields
  // and keeps the discipline identical to the async scene/board paths. The
  // heartbeat start lives INSIDE the guarded region (R3-003): if it ever
  // throws, the finally still releases the lease — no leak.
  let stopHeartbeat: (() => void) | undefined;
  try {
    stopHeartbeat = lockHelpers.startLeaseHeartbeat(lock, lease);
    const log = readLogOrEmpty(logFile);
    const commandId = input.command_id !== undefined ? input.command_id : `clog:${randomUUID()}`;
    if (log.entries.some((entry) => entry.command_id === commandId)) {
      throw new FathomValidationError(`command '${commandId}' already exists in the log`, "duplicate_command_id");
    }
    const entry: CommandLogEntry = {
      command_id: commandId,
      kind: input.kind,
      ...(input.space_id !== undefined ? { space_id: input.space_id } : {}),
      actor,
      payload: clonedPayload,
      recorded_at: new Date().toISOString(),
    };
    log.entries.push(entry);
    lockHelpers.writeAtomicChecked(lock, lease, logFile, log);
    return entry;
  } finally {
    stopHeartbeat?.();
    lockHelpers.releaseLockSync(lock, lease);
  }
}

/**
 * Read the command log (the read-only replay-as-read query, S4): filters by
 * exact `kind` and `space_id`, returns an oldest-first page (append order)
 * of at most `limit` entries (integer 1..500, default 100 — the frozen
 * `_scene_search`/`_inbox_list` convention) and reports `total` over the
 * FULL filtered log (cheap telemetry, never a model judge). `truncated` is
 * present only when `limit` dropped entries.
 *
 * Validation runs BEFORE any filesystem access: an invalid limit, kind
 * filter or space_id filter is a domain `invalid_input` error, never a
 * silently empty page. A missing log file reads as an empty list, never an
 * error (the log is new; stored boards predate it) — and the read never
 * creates the file. A corrupt log surfaces its typed error (`invalid_json` /
 * `invalid_command_log`) instead of silently hiding the audit trail.
 *
 * Replay is rendering, never re-execution: this function returns the command
 * sequence for audit; nothing here (or anywhere in the command-log surface)
 * re-applies a command.
 */
export function listCommands(
  scenesDir: string,
  input: CommandLogListInput = {},
): CommandLogListResult {
  // Limit validation runs BEFORE any filesystem access, mirroring the frozen
  // _scene_search/_inbox_list convention: an invalid limit is a domain
  // invalid_input error, never a silently empty page. Explicit undefined
  // check (the codebase convention for optional fields): an explicit null
  // limit is invalid input, never the default.
  const limit = input.limit === undefined ? COMMAND_LOG_LIMIT_DEFAULT : input.limit;
  if (!Number.isInteger(limit) || limit < COMMAND_LOG_LIMIT_MIN || limit > COMMAND_LOG_LIMIT_MAX) {
    throw new FathomValidationError(
      `invalid limit '${input.limit}' (expected an integer between ${COMMAND_LOG_LIMIT_MIN} and ${COMMAND_LOG_LIMIT_MAX})`,
      "invalid_input",
    );
  }
  if (input.kind !== undefined && (typeof input.kind !== "string" || !COMMAND_KIND_PATTERN.test(input.kind))) {
    throw new FathomValidationError(
      `invalid kind filter '${String(input.kind)}' (expected the command kind grammar ${COMMAND_KIND_PATTERN.source})`,
      "invalid_input",
    );
  }
  if (input.space_id !== undefined && (typeof input.space_id !== "string" || !SPACE_ID_PATTERN.test(input.space_id))) {
    throw new FathomValidationError(
      `invalid space_id filter '${String(input.space_id)}' (expected page:<slug> or xspace:<slug>)`,
      "invalid_input",
    );
  }

  const logFile = commandLogFilePath(scenesDir);
  // A missing log file means "empty log", never an error — and the read
  // never creates the file.
  if (!existsSync(logFile)) {
    return { entries: [], total: 0 };
  }
  const log = readLogOrEmpty(logFile);
  let entries = log.entries;
  if (input.kind !== undefined) {
    entries = entries.filter((entry) => entry.kind === input.kind);
  }
  if (input.space_id !== undefined) {
    entries = entries.filter((entry) => entry.space_id === input.space_id);
  }
  const total = entries.length;
  const out = entries.slice(0, limit);
  const truncated = total > limit;
  return truncated ? { entries: out, total, truncated: true } : { entries: out, total };
}

/**
 * Read one command entry by its id (the audit lookup behind the v0.9 T3
 * crystallization evidence check): the entry when the id is in the log,
 * `undefined` when the log file is missing or the id is not in it — never an
 * error for those two cases (a missing log means "empty log", the frozen
 * convention, and the read never creates the file). A CORRUPT log surfaces
 * its typed error (`invalid_json` / `invalid_command_log`) instead of
 * silently skipping corruption: an audit lookup never hides a broken spine.
 * The command_id itself is validated as a non-empty string BEFORE any
 * filesystem access (the frozen convention); the existence gate for evidence
 * is this lookup at the MCP boundary — the pure builders cannot read the log.
 */
export function getCommand(scenesDir: string, commandId: string): CommandLogEntry | undefined {
  if (typeof commandId !== "string" || commandId.trim() === "") {
    throw new FathomValidationError("command_id must be a non-empty string", "invalid_input");
  }
  const logFile = commandLogFilePath(scenesDir);
  // A missing log file means "empty log", never an error — and the read
  // never creates the file.
  if (!existsSync(logFile)) {
    return undefined;
  }
  const log = readLogOrEmpty(logFile);
  return log.entries.find((entry) => entry.command_id === commandId);
}

/**
 * Read the whole-log command-id set (v0.10 T5 E3 — the single-read membership
 * lookup behind the crystallization evidence check): ONE read of the log
 * returns every command_id, so an N-entry evidence check costs ONE log read
 * instead of N (the v0.9 L7 advisory: the per-entry getCommand loop did N
 * full reads). The read discipline mirrors getCommand: a missing log file
 * reads as an empty set, never an error, and the read never creates the file;
 * a CORRUPT log surfaces its typed error (`invalid_json` /
 * `invalid_command_log`) instead of silently hiding the audit trail — an
 * existence check never proceeds on an unreadable spine. Additive: no input
 * surface, no new command kinds, no writes.
 */
export function listCommandIds(scenesDir: string): Set<string> {
  const logFile = commandLogFilePath(scenesDir);
  // A missing log file means "empty log", never an error — and the read
  // never creates the file.
  if (!existsSync(logFile)) {
    return new Set();
  }
  const log = readLogOrEmpty(logFile);
  return new Set(log.entries.map((entry) => entry.command_id));
}

/**
 * Optional hooks of `compactCommandLog` (v0.21) — a TEST SEAM for the
 * compaction window, not a production extension point: the MCP boundary and
 * every other caller invoke the compaction with two arguments. The hook is
 * synchronous and runs UNDER the log lock.
 */
export interface CompactCommandLogHooks {
  /**
   * Called after the anchor scan and BEFORE the rewrite-time re-validation
   * scan (v0.21) — the exact window the external review flags: a concurrent
   * scene write committing a NEW reference here is invisible to the first
   * scan. The re-validation that follows re-checks the current scenes, so a
   * reference committed at this seam is seen and its entry is restored
   * instead of removed (the orphaning the review flags cannot happen for a
   * writer committing at this point).
   */
  onAfterAnchorScan?: () => void;
}

/** Input of `compactCommandLog` (the REM compaction, v0.9 T4). */
export interface CompactCommandLogInput {
  /**
   * The keep window: the number of RECENT entries the compaction retains
   * (integer 1..500, default COMMAND_LOG_COMPACT_KEEP_DEFAULT). Provenance
   * anchors survive regardless of the window (S4 — anchor-preserving
   * retention, never blind truncation).
   */
  keep?: number;
}

/**
 * Result of `compactCommandLog`: the effective keep window, the number of
 * entries removed, the number of PROVENANCE ANCHORS preserved (entries kept
 * because of a reference, outside the recency window — the ones compaction
 * would have removed without the S4 guarantee), and the log size before and
 * after.
 */
export interface CompactCommandLogResult {
  /** The effective keep window (the caller's `keep` or the default). */
  keep: number;
  /** Entries removed by the compaction (0 when nothing was compacted). */
  removed: number;
  /** Anchor entries preserved OUTSIDE the recency window (the S4 guarantee made visible). */
  preserved_anchors: number;
  /** Entries in the log before the compaction. */
  total_before: number;
  /** Entries in the log after the compaction (kept = recent window + anchors). */
  total_after: number;
}

/**
 * The provenance anchor set (v0.9 T4 REM compaction, S4): the command-log
 * entries that MUST survive compaction because a stored reference points at
 * them. Two anchor sources, scanned over every scene file of scenesDir:
 *
 * - a crystallization `evidence[].command_id` (the T3 evidence spine — the
 *   exact entry id);
 * - a command-sourced `provenance_trace.source_id` (the T1 production
 *   anchor): a `clog:<slug>` id keeps the EXACT entry; a `cmd:<slug>` kind
 *   keeps EVERY entry of that kind (the trace references the kind, and
 *   `_scene_history` links by kind — dropping the kind's entries would
 *   dangle the trace).
 *
 * The scan follows the resource-listing convention (the `fathom://scene`
 * listing): `*.json` files whose decoded name is a valid space id (board.json
 * and stray files are skipped). A scene file that fails to read or validate
 * ABORTS the scan with its typed error: compaction never proceeds while an
 * anchor source is unreadable (S4 — never silently risk a dangling anchor;
 * a corrupt scene file must be repaired first). The scan is IO and runs
 * UNDER the log lock (v0.10 T1 A3 — anchors are scene state, independent of
 * log state, but the scan must observe every anchor committed before the log
 * rewrite; the pre-lock scan was a TOCTOU window a concurrent scene write
 * could exploit to have its anchor erased).
 */
function collectProvenanceAnchors(scenesDir: string): { ids: Set<string>; kinds: Set<string> } {
  const ids = new Set<string>();
  const kinds = new Set<string>();
  let fileNames: string[];
  try {
    fileNames = readdirSync(scenesDir);
  } catch {
    // A missing/unreadable scenesDir holds no scenes: no anchors.
    return { ids, kinds };
  }
  for (const name of fileNames) {
    if (!name.endsWith(".json")) continue;
    let spaceId: string;
    try {
      // decodeURIComponent throws on a malformed percent-escaped filename;
      // a single bad entry must never fail the scan (the listing convention).
      spaceId = decodeURIComponent(basename(name, ".json"));
    } catch {
      continue;
    }
    // Skip pattern-invalid ids (board.json and stray files): the read path
    // would reject them anyway.
    if (!SPACE_ID_PATTERN.test(spaceId)) continue;
    // A scene that fails to read or validate aborts the compaction (typed
    // error): never proceed while an anchor source is unreadable (S4).
    const scene = getScene(scenesDir, spaceId);
    for (const element of allElements(scene)) {
      const trace = element.provenance_trace;
      if (trace !== undefined && trace.source_kind === "command" && typeof trace.source_id === "string") {
        if (trace.source_id.startsWith("cmd:")) {
          kinds.add(trace.source_id);
        } else {
          ids.add(trace.source_id);
        }
      }
    }
    for (const relation of scene.semantic_layer.relations) {
      const trace = relation.provenance_trace;
      if (trace !== undefined && trace.source_kind === "command" && typeof trace.source_id === "string") {
        if (trace.source_id.startsWith("cmd:")) {
          kinds.add(trace.source_id);
        } else {
          ids.add(trace.source_id);
        }
      }
      if (relation.crystallization !== undefined) {
        for (const evidence of relation.crystallization.evidence) {
          ids.add(evidence.command_id);
        }
      }
    }
  }
  return { ids, kinds };
}

/**
 * Compact the command log with anchor-preserving bounded retention (v0.9 T4
 * REM — the bounded retention the append-only log lacked since v0.8 T1).
 * The retention rule (documented): keep the last `keep` entries (integer
 * 1..500, default COMMAND_LOG_COMPACT_KEEP_DEFAULT — validated BEFORE any
 * filesystem access, the frozen convention) PLUS every provenance anchor
 * (crystallization evidence ids and command-sourced trace references —
 * `collectProvenanceAnchors`), regardless of age/position. Anchor-preserving
 * retention, never blind truncation: compaction never destroys an anchor (S4
 * — provenance/crystallization references stay resolvable).
 *
 * The compaction is an EXPLICIT operation (the `_command_log_compact` tool),
 * never an automatic sweep on write: a sweep would make the log non-
 * deterministic and couple log retention to every append; the explicit tool
 * is auditable, bounded and human-actor (the MCP layer records it as
 * `cmd:log-compacted` when it removed something — a no-op never appends to
 * the log it compacts).
 *
 * A missing log reads as empty: zeros, and the read never creates the file
 * (the frozen convention). A corrupt log surfaces its typed error
 * (`invalid_json` / `invalid_command_log`) — compaction never silently skips
 * corruption. The write (only when entries were removed) is atomic under the
 * log's lock (the INV-13 discipline); append order is preserved. The anchor
 * scan runs UNDER the log lock (v0.10 T1 A3 — the pre-lock scan was a TOCTOU
 * window: a concurrent scene write could commit an anchor between the scan
 * and the log rewrite and the compaction would erase it) and aborts the
 * compaction on an unreadable scene (typed error) — never proceed while an
 * anchor source is unreadable (S4).
 *
 * v0.21 — REWRITE-TIME RE-VALIDATION (the log-scene transaction window):
 * the anchor scan and the log rewrite are NOT one global transaction (scene
 * writes take the scene lock, compaction the log lock), so a concurrent
 * scene write could commit a NEW reference between the scan and the rewrite
 * and the compaction would remove the newly referenced entry — orphaning the
 * provenance. The compaction therefore re-validates its removal set at
 * rewrite time: immediately before writing (under the log lock) it re-scans
 * the CURRENT scenes, and an entry slated for removal that gained a
 * reference during the window is RESTORED instead of removed. The re-scan
 * follows the same discipline as the first (an unreadable scene aborts the
 * compaction with its typed error; the log is never rewritten). The S4 rule
 * is one-directional and unchanged: an entry that was an anchor at scan time
 * is kept even if the re-scan no longer sees the reference (conservative —
 * the next compaction re-evaluates it); only CURRENT references protect an
 * entry from removal, and the bounded retention is otherwise identical.
 *
 * RESIDUAL LIMITATION (honest, inherent): the re-validation narrows the
 * window to the interval between the re-scan and the atomic rename — a
 * scene write committing a reference in THAT interval (or after the whole
 * compaction) is not seen, and compaction + scene writes remain two separate
 * locks, never one global transaction. Closing it completely would require
 * scene writes to take the log lock (serializing every scene write behind
 * every compaction scan); the re-validation is the minimal fix that keeps
 * the guarantee for writers committing during the scan→rewrite window.
 */
export function compactCommandLog(
  scenesDir: string,
  input: CompactCommandLogInput = {},
  hooks: CompactCommandLogHooks = {},
): CompactCommandLogResult {
  // Keep-window validation runs BEFORE any filesystem access (the frozen
  // convention, like listCommands' limit): an invalid keep is a domain
  // invalid_input error. Explicit undefined check (the codebase convention
  // for optional fields): an explicit null keep is invalid input.
  const keep =
    input.keep === undefined ? COMMAND_LOG_COMPACT_KEEP_DEFAULT : input.keep;
  if (
    !Number.isInteger(keep) ||
    keep < COMMAND_LOG_COMPACT_KEEP_MIN ||
    keep > COMMAND_LOG_COMPACT_KEEP_MAX
  ) {
    throw new FathomValidationError(
      `invalid keep '${String(input.keep)}' (expected an integer between ${COMMAND_LOG_COMPACT_KEEP_MIN} and ${COMMAND_LOG_COMPACT_KEEP_MAX})`,
      "invalid_input",
    );
  }

  const logFile = commandLogFilePath(scenesDir);
  // A missing log file means "empty log": zeros, and the read never creates
  // the file (the frozen convention — no compaction of nothing).
  if (!existsSync(logFile)) {
    return { keep, removed: 0, preserved_anchors: 0, total_before: 0, total_after: 0 };
  }

  const lock = documentLockPath(logFile);
  const lease = lockHelpers.acquireLockSync(lock);
  // Renewal heartbeat (v0.16): the compaction body (anchor scan + rewrite)
  // is synchronous, so the heartbeat is a bounded no-op here; it keeps the
  // lease discipline uniform across every write path (see recordCommand).
  // The heartbeat start lives INSIDE the guarded region (R3-003): if it ever
  // throws, the finally still releases the lease — no leak.
  let stopHeartbeat: (() => void) | undefined;
  try {
    stopHeartbeat = lockHelpers.startLeaseHeartbeat(lock, lease);
    // v0.10 T1 (A3): the anchor scan (S4) runs UNDER the log lock. The
    // previous pre-lock scan was a TOCTOU window: a concurrent scene write
    // committing an anchor between the scan and the log rewrite would have
    // the anchor erased by the compaction (a silent violation of the
    // anchor-preserving guarantee). Scanning after the lock closes that
    // window for writers that commit while compaction holds the lock; the
    // residual window (a writer committing between the scan and the rewrite)
    // is inherent to the two-lock design (scene locks vs the log lock) and
    // narrowed further by the v0.21 rewrite-time re-validation below (a
    // second scan re-checks the removal set immediately before the write).
    // An unreadable scene aborts the compaction (typed error) — never
    // proceed while an anchor source is unreadable.
    const anchors = collectProvenanceAnchors(scenesDir);
    const isAnchor = (entry: CommandLogEntry): boolean =>
      anchors.ids.has(entry.command_id) || anchors.kinds.has(entry.kind);

    const log = readLogOrEmpty(logFile);
    const totalBefore = log.entries.length;
    // The recency window: the last `keep` entries (append order preserved).
    const windowStart = Math.max(0, totalBefore - keep);
    const recentIds = new Set(log.entries.slice(windowStart).map((entry) => entry.command_id));
    // Anchor-preserving retention: recent window UNION anchors, in append
    // order (never blind truncation — S4).
    const kept = log.entries.filter(
      (entry) => recentIds.has(entry.command_id) || isAnchor(entry),
    );
    const removed = totalBefore - kept.length;

    // v0.21: REWRITE-TIME RE-VALIDATION of the removal set. The scan above
    // and the rewrite below are not one global transaction (scene writes
    // hold the scene lock, compaction the log lock), so a concurrent scene
    // write could commit a NEW reference to a removal candidate in between
    // and the compaction would orphan it. Immediately before writing (still
    // under the log lock) re-scan the CURRENT scenes and restore any slated
    // removal that gained a reference during the window. The re-scan aborts
    // the compaction on an unreadable scene exactly like the first scan
    // (typed error, no rewrite). The S4 rule stays one-directional: an
    // anchor of the FIRST scan is kept even if the re-scan no longer sees it
    // (conservative; the next compaction re-evaluates).
    let recheck: { ids: Set<string>; kinds: Set<string> } | undefined;
    if (removed > 0) {
      // The test seam (v0.21): fires between the anchor scan and this
      // re-validation — the window the external review flags.
      hooks.onAfterAnchorScan?.();
      recheck = collectProvenanceAnchors(scenesDir);
    }
    const isRecheckAnchor = (entry: CommandLogEntry): boolean =>
      recheck !== undefined && (recheck.ids.has(entry.command_id) || recheck.kinds.has(entry.kind));
    // The final kept set: recent window UNION first-scan anchors UNION
    // re-scan anchors (the restored entries), in append order.
    const finalKept = log.entries.filter(
      (entry) => recentIds.has(entry.command_id) || isAnchor(entry) || isRecheckAnchor(entry),
    );
    // preserved_anchors: anchor entries OUTSIDE the recency window — the
    // ones compaction would have removed without the S4 guarantee (a
    // restored entry counts: it is an anchor preserved outside the window).
    const preservedAnchors = finalKept.filter(
      (entry) => !recentIds.has(entry.command_id) && (isAnchor(entry) || isRecheckAnchor(entry)),
    ).length;
    const removedFinal = totalBefore - finalKept.length;
    // A no-op (nothing removed) never rewrites the log: the stored file stays
    // byte-identical and no compaction is recorded (the MCP layer's
    // cmd:log-compacted follows the same rule). v0.10 T3 (C9): the rewrite
    // keeps the STORED schema_version (a foreign log is never relabeled by
    // the compaction — the same respect as the append path).
    if (removedFinal > 0) {
      lockHelpers.writeAtomicChecked(lock, lease, logFile, { schema_version: log.schema_version, entries: finalKept });
    }
    return {
      keep,
      removed: removedFinal,
      preserved_anchors: preservedAnchors,
      total_before: totalBefore,
      total_after: finalKept.length,
    };
  } finally {
    stopHeartbeat?.();
    lockHelpers.releaseLockSync(lock, lease);
  }
}