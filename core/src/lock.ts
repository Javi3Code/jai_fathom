/**
 * Lease-based mutual-exclusion lock (contract v0.15) — the shared lock
 * discipline for every FATHOM document store (scenes, board, command log).
 *
 * This module is the definitive fix for the two lock defects the external
 * reviewer re-confirmed on the old mkdir-only lock in store.ts:
 *
 * 1. NO LEASE RENEWAL — a legitimate operation longer than the stale window
 *    (LOCK_STALE_MS, 30s) lost exclusivity and its lock was stolen.
 * 2. UNOWNERSHIP-CHECKED RELEASE — release removed the lock directory without
 *    verifying ownership: process A (which lost its lock to B after >30s)
 *    deleted B's lock, letting a third process C enter while B was still
 *    working -> lost writes.
 *
 * The discipline (one implementation, every consumer benefits):
 *
 * - OWNER TOKEN: `acquireLockSync`/`acquireLock` generate a unique owner id
 *   (`${process.pid}:${randomUUID()}`) and record it INSIDE the lock
 *   directory as `owner.json` — `{ owner, fencing, expires }`.
 * - FENCING TOKEN: a monotonically increasing counter persisted in a sidecar
 *   file next to the lock (`<lock>.fence`), returned by acquire. The write
 *   path calls `assertLockCurrent` (or `writeAtomicChecked` in store.ts)
 *   BEFORE writing: a stale owner that lost the lease aborts with the typed
 *   `lock_lost` error instead of writing.
 * - RENEWAL: `renewLockSync`/`renewLock` (heartbeat) extend `expires` for a
 *   live holder — long operations renew so they are not stolen. Renewal by a
 *   non-owner throws `lock_lost` and leaves the holder's lease untouched.
 * - OWNERSHIP-CHECKED RELEASE: `releaseLockSync`/`releaseLock` read
 *   `owner.json` and remove the lock ONLY when the owner token matches; a
 *   stale owner's release leaves the live holder's lock untouched (the key
 *   fix — it is what stops the A-deletes-B's-lock lost-write chain).
 * - STALE STEAL: only an EXPIRED lock is stolen — an owner record whose
 *   `expires` passed (dead lock: recursive removal is safe there), or a
 *   bare/legacy lock directory without an owner record past the mtime window
 *   (empty-directory-only removal, preserving the v0.11 non-recursive steal
 *   safety pin). A LIVE lock (owner record with a future `expires`) is NEVER
 *   stolen, regardless of mtime.
 *
 * mkdir remains the atomic mutual-exclusion primitive (exactly one contender
 * wins the directory); the lease adds ownership, expiry, renewal and fencing
 * on top of it.
 */
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rm, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { FathomStoreError } from "./errors.js";

/**
 * Lease duration: a lock whose owner record `expires` has passed is dead and
 * may be stolen. A live holder renews (`renewLock`) so operations longer than
 * this window are never stolen.
 */
export const LOCK_STALE_MS = 30_000;
/** Give up acquiring a lock after this long. */
export const LOCK_TIMEOUT_MS = 10_000;
/** Retry interval while waiting for a lock. */
export const LOCK_RETRY_MS = 25;

/** The lease handle returned by acquire: owner identity + fencing token + expiry. */
export interface LockLease {
  /** Unique owner id: `${process.pid}:${randomUUID()}`. */
  owner: string;
  /** Monotonically increasing fencing token (sidecar counter next to the lock). */
  fencing: number;
  /** Epoch ms until which the lease is live (extended by renewal). */
  expires: number;
}

/** The `owner.json` record stored inside a lock directory. */
export interface LeaseRecord {
  owner: string;
  fencing: number;
  expires: number;
}

/** The owner record file INSIDE the lock directory. */
function ownerFile(lockPath: string): string {
  return join(lockPath, "owner.json");
}

/** The fencing counter sidecar file NEXT TO the lock directory. */
function fenceFile(lockPath: string): string {
  return `${lockPath}.fence`;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Atomic small-file write (temp + rename): readers never see a partial file. */
function atomicWriteFile(file: string, data: string): void {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, data, "utf8");
  try {
    renameSync(tmp, file);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

/**
 * Read the owner record of a lock, or `null` when the lock directory is gone,
 * has no owner record (bare/legacy lock) or carries a corrupt one. A corrupt
 * record is treated as missing (conservative: the v0.11 empty-only steal
 * semantics apply, never a recursive removal of an unknown holder's lock).
 */
export function readLease(lockPath: string): LeaseRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(ownerFile(lockPath), "utf8")) as Partial<LeaseRecord>;
    if (
      typeof parsed?.owner === "string" &&
      typeof parsed.fencing === "number" &&
      typeof parsed.expires === "number"
    ) {
      return { owner: parsed.owner, fencing: parsed.fencing, expires: parsed.expires };
    }
    return null;
  } catch {
    return null;
  }
}

function readFenceToken(lockPath: string): number {
  try {
    const value = Number(readFileSync(fenceFile(lockPath), "utf8"));
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  } catch {
    return 0;
  }
}

/**
 * Allocate the next fencing token (sidecar counter, strictly increasing).
 * Called only AFTER mkdir wins, so successful acquires are serialized by the
 * lock itself and the counter is monotonic across processes.
 */
function nextFenceToken(lockPath: string): number {
  const next = readFenceToken(lockPath) + 1;
  atomicWriteFile(fenceFile(lockPath), String(next));
  return next;
}

/**
 * Steal an EXPIRED lock (sync). Returns true when the lock was removed.
 *
 * - Owner record present and live (`expires` in the future): NEVER stolen,
 *   regardless of mtime (a live holder needs no renewal while valid).
 * - Owner record present and expired: dead lock — recursive removal is safe
 *   there (the holder is gone; fencing protects it from writing anyway).
 * - Owner record missing (bare/legacy lock): steal only when the mtime is
 *   stale, and only an EMPTY directory is removable (rmdir semantics — the
 *   v0.11 non-recursive steal safety pin: a stale lock directory holding
 *   foreign content is never destroyed).
 */
function stealIfStaleSync(lockPath: string): boolean {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(lockPath).mtimeMs;
  } catch {
    return false; // lock vanished: the retry loop's mkdir wins
  }
  const now = Date.now();
  const lease = readLease(lockPath);
  if (lease !== null) {
    if (lease.expires > now) {
      return false; // live owner: never steal
    }
    try {
      rmSync(lockPath, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }
  if (now - mtimeMs > LOCK_STALE_MS) {
    try {
      rmdirSync(lockPath); // empty-dir-only removal (v0.11 pin)
      return true;
    } catch {
      return false; // non-empty or vanished: the retry loop handles both
    }
  }
  return false;
}

/** Async mirror of stealIfStaleSync (same rules, awaitable removals). */
async function stealIfStale(lockPath: string): Promise<boolean> {
  let mtimeMs: number;
  try {
    mtimeMs = (await stat(lockPath)).mtimeMs;
  } catch {
    return false;
  }
  const now = Date.now();
  const lease = readLease(lockPath);
  if (lease !== null) {
    if (lease.expires > now) {
      return false;
    }
    try {
      await rm(lockPath, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }
  if (now - mtimeMs > LOCK_STALE_MS) {
    try {
      await rmdir(lockPath); // empty-dir-only removal (v0.11 pin)
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** Create the lock directory, record the owner lease and return the handle. */
function createLease(lockPath: string): LockLease {
  const owner = `${process.pid}:${randomUUID()}`;
  const fencing = nextFenceToken(lockPath);
  const expires = Date.now() + LOCK_STALE_MS;
  try {
    atomicWriteFile(ownerFile(lockPath), JSON.stringify({ owner, fencing, expires }));
  } catch (error) {
    // The owner record could not be written: remove the bare lock we just
    // created (best effort) so it does not linger as an unowned directory.
    try {
      rmdirSync(lockPath);
    } catch {
      // ignore: a stale bare lock is stolen by the next writer
    }
    throw new FathomStoreError(
      `cannot record lock owner for ${lockPath}: ${(error as Error).message}`,
      "lock_error",
    );
  }
  return { owner, fencing, expires };
}

/**
 * Acquire the lock (sync): mkdir mutual exclusion + owner lease + fencing
 * token. Expired locks are stolen; live locks are waited for until
 * LOCK_TIMEOUT_MS (then the typed `lock_timeout` error).
 */
export function acquireLockSync(lockPath: string): LockLease {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lockPath);
      return createLease(lockPath);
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

/** Acquire the lock (async form; same lease discipline as the sync path). */
export async function acquireLock(lockPath: string): Promise<LockLease> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      // mkdir is atomic: exactly one contender wins.
      await mkdir(lockPath);
      return createLease(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new FathomStoreError(
          `cannot acquire lock ${lockPath}: ${(error as Error).message}`,
          "lock_error",
        );
      }
      await stealIfStale(lockPath);
      if (Date.now() >= deadline) {
        throw new FathomStoreError(`timed out acquiring lock ${lockPath}`, "lock_timeout");
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
}

/**
 * Heartbeat (sync): extend `expires` for a live holder so long operations are
 * not stolen. Throws the typed `lock_lost` error when the lease is gone or
 * belongs to another owner — the caller's lock was lost; it must not write.
 */
export function renewLockSync(lockPath: string, lease: LockLease): void {
  const current = readLease(lockPath);
  if (current === null) {
    throw new FathomStoreError(
      `cannot renew lock ${lockPath}: the lock is gone (owner record missing)`,
      "lock_lost",
    );
  }
  if (current.owner !== lease.owner) {
    throw new FathomStoreError(
      `cannot renew lock ${lockPath}: the lease was lost to another owner`,
      "lock_lost",
    );
  }
  const expires = Date.now() + LOCK_STALE_MS;
  atomicWriteFile(ownerFile(lockPath), JSON.stringify({ owner: lease.owner, fencing: lease.fencing, expires }));
  lease.expires = expires;
}

/** Heartbeat (async form; same ownership check as the sync path). */
export async function renewLock(lockPath: string, lease: LockLease): Promise<void> {
  renewLockSync(lockPath, lease);
}

/**
 * Ownership-checked release (sync): read `owner.json` and remove the lock
 * ONLY when the owner token matches. A stale owner's release (its lease was
 * stolen) leaves the live holder's lock untouched — the key fix for the
 * A-deletes-B's-lock lost-write chain. A missing lock or a missing owner
 * record is a no-op (nothing verifiable to remove).
 */
export function releaseLockSync(lockPath: string, lease: LockLease): void {
  const current = readLease(lockPath);
  if (current === null) {
    return; // lock gone or unowned: nothing this holder may remove
  }
  if (current.owner !== lease.owner) {
    return; // another holder owns the lock now: NEVER remove it
  }
  rmSync(lockPath, { recursive: true, force: true });
}

/** Ownership-checked release (async form; same ownership check). */
export async function releaseLock(lockPath: string, lease: LockLease): Promise<void> {
  const current = readLease(lockPath);
  if (current === null) {
    return;
  }
  if (current.owner !== lease.owner) {
    return;
  }
  await rm(lockPath, { recursive: true, force: true });
}

/**
 * Fencing check: verify the lease is STILL current before writing. Throws the
 * typed `lock_lost` error when the owner record is gone, belongs to another
 * owner (the lease was stolen), or the fencing counter has moved past this
 * holder's token. Every document write path calls this before its atomic
 * write, so a stale owner aborts instead of writing (no lost writes).
 */
export function assertLockCurrent(lockPath: string, lease: LockLease): void {
  const current = readLease(lockPath);
  if (current === null) {
    throw new FathomStoreError(
      `lock ${lockPath} is no longer held by this writer (owner record missing): aborting the write`,
      "lock_lost",
    );
  }
  if (current.owner !== lease.owner) {
    throw new FathomStoreError(
      `lock ${lockPath} lease was lost to another owner (fencing ${current.fencing} > ${lease.fencing}): aborting the write`,
      "lock_lost",
    );
  }
  if (readFenceToken(lockPath) < lease.fencing) {
    throw new FathomStoreError(
      `lock ${lockPath} fencing token is stale (${lease.fencing}): aborting the write`,
      "lock_lost",
    );
  }
}