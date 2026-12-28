/**
 * Scene persistence (INV-13): validate before writing, atomic writes
 * (temp file + rename) under the shared lease-based lock (core/src/lock.ts,
 * contract v0.15): owner token + fencing token + renewal + ownership-checked
 * release. The lock discipline lives in lock.ts and is shared with the board
 * store (board.ts) and the command log (command-log.ts) so every document
 * follows one discipline (INV-13).
 *
 * File naming is frozen: `<scenesDir>/<encodeURIComponent(spaceId)>.json`.
 *
 * Contract v0.4: reads upgrade a stored 0.1.0, 0.2.0 or 0.3.0 scene to 0.4.0
 * on the fly (upgradeScene — the lift adds the typed relations collection
 * empty) and writes always store 0.4.0.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { FathomStoreError, FathomValidationError } from "./errors.js";
import {
  acquireLock,
  acquireLockSync,
  assertLockCurrent,
  releaseLock,
  releaseLockSync,
  renewLock,
  renewLockSync,
  startLeaseHeartbeat,
  type LockLease,
} from "./lock.js";
import { assertSceneIntegrity } from "./scene.js";
import { formatValidationErrors, validateScene } from "./schema.js";
import type { LegacyScene010, LegacyScene020, LegacyScene030, Scene } from "./types.js";
import { upgradeScene } from "./upgrade.js";

/** Frozen file naming: encodeURIComponent(spaceId) + ".json". */
export function sceneFilePath(scenesDir: string, spaceId: string): string {
  return join(scenesDir, `${encodeURIComponent(spaceId)}.json`);
}

function lockPathFor(sceneFile: string): string {
  return `${sceneFile}.lock`;
}

/** Internal (shared with board.ts/command-log.ts, not part of the public API): lock path of a document file. */
export function documentLockPath(documentFile: string): string {
  return lockPathFor(documentFile);
}

/**
 * Bounded retry of the atomic write's rename (Windows resilience) — the SAME
 * policy as the lock layer's `retryTransientSync` (core/src/lock.ts:158-176,
 * mirrored here because that helper is module-private): the transient code set
 * EPERM/EBUSY/EACCES and bounded attempts with backoff. On Windows the rename
 * fails transiently while another handle is still open on the target (an
 * antivirus scanner, an indexer); the handle closes in milliseconds, so a
 * short bounded retry keeps the write clean instead of surfacing a typed
 * error. A POSIX rename of a free path succeeds on the first attempt, so the
 * retry never fires there and the linux/macos guarantees are unchanged.
 */
const WRITE_RETRY_ATTEMPTS = 3;
/** Delay between write retries (the transient handle closes in ms). */
const WRITE_RETRY_DELAY_MS = 25;

/**
 * True when an fs error is one of the transient Windows-style failures:
 * EPERM/EBUSY/EACCES (same set as lock.ts). ENOENT is NEVER transient here: a
 * vanished path is a real state, not a retryable condition.
 */
function isTransientFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Rename `from` onto `to`, retrying ONLY the transient EPERM/EBUSY/EACCES with
 * the bounded policy above. Returns on success; rethrows the last error when
 * the retries are exhausted or the error is not transient (the caller keeps
 * the typed `write_error` mapping). The first attempt success path performs
 * no sleep, so POSIX behavior is unchanged.
 */
function renameWithTransientRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (!isTransientFsError(error) || attempt >= WRITE_RETRY_ATTEMPTS) {
        throw error;
      }
      sleepSync(WRITE_RETRY_DELAY_MS);
    }
  }
}

function writeAtomic(sceneFile: string, value: unknown): void {
  const data = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = join(dirname(sceneFile), `.${basename(sceneFile)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, data, "utf8");
    renameWithTransientRetry(tmp, sceneFile);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw new FathomStoreError(`atomic write failed: ${(error as Error).message}`, "write_error");
  }
}

/**
 * The checked document write (v0.15): verify the lease is still current
 * (owner + fencing — `assertLockCurrent`) BEFORE the atomic write, so a stale
 * owner that lost the lease aborts with the typed `lock_lost` error instead
 * of writing. Every document write path (scene, board, command log) goes
 * through this one function.
 */
function writeAtomicChecked(
  lockPath: string,
  lease: LockLease,
  documentFile: string,
  value: unknown,
): void {
  assertLockCurrent(lockPath, lease);
  writeAtomic(documentFile, value);
}

/**
 * Internal (shared with board.ts/command-log.ts, not part of the public API):
 * the shared lock discipline (lease lock from lock.ts) plus the atomic
 * document write helpers. Consumers acquire a lease, write through
 * `writeAtomicChecked` (fencing-checked) and release with the lease handle.
 */
export const lockHelpers = {
  acquireLockSync,
  releaseLockSync,
  acquireLock,
  releaseLock,
  renewLockSync,
  renewLock,
  startLeaseHeartbeat,
  assertLockCurrent,
  writeAtomic,
  writeAtomicChecked,
};

/**
 * Validate then write a scene atomically under a lock. A stored 0.1.0, 0.2.0
 * or 0.3.0 scene is lifted to 0.4.0 first (the lift adds the typed relations
 * collection empty): writes always store 0.4.0.
 * Throws FathomValidationError when the scene does not satisfy the schema and
 * FathomIntegrityError/FathomKeyError when it is not referentially integral;
 * nothing is written in either case.
 */
export function saveScene(
  scenesDir: string,
  scene: Scene | LegacyScene010 | LegacyScene020 | LegacyScene030,
): void {
  const upgraded = upgradeScene(scene);
  const result = validateScene(upgraded);
  if (!result.valid) {
    throw new FathomValidationError(
      `refusing to write invalid scene: ${formatValidationErrors(result.errors)}`,
      "invalid_scene",
    );
  }
  assertSceneIntegrity(upgraded);
  mkdirSync(scenesDir, { recursive: true });
  const sceneFile = sceneFilePath(scenesDir, upgraded.space_id);
  const lock = lockPathFor(sceneFile);
  const lease = acquireLockSync(lock);
  try {
    writeAtomicChecked(lock, lease, sceneFile, upgraded);
  } finally {
    releaseLockSync(lock, lease);
  }
}

/**
 * Read + validate a scene, upgrading a stored 0.1.0, 0.2.0 or 0.3.0 scene to
 * 0.4.0 on read. Throws FathomStoreError when missing/unparsable,
 * FathomValidationError (codes `invalid_scene` / `unsupported_schema_version`)
 * when it fails the schema or carries an unknown version, and
 * FathomIntegrityError/FathomKeyError when it is not referentially integral.
 */
export function getScene(scenesDir: string, spaceId: string): Scene {
  const sceneFile = sceneFilePath(scenesDir, spaceId);
  if (!existsSync(sceneFile)) {
    throw new FathomStoreError(`scene not found for space '${spaceId}'`, "scene_not_found");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(sceneFile, "utf8"));
  } catch {
    throw new FathomStoreError(`scene file is not valid JSON: ${sceneFile}`, "invalid_json");
  }
  const scene = upgradeScene(
    parsed as LegacyScene010 | LegacyScene020 | LegacyScene030 | Scene,
  );
  assertSceneIntegrity(scene);
  return scene;
}

/**
 * Lease -> load -> mutate -> validate -> fencing-checked atomic write -> release.
 *
 * An invalid mutate result (schema or referential integrity) throws and leaves
 * the stored file byte-identical (the write happens only after validation).
 * Concurrent calls for the same space serialize on the lease lock; neither
 * write is lost. A stored legacy scene is lifted to 0.4.0 on load, so the
 * write stores 0.4.0.
 *
 * Renewal heartbeat (v0.16): the mutate may be async (a `Promise<Scene>` is
 * awaited), and a renewal heartbeat runs around the operation's lifetime — a
 * long operation renews its lease periodically (`startLeaseHeartbeat`,
 * lock.ts) so it is not stolen mid-flight. The heartbeat is cheap and
 * bounded: one interval, stopped in the `finally`.
 */
export async function updateScene(
  scenesDir: string,
  spaceId: string,
  mutate: (scene: Scene) => Scene | Promise<Scene>,
): Promise<Scene> {
  mkdirSync(scenesDir, { recursive: true });
  const sceneFile = sceneFilePath(scenesDir, spaceId);
  const lock = lockPathFor(sceneFile);
  const lease = await acquireLock(lock);
  let stopHeartbeat: (() => void) | undefined;
  try {
    // The heartbeat start lives INSIDE the guarded region (R3-003): if it
    // ever throws, the finally still releases the lease — no leak.
    stopHeartbeat = startLeaseHeartbeat(lock, lease);
    const current = getScene(scenesDir, spaceId);
    const next = await mutate(current);
    const result = validateScene(next);
    if (!result.valid) {
      throw new FathomValidationError(
        `mutate produced an invalid scene; stored file left untouched: ${formatValidationErrors(result.errors)}`,
        "invalid_scene",
      );
    }
    assertSceneIntegrity(next);
    writeAtomicChecked(lock, lease, sceneFile, next);
    return next;
  } finally {
    stopHeartbeat?.();
    await releaseLock(lock, lease);
  }
}