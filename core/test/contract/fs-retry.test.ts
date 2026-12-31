/**
 * Shared transient-filesystem retry policy contract (odd/tasks/
 * fathom-core-stability.md R2-003 / R3-E): core/src/fs-retry.ts is the ONE
 * home of the transient Windows error set (EPERM/EBUSY/EACCES), the bounded
 * attempt/delay budget, the sleep helpers and the retry loops, consumed by
 * core/src/lock.ts and core/src/store.ts (no duplicated error set, no
 * duplicated bounded retry loop). Pinned here:
 *
 * (a) the transient code set — EPERM/EBUSY/EACCES are transient; ENOENT and
 *     every other code (and non-Error throws) are NOT (a vanished path is a
 *     real state, never a retryable condition);
 * (b) retryTransientSync/retryTransient — success returns `{ ok: true }`;
 *     a transient failure is retried up to TRANSIENT_FS_RETRY_ATTEMPTS times
 *     and a persistent one returns `{ ok: false, error }` with the LAST
 *     error; a non-transient error ends the loop immediately with that error
 *     (no retry, no sleep); the explicit outcome shape (R1-fs-retry-null-
 *     sentinel) means an operation that throws exactly `null` is NEVER
 *     reported as success;
 * (c) retryBoundedSync/retryBounded — the generic loop honors a custom
 *     retryOn predicate (the lock release path retries every non-ENOENT
 *     failure, which is a different policy than the transient-only set);
 * (d) sleepSync/sleep — block for at least the requested ms and repeated
 *     calls keep working: the SharedArrayBuffer view is allocated ONCE at
 *     module scope (R3-E — no per-retry allocation) and Atomics.wait never
 *     mutates it.
 */
import { describe, expect, it } from "vitest";

import {
  TRANSIENT_FS_RETRY_ATTEMPTS,
  TRANSIENT_FS_RETRY_DELAY_MS,
  isTransientFsError,
  retryBounded,
  retryBoundedSync,
  retryTransient,
  retryTransientSync,
  sleep,
  sleepSync,
} from "../../src/fs-retry.js";

function fsError(code: string): Error & { code?: string } {
  const error = new Error(`simulated ${code}`) as Error & { code?: string };
  error.code = code;
  return error;
}

describe("isTransientFsError (R2-003: one transient code set)", () => {
  it("treats EPERM/EBUSY/EACCES as transient", () => {
    expect(isTransientFsError(fsError("EPERM"))).toBe(true);
    expect(isTransientFsError(fsError("EBUSY"))).toBe(true);
    expect(isTransientFsError(fsError("EACCES"))).toBe(true);
  });

  it("never treats ENOENT as transient", () => {
    expect(isTransientFsError(fsError("ENOENT"))).toBe(false);
  });

  it("treats every other code and non-Error throws as non-transient", () => {
    for (const code of ["EEXIST", "ENOTEMPTY", "ENOSPC", "EIO", "EMFILE", "EROFS"]) {
      expect(isTransientFsError(fsError(code))).toBe(false);
    }
    expect(isTransientFsError(new Error("no code"))).toBe(false);
    expect(isTransientFsError(undefined)).toBe(false);
    expect(isTransientFsError(null)).toBe(false);
    expect(isTransientFsError({})).toBe(false);
    expect(isTransientFsError("EPERM")).toBe(false);
  });
});

describe("retryTransientSync (bounded, transient-only)", () => {
  it("returns the ok outcome on first-attempt success without retrying", () => {
    let calls = 0;
    const result = retryTransientSync(() => {
      calls += 1;
    });
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(1);
  });

  it("retries a transient failure and returns the ok outcome on later success", () => {
    let calls = 0;
    const result = retryTransientSync(() => {
      calls += 1;
      if (calls < 2) throw fsError("EPERM");
    });
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("ends immediately on a non-transient error and returns it (no retry)", () => {
    let calls = 0;
    const error = fsError("ENOENT");
    const result = retryTransientSync(() => {
      calls += 1;
      throw error;
    });
    expect(result).toEqual({ ok: false, error });
    expect(calls).toBe(1);
  });

  it("exhausts the bounded budget on a persistent transient error and returns the LAST error", () => {
    const errors: Array<Error & { code?: string }> = [];
    let calls = 0;
    const result = retryTransientSync(() => {
      calls += 1;
      const error = fsError("EBUSY");
      errors.push(error);
      throw error;
    });
    // One initial attempt plus TRANSIENT_FS_RETRY_ATTEMPTS retries.
    expect(calls).toBe(TRANSIENT_FS_RETRY_ATTEMPTS + 1);
    expect(result).toEqual({ ok: false, error: errors[errors.length - 1] });
  });
});

describe("retryTransient (async mirror)", () => {
  it("returns the ok outcome on first-attempt success without retrying", async () => {
    let calls = 0;
    const result = await retryTransient(async () => {
      calls += 1;
    });
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(1);
  });

  it("retries a transient failure and returns the ok outcome on later success", async () => {
    let calls = 0;
    const result = await retryTransient(async () => {
      calls += 1;
      if (calls < 2) throw fsError("EACCES");
    });
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("ends immediately on a non-transient error and returns it (no retry)", async () => {
    let calls = 0;
    const error = fsError("ENOENT");
    const result = await retryTransient(async () => {
      calls += 1;
      throw error;
    });
    expect(result).toEqual({ ok: false, error });
    expect(calls).toBe(1);
  });

  it("exhausts the bounded budget on a persistent transient error and returns the LAST error", async () => {
    const errors: Array<Error & { code?: string }> = [];
    let calls = 0;
    const result = await retryTransient(async () => {
      calls += 1;
      const error = fsError("EACCES");
      errors.push(error);
      throw error;
    });
    expect(calls).toBe(TRANSIENT_FS_RETRY_ATTEMPTS + 1);
    expect(result).toEqual({ ok: false, error: errors[errors.length - 1] });
  });
});

describe("retryBoundedSync/retryBounded (custom retryOn predicate)", () => {
  it("retries every error while the predicate says retry (release-path policy)", () => {
    let calls = 0;
    const result = retryBoundedSync(
      () => {
        calls += 1;
        throw fsError("EIO");
      },
      () => true,
    );
    expect(calls).toBe(TRANSIENT_FS_RETRY_ATTEMPTS + 1);
    expect(result.ok).toBe(false);
    expect(result.error).toBeInstanceOf(Error);
  });

  it("stops on the first error the predicate rejects and returns it", () => {
    const stop = fsError("ENOENT");
    let calls = 0;
    const result = retryBoundedSync(
      () => {
        calls += 1;
        throw stop;
      },
      (error) => error !== stop,
    );
    expect(result).toEqual({ ok: false, error: stop });
    expect(calls).toBe(1);
  });

  it("returns the ok outcome on success", () => {
    const result = retryBoundedSync(() => {}, () => true);
    expect(result).toEqual({ ok: true });
  });

  it("async mirror honors the predicate the same way", async () => {
    let calls = 0;
    const result = await retryBounded(
      async () => {
        calls += 1;
        if (calls < 2) throw fsError("EPERM");
      },
      () => true,
    );
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(2);
  });
});

describe("explicit success sentinel (R1-fs-retry-null-sentinel)", () => {
  it("retryTransientSync never treats a thrown null as success", () => {
    const result = retryTransientSync(() => {
      throw null;
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe(null);
  });

  it("retryTransient never treats a thrown null as success", async () => {
    const result = await retryTransient(async () => {
      throw null;
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBe(null);
  });

  it("retryBoundedSync never treats a thrown null as success", () => {
    const result = retryBoundedSync(
      () => {
        throw null;
      },
      () => true,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe(null);
  });

  it("retryBounded never treats a thrown null as success", async () => {
    const result = await retryBounded(
      async () => {
        throw null;
      },
      () => true,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe(null);
  });

  it("success returns the explicit ok outcome, never null", () => {
    expect(retryTransientSync(() => {})).toEqual({ ok: true });
  });
});

describe("sleepSync/sleep (R3-E: one SharedArrayBuffer allocation, reused)", () => {
  it("sleepSync blocks for at least the requested ms and stays reusable", () => {
    for (let i = 0; i < 5; i++) {
      const started = Date.now();
      sleepSync(TRANSIENT_FS_RETRY_DELAY_MS);
      expect(Date.now() - started).toBeGreaterThanOrEqual(TRANSIENT_FS_RETRY_DELAY_MS);
    }
  });

  it("sleep resolves after at least the requested ms", async () => {
    const started = Date.now();
    await sleep(TRANSIENT_FS_RETRY_DELAY_MS);
    expect(Date.now() - started).toBeGreaterThanOrEqual(TRANSIENT_FS_RETRY_DELAY_MS);
  });
});