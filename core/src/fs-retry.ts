/**
 * Shared transient-filesystem retry policy (odd/tasks/fathom-core-stability.md
 * R2-003 / R3-E): the ONE home of the transient Windows error set, the
 * bounded attempt/delay budget, the sleep helpers and the retry loops,
 * consumed by core/src/lock.ts and core/src/store.ts. The two modules used
 * to carry private copies of the same policy (the EPERM/EBUSY/EACCES set,
 * the bounded loop and the sleep helper); they now share this single
 * implementation so the policy can never drift between the lock layer and
 * the document-write layer.
 *
 * The policy: Windows cannot rename or remove a path while another handle is
 * open on it (an antivirus scanner, a concurrent writer's temp file) or
 * while a removed-but-still-open directory is in delete-pending state, and
 * fails transiently with EPERM/EBUSY/EACCES instead. The handle closes in
 * milliseconds, so a short bounded retry keeps the operation clean instead
 * of surfacing a raw fs error. POSIX operations on free paths succeed on the
 * first attempt, so the retry never fires there and the linux/macos
 * guarantees are unchanged.
 *
 * ENOENT is NEVER transient: a vanished path is a real state, not a
 * retryable condition.
 */

/**
 * Bounded retry budget: one initial attempt plus this many retries. Shared
 * by every retry loop in the core (the lock release/steal/reclaim paths and
 * the document write's rename).
 */
export const TRANSIENT_FS_RETRY_ATTEMPTS = 3;
/** Delay between retries (the transient handle closes in ms). */
export const TRANSIENT_FS_RETRY_DELAY_MS = 25;

/**
 * True when an fs error is one of the transient Windows-style failures:
 * EPERM/EBUSY/EACCES — a handle is still open on the directory (an antivirus
 * scanner, a concurrent writer's temp file), or the directory is in
 * delete-pending state (removed, but a handle keeps it alive: Windows then
 * fails mkdir/rm with EPERM/EACCES instead of EEXIST/ENOENT). ENOENT is
 * NEVER transient here: a vanished path is a real state, not a retryable
 * condition.
 */
export function isTransientFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}

/**
 * The sleep view: allocated ONCE at module scope (R3-E — the old per-call
 * `new SharedArrayBuffer(4)` inside the retry loop allocated on every
 * retry). Atomics.wait only reads the buffer and never mutates it, so one
 * view is safe to reuse across every sleep in the process.
 */
const SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4));

/** Blocking sleep (sync paths): at least `ms` milliseconds. */
export function sleepSync(ms: number): void {
  Atomics.wait(SLEEP_VIEW, 0, 0, ms);
}

/** Awaitable sleep (async paths): at least `ms` milliseconds. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The explicit outcome of a bounded retry loop (R1-fs-retry-null-sentinel):
 * `{ ok: true }` on success, or `{ ok: false, error }` carrying the LAST
 * error when the operation ultimately failed (budget exhausted or a
 * non-retryable error). The success sentinel is the object shape itself,
 * NEVER `null`: an operation that throws exactly `null` must not be
 * reported as success (the data-integrity trap the `null` sentinel had —
 * a caller's `if (error !== null) throw error` would silently treat a
 * failed atomic rename as a successful write).
 */
export type RetryOutcome = { ok: true } | { ok: false; error: unknown };

/**
 * The ONE bounded retry loop (sync): run `operation` until it succeeds,
 * `retryOn(error)` rejects the error, or the attempt budget
 * (TRANSIENT_FS_RETRY_ATTEMPTS) is exhausted. Returns `{ ok: true }` on
 * success, or `{ ok: false, error }` with the LAST error when the operation
 * ultimately failed (budget exhausted or a non-retryable error): callers
 * treat a failed outcome as "the operation failed" and NEVER surface the
 * raw fs error implicitly. The first-attempt success path performs no
 * sleep, so POSIX behavior is unchanged.
 *
 * `retryOn` carries the caller's policy: the transient-only wrappers below
 * pass isTransientFsError; the lock release path passes its own predicate
 * (every non-ENOENT failure is retried).
 */
export function retryBoundedSync(
  operation: () => void,
  retryOn: (error: unknown) => boolean,
): RetryOutcome {
  let lastError: unknown = null;
  for (let attempt = 0; ; attempt++) {
    try {
      operation();
      return { ok: true };
    } catch (error) {
      lastError = error;
      if (!retryOn(error) || attempt >= TRANSIENT_FS_RETRY_ATTEMPTS) {
        break;
      }
      sleepSync(TRANSIENT_FS_RETRY_DELAY_MS);
    }
  }
  return { ok: false, error: lastError };
}

/** Async mirror of retryBoundedSync (same bounded retry, awaitable op). */
export async function retryBounded(
  operation: () => Promise<void>,
  retryOn: (error: unknown) => boolean,
): Promise<RetryOutcome> {
  let lastError: unknown = null;
  for (let attempt = 0; ; attempt++) {
    try {
      await operation();
      return { ok: true };
    } catch (error) {
      lastError = error;
      if (!retryOn(error) || attempt >= TRANSIENT_FS_RETRY_ATTEMPTS) {
        break;
      }
      await sleep(TRANSIENT_FS_RETRY_DELAY_MS);
    }
  }
  return { ok: false, error: lastError };
}

/**
 * Transient-only convenience wrapper (the common policy): retry ONLY on the
 * transient EPERM/EBUSY/EACCES. Returns `{ ok: true }` on success, or
 * `{ ok: false, error }` with the LAST error when the operation ultimately
 * failed (transient retries exhausted, or a non-transient error).
 */
export function retryTransientSync(operation: () => void): RetryOutcome {
  return retryBoundedSync(operation, isTransientFsError);
}

/** Async mirror of retryTransientSync (same bounded retry, awaitable op). */
export async function retryTransient(operation: () => Promise<void>): Promise<RetryOutcome> {
  return retryBounded(operation, isTransientFsError);
}