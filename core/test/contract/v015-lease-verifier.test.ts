/**
 * Durable lock probe suite (verifier advisory, fathom-robustness-pass L5/L7):
 * regression PINS of the FINAL lock renewal behavior — the state after
 * a57c40e (renewLockSync transient retry + typed lock_error) and c247095
 * (fencing re-check on renewal). These probes COMPLEMENT
 * v015-lease.test.ts and pin what it does not:
 *
 * - attempt COUNTS on the renewal owner-record write (exactly one on the
 *   success path; bounded retries on transient failures; NO retry on
 *   non-transient errnos);
 * - no-sleep timing on the success path (generous bound, not tight);
 * - the stored owner record is BYTE-IDENTICAL after a failed renewal;
 * - the in-memory lease handle is unmutated by a failed renewal;
 * - the typed lock_error message shape ("cannot renew lock <path>: ");
 * - lock_lost regression (gone lock / foreign owner);
 * - the fencing sidecar is READ by the renewal (the c247095 re-check) but
 *   NEVER written/re-seeded by it (P7).
 *
 * Scope note: the fencing RE-CHECK introduced by c247095 is pinned here at
 * the SIDECAR level (P7: renewal reads the sidecar, never re-seeds it; a
 * sidecar token above the holder's aborts with lock_lost — see the
 * steal-race pin in v015-lease.test.ts). The steal-RACE behavior itself
 * (a steal landing between the ownership check and the renewal write) is
 * pinned in v015-lease.test.ts via renewRaceControl; it is not duplicated
 * here.
 *
 * Failure-injection convention: the same vi.mock("node:fs") writeControl
 * hooks as v015-lease.test.ts (writeFileSync fails with the armed errno for
 * paths starting with `prefix`, bounded by `failFirst`). Every probe goes
 * through the PUBLIC lock API only (acquireLockSync/acquireLock,
 * renewLockSync, startLeaseHeartbeat, releaseLockSync, assertLockCurrent,
 * readLease).
 *
 * These are PINS of already-committed behavior: they must pass immediately.
 * A failing probe is a suspected defect in core/src/lock.ts, not a test bug.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FathomStoreError, sceneFilePath } from "../../src/index.js";
import { documentLockPath } from "../../src/store.js";
import {
  acquireLockSync,
  readLease,
  releaseLockSync,
  renewLockSync,
  startLeaseHeartbeat,
} from "../../src/lock.js";

/**
 * Write-failure injection control (same convention as v015-lease.test.ts):
 * when armed, the mocked `writeFileSync` fails with the armed errno for
 * every path starting with `prefix`; `failFirst` bounds the injected
 * failures (Infinity = persistent). `attempts` counts EVERY writeFileSync
 * call that reaches the injection check for the armed prefix (injected or
 * not) — the attempt-count pin. `fenceReads` counts readFileSync calls on
 * the armed fence sidecar path (the P7 read-pin).
 */
const writeControl: {
  inject: boolean;
  prefix: string;
  code: string;
  failFirst: number;
  attempts: number;
  fencePath: string;
  fenceReads: number;
} = {
  inject: false,
  prefix: "",
  code: "EPERM",
  failFirst: 0,
  attempts: 0,
  fencePath: "",
  fenceReads: 0,
};

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync(file: unknown, ...rest: unknown[]) {
      if (
        writeControl.inject &&
        typeof file === "string" &&
        file.startsWith(writeControl.prefix)
      ) {
        writeControl.attempts += 1;
        if (writeControl.failFirst > 0) {
          // Infinity stays Infinity: a persistent injection never disarms.
          writeControl.failFirst -= 1;
          throw Object.assign(new Error(`injected ${writeControl.code}`), {
            code: writeControl.code,
          });
        }
      }
      return (actual.writeFileSync as (...args: unknown[]) => void)(file, ...rest);
    },
    readFileSync(file: unknown, ...rest: unknown[]) {
      if (
        writeControl.fencePath !== "" &&
        typeof file === "string" &&
        file === writeControl.fencePath
      ) {
        writeControl.fenceReads += 1;
      }
      return (actual.readFileSync as (...args: unknown[]) => string)(file, ...rest);
    },
  } as typeof actual;
});

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v015-verifier-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Arm the write-failure injection for every path starting with `prefix`. */
function armWriteFailure(prefix: string, code: string, failFirst: number): void {
  writeControl.inject = true;
  writeControl.prefix = prefix;
  writeControl.code = code;
  writeControl.failFirst = failFirst;
  writeControl.attempts = 0;
  writeControl.fencePath = "";
  writeControl.fenceReads = 0;
}

/** Disarm every injection control (always in a finally). */
function disarmInjections(): void {
  writeControl.inject = false;
  writeControl.prefix = "";
  writeControl.code = "EPERM";
  writeControl.failFirst = 0;
  writeControl.attempts = 0;
  writeControl.fencePath = "";
  writeControl.fenceReads = 0;
}

/** Simulate the holder losing its lease (expired record + stale mtime). */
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

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** A lock path for a synthetic scene (no scene file needed). */
function lockFor(name: string): string {
  return documentLockPath(sceneFilePath(scenesDir, `page:${name}`));
}

describe("v0.15 lease verifier probes: FINAL renewal behavior (a57c40e + c247095)", () => {
  it("P1 success path: exactly ONE owner-record write attempt, no sleep, owner/fencing preserved, record lands", () => {
    const lock = lockFor("verifier-p1");
    const lease = acquireLockSync(lock);
    expireLease(lock);

    armWriteFailure(join(lock, "owner.json"), "EPERM", 0); // armed, never fails: pure counting
    const started = Date.now();
    let attempts: number;
    try {
      renewLockSync(lock, lease);
      attempts = writeControl.attempts;
    } finally {
      disarmInjections();
    }
    const elapsed = Date.now() - started;

    // Exactly one writeFileSync attempt for the owner record (the atomic
    // write's temp file): no retry fired on the success path.
    expect(attempts).toBe(1);
    // No sleep: the retry delay is 25ms per retry; a generous < 250ms bound
    // proves no retry sleep fired without being flaky under load.
    expect(elapsed).toBeLessThan(250);
    // Owner/fencing preserved, expiry extended, record landed on disk.
    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    expect(record?.fencing).toBe(lease.fencing);
    expect(record?.expires).toBeGreaterThan(Date.now());
    expect(lease.expires).toBe(record?.expires);
    releaseLockSync(lock, lease);
    expect(existsSync(lock)).toBe(false);
  });

  it("P2 transient retry: EPERM failing the first 2 attempts is retried and lands on the 3rd", () => {
    const lock = lockFor("verifier-p2");
    const lease = acquireLockSync(lock);
    expireLease(lock);

    // The first two owner-record write attempts fail with the transient
    // Windows errno; the bounded retry lands the third.
    armWriteFailure(join(lock, "owner.json"), "EPERM", 2);
    let attempts: number;
    try {
      renewLockSync(lock, lease);
      attempts = writeControl.attempts;
    } finally {
      disarmInjections();
    }

    // Attempt-count pin: 2 injected failures + 1 landing attempt = 3 total.
    expect(attempts).toBe(3);
    // The renewal landed: expiry pushed back into the future, owner intact.
    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    expect(record?.fencing).toBe(lease.fencing);
    expect(record?.expires).toBeGreaterThan(Date.now());
    releaseLockSync(lock, lease);
  });

  it("P3 persistent failure: exactly RELEASE_RETRY_ATTEMPTS+1 attempts, typed lock_error with the renewal message prefix, stored record byte-identical, in-memory lease unmutated", () => {
    const lock = lockFor("verifier-p3");
    const lease = acquireLockSync(lock);
    const expiresBefore = lease.expires;
    const recordBefore = readFileSync(join(lock, "owner.json"), "utf8");

    // Every owner-record write attempt fails persistently: the bounded retry
    // (RELEASE_RETRY_ATTEMPTS = 3 retries after the first attempt) exhausts.
    armWriteFailure(join(lock, "owner.json"), "EPERM", Number.POSITIVE_INFINITY);
    let error: unknown;
    let attempts: number;
    try {
      renewLockSync(lock, lease);
      expect.unreachable();
    } catch (e) {
      error = e;
      attempts = writeControl.attempts;
    } finally {
      disarmInjections();
    }

    // Attempt-count pin: 4 total attempts (1 + 3 retries), never more.
    expect(attempts).toBe(4);
    // Typed error, never a raw fs error, with the renewal message prefix.
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_error");
    expect((error as Error).message.startsWith(`cannot renew lock ${lock}: `)).toBe(true);
    // The stored owner record is BYTE-IDENTICAL: the failed renewal never
    // touched it (the atomic write's temp file never renamed over it).
    const recordAfter = readFileSync(join(lock, "owner.json"), "utf8");
    expect(sha256(recordAfter)).toBe(sha256(recordBefore));
    expect(recordAfter).toBe(recordBefore);
    // The in-memory lease handle is unmutated by the failed renewal.
    expect(lease.expires).toBe(expiresBefore);
    releaseLockSync(lock, lease);
  });

  it("P4 non-transient error: EISDIR gets exactly ONE attempt (NO retry) and surfaces typed", () => {
    const lock = lockFor("verifier-p4");
    const lease = acquireLockSync(lock);

    // EISDIR is NOT transient (only EPERM/EBUSY/EACCES are): the bounded
    // retry must NOT fire — exactly one attempt, then the typed error.
    armWriteFailure(join(lock, "owner.json"), "EISDIR", Number.POSITIVE_INFINITY);
    let error: unknown;
    let attempts: number;
    try {
      renewLockSync(lock, lease);
      expect.unreachable();
    } catch (e) {
      error = e;
      attempts = writeControl.attempts;
    } finally {
      disarmInjections();
    }

    expect(attempts).toBe(1);
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_error");
    expect((error as Error).message.startsWith(`cannot renew lock ${lock}: `)).toBe(true);
    // The record was never touched by the failed renewal.
    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    releaseLockSync(lock, lease);
  });

  it("P5 heartbeat survival: a transient EACCES during renewal does not kill the heartbeat; the lease keeps renewing", async () => {
    const lock = lockFor("verifier-p5");
    const lease = acquireLockSync(lock);
    expireLease(lock);
    const expiresBefore = readLease(lock)!.expires; // expired: in the past

    // The first renewal attempt fails transiently (EACCES — the heartbeat's
    // first beat); the bounded retry lands it and the heartbeat keeps
    // renewing. The old code caught the raw fs error and stopped the
    // heartbeat silently, letting the lease expire.
    armWriteFailure(join(lock, "owner.json"), "EACCES", 1);
    const stop = startLeaseHeartbeat(lock, lease, 20);
    try {
      await sleep(120);
    } finally {
      stop();
      disarmInjections();
    }

    // The heartbeat survived the transient failure and kept renewing: the
    // expiry advanced past the (expired) pre-heartbeat state and stays live.
    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    expect(record!.expires).toBeGreaterThan(expiresBefore);
    expect(record?.expires).toBeGreaterThan(Date.now());
    releaseLockSync(lock, lease);
  });

  it("P6 lock_lost regression: a gone lock and a foreign owner both throw typed lock_lost, records untouched", () => {
    // (a) The lock directory is GONE: the renewal throws typed lock_lost.
    const gone = lockFor("verifier-p6-gone");
    const leaseGone = acquireLockSync(gone);
    rmSync(gone, { recursive: true, force: true });
    let errorGone: unknown;
    try {
      renewLockSync(gone, leaseGone);
      expect.unreachable();
    } catch (e) {
      errorGone = e;
    }
    expect(errorGone).toBeInstanceOf(FathomStoreError);
    expect((errorGone as FathomStoreError).code).toBe("lock_lost");
    expect((errorGone as Error).message.startsWith(`cannot renew lock ${gone}: `)).toBe(true);

    // (b) A FOREIGN owner holds the lock: the stale holder's renewal throws
    // typed lock_lost and the foreign owner's record is untouched.
    const foreign = lockFor("verifier-p6-foreign");
    const leaseA = acquireLockSync(foreign);
    const foreignRecord = {
      owner: "foreign:B",
      fencing: leaseA.fencing + 1,
      expires: Date.now() + 60_000,
    };
    writeFileSync(join(foreign, "owner.json"), JSON.stringify(foreignRecord), "utf8");
    let errorForeign: unknown;
    try {
      renewLockSync(foreign, leaseA);
      expect.unreachable();
    } catch (e) {
      errorForeign = e;
    }
    expect(errorForeign).toBeInstanceOf(FathomStoreError);
    expect((errorForeign as FathomStoreError).code).toBe("lock_lost");
    // The foreign owner's record survived byte-identical.
    expect(readFileSync(join(foreign, "owner.json"), "utf8")).toBe(JSON.stringify(foreignRecord));
    rmSync(foreign, { recursive: true, force: true });
  });

  it("P7 no sidecar re-seed on renewal: the fencing sidecar is READ (the c247095 re-check) but NEVER written — byte-identical after a successful renewal", () => {
    const lock = lockFor("verifier-p7");
    const lease = acquireLockSync(lock);
    expireLease(lock);
    const fenceBefore = readFileSync(`${lock}.fence`, "utf8");

    // Count sidecar READS during the renewal (the fencing re-check reads it)
    // and arm the write injection on the sidecar path: if the renewal ever
    // tried to write/re-seed it, the injected failure would surface.
    armWriteFailure(`${lock}.fence`, "EPERM", Number.POSITIVE_INFINITY);
    writeControl.fencePath = `${lock}.fence`;
    let fenceReads: number;
    try {
      expect(() => renewLockSync(lock, lease)).not.toThrow();
      fenceReads = writeControl.fenceReads;
    } finally {
      disarmInjections();
    }

    // The renewal READ the sidecar (the c247095 fencing re-check) ...
    expect(fenceReads).toBeGreaterThan(0);
    // ... but NEVER wrote it: the sidecar is byte-identical after the
    // successful renewal (no re-seed, no touch).
    expect(readFileSync(`${lock}.fence`, "utf8")).toBe(fenceBefore);
    // The renewal itself landed (owner record extended, fencing preserved).
    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    expect(record?.fencing).toBe(lease.fencing);
    expect(record?.expires).toBeGreaterThan(Date.now());
    releaseLockSync(lock, lease);
  });

  // R3-renew-fence-null-branch (advisory review, WARNING): the fencing
  // re-check in renewLockSync adds a `fence === null` branch (missing/damaged
  // sidecar) whose documented behavior — "the renewal proceeds" — was not
  // asserted by any test. The existing pins only cover a sidecar token ABOVE
  // the holder (steal race -> lock_lost) and EQUAL to the holder (identical
  // success path). If readFenceTokenRaw ever threw or returned a non-null
  // sentinel on a missing/corrupt sidecar instead of null, renewal would
  // regress from the baseline's unconditional success to a thrown error and
  // nothing would prove otherwise. These probes pin the null branch: the
  // owner record is the authority, a null sidecar is NEVER a staleness
  // signal, and the renewal PROCEEDS (no lock_lost).
  it("P8 fence===null branch (MISSING sidecar): renewal PROCEEDS — no lock_lost, owner record extended, sidecar not re-seeded", () => {
    const lock = lockFor("verifier-p8-fence-null-missing");
    const lease = acquireLockSync(lock);
    expireLease(lock); // the renewal must push the expiry back into the future

    // The fencing sidecar goes MISSING: readFenceTokenRaw returns null (the
    // recoverable R3-001 case). The renewal's fencing re-check must treat a
    // null sidecar as "never a staleness signal" and PROCEED.
    rmSync(`${lock}.fence`, { force: true });
    expect(existsSync(`${lock}.fence`)).toBe(false);

    // The renewal PROCEEDS: no lock_lost, the owner record is extended.
    expect(() => renewLockSync(lock, lease)).not.toThrow();

    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    expect(record?.fencing).toBe(lease.fencing);
    expect(record?.expires).toBeGreaterThan(Date.now());
    expect(lease.expires).toBe(record?.expires);

    // The renewal never re-seeds the sidecar (P7 discipline): it stays missing.
    expect(existsSync(`${lock}.fence`)).toBe(false);

    releaseLockSync(lock, lease);
  });

  it("P8 fence===null branch (DAMAGED sidecar): renewal PROCEEDS — no lock_lost, damaged sidecar left untouched", () => {
    const lock = lockFor("verifier-p8-fence-null-damaged");
    const lease = acquireLockSync(lock);
    expireLease(lock);

    // The fencing sidecar is DAMAGED (non-numeric garbage): readFenceTokenRaw
    // returns null (recoverable). The renewal must PROCEED, not abort.
    writeFileSync(`${lock}.fence`, "not-a-number", "utf8");

    expect(() => renewLockSync(lock, lease)).not.toThrow();

    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    expect(record?.fencing).toBe(lease.fencing);
    expect(record?.expires).toBeGreaterThan(Date.now());

    // The damaged sidecar is left untouched by the renewal (never re-seeded).
    expect(readFileSync(`${lock}.fence`, "utf8")).toBe("not-a-number");

    releaseLockSync(lock, lease);
  });
});