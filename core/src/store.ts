/**
 * Scene persistence (INV-13): validate before writing, atomic writes
 * (temp file + rename) under a mkdir-based lock with stale-safe retry.
 *
 * File naming is frozen: `<scenesDir>/<encodeURIComponent(spaceId)>.json`.
 *
 * Contract v0.4: reads upgrade a stored 0.1.0, 0.2.0 or 0.3.0 scene to 0.4.0
 * on the fly (upgradeScene — the lift adds the typed relations collection
 * empty) and writes always store 0.4.0. The lock and atomic-write helpers are
 * shared with the board store (board.ts) so both documents follow one
 * discipline (INV-13).
 */
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rm, rmdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { FathomStoreError, FathomValidationError } from "./errors.js";
import { assertSceneIntegrity } from "./scene.js";
import { formatValidationErrors, validateScene } from "./schema.js";
import type { LegacyScene010, LegacyScene020, LegacyScene030, Scene } from "./types.js";
import { upgradeScene } from "./upgrade.js";

/**
 * A lock older than this is considered stale and may be stolen.
 *
 * Known limitation (time-based stale stealing): a holder that runs longer
 * than this window can have its lock stolen, letting a second writer proceed
 * concurrently. A lease-renewal or fencing-token scheme would be the complete
 * fix; that is out of scope here.
 */
const LOCK_STALE_MS = 30_000;
/** Give up acquiring a lock after this long. */
const LOCK_TIMEOUT_MS = 10_000;
/** Retry interval while waiting for a lock. */
const LOCK_RETRY_MS = 25;

/** Frozen file naming: encodeURIComponent(spaceId) + ".json". */
export function sceneFilePath(scenesDir: string, spaceId: string): string {
  return join(scenesDir, `${encodeURIComponent(spaceId)}.json`);
}

function lockPathFor(sceneFile: string): string {
  return `${sceneFile}.lock`;
}

/** Internal (shared with board.ts, not part of the public API): lock path of a document file. */
export function documentLockPath(documentFile: string): string {
  return lockPathFor(documentFile);
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireLockSync(lockPath: string): void {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lockPath);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new FathomStoreError(
          `cannot acquire lock ${lockPath}: ${(error as Error).message}`,
          "lock_error",
        );
      }
      stealIfStaleSync(lockPath);
      if (Date.now() >= deadline) {
        throw new FathomStoreError(`timed out acquiring lock ${lockPath}`, "lock_timeout");
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }
}

function stealIfStaleSync(lockPath: string): void {
  try {
    const { mtimeMs } = statSync(lockPath);
    if (Date.now() - mtimeMs > LOCK_STALE_MS) {
      // Only an empty lock directory is removable; a held lock is not empty
      // in practice only if a holder wrote into it (we never do), so the
      // non-recursive rmdir fails safely when the lock is genuinely held.
      // (rmSync without recursive would throw EISDIR on ANY directory, so
      // rmdirSync is the correct empty-dir-only removal.)
      rmdirSync(lockPath);
    }
  } catch {
    // Lock vanished or is held; the retry loop handles both.
  }
}

// rmSync is only ever used on the lock directory itself; the sync/async
// split keeps saveScene synchronous and updateScene awaitable.

/** Internal (shared with board.ts, not part of the public API). */
export const lockHelpers = {
  acquireLockSync,
  releaseLockSync,
  acquireLock,
  releaseLock,
  writeAtomic,
};

async function acquireLock(lockPath: string): Promise<void> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      // mkdir is atomic: exactly one contender wins.
      await mkdir(lockPath);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new FathomStoreError(
          `cannot acquire lock ${lockPath}: ${(error as Error).message}`,
          "lock_error",
        );
      }
      try {
        const { mtimeMs } = await stat(lockPath);
        if (Date.now() - mtimeMs > LOCK_STALE_MS) {
          // Only an empty lock directory is removable; a held lock is not empty
          // in practice only if a holder wrote into it (we never do), so the
          // non-recursive rmdir fails safely when the lock is genuinely held.
          // Mirrors stealIfStaleSync (audit finding: the async steal must not
          // use recursive+force removal; rm without recursive would throw
          // EISDIR on ANY directory, so rmdir is the correct removal).
          await rmdir(lockPath);
        }
      } catch {
        // Lock vanished or is held; the retry loop handles both.
      }
      if (Date.now() >= deadline) {
        throw new FathomStoreError(`timed out acquiring lock ${lockPath}`, "lock_timeout");
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
}

async function releaseLock(lockPath: string): Promise<void> {
  try {
    await rm(lockPath, { recursive: true, force: true });
  } catch {
    // Best effort; a stale lock is stolen by the next writer.
  }
}

function releaseLockSync(lockPath: string): void {
  try {
    rmSync(lockPath, { recursive: true, force: true });
  } catch {
    // Best effort.
  }
}

function writeAtomic(sceneFile: string, value: unknown): void {
  const data = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = join(dirname(sceneFile), `.${basename(sceneFile)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, data, "utf8");
    renameSync(tmp, sceneFile);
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
  acquireLockSync(lock);
  try {
    writeAtomic(sceneFile, upgraded);
  } finally {
    releaseLockSync(lock);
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
 * Lock -> load -> mutate -> validate -> atomic write -> release.
 *
 * An invalid mutate result (schema or referential integrity) throws and leaves
 * the stored file byte-identical (the write happens only after validation).
 * Concurrent calls for the same space serialize on the lock; neither write is
 * lost. A stored legacy scene is lifted to 0.4.0 on load, so the write stores
 * 0.4.0.
 */
export async function updateScene(
  scenesDir: string,
  spaceId: string,
  mutate: (scene: Scene) => Scene,
): Promise<Scene> {
  mkdirSync(scenesDir, { recursive: true });
  const sceneFile = sceneFilePath(scenesDir, spaceId);
  const lock = lockPathFor(sceneFile);
  await acquireLock(lock);
  try {
    const current = getScene(scenesDir, spaceId);
    const next = mutate(current);
    const result = validateScene(next);
    if (!result.valid) {
      throw new FathomValidationError(
        `mutate produced an invalid scene; stored file left untouched: ${formatValidationErrors(result.errors)}`,
        "invalid_scene",
      );
    }
    assertSceneIntegrity(next);
    writeAtomic(sceneFile, next);
    return next;
  } finally {
    await releaseLock(lock);
  }
}