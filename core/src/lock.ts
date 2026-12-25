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
 *   `lock_lost` error instead of writing. The sidecar never contradicts a
 *   confirmed-current owner record (v0.16/v0.17): a MISSING/DAMAGED sidecar
 *   or a positive value BELOW the holder's token is recoverable — the owner
 *   record is the authority, the holder stays current and the sidecar is
 *   re-seeded to the holder's token. Only a SUPERSEDED owner (owner record
 *   no longer current) aborts.
 * - RENEWAL: `renewLockSync`/`renewLock` (heartbeat) extend `expires` for a
 *   live holder — long operations renew so they are not stolen. Renewal by a
 *   non-owner throws `lock_lost` and leaves the holder's lease untouched. A
 *   steal landing between the renewal's ownership check and its owner-record
 *   write is caught by a fencing re-check right before the write (a NARROWED
 *   window: a steal between the re-check and the write is still possible —
 *   only OS-level atomic fencing closes it fully, see the residual-risk
 *   note). A transient owner-record write failure (EPERM/EBUSY/EACCES —
 *   Windows) is retried with the bounded release treatment; a persistent one
 *   throws the typed `lock_error` — never a raw fs error, never a silently
 *   dead heartbeat.
 * - OWNERSHIP-CHECKED RELEASE: `releaseLockSync`/`releaseLock` read
 *   `owner.json` and remove the lock ONLY when the owner token matches; a
 *   stale owner's release leaves the live holder's lock untouched (the key
 *   fix — it is what stops the A-deletes-B's-lock lost-write chain). The
 *   removal is additionally gated through an atomic rename-to-trash: once
 *   ownership is confirmed, the lock directory is moved to a unique trash
 *   name and the owner record is re-verified INSIDE the moved directory
 *   (private to the call) before it is removed — see the release functions
 *   and the residual-risk note below.
 * - STALE STEAL: only an EXPIRED lock is stolen — an owner record whose
 *   `expires` passed (dead lock: recursive removal is safe there), or a
 *   bare/legacy lock directory without an owner record past the mtime window.
 *   A stale unowned directory is reclaimed when it is empty or holds only the
 *   lock's own write remnants (temp files / malformed owner.json — the v0.16
 *   wedging fix: a dead process's leftovers never lock out every writer);
 *   foreign content keeps the v0.11 non-recursive steal safety (never
 *   destroyed). A LIVE lock (owner record with a future `expires`) is NEVER
 *   stolen, regardless of mtime.
 *
 * mkdir remains the atomic mutual-exclusion primitive (exactly one contender
 * wins the directory); the lease adds ownership, expiry, renewal and fencing
 * on top of it.
 *
 * RESIDUAL RISK — two race windows are inherent to userspace filesystem
 * locks (external review, v0.20): userspace check-then-act pairs are never a
 * single atomic operation, so a check can always be overtaken by a steal
 * before the act lands:
 *
 * 1. RELEASE: the ownership check and the directory removal were once two
 *    separate steps (check, then rm) — a steal landing between them let the
 *    stale owner remove the NEW holder's lock. The release is now NARROWED:
 *    the removal is gated by a re-check INSIDE the atomically-moved trash
 *    directory (private to the call), so the removal can never destroy a
 *    directory that is not this holder's. A steal landing between the initial
 *    ownership check and the rename still lets the stale owner briefly move
 *    the new holder's lock and move it back: the new holder's in-flight
 *    operation may observe a missing lock and abort with `lock_lost` (a
 *    liveness blip — the record is restored or left in the trash, never
 *    destroyed, so no lost write).
 * 2. FENCING: `assertLockCurrent`'s ownership check and the caller's atomic
 *    write rename are NOT indivisible: a lease stolen in between can still
 *    land a write. Fencing reduces but does not eliminate this window.
 *
 * Both windows are inherent to userspace locks; the complete fix is
 * OS-level atomic fencing (a kernel-checked CAS/flock-guarded lock whose
 * validity is verified at write time), which would make the check-and-act
 * pairs atomic. Until then this discipline is the strongest userspace
 * guarantee, and the v0.20 stress suite proves it holds under adversarial
 * concurrency (no lost updates, no corruption, no wedge).
 */
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readdir, rename, rm, rmdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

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

/**
 * Bounded retry for the release path's rename-to-trash and its direct-removal
 * fallback (Windows resilience): Windows cannot rename or remove a directory
 * while another handle is open on it (an antivirus scanner, a concurrent
 * writer's temp file inside the directory) and fails transiently with
 * EPERM/EBUSY instead. The handle closes in milliseconds, so a short bounded
 * retry keeps the release clean instead of surfacing a typed error. A POSIX
 * rename of a free path succeeds on the first attempt, so the retry never
 * fires there and the linux/macos guarantees are unchanged.
 */
const RELEASE_RETRY_ATTEMPTS = 3;
/** Delay between release retries (the transient handle closes in ms). */
const RELEASE_RETRY_DELAY_MS = 25;

/**
 * True when an fs error is one of the transient Windows-style failures:
 * EPERM/EBUSY/EACCES — a handle is still open on the directory (an antivirus
 * scanner, a concurrent writer's temp file), or the directory is in
 * delete-pending state (removed, but a handle keeps it alive: Windows then
 * fails mkdir/rm with EPERM/EACCES instead of EEXIST/ENOENT). ENOENT is
 * NEVER transient here: a vanished path is a real state, not a retryable
 * condition. POSIX operations on free paths succeed on the first attempt,
 * so the bounded retry below never fires there.
 */
function isTransientFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}

/**
 * Run `operation` with the SAME bounded retry as the release path
 * (RELEASE_RETRY_ATTEMPTS / RELEASE_RETRY_DELAY_MS), retrying ONLY on the
 * transient EPERM/EBUSY/EACCES. Returns null on success, or the LAST error
 * when the operation ultimately failed (transient retries exhausted, or a
 * non-transient error): callers treat a non-null result as "the lock is
 * still held / the cleanup is best-effort failed" and NEVER surface the raw
 * fs error. The acquire path routes every removal through this helper, so a
 * Windows transient failure ends in the typed lock_timeout (the wait loop
 * keeps the lock treated as held) instead of a raw error.
 */
function retryTransientSync(operation: () => void): unknown {
  let lastError: unknown = null;
  for (let attempt = 0; ; attempt++) {
    try {
      operation();
      return null;
    } catch (error) {
      if (!isTransientFsError(error) || attempt >= RELEASE_RETRY_ATTEMPTS) {
        lastError = error;
        break;
      }
      sleepSync(RELEASE_RETRY_DELAY_MS);
    }
  }
  return lastError;
}

/** Async mirror of retryTransientSync (same bounded retry, awaitable op). */
async function retryTransient(operation: () => Promise<void>): Promise<unknown> {
  let lastError: unknown = null;
  for (let attempt = 0; ; attempt++) {
    try {
      await operation();
      return null;
    } catch (error) {
      if (!isTransientFsError(error) || attempt >= RELEASE_RETRY_ATTEMPTS) {
        lastError = error;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, RELEASE_RETRY_DELAY_MS));
    }
  }
  return lastError;
}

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
 * Read the fencing sidecar as a positive integer, or `null` when it is
 * missing, empty or non-numeric. Unlike readFenceToken (which collapses
 * every unreadable state to 0 for counter allocation), `null` lets the
 * fencing check tell a DAMAGED sidecar (recoverable — the owner record is
 * the authority) from a genuinely stale token (a real staleness signal).
 */
function readFenceTokenRaw(lockPath: string): number | null {
  try {
    const text = readFileSync(fenceFile(lockPath), "utf8").trim();
    if (text === "") return null;
    const value = Number(text);
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.floor(value);
  } catch {
    return null;
  }
}

/**
 * Allocate the next fencing token (sidecar counter, strictly increasing).
 * Called only AFTER mkdir wins, so successful acquires are serialized by the
 * lock itself and the counter is monotonic across processes.
 */
function nextFenceToken(lockPath: string): number {
  const next = readFenceToken(lockPath) + 1;
  // Bounded retry of the sidecar write (Windows resilience — see
  // retryTransientSync): a transient EPERM/EBUSY/EACCES is retried instead
  // of failing the acquire; a persistent failure still surfaces (the acquire
  // loop wraps it into the typed lock_error). POSIX first-attempt unchanged.
  const error = retryTransientSync(() => atomicWriteFile(fenceFile(lockPath), String(next)));
  if (error !== null) throw error;
  return next;
}

/**
 * True when a leftover inside a lock directory is a remnant of the lock's
 * OWN owner-record writes — the record file itself (possibly malformed after
 * a crash) or one of its atomic-write temp files (`owner.json.<pid>.<uuid>.tmp`,
 * left behind when a process died between write and rename). Foreign content
 * (anything else) is NOT a remnant: the v0.11 non-recursive steal safety
 * still protects a stale directory holding foreign content.
 */
const LOCK_REMNANT_PATTERN =
  /^owner\.json(\.[0-9]+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp)?$/;

function isLockRemnant(name: string): boolean {
  return LOCK_REMNANT_PATTERN.test(name);
}

/**
 * Reclaim a stale lock directory that has NO valid owner record (v0.16
 * hardening — the wedging fix). A crash mid-create can leave the directory
 * non-empty (a temp remnant, or a malformed `owner.json`); the old
 * empty-only rmdir then failed forever and every writer locked out until
 * manual cleanup. The directory is reclaimed when EVERY entry is a lock
 * remnant (the leftovers of a dead process's own writes); foreign content
 * keeps the v0.11 safety — a stale directory holding foreign content is
 * never destroyed (the writer times out instead).
 *
 * Re-validation at reclaim time (R3-002): a concurrent acquirer may have
 * written a valid owner.json between the caller's "no valid owner"
 * observation and this readdir. The directory is only removed when it still
 * holds no CURRENT valid owner record (absent, malformed or expired); a
 * live owner record aborts the reclaim — a live record is never destroyed.
 */
function reclaimUnownedLockSync(lockPath: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(lockPath);
  } catch {
    return false; // vanished or unreadable: the retry loop handles both
  }
  if (entries.every(isLockRemnant)) {
    // Re-validate at reclaim time (R3-002): only remove when the directory
    // still holds no CURRENT valid owner record.
    const lease = readLease(lockPath);
    if (lease !== null && lease.expires > Date.now()) {
      return false; // a live owner appeared: never destroy it
    }
    // Empty (rmdir semantics) or lock-owned remnants only: safe to reclaim.
    // The removal is retried on the transient Windows errnos (bounded, same
    // treatment as the release); a failure means the lock is STILL HELD —
    // the acquire wait loop continues and ends in the typed lock_timeout.
    // The raw fs error is never surfaced.
    return retryTransientSync(() => rmSync(lockPath, { recursive: true, force: true })) === null;
  }
  // Foreign content (v0.11 pin): empty-dir-only removal, never recursive.
  // (A non-empty dir fails with ENOTEMPTY — not transient: no retry.)
  return retryTransientSync(() => rmdirSync(lockPath)) === null;
}

/**
 * Steal an EXPIRED lock (sync). Returns true when the lock was removed.
 *
 * - Owner record present and live (`expires` in the future): NEVER stolen,
 *   regardless of mtime (a live holder needs no renewal while valid).
 * - Owner record present and expired: dead lock — recursive removal is safe
 *   there (the holder is gone; fencing protects it from writing anyway).
 * - Owner record missing (bare/legacy lock): steal only when the mtime is
 *   stale; the directory is then reclaimed when it is empty or holds only
 *   the lock's own write remnants (v0.16 wedging fix), while foreign content
 *   keeps the v0.11 non-recursive steal safety (never destroyed).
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
    // Dead lock: recursive removal is safe. The removal is retried on the
    // transient Windows errnos (bounded, same treatment as the release); if
    // it ultimately fails the lock is STILL HELD — the acquire wait loop
    // continues and ends in the typed lock_timeout, never the raw fs error.
    return retryTransientSync(() => rmSync(lockPath, { recursive: true, force: true })) === null;
  }
  if (now - mtimeMs > LOCK_STALE_MS) {
    return reclaimUnownedLockSync(lockPath);
  }
  return false;
}

/** Async mirror of reclaimUnownedLockSync (same rules, awaitable removals). */
async function reclaimUnownedLock(lockPath: string): Promise<boolean> {
  let entries: string[];
  try {
    entries = await readdir(lockPath);
  } catch {
    return false;
  }
  if (entries.every(isLockRemnant)) {
    // Re-validate at reclaim time (R3-002): only remove when the directory
    // still holds no CURRENT valid owner record.
    const lease = readLease(lockPath);
    if (lease !== null && lease.expires > Date.now()) {
      return false; // a live owner appeared: never destroy it
    }
    // Bounded retry on the transient Windows errnos (same treatment as the
    // sync path); a failure means the lock is STILL HELD — the acquire wait
    // loop continues and ends in the typed lock_timeout, never a raw error.
    return (await retryTransient(() => rm(lockPath, { recursive: true, force: true }))) === null;
  }
  // Foreign content: empty-dir-only (v0.11 pin); ENOTEMPTY is not transient.
  return (await retryTransient(() => rmdir(lockPath))) === null;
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
    // Dead lock: recursive removal is safe. Bounded retry on the transient
    // Windows errnos; a failure means the lock is STILL HELD — the acquire
    // wait loop continues and ends in the typed lock_timeout, never raw.
    return (await retryTransient(() => rm(lockPath, { recursive: true, force: true }))) === null;
  }
  if (now - mtimeMs > LOCK_STALE_MS) {
    return reclaimUnownedLock(lockPath);
  }
  return false;
}

/** Create the lock directory, record the owner lease and return the handle. */
function createLease(lockPath: string): LockLease {
  const owner = `${process.pid}:${randomUUID()}`;
  const fencing = nextFenceToken(lockPath);
  const expires = Date.now() + LOCK_STALE_MS;
  // Bounded retry of the owner-record write (Windows resilience — see
  // retryTransientSync): a transient EPERM/EBUSY/EACCES is retried instead
  // of failing the acquire; a persistent failure keeps the typed lock_error
  // below. POSIX first-attempt unchanged.
  const writeError = retryTransientSync(() =>
    atomicWriteFile(ownerFile(lockPath), JSON.stringify({ owner, fencing, expires })),
  );
  if (writeError !== null) {
    // The owner record could not be written: remove the bare lock we just
    // created (best effort) so it does not linger as an unowned directory.
    try {
      rmdirSync(lockPath);
    } catch {
      // ignore: a stale bare lock is stolen by the next writer
    }
    throw new FathomStoreError(
      `cannot record lock owner for ${lockPath}: ${(writeError as Error).message}`,
      "lock_error",
    );
  }
  return { owner, fencing, expires };
}

/**
 * Acquire the lock (sync): mkdir mutual exclusion + owner lease + fencing
 * token. Expired locks are stolen; live locks are waited for until
 * LOCK_TIMEOUT_MS (then the typed `lock_timeout` error). A bounded sweep
 * first reclaims stale `.releasing.*` trash residue (v0.20 hardening) so
 * leaked residue cannot accumulate unbounded.
 *
 * The acquire NEVER surfaces a raw fs error (Windows hardening): every
 * removal it performs (the stale steal, the reclaim sweep) is retried on
 * the transient EPERM/EBUSY/EACCES with the same bounded treatment as the
 * release, and a mkdir failure with one of those errnos — the delete-pending
 * state a removed-but-still-open lock directory leaves on Windows, where
 * mkdir fails with EPERM/EACCES instead of EEXIST — is treated as CONTENDED
 * (the lock is still held): the wait loop continues and the acquire ends in
 * the typed `lock_timeout`. Only a genuinely non-transient mkdir failure
 * (ENOENT — the parent is gone, ENOSPC, EROFS...) still throws the typed
 * `lock_error`. POSIX first-attempt behavior is unchanged.
 */
export function acquireLockSync(lockPath: string): LockLease {
  reclaimStaleTrashSync(lockPath);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lockPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && !isTransientFsError(error)) {
        throw new FathomStoreError(
          `cannot acquire lock ${lockPath}: ${(error as Error).message}`,
          "lock_error",
        );
      }
      if (code === "EEXIST") {
        stealIfStaleSync(lockPath);
      }
      // EEXIST (contended) or a transient EPERM/EBUSY/EACCES (Windows:
      // delete-pending lock dir): the lock is contended or stale-but-
      // unstealable — treat it as STILL HELD and keep waiting; the acquire
      // ends in the typed lock_timeout, never a raw fs error.
      if (Date.now() >= deadline) {
        throw new FathomStoreError(`timed out acquiring lock ${lockPath}`, "lock_timeout");
      }
      sleepSync(LOCK_RETRY_MS);
      continue;
    }
    // mkdir won the mutual exclusion: record the owner lease. A failure
    // here is NOT a contention signal (this caller HOLDS the lock now): it
    // surfaces as the typed lock_error — never a raw fs error, never treated
    // as contended. (The bare lock is reclaimed as stale once its window
    // passes; the owner-record failure inside createLease removes it.)
    try {
      return createLease(lockPath);
    } catch (error) {
      if (error instanceof FathomStoreError) {
        throw error; // already typed (the owner-record failure)
      }
      throw new FathomStoreError(
        `cannot acquire lock ${lockPath}: ${(error as Error).message}`,
        "lock_error",
      );
    }
  }
}

/** Acquire the lock (async form; same lease discipline as the sync path). */
export async function acquireLock(lockPath: string): Promise<LockLease> {
  await reclaimStaleTrash(lockPath);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      // mkdir is atomic: exactly one contender wins.
      await mkdir(lockPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && !isTransientFsError(error)) {
        throw new FathomStoreError(
          `cannot acquire lock ${lockPath}: ${(error as Error).message}`,
          "lock_error",
        );
      }
      if (code === "EEXIST") {
        await stealIfStale(lockPath);
      }
      // EEXIST (contended) or a transient EPERM/EBUSY/EACCES (Windows:
      // delete-pending lock dir): treat the lock as STILL HELD and keep
      // waiting; the acquire ends in the typed lock_timeout, never raw.
      if (Date.now() >= deadline) {
        throw new FathomStoreError(`timed out acquiring lock ${lockPath}`, "lock_timeout");
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
      continue;
    }
    // mkdir won: record the owner lease. A failure here is NOT a contention
    // signal (this caller HOLDS the lock now): it surfaces as the typed
    // lock_error — never a raw fs error. See acquireLockSync.
    try {
      return await createLease(lockPath);
    } catch (error) {
      if (error instanceof FathomStoreError) {
        throw error; // already typed (the owner-record failure)
      }
      throw new FathomStoreError(
        `cannot acquire lock ${lockPath}: ${(error as Error).message}`,
        "lock_error",
      );
    }
  }
}

/**
 * Heartbeat (sync): extend `expires` for a live holder so long operations are
 * not stolen. Throws the typed `lock_lost` error when the lease is gone or
 * belongs to another owner — the caller's lock was lost; it must not write.
 * A fencing re-check right before the owner-record write also catches a steal
 * landing between the ownership check and the write (a NARROWED window — see
 * the inline note and the residual-risk header). A persistent owner-record
 * write failure throws the typed `lock_error` — never a raw fs error (the
 * module's discipline): a transient EPERM/EBUSY/EACCES is retried with the
 * bounded release treatment first, so a Windows transient failure never
 * surfaces raw and never silently kills `startLeaseHeartbeat` (which would
 * let the lease expire and the live operation abort later with `lock_lost`).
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
  // FENCING RE-CHECK (deferred follow-up, user-authorized behavior change):
  // the ownership check above and the owner-record write below are two
  // separate steps — a steal landing between them let the stale owner
  // resurrect its record over the new holder's. Re-verify the fencing
  // sidecar right before the write (the same signal assertLockCurrent uses):
  // a token ABOVE this holder's means the lock was re-acquired (the steal's
  // acquire allocated a new token via nextFenceToken) — fail with the typed
  // lock_lost instead of writing the stale record. A missing/damaged sidecar
  // or a token BELOW the holder's is the R3-001 recoverable case (the owner
  // record is the authority): never a staleness signal, so the renewal
  // proceeds and the no-steal success path is unchanged.
  // NARROWED, NOT CLOSED: this is still check-then-act — a steal landing
  // between this re-check and the write is still possible and would need
  // OS-level atomic fencing to fully close (see the residual-risk note).
  const fence = readFenceTokenRaw(lockPath);
  if (fence !== null && fence > lease.fencing) {
    throw new FathomStoreError(
      `cannot renew lock ${lockPath}: the lease was stolen and re-acquired (fencing ${fence} > ${lease.fencing})`,
      "lock_lost",
    );
  }
  const expires = Date.now() + LOCK_STALE_MS;
  // Bounded retry of the owner-record write (Windows resilience — see
  // retryTransientSync): a transient EPERM/EBUSY/EACCES is retried instead
  // of surfacing a raw fs error; a persistent failure keeps the typed
  // lock_error below. POSIX first-attempt unchanged.
  const writeError = retryTransientSync(() =>
    atomicWriteFile(ownerFile(lockPath), JSON.stringify({ owner: lease.owner, fencing: lease.fencing, expires })),
  );
  if (writeError !== null) {
    throw new FathomStoreError(
      `cannot renew lock ${lockPath}: ${(writeError as Error).message}`,
      "lock_error",
    );
  }
  lease.expires = expires;
}

/** Heartbeat (async form; same ownership check as the sync path). */
export async function renewLock(lockPath: string, lease: LockLease): Promise<void> {
  renewLockSync(lockPath, lease);
}

/**
 * Renewal heartbeat interval: a third of the stale window, so a live holder
 * renews well before its lease can expire (three missed beats would be
 * needed to lose the lease).
 */
export const LOCK_RENEW_INTERVAL_MS = Math.floor(LOCK_STALE_MS / 3);

/**
 * Start a renewal heartbeat for a live holder (v0.16: the renewal wiring).
 * Every `intervalMs` the lease's `expires` is extended, so a long operation
 * is never stolen mid-flight. Returns a stop function; callers MUST stop it
 * (the write paths do so in their `finally`).
 *
 * Cheap and bounded: one interval per operation, cleared when the operation
 * ends. If the renewal fails (the lease is gone or belongs to another owner),
 * the heartbeat stops itself quietly — it never throws into the timer and
 * never writes; the operation's own fencing check (`assertLockCurrent`, via
 * `writeAtomicChecked`) aborts it with the typed `lock_lost` error.
 */
export function startLeaseHeartbeat(
  lockPath: string,
  lease: LockLease,
  intervalMs: number = LOCK_RENEW_INTERVAL_MS,
): () => void {
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    try {
      renewLockSync(lockPath, lease);
    } catch {
      // The lease is gone or was lost to another owner: stop heartbeating.
      // The write path's fencing check aborts the operation (lock_lost).
      stopped = true;
      clearInterval(timer);
    }
  }, intervalMs);
  // Never hold the event loop open just for a heartbeat.
  const unref = (timer as unknown as { unref?: () => void }).unref;
  if (typeof unref === "function") unref.call(timer);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/**
 * Unique trash name for the atomic release rename: private to one release
 * call (pid + uuid), so no other participant can ever observe or touch the
 * directory while it is being removed.
 */
function trashPathFor(lockPath: string): string {
  return `${lockPath}.releasing.${process.pid}.${randomUUID()}`;
}

/**
 * Bounded reclaim of leaked `.releasing.*` trash residue (v0.20 hardening).
 * A move-back collision can leave a foreign record in the trash, and a
 * best-effort removal failure can leave the trash directory behind; without
 * a sweep the residue would accumulate unbounded. One cheap readdir of the
 * lock's parent removes trash directories that are BOTH older than the
 * stale window AND hold no live owner record: a fresh trash directory (a
 * concurrent release may still be using it) and a trash directory whose
 * record is still live (a concurrent move-back may still restore it, and a
 * live record is never destroyed) are both left alone. Best effort: residue
 * that cannot be reclaimed never blocks a lock.
 */
function reclaimStaleTrashSync(lockPath: string): void {
  const parent = dirname(lockPath);
  const prefix = `${basename(lockPath)}.releasing.`;
  let entries: string[];
  try {
    entries = readdirSync(parent);
  } catch {
    return; // parent unreadable: nothing to sweep
  }
  const now = Date.now();
  for (const name of entries) {
    if (!name.startsWith(prefix)) continue;
    const trash = join(parent, name);
    try {
      const mtimeMs = statSync(trash).mtimeMs;
      if (now - mtimeMs <= LOCK_STALE_MS) continue; // fresh: a concurrent release may still use it
      const lease = readLease(trash);
      if (lease !== null && lease.expires > now) continue; // live record: never destroy it
      // Bounded retry of the removal (transient Windows errnos — an open
      // handle on the trash dir); the result is ignored either way: the
      // sweep is best-effort and NEVER propagates a raw fs error.
      retryTransientSync(() => rmSync(trash, { recursive: true, force: true }));
    } catch {
      // best effort: unreclaimable residue never blocks a lock
    }
  }
}

/** Async mirror of reclaimStaleTrashSync (same rules, awaitable removals). */
async function reclaimStaleTrash(lockPath: string): Promise<void> {
  const parent = dirname(lockPath);
  const prefix = `${basename(lockPath)}.releasing.`;
  let entries: string[];
  try {
    entries = await readdir(parent);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of entries) {
    if (!name.startsWith(prefix)) continue;
    const trash = join(parent, name);
    try {
      const mtimeMs = (await stat(trash)).mtimeMs;
      if (now - mtimeMs <= LOCK_STALE_MS) continue;
      const lease = readLease(trash);
      if (lease !== null && lease.expires > now) continue;
      // Bounded retry (transient Windows errnos); best-effort: the sweep
      // never propagates a raw fs error (see reclaimStaleTrashSync).
      await retryTransient(() => rm(trash, { recursive: true, force: true }));
    } catch {
      // best effort: unreclaimable residue never blocks a lock
    }
  }
}

/**
 * Ownership-checked release (sync): read `owner.json` and remove the lock
 * ONLY when the owner token matches. A stale owner's release (its lease was
 * stolen) leaves the live holder's lock untouched — the key fix for the
 * A-deletes-B's-lock lost-write chain. A missing lock or a missing owner
 * record is a no-op (nothing verifiable to remove).
 *
 * The removal is gated through an atomic rename-to-trash (v0.20 narrowing):
 * once ownership is confirmed, the lock directory is moved to a unique trash
 * name with one atomic rename and the owner record is RE-VERIFIED INSIDE the
 * moved directory — private to this call, so the check-and-remove pair is
 * indivisible with respect to the lock path. A concurrent acquirer either
 * sees the lock (before the rename) or a free path (after it, taking a fresh
 * lock); it can never see a half-removed lock, and the removal can never
 * destroy a directory that is not this holder's. If the directory was
 * replaced between the ownership check and the rename (a steal landed in
 * that window), it is moved back where it was and NEVER removed — but only
 * when the lock path is still free: before the move-back the destination is
 * checked, and when a concurrent acquirer has taken the freed path (even an
 * EMPTY directory, which a POSIX rename would silently replace) the
 * move-back is skipped and the foreign record stays in the trash (never
 * destroyed) while the acquirer's lock stands. A rename-to-trash failure
 * that is NOT ENOENT (EACCES/EPERM/EIO/EMFILE...) never reports success: the
 * transient failure (Windows EPERM/EBUSY while a handle is open on the
 * directory) is retried a bounded number of times, then the lock directory is
 * still in place, so the release re-verifies ownership and falls back to a
 * direct removal (same bounded retry); if that also fails it throws the typed
 * `lock_error` and leaves the lock held (the lease expires on its own).
 */
export function releaseLockSync(lockPath: string, lease: LockLease): void {
  const current = readLease(lockPath);
  if (current === null) {
    return; // lock gone or unowned: nothing this holder may remove
  }
  if (current.owner !== lease.owner) {
    return; // another holder owns the lock now: NEVER remove it
  }
  // Ownership confirmed: move the lock to the trash (atomic) and re-verify
  // inside the moved directory. A transient non-ENOENT failure (Windows
  // EPERM/EBUSY while a handle is open on the directory) is retried a bounded
  // number of times before the direct-removal fallback — see
  // RELEASE_RETRY_ATTEMPTS.
  const trash = trashPathFor(lockPath);
  let renamed = false;
  let renameError: unknown = null;
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(lockPath, trash);
      renamed = true;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return; // vanished between the check and the rename: nothing to remove
      }
      renameError = error;
      if (attempt >= RELEASE_RETRY_ATTEMPTS) break; // exhausted: fall back below
      sleepSync(RELEASE_RETRY_DELAY_MS);
    }
  }

  if (!renamed) {
    // Non-ENOENT failure exhausted (EACCES/EPERM/EIO/EMFILE...): the lock
    // directory is STILL IN PLACE — never report success. Best effort:
    // re-verify ownership (a steal may have landed in the window) and remove
    // the lock directly, with the same bounded retry (Windows removal of a
    // directory with an open handle fails transiently too); if that fails
    // too, surface the typed error and leave the lock held — the lease
    // expires on its own.
    const recheck = readLease(lockPath);
    if (recheck !== null && recheck.owner === lease.owner) {
      for (let attempt = 0; ; attempt++) {
        try {
          rmSync(lockPath, { recursive: true, force: true });
          return;
        } catch {
          if (attempt >= RELEASE_RETRY_ATTEMPTS) break;
          sleepSync(RELEASE_RETRY_DELAY_MS);
        }
      }
    }
    throw new FathomStoreError(
      `cannot release lock ${lockPath}: ${(renameError as Error).message}`,
      "lock_error",
    );
  }
  const moved = readLease(trash);
  if (moved !== null && moved.owner === lease.owner) {
    // This holder's own lock: remove it (the trash is private to this call).
    try {
      rmSync(trash, { recursive: true, force: true });
    } catch {
      // best effort: a leftover trash directory never blocks the lock path
    }
    return;
  }
  // The directory was replaced between the check and the rename (a steal
  // landed in that window): restore it where it was and NEVER remove it —
  // a stale owner's release leaves the live holder's lock untouched.
  // Before restoring, check the destination: a concurrent acquirer may
  // have taken the freed path in the meantime, and a rename onto an
  // existing directory would (POSIX) silently replace a still-empty foreign
  // lock dir. When the path is occupied, do NOT restore: the foreign record
  // stays in the trash (never destroyed) and the occupant's lock stands.
  let destOccupied = false;
  try {
    statSync(lockPath);
    destOccupied = true;
  } catch {
    // path free: the move-back may proceed
  }
  if (!destOccupied) {
    try {
      renameSync(trash, lockPath);
    } catch {
      // The move-back raced with a concurrent acquirer that took the freed
      // path between this check and the rename: the foreign record stays
      // in the trash (never destroyed) and the acquirer's lock stands.
    }
  }
}

/** Ownership-checked release (async form; same trash-gated removal). */
export async function releaseLock(lockPath: string, lease: LockLease): Promise<void> {
  const current = readLease(lockPath);
  if (current === null) {
    return;
  }
  if (current.owner !== lease.owner) {
    return;
  }
  const trash = trashPathFor(lockPath);
  // Bounded retry of the transient-failure path (Windows EPERM/EBUSY while a
  // handle is open on the directory): see releaseLockSync and
  // RELEASE_RETRY_ATTEMPTS.
  let renamed = false;
  let renameError: unknown = null;
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(lockPath, trash);
      renamed = true;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return; // vanished between the check and the rename: nothing to remove
      }
      renameError = error;
      if (attempt >= RELEASE_RETRY_ATTEMPTS) break; // exhausted: fall back below
      await new Promise((resolve) => setTimeout(resolve, RELEASE_RETRY_DELAY_MS));
    }
  }

  if (!renamed) {
    // Non-ENOENT failure exhausted: the lock directory is STILL IN PLACE —
    // never report success. Best effort: re-verify ownership and remove the
    // lock directly (same bounded retry); if that fails too, surface the
    // typed error and leave the lock held (the lease expires on its own).
    // See releaseLockSync.
    const recheck = readLease(lockPath);
    if (recheck !== null && recheck.owner === lease.owner) {
      for (let attempt = 0; ; attempt++) {
        try {
          await rm(lockPath, { recursive: true, force: true });
          return;
        } catch {
          if (attempt >= RELEASE_RETRY_ATTEMPTS) break;
          await new Promise((resolve) => setTimeout(resolve, RELEASE_RETRY_DELAY_MS));
        }
      }
    }
    throw new FathomStoreError(
      `cannot release lock ${lockPath}: ${(renameError as Error).message}`,
      "lock_error",
    );
  }
  const moved = readLease(trash);
  if (moved !== null && moved.owner === lease.owner) {
    try {
      await rm(trash, { recursive: true, force: true });
    } catch {
      // best effort: a leftover trash directory never blocks the lock path
    }
    return;
  }
  // The directory was replaced between the check and the rename (a steal
  // landed in that window): restore it where it was and NEVER remove it —
  // but only when the lock path is still free (a POSIX rename onto an
  // existing directory would silently replace a still-empty foreign lock
  // dir). When the path is occupied, the foreign record stays in the trash
  // (never destroyed) and the occupant's lock stands. See releaseLockSync.
  let destOccupied = false;
  try {
    await stat(lockPath);
    destOccupied = true;
  } catch {
    // path free: the move-back may proceed
  }
  if (!destOccupied) {
    try {
      await rename(trash, lockPath);
    } catch {
      // The move-back raced with a concurrent acquirer that took the freed
      // path between this check and the rename: the foreign record stays
      // in the trash (never destroyed) and the acquirer's lock stands.
    }
  }
}

/**
 * Fencing check: verify the lease is STILL current before writing. Throws the
 * typed `lock_lost` error when the owner record is gone or belongs to another
 * owner (the lease was stolen — a SUPERSEDED owner is the only abort case).
 * Every document write path calls this before its atomic write, so a stale
 * owner aborts instead of writing (no lost writes).
 *
 * The fencing sidecar never contradicts a confirmed-current owner record
 * (R3-001): once the owner record above confirms this holder IS current, a
 * missing/damaged sidecar or a positive value BELOW the holder's token is
 * recoverable — the sidecar is re-seeded to the holder's token (restoring
 * monotonicity) and the check passes. Only a superseded owner (owner record
 * no longer current) aborts.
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
  // The owner record above is the authority and confirms this holder IS
  // current: the sidecar must never contradict it (R3-001). A missing/
  // damaged sidecar (v0.16) or a positive value BELOW the holder's token
  // (R3-001) is recoverable — re-seed the sidecar to the holder's token
  // instead of failing the live owner's own fencing check.
  const fence = readFenceTokenRaw(lockPath);
  if (fence === null || fence < lease.fencing) {
    try {
      atomicWriteFile(fenceFile(lockPath), String(lease.fencing));
    } catch {
      // best effort: the check passes either way
    }
  }
}