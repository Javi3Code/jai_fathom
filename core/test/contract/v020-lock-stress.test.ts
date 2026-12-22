/**
 * T2 contract v0.20: adversarial stress on the lease lock (core/src/lock.ts)
 * and the narrowed release window.
 *
 * The external review flagged two residual race windows in the lease lock:
 *
 * (1) releaseLock's ownership check and directory removal were not a single
 *     atomic operation: a steal landing between the two let the stale owner
 *     remove the NEW holder's lock (a lost-write chain);
 * (2) assertLockCurrent's ownership check and the caller's atomic write
 *     rename are not indivisible.
 *
 * Window (1) is NARROWED here: the release now moves the lock directory to a
 * unique trash name with one atomic rename and re-verifies ownership INSIDE
 * the moved directory (private to the call) before removing it, so the
 * check-and-remove pair is indivisible with respect to the lock path. The
 * first describe block pins that narrowing with deterministic race
 * injection (the old code loses the injected race; the narrowed code wins).
 *
 * Window (2) is inherent to userspace filesystem locks: fencing reduces but
 * does not eliminate it (see the residual-risk note in lock.ts). The stress
 * blocks below PROVE the discipline holds under adversarial concurrency:
 *
 * - no lost updates: 64 concurrent updateScene calls on one space — every
 *   mutate lands, every observed counter stamp is unique;
 * - no corruption: the scene always parses and passes referential integrity,
 *   mid-stress and at the end;
 * - no wedge: under acquire/release churn interleaved with stale-steal
 *   attempts, every acquire eventually succeeds or times out cleanly
 *   (typed lock_timeout) — nothing hangs;
 * - a stale owner never writes after losing the lease: a lease stolen
 *   mid-operation aborts the write with the typed lock_lost error and the
 *   stored scene is byte-identical, while the new holder's writes land;
 * - multiprocess (tolerant, tsx-gated): child processes contend on the same
 *   space and every write lands.
 *
 * Bounds are generous by design (seconds, not milliseconds): the pins are
 * about invariants under concurrency, not timing.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  FathomStoreError,
  assertSceneIntegrity,
  getScene,
  saveScene,
  sceneFilePath,
  updateScene,
  type Scene,
} from "../../src/index.js";
import { documentLockPath, lockHelpers } from "../../src/store.js";
import {
  acquireLock,
  acquireLockSync,
  assertLockCurrent,
  readLease,
  releaseLock,
  releaseLockSync,
  type LeaseRecord,
  type LockLease,
} from "../../src/lock.js";
import { addNode, makeScene } from "./helpers.js";

const execFileAsync = promisify(execFile);
/** The core package directory (test/contract -> core). */
const CORE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** tsx availability gates the multiprocess stress (tolerant in CI). */
const HAS_TSX = existsSync(join(CORE_DIR, "node_modules", "tsx"));

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v020-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simulate the holder losing its lease: the owner record's `expires` moves
 * to the past AND the lock directory mtime is backdated past the stale
 * window (the state a >30s operation leaves behind without renewal).
 */
function expireLease(lockPath: string): void {
  const lease = readLease(lockPath);
  if (!lease) throw new Error("expireLease: no lease record to expire");
  writeFileSync(
    join(lockPath, "owner.json"),
    JSON.stringify({ ...lease, expires: Date.now() - 1000 }),
    "utf8",
  );
  const old = (Date.now() - 60_000) / 1000;
  utimesSync(lockPath, old, old);
}

// ---------------------------------------------------------------------------
// Release-window narrowing: deterministic race injection
// ---------------------------------------------------------------------------

/**
 * Race-injection control for the release path. The narrowed release
 * (rename-to-trash, ownership re-verified INSIDE the trash) must survive
 * every interleaving below; the pre-narrowing code (check, then rm the lock
 * path) loses races R1 and R2.
 *
 * - `thief` (R2): written into the lock directory right BEFORE the release's
 *   rename-to-trash lands — the directory the release moves is the thief's,
 *   not the caller's: the release must move it back and NEVER remove it.
 * - `competitor` (R1/R3): a concurrent acquirer that takes the freed lock
 *   path — R1 when the release's REMOVAL fires (the old code's rm deleted
 *   the competitor's fresh lock), R3 when the release's rename lands (the
 *   move-back collides: the foreign record must stay in the trash, never be
 *   destroyed, and the competitor's lock must stand).
 */
const raceControl: {
  armed: boolean;
  lock: string;
  thief: LeaseRecord | null;
  competitor: LeaseRecord | null;
  onRemove: boolean;
  /** When set, the lock->trash rename fails with this errno (silent-release pin). */
  renameError: string | null;
  /** When set, the removal of the lock path fails with this errno (typed-error pin). */
  rmError: string | null;
  /** When true, the competitor's directory is left EMPTY (no owner.json yet). */
  emptyCompetitor: boolean;
  /**
   * When set, mkdir on the lock path fails with this errno (acquire-path
   * pin): the transient Windows failure (EPERM/EBUSY/EACCES — the path is
   * occupied by a delete-pending lock directory) that the acquire must treat
   * as contended instead of surfacing a hard error.
   */
  acquireMkdirError: { code: string; failFirst: number } | null;
  /**
   * When set, rm on the lock path OR its `.releasing.*` trash directories
   * fails with this errno (acquire-path pin): the transient Windows removal
   * failure (an open handle on the directory) that the stale-steal removal
   * and the reclaim sweep must retry with the bounded release treatment.
   */
  acquireRmError: { code: string; failFirst: number } | null;
} = {
  armed: false,
  lock: "",
  thief: null,
  competitor: null,
  onRemove: false,
  renameError: null,
  rmError: null,
  emptyCompetitor: false,
  acquireMkdirError: null,
  acquireRmError: null,
};

function isTrashPath(name: string): boolean {
  return name.includes(".releasing.");
}

/** True when the target is the armed lock path or one of its trash directories. */
function isArmedRmTarget(target: string): boolean {
  const rc = raceControl;
  if (!rc.armed || rc.acquireRmError === null || rc.lock === "") return false;
  return target === rc.lock || target.startsWith(`${rc.lock}.releasing.`);
}

/** Consume one acquire-rm injection failure (throws the armed errno). */
function consumeAcquireRmError(): void {
  const rc = raceControl;
  if (rc.acquireRmError !== null && rc.acquireRmError.failFirst > 0) {
    rc.acquireRmError.failFirst -= 1;
    throw Object.assign(new Error(`injected ${rc.acquireRmError.code}`), {
      code: rc.acquireRmError.code,
    });
  }
}

/** Consume one acquire-mkdir injection failure (throws the armed errno). */
function consumeAcquireMkdirError(target: string): void {
  const rc = raceControl;
  if (
    rc.armed &&
    rc.acquireMkdirError !== null &&
    rc.acquireMkdirError.failFirst > 0 &&
    target === rc.lock
  ) {
    rc.acquireMkdirError.failFirst -= 1;
    throw Object.assign(new Error(`injected ${rc.acquireMkdirError.code}`), {
      code: rc.acquireMkdirError.code,
    });
  }
}

/**
 * Re-entrancy guard: the installers below call rmSync/mkdirSync, which the
 * mocks route back through the injection hooks — without the guard the
 * injection recurses into itself.
 */
let injecting = false;

function installThief(lockPath: string): void {
  const thief = raceControl.thief;
  if (!thief || injecting) return;
  injecting = true;
  try {
    try {
      rmSync(lockPath, { recursive: true, force: true });
    } catch {
      // vanished: nothing to steal
    }
    try {
      mkdirSync(lockPath);
      writeFileSync(join(lockPath, "owner.json"), JSON.stringify(thief), "utf8");
    } catch {
      // a competitor already took the path: the race is still exercised
    }
  } finally {
    injecting = false;
  }
}

function installCompetitor(lockPath: string): void {
  const competitor = raceControl.competitor;
  if (!competitor || injecting) return;
  injecting = true;
  try {
    try {
      rmSync(lockPath, { recursive: true, force: true });
    } catch {
      // path free or gone: the competitor acquires it
    }
    try {
      mkdirSync(lockPath);
      // emptyCompetitor: the competitor's directory is created but its
      // owner.json has NOT landed yet — the exact state in which a POSIX
      // move-back rename would silently REPLACE the empty foreign dir.
      if (!raceControl.emptyCompetitor) {
        writeFileSync(join(lockPath, "owner.json"), JSON.stringify(competitor), "utf8");
      }
    } catch {
      // already taken: the injection is a no-op
    }
  } finally {
    injecting = false;
  }
}

function maybeThief(src: string, dest: string): void {
  if (raceControl.armed && src === raceControl.lock && isTrashPath(dest)) {
    installThief(raceControl.lock);
  }
}

function maybeCompetitorOnRemove(target: string): void {
  if (
    raceControl.armed &&
    raceControl.onRemove &&
    (target === raceControl.lock || (target.startsWith(raceControl.lock) && isTrashPath(target)))
  ) {
    installCompetitor(raceControl.lock);
  }
}

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    mkdirSync(target: unknown, options?: unknown) {
      consumeAcquireMkdirError(String(target));
      return (actual.mkdirSync as (t: unknown, o?: unknown) => void)(target, options);
    },
    renameSync(src: unknown, dest: unknown) {
      maybeThief(String(src), String(dest));
      // Silent-release-failure injection: force the lock->trash rename to
      // fail with the armed errno. The release must NOT treat a non-ENOENT
      // failure as "vanished" and report success.
      if (
        raceControl.armed &&
        raceControl.renameError !== null &&
        String(src) === raceControl.lock &&
        isTrashPath(String(dest))
      ) {
        throw Object.assign(new Error(`injected ${raceControl.renameError}`), {
          code: raceControl.renameError,
        });
      }
      const result = (actual.renameSync as (s: unknown, d: unknown) => void)(src, dest);
      // R3 only: when a thief landed before the rename (the moved directory
      // holds a foreign record -> mismatch/restore branch), a competitor
      // takes the freed path right after the rename, colliding the move-back.
      if (
        raceControl.armed &&
        raceControl.thief !== null &&
        src === raceControl.lock &&
        isTrashPath(String(dest))
      ) {
        installCompetitor(raceControl.lock);
      }
      return result;
    },
    rmSync(target: unknown, options?: unknown) {
      // Acquire-path injection: force the removal of the lock path (or its
      // trash directories) to fail with the armed transient errno — the
      // stale-steal removal and the reclaim sweep must retry it (bounded).
      if (isArmedRmTarget(String(target))) {
        consumeAcquireRmError();
      }
      // Direct-removal injection: force the removal of the lock path to
      // fail with the armed errno — the release must surface a typed error
      // instead of reporting success.
      if (
        raceControl.armed &&
        raceControl.rmError !== null &&
        String(target) === raceControl.lock
      ) {
        throw Object.assign(new Error(`injected ${raceControl.rmError}`), {
          code: raceControl.rmError,
        });
      }
      maybeCompetitorOnRemove(String(target));
      return (actual.rmSync as (t: unknown, o?: unknown) => void)(target, options);
    },
  } as typeof actual;
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async mkdir(target: unknown, options?: unknown) {
      consumeAcquireMkdirError(String(target));
      return (actual.mkdir as (t: unknown, o?: unknown) => Promise<void>)(target, options);
    },
    async rename(src: unknown, dest: unknown) {
      maybeThief(String(src), String(dest));
      // Async mirror of the silent-release-failure injection (see the sync
      // mock above).
      if (
        raceControl.armed &&
        raceControl.renameError !== null &&
        String(src) === raceControl.lock &&
        isTrashPath(String(dest))
      ) {
        throw Object.assign(new Error(`injected ${raceControl.renameError}`), {
          code: raceControl.renameError,
        });
      }
      const result = await (actual.rename as (s: unknown, d: unknown) => Promise<void>)(src, dest);
      if (
        raceControl.armed &&
        raceControl.thief !== null &&
        src === raceControl.lock &&
        isTrashPath(String(dest))
      ) {
        installCompetitor(raceControl.lock);
      }
      return result;
    },
    async rm(target: unknown, options?: unknown) {
      // Async mirror of the acquire-path injection (see the sync mock).
      if (isArmedRmTarget(String(target))) {
        consumeAcquireRmError();
      }
      // Async mirror of the direct-removal injection (see the sync mock).
      if (
        raceControl.armed &&
        raceControl.rmError !== null &&
        String(target) === raceControl.lock
      ) {
        throw Object.assign(new Error(`injected ${raceControl.rmError}`), {
          code: raceControl.rmError,
        });
      }
      maybeCompetitorOnRemove(String(target));
      return (actual.rm as (t: unknown, o?: unknown) => Promise<void>)(target, options);
    },
  } as typeof actual;
});

/** Every `.releasing.` trash directory left in the parent of `lockPath`. */
function trashDirs(lockPath: string): string[] {
  const parent = dirname(lockPath);
  // basename(), not split("/"): on Windows the lock path uses backslash
  // separators, so a "/" split would return the whole path and never match
  // a trash directory name.
  const base = basename(lockPath);
  return readdirSync(parent)
    .filter((name) => name.startsWith(base) && isTrashPath(name))
    .map((name) => join(parent, name));
}

describe("v0.20 release narrowing: the removal is gated inside the atomically-moved trash", () => {
  it("R1 (sync): a concurrent acquirer landing during the release's removal keeps its lock", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-r1-sync"));
    const leaseA = acquireLockSync(lock);

    // The old code's fatal interleaving: the ownership check passed (A's
    // record), then the removal fired — and a concurrent acquirer took the
    // path in between. The old rm(lockPath) deleted the competitor's fresh
    // lock; the narrowed release removes only its own trash directory.
    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.competitor = { owner: "concurrent:B", fencing: 99, expires: Date.now() + 60_000 };
    raceControl.onRemove = true;
    try {
      releaseLockSync(lock, leaseA);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.competitor = null;
      raceControl.onRemove = false;
    }

    // The competitor's lock stands (the old code destroyed it here).
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe("concurrent:B");
    // A's own lock directory is gone: no trash residue at the lock path.
    expect(trashDirs(lock)).toHaveLength(0);

    releaseLockSync(lock, readLease(lock) as unknown as LockLease);
  });

  it("R1 (async): a concurrent acquirer landing during the release's removal keeps its lock", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-r1-async"));
    const leaseA = await acquireLock(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.competitor = { owner: "concurrent:B2", fencing: 99, expires: Date.now() + 60_000 };
    raceControl.onRemove = true;
    try {
      await releaseLock(lock, leaseA);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.competitor = null;
      raceControl.onRemove = false;
    }

    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe("concurrent:B2");
    expect(trashDirs(lock)).toHaveLength(0);

    await releaseLock(lock, readLease(lock) as unknown as LockLease);
  });

  it("R2 (sync): a thief landing between the ownership check and the rename is moved back, never removed", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-r2-sync"));
    const leaseA = acquireLockSync(lock);

    // The thief's record lands right before the release's rename-to-trash:
    // the directory the release moves holds the THIEF's record, not the
    // caller's. The release must move it back and never remove it.
    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.thief = { owner: "thief:B", fencing: 50, expires: Date.now() + 60_000 };
    try {
      releaseLockSync(lock, leaseA);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.thief = null;
    }

    // The thief's lock stands at the lock path (never removed by the stale
    // release) and no trash residue is left behind.
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe("thief:B");
    expect(trashDirs(lock)).toHaveLength(0);

    releaseLockSync(lock, readLease(lock) as unknown as LockLease);
  });

  it("R2 (async): a thief landing between the ownership check and the rename is moved back, never removed", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-r2-async"));
    const leaseA = await acquireLock(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.thief = { owner: "thief:B2", fencing: 50, expires: Date.now() + 60_000 };
    try {
      await releaseLock(lock, leaseA);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.thief = null;
    }

    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe("thief:B2");
    expect(trashDirs(lock)).toHaveLength(0);

    await releaseLock(lock, readLease(lock) as unknown as LockLease);
  });

  it("R3 (sync): a move-back colliding with a concurrent acquirer leaves the acquirer's lock intact and never destroys the foreign record", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-r3-sync"));
    const leaseA = acquireLockSync(lock);

    // The thief lands before the rename (the moved directory holds the
    // thief's record -> mismatch branch), AND a competitor takes the freed
    // path right after the rename (the move-back collides with EEXIST).
    // The foreign record must stay in the trash — never destroyed — and the
    // competitor's lock must stand.
    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.thief = { owner: "thief:B3", fencing: 50, expires: Date.now() + 60_000 };
    raceControl.competitor = { owner: "competitor:C3", fencing: 77, expires: Date.now() + 60_000 };
    try {
      releaseLockSync(lock, leaseA);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.thief = null;
      raceControl.competitor = null;
    }

    // The competitor's lock stands at the lock path.
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe("competitor:C3");
    // The foreign (thief) record was NOT destroyed: it waits in the trash.
    const trash = trashDirs(lock);
    expect(trash).toHaveLength(1);
    expect(readLease(trash[0] as string)?.owner).toBe("thief:B3");

    rmSync(trash[0] as string, { recursive: true, force: true });
    releaseLockSync(lock, readLease(lock) as unknown as LockLease);
  });

  it("R3 (async): a move-back colliding with a concurrent acquirer leaves the acquirer's lock intact and never destroys the foreign record", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-r3-async"));
    const leaseA = await acquireLock(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.thief = { owner: "thief:B4", fencing: 50, expires: Date.now() + 60_000 };
    raceControl.competitor = { owner: "competitor:C4", fencing: 77, expires: Date.now() + 60_000 };
    try {
      await releaseLock(lock, leaseA);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.thief = null;
      raceControl.competitor = null;
    }

    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe("competitor:C4");
    const trash = trashDirs(lock);
    expect(trash).toHaveLength(1);
    expect(readLease(trash[0] as string)?.owner).toBe("thief:B4");

    rmSync(trash[0] as string, { recursive: true, force: true });
    await releaseLock(lock, readLease(lock) as unknown as LockLease);
  });
});

// ---------------------------------------------------------------------------
// Release hardening: no silent release failure, bounded trash reclaim, and
// the move-back never replaces a concurrently-created lock dir
// ---------------------------------------------------------------------------

describe("v0.20 release hardening: a non-ENOENT rename failure is never reported as released", () => {
  it("sync: the rename-to-trash failing (EACCES) with the direct removal also failing surfaces a typed lock_error and leaves the lock held", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-silent-sync"));
    const leaseA = acquireLockSync(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.renameError = "EACCES";
    raceControl.rmError = "EACCES";
    try {
      let error: unknown;
      try {
        releaseLockSync(lock, leaseA);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(FathomStoreError);
      expect((error as FathomStoreError).code).toBe("lock_error");
      // The lock is STILL HELD: the caller must not believe it released.
      expect(existsSync(lock)).toBe(true);
      expect(readLease(lock)?.owner).toBe(leaseA.owner);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.renameError = null;
      raceControl.rmError = null;
    }
  });

  it("sync: the rename-to-trash failing (EACCES) falls back to a direct removal that really releases the lock", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-silent-fallback-sync"));
    const leaseA = acquireLockSync(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.renameError = "EACCES";
    // rmError stays null: the direct removal succeeds.
    try {
      expect(() => releaseLockSync(lock, leaseA)).not.toThrow();
      expect(existsSync(lock)).toBe(false);
      expect(trashDirs(lock)).toHaveLength(0);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.renameError = null;
      raceControl.rmError = null;
    }
  });

  it("async: the rename-to-trash failing (EACCES) with the direct removal also failing surfaces a typed lock_error and leaves the lock held", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-silent-async"));
    const leaseA = await acquireLock(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.renameError = "EACCES";
    raceControl.rmError = "EACCES";
    try {
      let error: unknown;
      try {
        await releaseLock(lock, leaseA);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(FathomStoreError);
      expect((error as FathomStoreError).code).toBe("lock_error");
      expect(existsSync(lock)).toBe(true);
      expect(readLease(lock)?.owner).toBe(leaseA.owner);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.renameError = null;
      raceControl.rmError = null;
    }
  });

  it("async: the rename-to-trash failing (EACCES) falls back to a direct removal that really releases the lock", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-silent-fallback-async"));
    const leaseA = await acquireLock(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.renameError = "EACCES";
    try {
      await expect(releaseLock(lock, leaseA)).resolves.toBeUndefined();
      expect(existsSync(lock)).toBe(false);
      expect(trashDirs(lock)).toHaveLength(0);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.renameError = null;
      raceControl.rmError = null;
    }
  });

  it("sync: ENOENT is still treated as vanished (silent no-op, no throw) — the pre-existing semantics are preserved", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-enoent-sync"));
    const leaseA = acquireLockSync(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.renameError = "ENOENT";
    try {
      // ENOENT means the lock vanished: the release stays a silent no-op.
      expect(() => releaseLockSync(lock, leaseA)).not.toThrow();
      // The injection threw before the real rename, so the directory is
      // still on disk: clean it up explicitly.
      rmSync(lock, { recursive: true, force: true });
      expect(trashDirs(lock)).toHaveLength(0);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.renameError = null;
      raceControl.rmError = null;
    }
  });
});

describe("v0.20 release hardening: bounded reclaim of .releasing.* trash residue", () => {
  it("sync: acquire reclaims a stale .releasing.* trash directory (older than the stale window, record dead)", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-residue-sync"));
    // Simulate leaked residue: a trash directory older than the stale window
    // whose owner record has expired — the state a dead release leaves behind.
    const stale = `${lock}.releasing.4242.11111111-1111-4111-8111-111111111111`;
    mkdirSync(stale, { recursive: true });
    writeFileSync(
      join(stale, "owner.json"),
      JSON.stringify({ owner: "dead:1", fencing: 1, expires: Date.now() - 60_000 }),
      "utf8",
    );
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(stale, old, old);

    const lease = acquireLockSync(lock); // triggers the bounded sweep
    expect(existsSync(stale)).toBe(false); // residue reclaimed
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe(lease.owner);
    releaseLockSync(lock, lease);
  });

  it("sync: acquire NEVER reclaims a fresh trash directory (a concurrent release may still be using it)", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-residue-fresh"));
    // A trash directory created just now with a LIVE record: the sweep must
    // leave it alone (a concurrent release is still using it).
    const fresh = `${lock}.releasing.9999.22222222-2222-4222-8222-222222222222`;
    mkdirSync(fresh, { recursive: true });
    writeFileSync(
      join(fresh, "owner.json"),
      JSON.stringify({ owner: "live:1", fencing: 1, expires: Date.now() + 60_000 }),
      "utf8",
    );

    const lease = acquireLockSync(lock);
    expect(existsSync(fresh)).toBe(true); // fresh residue kept
    expect(readLease(fresh)?.owner).toBe("live:1");
    releaseLockSync(lock, lease);
    rmSync(fresh, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// Acquire hardening (Windows): the acquire path NEVER surfaces a raw fs
// error. Transient EPERM/EBUSY/EACCES (an open handle on the lock directory,
// a delete-pending directory) is retried with the SAME bounded treatment as
// the release; a stale lock that cannot be stolen is treated as still held
// and the acquire ends in the typed lock_timeout — never a raw error, never
// a hard lock_error. POSIX first-attempt behavior is unchanged (the retries
// only fire on the transient Windows-style errnos).
// ---------------------------------------------------------------------------

describe("v0.20 acquire hardening: transient Windows fs errors are retried, then end typed", () => {
  it("sync: a transient mkdir failure (EBUSY — a delete-pending lock dir) is treated as contended: the acquire waits and lands once the holder releases", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-acquire-mkdir-retry"));
    const holder = await acquireLock(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    // The contender's first mkdir fails with the transient Windows errno
    // (the path is occupied by a delete-pending lock directory). The acquire
    // must treat it as CONTENDED (the lock is held) and keep waiting — not
    // surface a hard error — and land once the holder releases.
    raceControl.acquireMkdirError = { code: "EBUSY", failFirst: 1 };
    // The holder releases shortly after the contender starts waiting.
    const releaser = setTimeout(() => releaseLockSync(lock, holder), 100);
    try {
      const lease = await acquireLock(lock);
      expect(readLease(lock)?.owner).toBe(lease.owner);
      releaseLockSync(lock, lease);
    } finally {
      clearTimeout(releaser);
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.acquireMkdirError = null;
    }
    expect(existsSync(lock)).toBe(false);
  }, 20_000);

  it("sync: a persistent transient mkdir failure (EACCES) ends in a typed lock_timeout, never a raw fs error", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-acquire-mkdir-timeout"));

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.acquireMkdirError = { code: "EACCES", failFirst: Infinity };
    let error: unknown;
    try {
      acquireLockSync(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.acquireMkdirError = null;
    }
    // The failure is the TYPED timeout (the path stays occupied by something
    // unstealable): never a raw fs error, never a hard lock_error.
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    // Nothing was ever created at the lock path.
    expect(existsSync(lock)).toBe(false);
  }, 20_000);

  it("sync: a stale steal whose removal fails transiently (EPERM) is retried and the acquire succeeds", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-acquire-steal-retry-sync"));
    // A dead holder's expired lock: the steal's removal is the operation
    // under test. The first two removal attempts fail with the transient
    // Windows errno (an open handle); the retry succeeds and the acquire
    // lands — the raw fs error is never surfaced.
    const holder = acquireLockSync(lock);
    expireLease(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.acquireRmError = { code: "EPERM", failFirst: 2 };
    try {
      const lease = acquireLockSync(lock);
      expect(readLease(lock)?.owner).toBe(lease.owner);
      expect(lease.owner).not.toBe(holder.owner);
      releaseLockSync(lock, lease);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.acquireRmError = null;
    }
    expect(existsSync(lock)).toBe(false);
  });

  it("async: a stale steal whose removal fails transiently (EBUSY) is retried and the acquire succeeds", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-acquire-steal-retry-async"));
    const holder = await acquireLock(lock);
    expireLease(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.acquireRmError = { code: "EBUSY", failFirst: 2 };
    try {
      const lease = await acquireLock(lock);
      expect(readLease(lock)?.owner).toBe(lease.owner);
      expect(lease.owner).not.toBe(holder.owner);
      await releaseLock(lock, lease);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.acquireRmError = null;
    }
    expect(existsSync(lock)).toBe(false);
  });

  it("sync: a stale lock that cannot be stolen (persistent EPERM) ends in a typed lock_timeout with the lock intact", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-acquire-unstealable-sync"));
    const holder = acquireLockSync(lock);
    expireLease(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    // Every removal attempt fails: the steal can never succeed. The acquire
    // must treat the lock as STILL HELD and end in the typed lock_timeout —
    // never the raw fs error.
    raceControl.acquireRmError = { code: "EPERM", failFirst: Infinity };
    let error: unknown;
    try {
      acquireLockSync(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.acquireRmError = null;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    // The unstealable lock was NOT destroyed: it stands for its holder.
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe(holder.owner);
    releaseLockSync(lock, readLease(lock) as unknown as LockLease);
  }, 20_000);

  it("async: a stale lock that cannot be stolen (persistent EBUSY) ends in a typed lock_timeout with the lock intact", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-acquire-unstealable-async"));
    const holder = await acquireLock(lock);
    expireLease(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.acquireRmError = { code: "EBUSY", failFirst: Infinity };
    let error: unknown;
    try {
      await acquireLock(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.acquireRmError = null;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe(holder.owner);
    await releaseLock(lock, readLease(lock) as unknown as LockLease);
  }, 20_000);

  it("sync: the reclaim sweep retries a transient removal failure (EPERM) and reclaims the stale trash residue", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-acquire-sweep-retry"));
    // Leaked residue: a trash directory older than the stale window whose
    // owner record has expired. Its removal fails transiently twice (an open
    // handle): the sweep must retry it (bounded) and reclaim the residue.
    const stale = `${lock}.releasing.4242.33333333-3333-4333-8333-333333333333`;
    mkdirSync(stale, { recursive: true });
    writeFileSync(
      join(stale, "owner.json"),
      JSON.stringify({ owner: "dead:2", fencing: 1, expires: Date.now() - 60_000 }),
      "utf8",
    );
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(stale, old, old);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.acquireRmError = { code: "EPERM", failFirst: 2 };
    try {
      const lease = acquireLockSync(lock); // triggers the bounded sweep
      expect(existsSync(stale)).toBe(false); // residue reclaimed after the retry
      expect(existsSync(lock)).toBe(true);
      expect(readLease(lock)?.owner).toBe(lease.owner);
      releaseLockSync(lock, lease);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.acquireRmError = null;
    }
    expect(existsSync(lock)).toBe(false);
  });
});

describe("v0.20 release hardening: the move-back never replaces a concurrently-created lock dir", () => {
  it("sync: when the freed path is re-taken by an EMPTY foreign dir, the move-back is skipped and the foreign record stays in the trash", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-r3empty-sync"));
    const leaseA = acquireLockSync(lock);

    // The thief lands before the rename (the moved directory holds the
    // thief's record -> mismatch branch), AND a competitor takes the freed
    // path right after the rename but its owner.json has NOT landed yet
    // (an EMPTY dir). A POSIX move-back rename would silently REPLACE the
    // empty foreign dir; the release must instead skip the move-back.
    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.thief = { owner: "thief:B5", fencing: 50, expires: Date.now() + 60_000 };
    raceControl.competitor = { owner: "competitor:C5", fencing: 77, expires: Date.now() + 60_000 };
    raceControl.emptyCompetitor = true;
    try {
      releaseLockSync(lock, leaseA);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.thief = null;
      raceControl.competitor = null;
      raceControl.emptyCompetitor = false;
    }

    // The empty competitor dir stands at the lock path — NOT replaced.
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)).toBeNull();
    // The thief's record was NOT destroyed and NOT moved back onto the
    // occupant: it waits in the trash.
    const trash = trashDirs(lock);
    expect(trash).toHaveLength(1);
    expect(readLease(trash[0] as string)?.owner).toBe("thief:B5");

    rmSync(trash[0] as string, { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
  });

  it("async: when the freed path is re-taken by an EMPTY foreign dir, the move-back is skipped and the foreign record stays in the trash", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:v020-r3empty-async"));
    const leaseA = await acquireLock(lock);

    raceControl.armed = true;
    raceControl.lock = lock;
    raceControl.thief = { owner: "thief:B6", fencing: 50, expires: Date.now() + 60_000 };
    raceControl.competitor = { owner: "competitor:C6", fencing: 77, expires: Date.now() + 60_000 };
    raceControl.emptyCompetitor = true;
    try {
      await releaseLock(lock, leaseA);
    } finally {
      raceControl.armed = false;
      raceControl.lock = "";
      raceControl.thief = null;
      raceControl.competitor = null;
      raceControl.emptyCompetitor = false;
    }

    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)).toBeNull();
    const trash = trashDirs(lock);
    expect(trash).toHaveLength(1);
    expect(readLease(trash[0] as string)?.owner).toBe("thief:B6");

    rmSync(trash[0] as string, { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// Adversarial stress: no lost updates, no corruption, no wedge
// ---------------------------------------------------------------------------

describe("v0.20 stress: 64 concurrent updateScene calls — no lost updates, no corruption", () => {
  it("every mutate lands with a unique observed-counter stamp; the scene stays integral", async () => {
    const space = "page:v020-stress-64";
    let scene: Scene = addNode(makeScene(space), "A1", "seed");
    saveScene(scenesDir, scene);

    const N = 64;
    const results = await Promise.allSettled(
      Array.from({ length: N }, (_, i) =>
        updateScene(scenesDir, space, (s) => {
          // Each mutate stamps the node count it observed: if two writers
          // interleave (lost update), two nodes share the same stamp.
          const seen = s.semantic_layer.nodes.length;
          return addNode(s, `W${i + 1}`, `increment-${seen}`);
        }),
      ),
    );

    // No wedge: every operation resolved (none hung, none timed out).
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(0);

    const final = getScene(scenesDir, space);
    // No lost updates: every mutate landed exactly once.
    expect(final.semantic_layer.nodes).toHaveLength(1 + N);
    const stamps = final.semantic_layer.nodes
      .filter((n) => n.key !== "A1")
      .map((n) => n.title);
    expect(new Set(stamps).size).toBe(N);
    expect(stamps.map((t) => Number(t.replace("increment-", ""))).sort((a, b) => a - b)).toEqual(
      Array.from({ length: N }, (_, i) => i + 1),
    );
    // No corruption: referential integrity holds (getScene already asserts
    // it; re-assert explicitly for the pin).
    assertSceneIntegrity(final);
    // The lock was released: no lock directory, no trash residue.
    const lock = documentLockPath(sceneFilePath(scenesDir, space));
    expect(existsSync(lock)).toBe(false);
    expect(trashDirs(lock)).toHaveLength(0);
  }, 120_000);
});

describe("v0.20 stress: acquire/release churn with stale steals — no wedge, no corruption", () => {
  it("every acquire resolves (success or clean timeout) while steals interleave; the scene stays integral", async () => {
    const space = "page:v020-stress-churn";
    saveScene(scenesDir, makeScene(space));
    const sceneFile = sceneFilePath(scenesDir, space);
    const lock = documentLockPath(sceneFile);

    const outcomes: Array<"acquired" | "timeout" | "other"> = [];
    let corruption: unknown = null;
    let stop = false;

    // A background thief: periodically backdates the live lock's lease and
    // mtime so contenders can steal it mid-churn (the >30s-operation state).
    // Hard deadline: the loop must terminate even if `stop` is never set (a
    // writer rejecting, or the test being interrupted) — a dangling setTimeout
    // chain would keep the test worker's event loop alive forever and hang
    // the whole suite (the macOS CI timeout).
    const thiefDeadline = Date.now() + 150_000;
    const thief = (async () => {
      while (!stop && Date.now() < thiefDeadline) {
        await sleep(40);
        try {
          const lease = readLease(lock);
          if (lease !== null) expireLease(lock);
        } catch {
          // lock vanished between read and expire: harmless
        }
      }
    })();

    // 12 writers x 5 rounds: acquire -> (checked probe write) -> release.
    const writers = Array.from({ length: 12 }, (_, w) =>
      (async () => {
        for (let round = 0; round < 5; round++) {
          let lease: LockLease;
          try {
            lease = await acquireLock(lock);
          } catch (error) {
            outcomes.push(
              error instanceof FathomStoreError && (error as FathomStoreError).code === "lock_timeout"
                ? "timeout"
                : "other",
            );
            continue;
          }
          outcomes.push("acquired");
          try {
            // The fencing check must hold for the current holder; a stale
            // holder (stolen mid-round) aborts here — that is the discipline,
            // not a failure.
            assertLockCurrent(lock, lease);
            const probeFile = join(scenesDir, `churn-probe-${w}.json`);
            lockHelpers.writeAtomicChecked(lock, lease, probeFile, { w, round });
          } catch (error) {
            if (!(error instanceof FathomStoreError) || (error as FathomStoreError).code !== "lock_lost") {
              corruption ??= error;
            }
          } finally {
            await releaseLock(lock, lease);
          }
          // Interleave a real scene write so the document is exercised too.
          // A lease stolen mid-write aborts it with the typed lock_lost
          // (the discipline, not a failure); a contended acquire times out
          // cleanly. Anything else is corruption.
          try {
            await updateScene(scenesDir, space, (s) => addNode(s, `C${w * 5 + round + 1}`, `churn-${w}-${round}`));
          } catch (error) {
            if (
              !(error instanceof FathomStoreError) ||
              !((error as FathomStoreError).code === "lock_lost" || (error as FathomStoreError).code === "lock_timeout")
            ) {
              corruption ??= error;
            }
          }
        }
      })(),
    );

    try {
      await Promise.all(writers);
    } finally {
      // The thief always stops: a rejecting writer (e.g. a release that
      // surfaces a typed lock_error) must never leave its loop dangling.
      stop = true;
      await thief;
    }

    // No wedge: every acquire resolved — success or a CLEAN typed timeout.
    expect(corruption).toBeNull();
    expect(outcomes.filter((o) => o === "other")).toHaveLength(0);
    expect(outcomes.length).toBe(60); // 12 writers x 5 rounds

    // No corruption: the scene parses and passes integrity after the churn.
    const final = getScene(scenesDir, space);
    assertSceneIntegrity(final);
    expect(readFileSync(sceneFile, "utf8")).toBeTruthy();
    // JSON.parse never threw inside getScene; the raw file is valid JSON.
    expect(() => JSON.parse(readFileSync(sceneFile, "utf8"))).not.toThrow();

    // No unbounded residue: whatever trash residue the mismatch/restore
    // branch left behind under concurrency (the only place it can fire)
    // is reclaimed by the bounded sweep once it ages past the stale window.
    // Simulate the passage of time (backdate the residue dirs and expire
    // their records), then one acquire triggers the sweep: residue cannot
    // accumulate unbounded.
    for (const dir of trashDirs(lock)) {
      const aged = (Date.now() - 60_000) / 1000;
      utimesSync(dir, aged, aged);
      const residueLease = readLease(dir);
      if (residueLease !== null) {
        writeFileSync(
          join(dir, "owner.json"),
          JSON.stringify({ ...residueLease, expires: Date.now() - 1000 }),
          "utf8",
        );
      }
    }
    const sweepLease = await acquireLock(lock);
    await releaseLock(lock, sweepLease);
    expect(trashDirs(lock)).toHaveLength(0);
  }, 120_000);
});

describe("v0.20 stress: a stale owner never writes after losing the lease", () => {
  it("a lease stolen mid-operation aborts with lock_lost; the scene is byte-identical and the new holder's writes land", async () => {
    const space = "page:v020-stress-stale";
    saveScene(scenesDir, makeScene(space));
    const sceneFile = sceneFilePath(scenesDir, space);
    const lock = documentLockPath(sceneFile);

    for (let round = 0; round < 3; round++) {
      const before = readFileSync(sceneFile, "utf8");
      let thiefLease: LockLease | undefined;
      let error: unknown;
      try {
        await updateScene(scenesDir, space, (s) => {
          // The operation runs long: its lease expires and a thief steals
          // the lock while the mutate is still running.
          thiefLease = ((): LockLease => {
            const lease = readLease(lock);
            if (!lease) throw new Error("no lease to steal");
            writeFileSync(
              join(lock, "owner.json"),
              JSON.stringify({ ...lease, expires: Date.now() - 1000 }),
              "utf8",
            );
            const old = (Date.now() - 60_000) / 1000;
            utimesSync(lock, old, old);
            return acquireLockSync(lock);
          })();
          return addNode(s, `SL${round + 1}`, "should never land");
        });
        expect.unreachable();
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(FathomStoreError);
      expect((error as FathomStoreError).code).toBe("lock_lost");

      // The stale owner's write never landed: byte-identical.
      expect(readFileSync(sceneFile, "utf8")).toBe(before);

      // The ownership-checked release in the aborted operation's finally
      // left the thief's live lock intact (the stale owner never deletes
      // the new holder's lock).
      expect(thiefLease).toBeDefined();
      expect(readLease(lock)?.owner).toBe(thiefLease!.owner);

      // The thief releases, then a fresh writer lands its write.
      releaseLockSync(lock, thiefLease!);
      expect(existsSync(lock)).toBe(false);
      const landed = await updateScene(scenesDir, space, (s) =>
        addNode(s, `TF${round + 1}`, `thief-write-${round}`),
      );
      expect(landed.semantic_layer.nodes.some((n) => n.key === `TF${round + 1}`)).toBe(true);
    }

    // Final state: integral, every thief write landed, no stale write.
    const final = getScene(scenesDir, space);
    assertSceneIntegrity(final);
    expect(final.semantic_layer.nodes.some((n) => n.key?.startsWith("SL"))).toBe(false);
    for (let round = 0; round < 3; round++) {
      expect(final.semantic_layer.nodes.some((n) => n.key === `TF${round + 1}`)).toBe(true);
    }
  }, 120_000);
});

describe("v0.20 stress: multiprocess contention (tolerant)", () => {
  it.runIf(HAS_TSX)(
    "4 child processes x 8 updateScene ops on the same space: no lost updates, no corruption, no lock left behind",
    async () => {
      const space = "page:v020-mp";
      saveScene(scenesDir, makeScene(space));
      const lock = documentLockPath(sceneFilePath(scenesDir, space));

      // Self-contained child script (tsx runs the TS source directly): each
      // child performs OPS read-modify-write updateScene ops, each adding a
      // uniquely-keyed node. Every write must land.
      const childScript = [
        // file: URL, not a raw path: on Windows an absolute path (D:\...) is
        // not a valid ESM specifier (ERR_UNSUPPORTED_ESM_URL_SCHEME).
        `import { updateScene, addElement } from ${JSON.stringify(pathToFileURL(join(CORE_DIR, "src", "index.ts")).href)};`,
        `const HUMAN = { kind: "human", origin: "operator" };`,
        // The parent spawns this via `node --eval 'import(<file-url>)'`: with
        // --eval argv[1] is the first user arg (no entry path); filter
        // "[eval]" for node versions that insert it as a placeholder.
        `const [scenesDir, spaceId, childArg, opsArg] = process.argv.slice(1).filter((a) => a !== "[eval]");`,
        `const child = Number(childArg);`,
        `const ops = Number(opsArg);`,
        `async function main() {`,
        `  for (let i = 0; i < ops; i++) {`,
        `    const key = String.fromCharCode(65 + child) + String(i + 1);`,
        `    await updateScene(scenesDir, spaceId, (s) =>`,
        `      addElement(s, "nodes", {`,
        `        semantic_type: "concept",`,
        `        title: "c" + child + "-op" + i,`,
        `        provenance: HUMAN,`,
        `        key,`,
        `      }),`,
        `    );`,
        `  }`,
        `}`,
        `main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`,
      ].join("\n");
      const childScriptPath = join(scenesDir, "v020-mp-child.mts");
      writeFileSync(childScriptPath, childScript, "utf8");

      const CHILDREN = 4;
      const OPS = 8;
      await Promise.all(
        Array.from({ length: CHILDREN }, (_, c) =>
          execFileAsync(
            process.execPath,
            // Cross-platform ESM entry: on Windows a raw absolute path is not
            // a valid ESM URL (ERR_UNSUPPORTED_ESM_URL_SCHEME), and tsx's
            // resolver rejects a file-URL entry (ERR_MODULE_NOT_FOUND); a
            // dynamic import of the file URL inside --eval works on every OS.
            // cwd stays CORE_DIR so `--import tsx` resolves the tsx package.
            [
              "--import", "tsx",
              "--eval", `import(${JSON.stringify(pathToFileURL(childScriptPath).href)})`,
              scenesDir, space, String(c), String(OPS),
            ],
            { cwd: CORE_DIR, timeout: 90_000 },
          ),
        ),
      );

      const final = getScene(scenesDir, space);
      expect(final.semantic_layer.nodes).toHaveLength(CHILDREN * OPS);
      assertSceneIntegrity(final);
      const titles = final.semantic_layer.nodes.map((n) => n.title).sort();
      const expected = Array.from({ length: CHILDREN }, (_, c) =>
        Array.from({ length: OPS }, (_, i) => `c${c}-op${i}`),
      )
        .flat()
        .sort();
      expect(titles).toEqual(expected);
      // Every writer released its lock: none is left behind.
      expect(existsSync(lock)).toBe(false);
    },
    120_000,
  );
});
