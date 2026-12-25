/**
 * Version restore (backlog sweep T1, odd/tasks/fathom-backlog-sweep.md S2 B1;
 * INV-17 «restaurar escena, conservar la sesión», BRD FR-19 Time Travel /
 * FR-26 Version history): the deferred version-restore API that v0.4
 * documented without shipping.
 *
 * Three pieces:
 *
 * - THE SNAPSHOT STORE (`saveVersionSnapshot` / `getVersionSnapshot`): the
 *   scene content a version recorded lives in a SEPARATE document
 *   (`<scenesDir>/version-snapshots.json`, frozen name `VERSION_SNAPSHOT_FILE`
 *   — the command-log storage rationale: board.json stays small, so snapshot
 *   growth never bloats the locked board write). Writes and reads follow the
 *   INV-13 discipline (validate before writing, atomic temp+rename under the
 *   shared lock — the store.ts/lock.ts helpers, never a new write path). A
 *   missing store reads as "no snapshots" (undefined), never an error; a
 *   corrupt one surfaces its typed error (`invalid_json` /
 *   `invalid_version_snapshot`).
 * - THE PURE BOARD MUTATOR (`recordRestoredVersion`): appends a NEW immutable
 *   `versions[]` record with `parent_version_id` = the restored version id
 *   (the version chain stays acyclic and same-space — assertBoardIntegrity),
 *   recorded under the human `actor`, with the recordBatchVersion branch
 *   resolution and guard set (missing_branch / dangling_reference /
 *   duplicate_version_id / invalid_actor).
 * - THE RESTORE APPLIER (`restoreVersion`): the human-actor operation behind
 *   the additive `_version_restore` tool (the _routine_set convention — never
 *   a silent agent write, ADR 0005 untouched). It validates `actor` (the
 *   command-log actor convention) and the `version_id` grammar (VERSION_ID_
 *   PATTERN) BEFORE any filesystem access, then: reads the version record
 *   (`unknown_version` when absent), reads its snapshot (`version_snapshot_
 *   unavailable` when the version predates the snapshot era — never a crash,
 *   never a silent no-op), writes the snapshot content into the space scene
 *   (saveScene: validate-before-write, atomic under the scene lock — the
 *   snapshot is the source of truth, so a missing/corrupt current scene never
 *   blocks a restore), stores the NEW version's own snapshot (before the board
 *   write: a recorded version never lacks its snapshot), records the new
 *   version on the board (anchored to the space's active branch — created via
 *   addBranch when the space has none, so `missing_branch` never leaks, the
 *   recordBatchVersionForDecidedBatch precedent) and records the lifecycle in
 *   the command log (`cmd:version-restored`, best-effort — only FathomStoreError
 *   is absorbed; the mutation that triggers it has already been committed).
 *   Sessions are NEVER touched («conservar la sesión»: restore never deletes
 *   sessions, INV-17).
 *
 * S3: the frozen 40-tool MCP surface keeps its exact shape; `_version_restore`
 * is the additive 41st tool; the scene contract stays 0.6.0 (no scene changes)
 * and board.json gains no new field (the new version record is an existing
 * versions[] entry using the existing parent_version_id field; the snapshots
 * live in their own document).
 *
 * v0.29 (odd/tasks/fathom-snapshot-retention.md, S1 «Retención de snapshots
 * (memoria)») bounds the store growth with the conservative domain-function
 * delivery (NO new MCP tool; the frozen 41-tool surface is untouched):
 *
 * - A1 DEDUP (non-destructive): `saveVersionSnapshot` stores the additive
 *   optional `scene_ref: { version_id }` (types.ts) instead of a duplicate
 *   `scene` copy when the incoming scene is deep-equal to the last snapshot
 *   of the same space; `getVersionSnapshot` resolves the ref so callers see
 *   the identical scene. Additive-only: old entries (no scene_ref) read
 *   unchanged; a dangling/cyclic ref is the typed `invalid_version_snapshot`
 *   — never silent. Zero data loss: overwriting a referenced entry
 *   materializes its referrers (the referrer keeps its ORIGINAL content).
 * - A2 COMPACTION (explicit-only): `compactVersionSnapshots(scenesDir, opts)`
 *   keeps the newest `keep_per_space` snapshots PER SPACE plus the protected
 *   entries — the current live scene's latest version, pre-restore backups at
 *   or newer than the cut line, the newest snapshot per parent_version_id
 *   chain head, and every scene_ref target of a kept entry — and REMOVES the
 *   rest, returning `{ removed, kept, total_before, total_after }` (removals
 *   reported, never silent; the lifecycle is recorded as
 *   `cmd:snapshots-compacted`, best-effort). There is NO automatic sweep on
 *   write (the `_command_log_compact` discipline, S2). A pruned version
 *   degrades through the ALREADY-EXISTING typed `version_snapshot_unavailable`
 *   path — never a crash (S2).
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { FathomIntegrityError, FathomStoreError, FathomValidationError } from "./errors.js";
import { assertBoardIntegrity, getBoard, updateBoard } from "./board.js";
import { recordCommand } from "./command-log.js";
import { addBranch } from "./spaces.js";
import { assertSceneIntegrity, SPACE_ID_PATTERN } from "./scene.js";
import { documentLockPath, getScene, lockHelpers, saveScene } from "./store.js";
import { formatValidationErrors, validateScene } from "./schema.js";
import { upgradeScene } from "./upgrade.js";
import type {
  Board,
  ResolvedVersionSnapshotEntry,
  Scene,
  SpaceVersion,
  VersionSnapshotEntry,
} from "./types.js";
import { VERSION_ID_PATTERN } from "./types.js";

/** Frozen snapshot-store file name (the command-log naming convention). */
export const VERSION_SNAPSHOT_FILE = "version-snapshots.json";

/** Path of the snapshot store: `<scenesDir>/version-snapshots.json`. */
export function versionSnapshotsFilePath(scenesDir: string): string {
  return join(scenesDir, VERSION_SNAPSHOT_FILE);
}

/** The stored snapshot document. */
interface VersionSnapshotDocument {
  schema_version: string;
  snapshots: VersionSnapshotEntry[];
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
 * Validate the stored snapshot document (shape + every entry): every field
 * must carry its frozen shape, or the whole read fails — an audit store never
 * silently skips corruption. Every violation is the typed
 * `invalid_version_snapshot` code (the stored document is malformed; this is
 * not caller-input validation, so `invalid_input` never leaks from here).
 */
function validateSnapshotDocument(parsed: unknown): VersionSnapshotDocument {
  if (!isPlainObject(parsed) || !Array.isArray(parsed.snapshots)) {
    throw new FathomValidationError(
      "the version snapshot document must be an object with a snapshots array",
      "invalid_version_snapshot",
    );
  }
  parsed.snapshots.forEach((entry, index) => {
    const path = `version snapshot entry ${index}`;
    if (!isPlainObject(entry)) {
      throw new FathomValidationError(`${path} must be an object`, "invalid_version_snapshot");
    }
    if (typeof entry.version_id !== "string" || entry.version_id.trim() === "") {
      throw new FathomValidationError(`${path}.version_id must be a non-empty string`, "invalid_version_snapshot");
    }
    if (typeof entry.space_id !== "string" || !SPACE_ID_PATTERN.test(entry.space_id)) {
      throw new FathomValidationError(`${path}.space_id must match the space-id grammar`, "invalid_version_snapshot");
    }
    // v0.29 A1 (additive): an entry carries EITHER an embedded scene OR a
    // `scene_ref` content reference — never neither. Entries written before
    // v0.29 carry a scene and no scene_ref (they validate unchanged);
    // deduped entries carry a scene_ref and no scene copy. Ref RESOLUTION is
    // lazy (getVersionSnapshot): a dangling ref is the typed error there,
    // entry-scoped — never a store-wide read failure, never silent.
    if (entry.scene !== undefined && !isPlainObject(entry.scene)) {
      throw new FathomValidationError(`${path}.scene must be an object`, "invalid_version_snapshot");
    }
    if (entry.scene_ref !== undefined) {
      if (
        !isPlainObject(entry.scene_ref) ||
        typeof entry.scene_ref.version_id !== "string" ||
        entry.scene_ref.version_id.trim() === ""
      ) {
        throw new FathomValidationError(
          `${path}.scene_ref must be an object with a non-empty version_id`,
          "invalid_version_snapshot",
        );
      }
    } else if (entry.scene === undefined) {
      throw new FathomValidationError(
        `${path} must carry a scene or a scene_ref`,
        "invalid_version_snapshot",
      );
    }
    if (typeof entry.captured_at !== "string" || entry.captured_at.trim() === "") {
      throw new FathomValidationError(`${path}.captured_at must be a non-empty string`, "invalid_version_snapshot");
    }
  });
  // Respect the STORED schema_version (the command-log C9 precedent): a
  // foreign document keeps its version; a missing/blank one defaults to the
  // frozen envelope version "0.1.0".
  const storedVersion = parsed.schema_version;
  const schema_version =
    typeof storedVersion === "string" && storedVersion !== "" ? storedVersion : "0.1.0";
  return { schema_version, snapshots: parsed.snapshots as VersionSnapshotEntry[] };
}

/**
 * Read the snapshot store, or the empty envelope when the file is missing (a
 * missing store means "no snapshots", never an error — the store is new;
 * versions recorded before it carry no snapshot). Unparsable JSON is the typed
 * `invalid_json` store error; a malformed document/entry is
 * `invalid_version_snapshot`. The read never creates the file.
 */
function readSnapshotStoreOrEmpty(file: string): VersionSnapshotDocument {
  if (!existsSync(file)) {
    return { schema_version: "0.1.0", snapshots: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new FathomStoreError(`version snapshot file is not valid JSON: ${file}`, "invalid_json");
  }
  return validateSnapshotDocument(parsed);
}

/** Input of `saveVersionSnapshot`. */
export interface SaveVersionSnapshotInput {
  /** Version the snapshot belongs to (VERSION_ID_PATTERN grammar). */
  version_id: string;
  /** Space the version snapshots (frozen space-id grammar). */
  space_id: string;
  /** The scene content (schema 0.6.0; validated before the write). */
  scene: Scene;
}

/**
 * Store the content snapshot of a version (the batch-close version recording
 * path and the restore applier use it). Validation runs BEFORE any filesystem
 * access: an invalid version_id/space_id/scene never creates or touches the
 * store. The scene is validated (schema + referential integrity) and
 * deep-copied, so later mutation of the caller's object cannot rewrite stored
 * content (the recordCommand payload discipline). Upsert by version_id: a
 * second save for the same version replaces the entry, never duplicates it.
 * The write is atomic under the store's lock (the INV-13 discipline).
 *
 * v0.29 A1 dedup (additive, non-destructive): when the incoming scene is
 * deep-equal to the last snapshot of the same space, the entry stores the
 * `scene_ref` content reference instead of a duplicate scene copy (zero data
 * loss — the dropped copy is byte-identical to the kept one). The ref always
 * points at the entry HOLDING the content (chains are flattened at write
 * time, so resolution is a single lookup). Overwriting an entry that other
 * entries reference MATERIALIZES those referrers (they keep their ORIGINAL
 * content), so an upsert can never silently rewrite a referrer's scene. An
 * upsert of the entry itself never self-references.
 */
export function saveVersionSnapshot(
  scenesDir: string,
  input: SaveVersionSnapshotInput,
): VersionSnapshotEntry {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("saveVersionSnapshot input must be an object", "invalid_input");
  }
  // Validate everything BEFORE any filesystem access (the frozen convention).
  const versionId = requireNonEmptyString(input.version_id, "version_id");
  if (!VERSION_ID_PATTERN.test(versionId)) {
    throw new FathomValidationError(
      `invalid version_id '${versionId}' (expected the version id grammar ${VERSION_ID_PATTERN.source})`,
      "invalid_input",
    );
  }
  const spaceId = requireNonEmptyString(input.space_id, "space_id");
  if (!SPACE_ID_PATTERN.test(spaceId)) {
    throw new FathomValidationError(
      `invalid space_id '${spaceId}' (expected page:<slug> or xspace:<slug>)`,
      "invalid_input",
    );
  }
  const scene = input.scene;
  if (!isPlainObject(scene)) {
    throw new FathomValidationError("scene must be an object", "invalid_input");
  }
  if ((scene as Scene).space_id !== spaceId) {
    throw new FathomValidationError(
      `scene space_id '${String((scene as Scene).space_id)}' does not match the input space_id '${spaceId}'`,
      "invalid_input",
    );
  }
  const result = validateScene(scene as Scene);
  if (!result.valid) {
    throw new FathomValidationError(
      `refusing to store an invalid scene snapshot: ${formatValidationErrors(result.errors)}`,
      "invalid_scene",
    );
  }
  assertSceneIntegrity(scene as Scene);
  // The deep-copy is part of validation: a non-cloneable scene is invalid
  // input (the native DataCloneError never leaks — the recordCommand B4
  // precedent).
  let cloned: Scene;
  try {
    cloned = structuredClone(scene as Scene);
  } catch (error) {
    throw new FathomValidationError(
      `scene must be a cloneable JSON record (structuredClone failed: ${
        error instanceof Error ? error.message : String(error)
      })`,
      "invalid_input",
    );
  }

  mkdirSync(scenesDir, { recursive: true });
  const file = versionSnapshotsFilePath(scenesDir);
  const lock = documentLockPath(file);
  const lease = lockHelpers.acquireLockSync(lock);
  let stopHeartbeat: (() => void) | undefined;
  try {
    // Renewal heartbeat (v0.16): uniform lease discipline across every write
    // path. The write body is synchronous, so the heartbeat is a bounded
    // no-op here; it keeps the discipline identical to the async scene/board
    // paths. The heartbeat start lives INSIDE the guarded region (R3-003).
    stopHeartbeat = lockHelpers.startLeaseHeartbeat(lock, lease);
    const doc = readSnapshotStoreOrEmpty(file);
    // --- v0.29 A1 dedup: an identical consecutive scene stores a content
    // reference instead of a duplicate copy (non-destructive; the ref points
    // at the HOLDER so resolution is a single lookup). A dangling/cyclic ref
    // in the last entry never blocks the save: the fallback is the full copy.
    let dedupRef: { version_id: string } | undefined;
    for (let i = doc.snapshots.length - 1; i >= 0; i--) {
      const last = doc.snapshots[i];
      if (last.space_id !== spaceId) continue;
      // Never self-reference (the upsert case: the last entry IS the incoming
      // version).
      if (last.version_id === versionId) break;
      const holder = resolveSceneHolder(doc.snapshots, last);
      if (
        holder !== undefined &&
        holder.version_id !== versionId &&
        holder.scene !== undefined &&
        isDeepStrictEqual(holder.scene, cloned)
      ) {
        dedupRef = { version_id: holder.version_id };
      }
      break;
    }
    const entry: VersionSnapshotEntry = {
      version_id: versionId,
      space_id: spaceId,
      ...(dedupRef !== undefined ? { scene_ref: dedupRef } : { scene: cloned }),
      captured_at: new Date().toISOString(),
    };
    const index = doc.snapshots.findIndex((s) => s.version_id === versionId);
    if (index >= 0) {
      // --- v0.29 A1 zero-data-loss guard: materialize every entry that
      // references the replaced one — the referrer keeps its ORIGINAL content
      // (the old entry's scene, resolved when the old entry was itself a
      // ref), never silently follows the overwrite.
      const previous = doc.snapshots[index];
      const previousContent =
        previous.scene !== undefined
          ? previous.scene
          : previous.scene_ref !== undefined
            ? resolveSceneHolder(doc.snapshots, previous)?.scene
            : undefined;
      if (previousContent !== undefined) {
        for (const other of doc.snapshots) {
          if (other !== previous && other.scene_ref !== undefined && other.scene_ref.version_id === versionId) {
            other.scene = previousContent;
            delete other.scene_ref;
          }
        }
      }
      doc.snapshots[index] = entry;
    } else {
      doc.snapshots.push(entry);
    }
    lockHelpers.writeAtomicChecked(lock, lease, file, doc);
    return entry;
  } finally {
    stopHeartbeat?.();
    lockHelpers.releaseLockSync(lock, lease);
  }
}

/**
 * Follow an entry's `scene_ref` chain to the entry that HOLDS the scene
 * content (v0.29 A1). The writer flattens chains at write time (a ref always
 * points at the holder), so the normal case is a single hop; the loop only
 * guards hand-crafted chains. Returns `undefined` for a dangling or cyclic
 * ref (the caller maps it to the typed `invalid_version_snapshot` or falls
 * back to a full copy — never a crash, never silent corruption).
 */
function resolveSceneHolder(
  snapshots: VersionSnapshotEntry[],
  start: VersionSnapshotEntry,
): VersionSnapshotEntry | undefined {
  const visited = new Set<string>([start.version_id]);
  let current = start;
  while (current.scene === undefined && current.scene_ref !== undefined) {
    const target = snapshots.find((s) => s.version_id === current.scene_ref!.version_id);
    if (!target || visited.has(target.version_id)) {
      return undefined;
    }
    visited.add(target.version_id);
    current = target;
  }
  return current;
}

/**
 * Read the content snapshot of a version. A missing store (or a missing
 * entry) reads as `undefined` — never an error; a corrupt store surfaces its
 * typed error (`invalid_json` / `invalid_version_snapshot`) instead of
 * silently hiding the restore source. A v0.29 A1 deduped entry (scene_ref,
 * no scene copy) is RESOLVED to the identical scene of the referenced entry;
 * a dangling/cyclic ref is the typed `invalid_version_snapshot` — never a
 * silent undefined.
 */
export function getVersionSnapshot(
  scenesDir: string,
  versionId: string,
): ResolvedVersionSnapshotEntry | undefined {
  const doc = readSnapshotStoreOrEmpty(versionSnapshotsFilePath(scenesDir));
  const entry = doc.snapshots.find((s) => s.version_id === versionId);
  if (!entry) {
    return undefined;
  }
  if (entry.scene !== undefined) {
    return { ...entry, scene: entry.scene };
  }
  const holder = resolveSceneHolder(doc.snapshots, entry);
  if (!holder || holder.scene === undefined) {
    throw new FathomIntegrityError(
      `snapshot of version '${versionId}' carries a scene_ref that does not resolve to a stored scene (dangling or cyclic reference)`,
      "invalid_version_snapshot",
    );
  }
  return { ...entry, scene: holder.scene };
}

/** Input of `recordRestoredVersion`. */
export interface RecordRestoredVersionInput {
  /** Space the restored version belongs to (must exist in the board). */
  space_id: string;
  /** The restored version's id (VERSION_ID_PATTERN; must exist, same space). */
  parent_version_id: string;
  /** Human actor recorded as the version author. */
  actor: string;
  /**
   * Branch the version lives on. When absent, the space's first active branch
   * is used; a space without any branch needs an explicit branch_id.
   */
  branch_id?: string;
  /** Optional human-readable label (non-empty when present). */
  label?: string;
  /** Optional explicit version id; must be free in the board. */
  version_id?: string;
}

/**
 * Versions anchored to a restore (backlog sweep T1, INV-17): append a NEW
 * immutable `versions[]` entry of the space carrying `parent_version_id` = the
 * restored version id, recorded under the human `actor`. Pure: returns a new
 * board and validates the result (assertBoardIntegrity — the version chain
 * stays acyclic and same-space).
 *
 * Guard set mirrors `recordBatchVersion`: blank space -> `unknown_space`;
 * blank actor -> `invalid_actor`; unknown/cross-space parent ->
 * `dangling_reference`; explicit branch must exist in the same space
 * (`dangling_reference`), otherwise the space's first active branch anchors
 * the version (`missing_branch` when there is none); a version id outside the
 * VERSION_ID_PATTERN grammar or a duplicate -> `invalid_input` /
 * `duplicate_version_id`.
 */
export function recordRestoredVersion(board: Board, input: RecordRestoredVersionInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("recordRestoredVersion input must be an object", "invalid_input");
  }
  const spaceId = requireNonEmptyString(input.space_id, "space_id");
  const space = board.spaces.find((s) => s.space_id === spaceId);
  if (!space) {
    throw new FathomIntegrityError(`space '${spaceId}' does not exist in the board`, "unknown_space");
  }
  const parentId = requireNonEmptyString(input.parent_version_id, "parent_version_id");
  if (!VERSION_ID_PATTERN.test(parentId)) {
    throw new FathomValidationError(
      `invalid parent_version_id '${parentId}' (expected the version id grammar ${VERSION_ID_PATTERN.source})`,
      "invalid_input",
    );
  }
  const parent = board.versions.find((v) => v.version_id === parentId);
  if (!parent) {
    throw new FathomIntegrityError(
      `parent_version_id '${parentId}' does not exist`,
      "dangling_reference",
    );
  }
  if (parent.space_id !== space.space_id) {
    throw new FathomIntegrityError(
      `parent version '${parentId}' belongs to another space`,
      "dangling_reference",
    );
  }
  if (typeof input.actor !== "string" || input.actor.trim() === "") {
    throw new FathomValidationError("actor must be a non-empty string", "invalid_actor");
  }
  let label: string | undefined;
  if (input.label !== undefined) {
    label = requireNonEmptyString(input.label, "label");
  }
  let branchId: string;
  if (input.branch_id !== undefined) {
    const branch = board.branches.find((b) => b.branch_id === input.branch_id);
    if (!branch) {
      throw new FathomIntegrityError(
        `branch '${String(input.branch_id)}' does not exist`,
        "dangling_reference",
      );
    }
    if (branch.space_id !== space.space_id) {
      throw new FathomIntegrityError(
        `branch '${branch.branch_id}' belongs to another space`,
        "dangling_reference",
      );
    }
    branchId = branch.branch_id;
  } else {
    const active = board.branches.find((b) => b.space_id === space.space_id && b.status === "active");
    if (!active) {
      throw new FathomIntegrityError(
        `space '${space.space_id}' has no active branch to anchor the version; pass branch_id or create one with addBranch`,
        "missing_branch",
      );
    }
    branchId = active.branch_id;
  }
  const versionId =
    input.version_id !== undefined ? requireNonEmptyString(input.version_id, "version_id") : `ver:${randomUUID()}`;
  if (!VERSION_ID_PATTERN.test(versionId)) {
    throw new FathomValidationError(
      `invalid version_id '${versionId}' (expected the version id grammar ${VERSION_ID_PATTERN.source})`,
      "invalid_input",
    );
  }
  if (board.versions.some((v) => v.version_id === versionId)) {
    throw new FathomValidationError(`version '${versionId}' already exists`, "duplicate_version_id");
  }
  const next = structuredClone(board);
  next.versions.push({
    version_id: versionId,
    space_id: space.space_id,
    branch_id: branchId,
    parent_version_id: parentId,
    author: input.actor,
    timestamp: new Date().toISOString(),
    ...(label !== undefined ? { label } : {}),
  });
  assertBoardIntegrity(next);
  return next;
}

/** Input of `restoreVersion`. */
export interface RestoreVersionInput {
  /** The version to restore (VERSION_ID_PATTERN grammar; must exist). */
  version_id: string;
  /** Human actor performing the restore (non-empty; recorded as author). */
  actor: string;
  /** Optional label recorded on the new version record. */
  label?: string;
}

/** Result of `restoreVersion`: the restored scene, the new version record, the pre-restore backup version when recorded, and the command id when recorded. */
export interface RestoreVersionResult {
  /** The scene content after the restore (the snapshot content). */
  scene: Scene;
  /** The NEW immutable version record (parent_version_id = the restored id). */
  version: SpaceVersion;
  /**
   * The PRE-RESTORE backup version record (R4-002): the current scene content
   * before the restore overwrote it, recorded as an immutable version with its
   * own snapshot, so unversioned edits stay recoverable via `_version_restore`.
   * Absent when the space had no current scene to back up.
   */
  pre_restore_version?: SpaceVersion;
  /** The cmd:version-restored command id (best-effort — absent when the log write failed). */
  command_id?: string;
}

/**
 * Restore a version (INV-17 «restaurar escena, conservar la sesión»): write
 * the version's stored scene snapshot into the space scene, create a NEW
 * immutable version record (parent_version_id = the restored version id)
 * anchored to the space's active branch with its own snapshot, record the
 * pre-restore current content as a recoverable backup version (R4-002), record
 * the lifecycle in the command log (`cmd:version-restored`, best-effort) and
 * NEVER touch sessions (a restore never deletes sessions).
 *
 * Validation precedence (BEFORE any filesystem access): blank `actor` ->
 * `invalid_input` (the command-log actor convention); malformed `version_id`
 * grammar -> `invalid_input`; then the version lookup (`unknown_version`), the
 * snapshot lookup (`version_snapshot_unavailable` — a version recorded before
 * the snapshot era carries no content: restoring it fails with a typed error,
 * never a crash and never a silent no-op) and the store-consistency guards:
 * the snapshot must belong to the version's space at BOTH the entry level and
 * the embedded scene level (R1-002 -> `invalid_version_snapshot`), and the
 * restored scene must pass schema + referential-integrity validation (the same
 * lift `saveScene` applies, done up front so a bad snapshot never reaches a
 * write).
 *
 * Write order (R1-001/R3-001/R4-001 — the live scene is NEVER overwritten
 * before the snapshots and the board commit succeed; a failure between the
 * writes is reported, not hidden — the consolidate precedent):
 *  1. persist the PRE-RESTORE backup snapshot (the current scene content, which
 *     may carry unversioned edits) — R4-002;
 *  2. persist the restored version's own snapshot (so a recorded version never
 *     lacks its snapshot);
 *  3. commit BOTH version records (the backup and the restored version) in ONE
 *     `updateBoard` (the active branch is created via addBranch when the space
 *     has none — `missing_branch` never leaks, the
 *     recordBatchVersionForDecidedBatch precedent);
 *  4. ONLY THEN `saveScene` (the live scene write is LAST).
 * Failure semantics: a snapshot-persistence or board-commit failure leaves the
 * live scene byte-identical (the scene write has not run); the snapshots of a
 * failed restore are orphaned (no board record) and harmless — they are never
 * read by a version lookup. A scene-write failure after the board commit is
 * reported with the board already committed. The command-log entry is
 * best-effort: only FathomStoreError is absorbed; a domain invariant
 * regression propagates as a typed error.
 */
export async function restoreVersion(
  scenesDir: string,
  input: RestoreVersionInput,
): Promise<RestoreVersionResult> {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("restoreVersion input must be an object", "invalid_input");
  }
  // --- validation BEFORE any filesystem access ---
  const actor = requireNonEmptyString(input.actor, "actor");
  const versionId = requireNonEmptyString(input.version_id, "version_id");
  if (!VERSION_ID_PATTERN.test(versionId)) {
    throw new FathomValidationError(
      `invalid version_id '${versionId}' (expected the version id grammar ${VERSION_ID_PATTERN.source})`,
      "invalid_input",
    );
  }
  let label: string | undefined;
  if (input.label !== undefined) {
    label = requireNonEmptyString(input.label, "label");
  }

  // --- the version record must exist ---
  const board = getBoard(scenesDir);
  const version = board.versions.find((v) => v.version_id === versionId);
  if (!version) {
    throw new FathomIntegrityError(`version '${versionId}' does not exist in the board`, "unknown_version");
  }

  // --- the snapshot must exist (the pre-change era carries none) ---
  const snapshot = getVersionSnapshot(scenesDir, versionId);
  if (!snapshot) {
    throw new FathomIntegrityError(
      `version '${versionId}' has no stored snapshot (recorded before the snapshot era); restoring it is not possible`,
      "version_snapshot_unavailable",
    );
  }
  // --- R1-002: the snapshot must belong to the version's space at BOTH the
  // entry level and the embedded scene level, before any write. A mismatch is
  // a typed invalid_version_snapshot (never a silent cross-space write).
  if (snapshot.space_id !== version.space_id) {
    throw new FathomIntegrityError(
      `snapshot of version '${versionId}' belongs to space '${snapshot.space_id}', the version to '${version.space_id}'`,
      "invalid_version_snapshot",
    );
  }
  if (snapshot.scene.space_id !== version.space_id) {
    throw new FathomIntegrityError(
      `snapshot of version '${versionId}' carries a scene of space '${String(snapshot.scene.space_id)}', the version to '${version.space_id}'`,
      "invalid_version_snapshot",
    );
  }

  // --- validate the restored scene BEFORE any write (R1-001): a snapshot whose
  // scene fails schema/integrity validation never reaches a filesystem write.
  // upgradeScene lifts older schemas (and throws unsupported_schema_version for
  // an unknown one) — the same lift saveScene would apply, done up front so the
  // failure precedes every write.
  const restoredScene = upgradeScene(structuredClone(snapshot.scene));
  const restoredValidation = validateScene(restoredScene);
  if (!restoredValidation.valid) {
    throw new FathomValidationError(
      `refusing to restore an invalid scene snapshot: ${formatValidationErrors(restoredValidation.errors)}`,
      "invalid_scene",
    );
  }
  assertSceneIntegrity(restoredScene);

  // --- the pre-restore backup (R4-002): the current scene content (which may
  // carry unversioned edits) is captured as an immutable backup version with its
  // own snapshot, so it stays recoverable via _version_restore. A space with no
  // current scene has nothing to back up (no backup version).
  let backupScene: Scene | undefined;
  try {
    backupScene = getScene(scenesDir, version.space_id);
  } catch (error) {
    if (!(error instanceof FathomStoreError) || error.code !== "scene_not_found") {
      throw error;
    }
    // no current scene: nothing to back up.
  }

  const backupVersionId = backupScene !== undefined ? `ver:${randomUUID()}` : undefined;
  const newVersionId = `ver:${randomUUID()}`;

  // --- persist the snapshots BEFORE the board commit (R1-001): the backup
  // snapshot first (the pre-restore content), then the restored version's own
  // snapshot. A snapshot failure here is a typed error with the board and the
  // live scene untouched (the board commit and the scene write have not run).
  if (backupScene !== undefined && backupVersionId !== undefined) {
    saveVersionSnapshot(scenesDir, {
      version_id: backupVersionId,
      space_id: version.space_id,
      scene: backupScene,
    });
  }
  saveVersionSnapshot(scenesDir, {
    version_id: newVersionId,
    space_id: version.space_id,
    scene: restoredScene,
  });

  // --- commit BOTH version records in ONE board write (the backup and the
  // restored version), anchored to the space's active branch (created via
  // addBranch when the space has none — missing_branch never leaks).
  let nextBoard: Board | undefined;
  await updateBoard(scenesDir, (current) => {
    const before = new Set(current.versions.map((v) => v.version_id));
    let next = current;
    let branch = next.branches.find(
      (b) => b.space_id === version.space_id && b.status === "active",
    );
    if (!branch) {
      // missing_branch never leaks from the normal flow (the
      // recordBatchVersionForDecidedBatch precedent).
      next = addBranch(next, { space_id: version.space_id, label: `Restore of ${versionId}` });
      branch = next.branches.find(
        (b) => b.space_id === version.space_id && b.status === "active",
      );
      if (!branch) {
        throw new FathomIntegrityError(
          `addBranch did not record a branch for space '${version.space_id}'`,
          "internal",
        );
      }
    }
    if (backupScene !== undefined && backupVersionId !== undefined) {
      next = recordRestoredVersion(next, {
        space_id: version.space_id,
        parent_version_id: versionId,
        actor,
        branch_id: branch.branch_id,
        version_id: backupVersionId,
        label: `Pre-restore snapshot of ${versionId}`,
      });
    }
    next = recordRestoredVersion(next, {
      space_id: version.space_id,
      parent_version_id: versionId,
      actor,
      branch_id: branch.branch_id,
      version_id: newVersionId,
      ...(label !== undefined ? { label } : {}),
    });
    const created = next.versions.filter((v) => !before.has(v.version_id));
    const expected = backupScene !== undefined ? 2 : 1;
    if (created.length !== expected) {
      // Unreachable unless the domain regresses; the internal-guard
      // discipline: an internal guard is an integrity error.
      throw new FathomIntegrityError(
        `expected exactly ${expected} new version(s) after the restore records, found ${created.length}`,
        "internal",
      );
    }
    nextBoard = next;
    return next;
  });
  if (!nextBoard) {
    throw new FathomIntegrityError("updateBoard produced no result", "internal");
  }
  const newVersion = nextBoard.versions.find((v) => v.version_id === newVersionId);
  if (!newVersion) {
    throw new FathomIntegrityError(
      `recordRestoredVersion did not record version '${newVersionId}'`,
      "internal",
    );
  }
  const backupVersion =
    backupVersionId !== undefined
      ? nextBoard.versions.find((v) => v.version_id === backupVersionId)
      : undefined;

  // --- the live scene write is LAST (R1-001): every snapshot and the board
  // commit have succeeded, so a scene-write failure is reported with the board
  // already committed (the documented failure semantics). saveScene validates
  // (idempotent upgrade) and writes atomically under the scene lock.
  saveScene(scenesDir, restoredScene);

  // --- the lifecycle is recorded in the command log (best-effort) ---
  let commandId: string | undefined;
  try {
    const entry = recordCommand(scenesDir, {
      kind: "cmd:version-restored",
      actor,
      space_id: version.space_id,
      payload: {
        version_id: newVersionId,
        restored_version_id: versionId,
        branch_id: newVersion.branch_id,
        ...(backupVersionId !== undefined ? { pre_restore_version_id: backupVersionId } : {}),
        ...(label !== undefined ? { label } : {}),
      },
    });
    commandId = entry.command_id;
  } catch (error) {
    // Best-effort by the T2/T3 relation-command discipline: the restore that
    // triggers this has already been committed, so a log store failure is
    // reported as no command recorded instead of failing the operation. Only
    // FathomStoreError is absorbed; a domain invariant regression propagates.
    if (error instanceof FathomStoreError) {
      // no command recorded — the restore stays committed
    } else {
      throw error;
    }
  }

  return {
    scene: restoredScene,
    version: newVersion,
    ...(backupVersion !== undefined ? { pre_restore_version: backupVersion } : {}),
    ...(commandId !== undefined ? { command_id: commandId } : {}),
  };
}

// ---------------------------------------------------------------------------
// v0.29 A2 — explicit-only compaction (odd/tasks/fathom-snapshot-retention.md)
// ---------------------------------------------------------------------------

/** Default snapshots kept per space (the cap is explicit-only, S2). */
const DEFAULT_KEEP_PER_SPACE = 100;
/** Inclusive bounds of `keep_per_space` (typed `invalid_input` outside). */
const MIN_KEEP_PER_SPACE = 1;
const MAX_KEEP_PER_SPACE = 1000;
/**
 * The label `restoreVersion` records on the pre-restore backup version
 * (R4-002): the durable marker that identifies a failed-restore recovery
 * anchor when the compaction protects it.
 */
const PRE_RESTORE_LABEL_PREFIX = "Pre-restore snapshot of ";

/** Options of `compactVersionSnapshots`. */
export interface CompactVersionSnapshotsOptions {
  /**
   * Snapshots kept per space (the newest ones); integer 1..1000, default
   * 100. Outside the bounds: the typed `invalid_input` (BEFORE any filesystem
   * access).
   */
  keep_per_space?: number;
  /** Human actor performing the compaction (non-empty; recorded as author). */
  actor: string;
}

/**
 * Result of `compactVersionSnapshots`: the removals are REPORTED, never
 * silent (S2) — the same contract as the durable `cmd:snapshots-compacted`
 * command record (best-effort, the cmd:version-restored precedent).
 */
export interface CompactVersionSnapshotsResult {
  /** Version ids removed (document order; empty when nothing was pruned). */
  removed: string[];
  /** Entries kept after the compaction. */
  kept: number;
  /** Entries before the compaction. */
  total_before: number;
  /** Entries after the compaction. */
  total_after: number;
}

/** The newest version of a list (ties: the later record wins — stable order). */
function newestVersion(versions: SpaceVersion[]): SpaceVersion | undefined {
  let newest: SpaceVersion | undefined;
  for (const version of versions) {
    if (newest === undefined || version.timestamp >= newest.timestamp) {
      newest = version;
    }
  }
  return newest;
}

/**
 * Compute the keep set of a compaction pass (pure: no filesystem writes).
 *
 * Per space, the cap keeps the newest `keepPerSpace` snapshots (captured_at
 * descending; ties broken by document order — the later insertion wins, the
 * upsert discipline). The following are ALWAYS protected on top of the cap:
 *  (a) the snapshot of the current live scene's latest version (the board's
 *      newest version record of the space, when it carries a snapshot);
 *  (b) any pre_restore_version backup at or newer than the cut line (the
 *      oldest kept entry's captured_at — the failed-restore recovery anchor;
 *      `>=` keeps a same-millisecond tie protected);
 *  (c) the newest snapshot per parent_version_id chain head (the newest
 *      version of each parent's child list);
 *  (d) every scene_ref target of a kept entry, transitively (compaction never
 *      creates a dangling ref — the A1 zero-data-loss invariant).
 *
 * A missing board degrades the board-derived protections (a)-(c) to the cap
 * plus (d): orphaned snapshots (the v0.24 failed-restore state) are still
 * compacted, and the protection set only ever grows — never shrinks.
 */
function computeCompaction(
  scenesDir: string,
  doc: VersionSnapshotDocument,
  keepPerSpace: number,
): { keep: Set<string>; removed: string[] } {
  let versions: SpaceVersion[] = [];
  try {
    versions = getBoard(scenesDir).versions;
  } catch (error) {
    if (!(error instanceof FathomStoreError) || error.code !== "board_not_found") {
      throw error;
    }
    // No board: no version records to protect against (a)-(c); the cap and
    // the ref-target protection (d) still apply.
  }

  const keep = new Set<string>();
  const spaceIds = new Set(doc.snapshots.map((s) => s.space_id));
  for (const spaceId of spaceIds) {
    const indexed = doc.snapshots
      .map((entry, index) => ({ entry, index }))
      .filter((x) => x.entry.space_id === spaceId);
    // Newest first: captured_at descending, ties broken by document order
    // (the later insertion wins).
    const ordered = [...indexed].sort((a, b) =>
      a.entry.captured_at === b.entry.captured_at
        ? b.index - a.index
        : a.entry.captured_at < b.entry.captured_at
          ? 1
          : -1,
    );
    const capped = ordered.slice(0, Math.min(keepPerSpace, ordered.length));
    for (const { entry } of capped) {
      keep.add(entry.version_id);
    }
    const cutLine = capped.length > 0 ? capped[capped.length - 1].entry.captured_at : undefined;

    const spaceVersions = versions.filter((v) => v.space_id === spaceId);
    const snapshotOf = (versionId: string) =>
      indexed.find((x) => x.entry.version_id === versionId)?.entry;

    // (a) the current live scene's latest version, when it carries a snapshot.
    const latest = newestVersion(spaceVersions);
    if (latest !== undefined) {
      const entry = snapshotOf(latest.version_id);
      if (entry !== undefined) keep.add(entry.version_id);
    }
    // (b) pre-restore backups at or newer than the cut line (the recovery
    // anchor of a failed restore; the label is the durable marker R4-002).
    if (cutLine !== undefined) {
      for (const version of spaceVersions) {
        if (version.label === undefined || !version.label.startsWith(PRE_RESTORE_LABEL_PREFIX)) {
          continue;
        }
        const entry = snapshotOf(version.version_id);
        if (entry !== undefined && entry.captured_at >= cutLine) {
          keep.add(entry.version_id);
        }
      }
    }
    // (c) the newest snapshot per parent_version_id chain head.
    const parents = new Set(
      spaceVersions
        .map((v) => v.parent_version_id)
        .filter((p): p is string => p !== undefined),
    );
    for (const parentId of parents) {
      const head = newestVersion(spaceVersions.filter((v) => v.parent_version_id === parentId));
      if (head !== undefined) {
        const entry = snapshotOf(head.version_id);
        if (entry !== undefined) keep.add(entry.version_id);
      }
    }
  }

  // (d) every scene_ref target of a kept entry stays (transitively): the
  // compaction never creates a dangling ref.
  let grew = true;
  while (grew) {
    grew = false;
    for (const entry of doc.snapshots) {
      if (
        keep.has(entry.version_id) &&
        entry.scene_ref !== undefined &&
        !keep.has(entry.scene_ref.version_id)
      ) {
        keep.add(entry.scene_ref.version_id);
        grew = true;
      }
    }
  }

  const removed = doc.snapshots.filter((s) => !keep.has(s.version_id)).map((s) => s.version_id);
  return { keep, removed };
}

/**
 * Compact the version-snapshot store (v0.29 A2, EXPLICIT-ONLY — there is no
 * automatic sweep on write, the `_command_log_compact` discipline, S2): keeps
 * the newest `keep_per_space` snapshots PER SPACE plus the protected entries
 * (the current live scene's latest version, pre-restore backups at or newer
 * than the cut line, the newest snapshot per parent_version_id chain head,
 * and every scene_ref target of a kept entry) and REMOVES the rest. Removals
 * are reported, never silent: the result carries the exact removed version
 * ids and the lifecycle is recorded as `cmd:snapshots-compacted`
 * (best-effort — the compaction is already committed, the cmd:version-restored
 * precedent). A pruned version degrades through the ALREADY-EXISTING typed
 * `version_snapshot_unavailable` restore path — never a crash (S2).
 *
 * Validation runs BEFORE any filesystem access: `keep_per_space` outside the
 * integer bounds 1..1000 or a blank `actor` fail the typed `invalid_input`.
 * A missing store reads as the empty result and is never created. The write
 * is atomic under the store's lock (the INV-13 discipline, the same path as
 * `saveVersionSnapshot`).
 */
export function compactVersionSnapshots(
  scenesDir: string,
  opts: CompactVersionSnapshotsOptions,
): CompactVersionSnapshotsResult {
  if (!opts || typeof opts !== "object") {
    throw new FathomValidationError("compactVersionSnapshots opts must be an object", "invalid_input");
  }
  // Validate everything BEFORE any filesystem access (the frozen convention).
  const keepPerSpace = opts.keep_per_space === undefined ? DEFAULT_KEEP_PER_SPACE : opts.keep_per_space;
  if (
    typeof keepPerSpace !== "number" ||
    !Number.isInteger(keepPerSpace) ||
    keepPerSpace < MIN_KEEP_PER_SPACE ||
    keepPerSpace > MAX_KEEP_PER_SPACE
  ) {
    throw new FathomValidationError(
      `keep_per_space must be an integer between ${MIN_KEEP_PER_SPACE} and ${MAX_KEEP_PER_SPACE} (got ${String(opts.keep_per_space)})`,
      "invalid_input",
    );
  }
  const actor = requireNonEmptyString(opts.actor, "actor");

  const file = versionSnapshotsFilePath(scenesDir);
  if (!existsSync(file)) {
    // A missing store means "no snapshots": the empty result, never created.
    return { removed: [], kept: 0, total_before: 0, total_after: 0 };
  }

  const lock = documentLockPath(file);
  const lease = lockHelpers.acquireLockSync(lock);
  let stopHeartbeat: (() => void) | undefined;
  let result: CompactVersionSnapshotsResult;
  try {
    stopHeartbeat = lockHelpers.startLeaseHeartbeat(lock, lease);
    const doc = readSnapshotStoreOrEmpty(file);
    const { keep, removed } = computeCompaction(scenesDir, doc, keepPerSpace);
    const totalBefore = doc.snapshots.length;
    if (removed.length === 0) {
      // Nothing to prune: no write, no command (nothing to report).
      result = { removed: [], kept: totalBefore, total_before: totalBefore, total_after: totalBefore };
    } else {
      const keptEntries = doc.snapshots.filter((s) => keep.has(s.version_id));
      lockHelpers.writeAtomicChecked(lock, lease, file, { ...doc, snapshots: keptEntries });
      result = {
        removed,
        kept: keptEntries.length,
        total_before: totalBefore,
        total_after: keptEntries.length,
      };
    }
  } finally {
    stopHeartbeat?.();
    lockHelpers.releaseLockSync(lock, lease);
  }

  // The lifecycle is recorded OUTSIDE the store lock (best-effort): the
  // compaction is already committed, so ANY report failure is absorbed — the
  // removals are the durable effect, the report is advisory (R4-COMPACT-
  // LOG-COMMIT-GAP): a non-FathomStoreError here would surface an exception
  // AFTER the removals already happened, leaving the caller with a confusing
  // error despite the compaction having succeeded.
  if (result.removed.length > 0) {
    try {
      recordCommand(scenesDir, {
        kind: "cmd:snapshots-compacted",
        actor,
        payload: {
          keep_per_space: keepPerSpace,
          removed: result.removed,
          kept: result.kept,
          total_before: result.total_before,
          total_after: result.total_after,
        },
      });
    } catch {
      // no command recorded — the compaction stays committed (best-effort).
    }
  }
  return result;
}