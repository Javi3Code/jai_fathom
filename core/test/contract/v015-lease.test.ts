/**
 * T2 contract v0.15: lease-based lock discipline — the definitive fix for the
 * two lock defects the external reviewer re-confirmed on core/src/store.ts:
 *
 * (1) NO LEASE RENEWAL — a legitimate operation longer than LOCK_STALE_MS
 *     (30s) lost exclusivity and its lock was stolen;
 * (2) UNOWNERSHIP-CHECKED RELEASE — releaseLock removed the lock directory
 *     without verifying ownership: process A (which lost its lock to B after
 *     >30s) deleted B's lock, letting a third process C enter while B was
 *     still working -> lost writes.
 *
 * The fix is a lease lock (core/src/lock.ts) shared by every document store
 * (scenes, board, command log):
 *
 * - OWNER TOKEN: acquire records `${pid}:${uuid}` in `owner.json` INSIDE the
 *   lock directory ({owner, fencing, expires});
 * - FENCING TOKEN: a monotonically increasing counter (sidecar file next to
 *   the lock) returned by acquire; the write path verifies the lease is still
 *   current (owner + fencing) BEFORE writing, so a stale owner aborts instead
 *   of writing (typed `lock_lost`);
 * - RENEWAL: `renewLock`/`renewLockSync` extend `expires` for a live holder —
 *   long operations renew so they are not stolen;
 * - OWNERSHIP-CHECKED RELEASE: release removes the lock ONLY when the owner
 *   token matches; a stale owner's release leaves the live holder's lock
 *   untouched (the key fix);
 * - STALE STEAL: only an expired lock (owner record expired, or a bare/legacy
 *   lock past the mtime window) is stolen; a live lock is NEVER stolen.
 *
 * Pinned here:
 * (a) ownership-checked release — A loses its lock to B (backdate + steal),
 *     A's release does NOT delete B's lock, and C cannot enter while B holds;
 * (b) renewal keeps a live holder alive even past the stale mtime window;
 * (c) an expired lock IS stolen (and the fencing token advances);
 * (d) fencing — a stale owner's write after losing the lease aborts with
 *     `lock_lost` and no write lands;
 * (e) concurrent async writers serialize (no lost update);
 * (f) multiprocess stress — child node processes contend on the same space
 *     and every write lands (tolerant: skipped when tsx is unavailable).
 *
 * The v0.11 pins (mutual exclusion, fresh-lock respect, stale steal,
 * non-recursive steal safety) are extended, not broken: bare lock directories
 * without an owner record keep the v0.11 steal semantics.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  FathomStoreError,
  boardFilePath,
  compactCommandLog,
  createBoard,
  getScene,
  recordCommand,
  saveBoard,
  saveScene,
  sceneFilePath,
  updateBoard,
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
  renewLockSync,
  startLeaseHeartbeat,
} from "../../src/lock.js";
import { addNode, makeScene } from "./helpers.js";

const execFileAsync = promisify(execFile);
/** The core package directory (test/contract -> core). */
const CORE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** tsx availability gates the multiprocess stress (tolerant in CI). */
const HAS_TSX = existsSync(join(CORE_DIR, "node_modules", "tsx"));

/**
 * Heartbeat-start failure control (R3-003): when `fail` is armed, the mocked
 * `startLeaseHeartbeat` throws — proving the heartbeat start lives INSIDE the
 * guarded region (the finally always releases the lease: no leak even when
 * the heartbeat start itself throws).
 */
const heartbeatControl = { fail: false };

vi.mock("../../src/lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lock.js")>();
  return {
    ...actual,
    startLeaseHeartbeat: (...args: Parameters<typeof actual.startLeaseHeartbeat>) => {
      if (heartbeatControl.fail) {
        throw new Error("heartbeat-start-boom");
      }
      return actual.startLeaseHeartbeat(...args);
    },
  } as typeof actual;
});

/**
 * Reclaim race-injection control (R3-002): when `inject` is armed for a
 * target directory, the mocked `readdirSync` (sync path) and `readdir`
 * (async path) simulate a concurrent acquirer writing a valid owner.json
 * into that directory right after the reclaim's readdir — the exact
 * interleaving the reclaim re-validation must survive (the caller observed
 * "no valid owner"; the directory now holds a LIVE one).
 */
const raceControl: {
  inject: boolean;
  target: string;
  record: { owner: string; fencing: number; expires: number } | null;
} = { inject: false, target: "", record: null };

/**
 * Write-failure injection control (T1 robustness — lock failure modes):
 * when armed, the mocked `writeFileSync` fails with the armed errno for
 * every path starting with `prefix` — the transient Windows EPERM/EBUSY/
 * EACCES a lock's owner-record / fencing-sidecar atomic write can hit (an
 * open handle, a delete-pending state). `failFirst` bounds the injected
 * failures (Infinity = persistent); the module under test must retry the
 * transient ones (bounded) and end typed on the persistent ones — never
 * surface the raw fs error.
 */
const writeControl: {
  inject: boolean;
  prefix: string;
  code: string;
  failFirst: number;
} = { inject: false, prefix: "", code: "EPERM", failFirst: 0 };

/**
 * rmdirSync failure injection (T1 robustness): when armed for `target`,
 * the mocked `rmdirSync` fails with the armed errno — the best-effort
 * bare-lock cleanup after a failed owner-record write (createLease) can
 * itself fail transiently; the failure is absorbed and the bare lock is
 * left for the stale window.
 */
const rmdirControl: { inject: boolean; target: string; code: string } = {
  inject: false,
  target: "",
  code: "EPERM",
};

/**
 * Renewal steal-race injection control (fencing re-check on renewal — the
 * deferred follow-up): when armed for a lock, the mocked `readFileSync`
 * installs a concurrent steal (a new holder's owner record + an advanced
 * fencing sidecar, exactly what a steal's acquire writes) right after the
 * renewal's ownership check reads the lock's owner.json — the exact
 * interleaving the fencing re-check must catch: the ownership check passed
 * on the stale record, and the lock was stolen before the renewal write.
 * `installed` captures the exact bytes the thief's record was written with,
 * so the test can pin the new holder's record byte-identical.
 */
const renewRaceControl: {
  inject: boolean;
  lock: string;
  thief: { owner: string; fencing: number; expires: number } | null;
  fired: boolean;
  installed: string | null;
} = { inject: false, lock: "", thief: null, fired: false, installed: null };

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readdirSync(target: unknown, options?: unknown) {
      const result = (actual.readdirSync as (p: unknown, o?: unknown) => string[])(
        target,
        options,
      );
      if (
        raceControl.inject &&
        raceControl.record !== null &&
        typeof target === "string" &&
        target === raceControl.target
      ) {
        // The concurrent acquirer's write lands between the caller's
        // "no valid owner" observation and the reclaim's readdir.
        actual.writeFileSync(
          join(target, "owner.json"),
          JSON.stringify(raceControl.record),
          "utf8",
        );
      }
      return result;
    },
    writeFileSync(file: unknown, ...rest: unknown[]) {
      if (
        writeControl.inject &&
        typeof file === "string" &&
        file.startsWith(writeControl.prefix) &&
        writeControl.failFirst > 0
      ) {
        // Infinity stays Infinity: a persistent injection never disarms itself.
        writeControl.failFirst -= 1;
        throw Object.assign(new Error(`injected ${writeControl.code}`), {
          code: writeControl.code,
        });
      }
      return (actual.writeFileSync as (...args: unknown[]) => void)(file, ...rest);
    },
    rmdirSync(target: unknown, ...rest: unknown[]) {
      if (rmdirControl.inject && String(target) === rmdirControl.target) {
        throw Object.assign(new Error(`injected ${rmdirControl.code}`), {
          code: rmdirControl.code,
        });
      }
      return (actual.rmdirSync as (...args: unknown[]) => void)(target, ...rest);
    },
    readFileSync(file: unknown, ...rest: unknown[]) {
      const result = (actual.readFileSync as (...args: unknown[]) => string)(file, ...rest);
      if (
        renewRaceControl.inject &&
        !renewRaceControl.fired &&
        typeof file === "string" &&
        file === join(renewRaceControl.lock, "owner.json")
      ) {
        // The steal lands between the caller's ownership check (this read)
        // and the renewal's owner-record write: a new holder takes the lock
        // and advances the fencing sidecar (what the steal's acquire does:
        // nextFenceToken + a fresh owner record). Fires exactly once.
        renewRaceControl.fired = true;
        const thief = renewRaceControl.thief;
        if (thief !== null) {
          actual.rmSync(renewRaceControl.lock, { recursive: true, force: true });
          actual.mkdirSync(renewRaceControl.lock);
          const record = JSON.stringify(thief);
          renewRaceControl.installed = record;
          actual.writeFileSync(join(renewRaceControl.lock, "owner.json"), record, "utf8");
          actual.writeFileSync(`${renewRaceControl.lock}.fence`, String(thief.fencing), "utf8");
        }
      }
      return result;
    },
  } as typeof actual;
});

/**
 * Async mirror of the race injection above: the async reclaim
 * (`reclaimUnownedLock` in lock.ts) reads the directory with the PROMISES
 * `readdir`, so the same race must be injectable there to exercise the
 * async re-validation branch (the sync pin alone never touches it).
 */
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async readdir(target: unknown, options?: unknown) {
      const result = await (actual.readdir as (p: unknown, o?: unknown) => Promise<string[]>)(
        target,
        options,
      );
      if (
        raceControl.inject &&
        raceControl.record !== null &&
        typeof target === "string" &&
        target === raceControl.target
      ) {
        // The concurrent acquirer's write lands between the caller's
        // "no valid owner" observation and the reclaim's readdir. The
        // top-level writeFileSync (node:fs, real via the sync mock's
        // spread): the promises module has no writeFileSync.
        writeFileSync(
          join(target, "owner.json"),
          JSON.stringify(raceControl.record),
          "utf8",
        );
      }
      return result;
    },
  } as typeof actual;
});

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v015-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simulate the holder losing its lease: the owner record's `expires` moves to
 * the past AND the lock directory mtime is backdated past the stale window
 * (the state a >30s operation leaves behind without renewal).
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

describe("v0.15 lease: ownership-checked release (the key fix)", () => {
  it("a stale owner's release does NOT delete the new holder's lock; a third writer cannot enter", async () => {
    const space = "page:lease-release";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));

    // A acquires the lock.
    const leaseA = acquireLockSync(lock);
    expect(readLease(lock)?.owner).toBe(leaseA.owner);

    // A's operation runs longer than the lease window: the lease expires and
    // B steals the lock (backdated mtime + expired owner record).
    expireLease(lock);
    const leaseB = acquireLockSync(lock);
    expect(leaseB.owner).not.toBe(leaseA.owner);
    expect(leaseB.fencing).toBeGreaterThan(leaseA.fencing);

    // A finally finishes and releases: the release is ownership-checked and
    // MUST NOT delete B's live lock (the lost-write fix).
    releaseLockSync(lock, leaseA);
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe(leaseB.owner);

    // C cannot enter while B holds: it waits (neither steals nor proceeds).
    let cDone = false;
    const pendingC = acquireLock(lock).then((lease) => {
      cDone = true;
      return lease;
    });
    await sleep(300);
    expect(cDone).toBe(false);
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe(leaseB.owner);

    // B releases its own lock: removed. C proceeds and holds it.
    releaseLockSync(lock, leaseB);
    expect(existsSync(lock)).toBe(false);
    const leaseC = await pendingC;
    expect(cDone).toBe(true);
    expect(readLease(lock)?.owner).toBe(leaseC.owner);
    releaseLockSync(lock, leaseC);
    expect(existsSync(lock)).toBe(false);
  });

  it("the live owner's release removes the lock (sync and async forms)", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-basic"));

    const leaseA = acquireLockSync(lock);
    releaseLockSync(lock, leaseA);
    expect(existsSync(lock)).toBe(false);

    const leaseB = await acquireLock(lock);
    expect(readLease(lock)?.owner).toBe(leaseB.owner);
    await releaseLock(lock, leaseB);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("v0.15 lease: renewal keeps a live holder alive", () => {
  it("a renewed lease is NOT stolen even with a stale mtime", async () => {
    const space = "page:lease-renew";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));
    const leaseA = acquireLockSync(lock);

    // The lease expires and the directory mtime goes stale (a long operation
    // that did not renew in time).
    expireLease(lock);

    // The holder heartbeats BEFORE any steal: the lease is extended.
    renewLockSync(lock, leaseA);
    const renewed = readLease(lock);
    expect(renewed?.owner).toBe(leaseA.owner);
    expect(renewed?.expires).toBeGreaterThan(Date.now());

    // A contender must NOT steal: the owner is live even though the mtime is
    // 60s stale.
    let done = false;
    const pending = acquireLock(lock).then((lease) => {
      done = true;
      return lease;
    });
    await sleep(300);
    expect(done).toBe(false);
    expect(existsSync(lock)).toBe(true);
    expect(readLease(lock)?.owner).toBe(leaseA.owner);

    releaseLockSync(lock, leaseA);
    await pending;
    expect(done).toBe(true);
  });

  it("renewal by a non-owner throws lock_lost and leaves the holder's lease untouched", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-renew-lost"));
    const leaseA = acquireLockSync(lock);
    expireLease(lock);
    const leaseB = acquireLockSync(lock); // steals

    let error: unknown;
    try {
      renewLockSync(lock, leaseA);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_lost");

    // B's lease is untouched (owner + live expiry).
    const after = readLease(lock);
    expect(after?.owner).toBe(leaseB.owner);
    expect(after?.expires).toBeGreaterThan(Date.now());
    releaseLockSync(lock, leaseB);
  });

  it("a live lease (future expires) is NOT stolen even with a stale mtime", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-live-mtime"));
    const leaseA = acquireLockSync(lock);
    // Only the mtime is backdated: the owner record is still live, so the
    // lock is never stolen (a live holder needs no renewal while valid).
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(lock, old, old);

    let done = false;
    const pending = acquireLock(lock).then((lease) => {
      done = true;
      return lease;
    });
    await sleep(300);
    expect(done).toBe(false);
    expect(readLease(lock)?.owner).toBe(leaseA.owner);

    releaseLockSync(lock, leaseA);
    await pending;
    expect(done).toBe(true);
  });
});

describe("v0.15 lease: expired lock is stolen", () => {
  it("an expired lease IS stolen immediately and the fencing token advances", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-steal"));
    const leaseA = acquireLockSync(lock);
    expireLease(lock);

    // The steal happens without waiting: the owner record is expired.
    const leaseB = acquireLockSync(lock);
    expect(leaseB.owner).not.toBe(leaseA.owner);
    expect(leaseB.fencing).toBeGreaterThan(leaseA.fencing);
    expect(readLease(lock)?.owner).toBe(leaseB.owner);
    releaseLockSync(lock, leaseB);
  });

  it("fencing tokens are strictly monotonic across acquire/release cycles", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-fence-mono"));
    let previous = 0;
    for (let i = 0; i < 5; i++) {
      const lease = acquireLockSync(lock);
      expect(lease.fencing).toBeGreaterThan(previous);
      previous = lease.fencing;
      releaseLockSync(lock, lease);
    }
  });
});

describe("v0.15 lease: fencing aborts stale writes", () => {
  it("a stale owner's write after losing the lease aborts (lock_lost) and no write lands", () => {
    const space = "page:lease-fence";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));
    const probeFile = join(scenesDir, "fence-probe.json");
    const initial = JSON.stringify({ marker: "initial" }, null, 2);
    writeFileSync(probeFile, initial, "utf8");

    const leaseA = acquireLockSync(lock);
    expireLease(lock);
    const leaseB = acquireLockSync(lock); // B steals

    // The stale owner's ownership/fencing check aborts.
    let error: unknown;
    try {
      assertLockCurrent(lock, leaseA);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_lost");

    // The store's checked write path (the one saveScene/updateScene/board/
    // command-log use) aborts BEFORE writing: the stale owner's write never
    // lands.
    let writeError: unknown;
    try {
      lockHelpers.writeAtomicChecked(lock, leaseA, probeFile, { poisoned: true });
    } catch (e) {
      writeError = e;
    }
    expect(writeError).toBeInstanceOf(FathomStoreError);
    expect((writeError as FathomStoreError).code).toBe("lock_lost");
    expect(readFileSync(probeFile, "utf8")).toBe(initial);

    // The current owner's check passes and its write lands.
    expect(() => assertLockCurrent(lock, leaseB)).not.toThrow();
    lockHelpers.writeAtomicChecked(lock, leaseB, probeFile, { poisoned: false });
    expect(readFileSync(probeFile, "utf8")).toContain('"poisoned": false');
    releaseLockSync(lock, leaseB);
  });
});

describe("v0.15 lease: concurrent writers under the lease discipline", () => {
  it("16 concurrent updateScene calls serialize: every mutate lands (no lost update)", async () => {
    const space = "page:lease-conc-async";
    let scene = makeScene(space);
    scene = addNode(scene, "A1", "counter");
    saveScene(scenesDir, scene);

    const N = 16;
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        updateScene(scenesDir, space, (s) => {
          // Each mutate stamps the node count it observed: if two writers
          // interleave (lost update), two nodes share the same stamp.
          const seen = s.semantic_layer.nodes.length;
          return addNode(s, `B${i + 1}`, `increment-${seen}`);
        }),
      ),
    );

    const final = getScene(scenesDir, space);
    expect(final.semantic_layer.nodes).toHaveLength(1 + N);
    const stamps = final.semantic_layer.nodes
      .filter((n) => n.key !== "A1")
      .map((n) => n.title);
    expect(new Set(stamps).size).toBe(N);
    expect(stamps.map((t) => Number(t.replace("increment-", ""))).sort((a, b) => a - b)).toEqual(
      Array.from({ length: N }, (_, i) => i + 1),
    );
  });

  it("concurrent saveScene snapshots serialize: the final file is one written snapshot, never corrupt", async () => {
    const space = "page:lease-conc-save";
    const snapshots: Scene[] = [];
    for (let i = 0; i < 8; i++) {
      let s = makeScene(space);
      s = addNode(s, "A1", `snapshot-${i}`);
      snapshots.push(s);
    }
    // saveScene is a snapshot write (last-writer-wins by contract): the pin
    // is that every write is atomic and serialized — the final state is
    // exactly one of the written snapshots, valid and never corrupt.
    await Promise.all(snapshots.map((s) => saveScene(scenesDir, s)));
    const final = getScene(scenesDir, space);
    const finalTitle = final.semantic_layer.nodes[0]?.title;
    expect(snapshots.some((s) => s.semantic_layer.nodes[0]?.title === finalTitle)).toBe(true);
  });
});

describe("v0.15 lease: multiprocess stress (tolerant)", () => {
  it.runIf(HAS_TSX)(
    "3 child processes x 4 updateScene ops on the same space: no lost updates",
    async () => {
      const space = "page:lease-mp";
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
      const childScriptPath = join(scenesDir, "lease-child.mts");
      writeFileSync(childScriptPath, childScript, "utf8");

      const CHILDREN = 3;
      const OPS = 4;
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

describe("v0.16 hardening: unowned stale lock dirs are reclaimable (no wedging)", () => {
  /** Backdate a lock directory's mtime past the 30s stale window. */
  function makeLockStale(lockPath: string): void {
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(lockPath, old, old);
  }

  it("a stale bare lock dir left with a crash-mid-create temp remnant IS reclaimed", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-wedge-temp"));
    mkdirSync(lock);
    // The remnant a crash mid-create leaves: the atomic owner-record write's
    // temp file (owner.json.<pid>.<uuid>.tmp), never renamed into place.
    writeFileSync(
      join(lock, `owner.json.${process.pid}.6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f.tmp`),
      '{"owner": "partial',
      "utf8",
    );
    makeLockStale(lock);

    // The lock must be reclaimable: a dead process's leftovers never wedge
    // the document (every writer would otherwise lock_timeout forever).
    const lease = acquireLockSync(lock);
    expect(readLease(lock)?.owner).toBe(lease.owner);
    releaseLockSync(lock, lease);
    expect(existsSync(lock)).toBe(false);
  });

  it("a stale bare lock dir with a MALFORMED owner.json IS reclaimed", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-wedge-corrupt"));
    mkdirSync(lock);
    writeFileSync(join(lock, "owner.json"), "{corrupt", "utf8");
    makeLockStale(lock);

    const lease = acquireLockSync(lock);
    expect(readLease(lock)?.owner).toBe(lease.owner);
    releaseLockSync(lock, lease);
    expect(existsSync(lock)).toBe(false);
  });

  it("a stale bare lock dir with FOREIGN content is still NOT reclaimed (v0.11 pin)", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-wedge-foreign"));
    mkdirSync(lock);
    writeFileSync(join(lock, "holder-marker"), "held", "utf8");
    makeLockStale(lock);

    // The v0.11 non-recursive steal safety survives the hardening: a stale
    // dir holding foreign content is never destroyed (the writer times out).
    let error: unknown;
    try {
      acquireLockSync(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    expect(existsSync(join(lock, "holder-marker"))).toBe(true);

    rmSync(lock, { recursive: true, force: true });
  }, 20_000);

  it("reclaim does NOT destroy a concurrent acquirer's valid owner.json (R3-002)", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-reclaim-race"));
    mkdirSync(lock);
    makeLockStale(lock); // stale bare dir: the steal observes "no valid owner"

    // Arm the race: between the caller's "no valid owner" observation and
    // the reclaim's readdir, a concurrent acquirer writes a VALID, LIVE
    // owner.json into the directory.
    const concurrentOwner = "concurrent:acquirer";
    raceControl.target = lock;
    raceControl.record = { owner: concurrentOwner, fencing: 42, expires: Date.now() + 60_000 };
    raceControl.inject = true;

    let error: unknown;
    try {
      acquireLockSync(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      raceControl.inject = false;
      raceControl.record = null;
      raceControl.target = "";
    }

    // The reclaim re-validated at reclaim time and refused to destroy a
    // CURRENT owner record: the contender times out instead of stealing a
    // live lock, and the concurrent holder's record survives intact.
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    expect(readLease(lock)?.owner).toBe(concurrentOwner);
    expect(readLease(lock)?.expires).toBeGreaterThan(Date.now());

    rmSync(lock, { recursive: true, force: true });
  }, 20_000);

  it("the ASYNC reclaim does NOT destroy a concurrent acquirer's valid owner.json (R3-002, async path)", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-reclaim-race-async"));
    mkdirSync(lock);
    makeLockStale(lock); // stale bare dir: the async steal observes "no valid owner"

    // Arm the same race against the ASYNC reclaim (`reclaimUnownedLock`):
    // between the caller's "no valid owner" observation and the reclaim's
    // readdir, a concurrent acquirer writes a VALID, LIVE owner.json.
    const concurrentOwner = "concurrent:async-acquirer";
    raceControl.target = lock;
    raceControl.record = { owner: concurrentOwner, fencing: 42, expires: Date.now() + 60_000 };
    raceControl.inject = true;

    let error: unknown;
    try {
      await acquireLock(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      raceControl.inject = false;
      raceControl.record = null;
      raceControl.target = "";
    }

    // The async re-validation refused to destroy a CURRENT owner record:
    // the contender times out instead of stealing a live lock, and the
    // concurrent holder's record survives intact.
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    expect(readLease(lock)?.owner).toBe(concurrentOwner);
    expect(readLease(lock)?.expires).toBeGreaterThan(Date.now());

    rmSync(lock, { recursive: true, force: true });
  }, 20_000);
});

describe("v0.16 hardening: the fencing sidecar is recoverable", () => {
  it("a live holder with a MISSING fence sidecar stays current (sidecar re-seeded)", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-fence-missing"));
    const lease = acquireLockSync(lock);
    rmSync(`${lock}.fence`, { force: true });

    // The current holder must never fail its OWN fencing check because the
    // sidecar was deleted: the owner record is the authority.
    expect(() => assertLockCurrent(lock, lease)).not.toThrow();
    // The sidecar is re-seeded to the holder's token (monotonicity restored).
    expect(Number(readFileSync(`${lock}.fence`, "utf8"))).toBe(lease.fencing);
    releaseLockSync(lock, lease);
  });

  it("a live holder with a NON-NUMERIC fence sidecar stays current", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-fence-garbage"));
    const lease = acquireLockSync(lock);
    writeFileSync(`${lock}.fence`, "not-a-number", "utf8");

    expect(() => assertLockCurrent(lock, lease)).not.toThrow();
    releaseLockSync(lock, lease);
  });

  it("a live owner with a NUMERIC-LOW fence sidecar stays current and re-seeds (R3-001)", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-fence-low"));
    // Two acquire/release cycles so the current token is >= 2.
    const first = acquireLockSync(lock);
    releaseLockSync(lock, first);
    const lease = acquireLockSync(lock);
    expect(lease.fencing).toBeGreaterThan(1);

    // The sidecar holds a positive number BELOW the holder's token. The
    // owner record above confirms this holder IS current: the sidecar must
    // never contradict a confirmed-current owner record, so the live owner
    // stays current and the sidecar is re-seeded to the holder's token.
    writeFileSync(`${lock}.fence`, "1", "utf8");
    expect(() => assertLockCurrent(lock, lease)).not.toThrow();
    expect(Number(readFileSync(`${lock}.fence`, "utf8"))).toBe(lease.fencing);

    // The live owner's checked write lands: the fencing check no longer
    // fails a confirmed-current holder over its own sidecar.
    const probeFile = join(scenesDir, "fence-low-probe.json");
    lockHelpers.writeAtomicChecked(lock, lease, probeFile, { ok: true });
    expect(readFileSync(probeFile, "utf8")).toContain('"ok": true');
    releaseLockSync(lock, lease);
  });
});

describe("v0.16 hardening: the renewal heartbeat keeps a live operation alive", () => {
  it("startLeaseHeartbeat renews the lease periodically", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-heartbeat"));
    const lease = acquireLockSync(lock);
    // The lease expires (a long operation that did not renew in time).
    expireLease(lock);

    const stop = startLeaseHeartbeat(lock, lease, 20);
    await sleep(120);
    stop();

    // The heartbeat renewed the holder's lease: owner intact, expiry live.
    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    expect(record?.expires).toBeGreaterThan(Date.now());
    releaseLockSync(lock, lease);
  });

  it("a heartbeat on a lost lease stops quietly and never touches the new holder", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-heartbeat-lost"));
    const leaseA = acquireLockSync(lock);
    expireLease(lock);
    const leaseB = acquireLockSync(lock); // A's lease is stolen

    // A's heartbeat keeps running against a lease it no longer owns: it must
    // not crash the timer and must not touch B's record.
    const stop = startLeaseHeartbeat(lock, leaseA, 20);
    await sleep(120);
    stop();

    const record = readLease(lock);
    expect(record?.owner).toBe(leaseB.owner);
    releaseLockSync(lock, leaseB);
  });

  it("updateScene renews its lease during a long async mutate (the operation is not stolen)", async () => {
    const space = "page:lease-heartbeat-op";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));

    vi.useFakeTimers();
    try {
      // A mutate that awaits 60s (double the stale window): without a
      // heartbeat the lease would expire mid-operation.
      const outcome = updateScene(scenesDir, space, (s) =>
        new Promise((resolve) => setTimeout(() => resolve(s), 60_000)),
      ).then(
        (scene) => ({ ok: true as const, scene }),
        (error) => ({ ok: false as const, error }),
      );

      // Let the acquire's real fs IO settle before advancing the fake clock:
      // fake timers do not flush libuv completions, so the acquire
      // continuation (createLease) may still be pending right after the call.
      for (let i = 0; i < 200 && readLease(lock) === null; i++) {
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(readLease(lock)).not.toBeNull(); // the operation holds the lock

      // Mid-operation (30s in, the mutate still pending): the heartbeat has
      // renewed the lease — its expiry is pushed past the current time.
      await vi.advanceTimersByTimeAsync(30_000);
      const record = readLease(lock);
      expect(record?.expires).toBeGreaterThan(Date.now());

      // Let the mutate finish: the operation completes and releases.
      await vi.advanceTimersByTimeAsync(30_000);
      const result = await outcome;
      expect(result.ok).toBe(true);
      expect(existsSync(lock)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("updateScene releases the lease even when the heartbeat start throws (R3-003)", async () => {
    const space = "page:lease-heartbeat-guard";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));

    heartbeatControl.fail = true;
    let error: unknown;
    try {
      await updateScene(scenesDir, space, (s) => s);
    } catch (e) {
      error = e;
    } finally {
      heartbeatControl.fail = false;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("heartbeat-start-boom");

    // The heartbeat start is inside the guarded region: the finally always
    // releases the lease — a throwing heartbeat start never leaks the lock.
    expect(existsSync(lock)).toBe(false);
  });

  it("updateBoard releases the lease even when the heartbeat start throws (R3-003)", async () => {
    saveBoard(scenesDir, createBoard());
    const lock = documentLockPath(boardFilePath(scenesDir));

    heartbeatControl.fail = true;
    let error: unknown;
    try {
      await updateBoard(scenesDir, (b) => b);
    } catch (e) {
      error = e;
    } finally {
      heartbeatControl.fail = false;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("heartbeat-start-boom");
    expect(existsSync(lock)).toBe(false);
  });

  it("recordCommand releases the lease even when the heartbeat start throws (R3-003)", () => {
    const lock = documentLockPath(join(scenesDir, "command-log.json"));

    heartbeatControl.fail = true;
    let error: unknown;
    try {
      recordCommand(scenesDir, { kind: "cmd:probe", actor: "tester", payload: {} });
    } catch (e) {
      error = e;
    } finally {
      heartbeatControl.fail = false;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("heartbeat-start-boom");

    // The heartbeat start is inside the guarded region: the finally always
    // releases the lease — a throwing heartbeat start never leaks the lock.
    expect(existsSync(lock)).toBe(false);
  });

  it("compactCommandLog releases the lease even when the heartbeat start throws (R3-003)", () => {
    // Seed a real log first (compaction of a missing log never takes the
    // lock), with the heartbeat control disarmed.
    recordCommand(scenesDir, { kind: "cmd:seed", actor: "tester", payload: {} });
    const lock = documentLockPath(join(scenesDir, "command-log.json"));

    heartbeatControl.fail = true;
    let error: unknown;
    try {
      compactCommandLog(scenesDir, { keep: 1 });
    } catch (e) {
      error = e;
    } finally {
      heartbeatControl.fail = false;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("heartbeat-start-boom");
    expect(existsSync(lock)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// T1 robustness — lock FAILURE modes: the renewal, owner-record and sidecar
// write paths must never surface a raw fs error (the module's own discipline,
// lock.ts "never surface raw fs error"): a transient EPERM/EBUSY/EACCES is
// retried with the bounded release treatment, a persistent failure ends in
// the typed lock_error. Success paths are unchanged (POSIX first-attempt).
// ---------------------------------------------------------------------------

describe("v0.15 lease: failure modes — renewal, owner-record and sidecar write failures", () => {
  /** Arm the write-failure injection for every path starting with `prefix`. */
  function armWriteFailure(prefix: string, code: string, failFirst: number): void {
    writeControl.inject = true;
    writeControl.prefix = prefix;
    writeControl.code = code;
    writeControl.failFirst = failFirst;
  }

  /** Disarm every injection control (always in a finally). */
  function disarmInjections(): void {
    writeControl.inject = false;
    writeControl.prefix = "";
    writeControl.code = "EPERM";
    writeControl.failFirst = 0;
    rmdirControl.inject = false;
    rmdirControl.target = "";
    rmdirControl.code = "EPERM";
  }

  it("renewal: a transient owner-record write failure (EPERM) is retried and the renewal lands", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-renew-transient"));
    const lease = acquireLockSync(lock);
    expireLease(lock); // the renewal must push the expiry back into the future

    // The first two owner-record write attempts fail with the transient
    // Windows errno (an open handle); the bounded retry lands the third.
    armWriteFailure(join(lock, "owner.json"), "EPERM", 2);
    try {
      renewLockSync(lock, lease);
    } finally {
      disarmInjections();
    }

    // The renewal landed: the lease is extended and the raw fs error never
    // surfaced (the module's "never surface raw fs error" discipline).
    expect(readLease(lock)?.expires).toBeGreaterThan(Date.now());
    expect(lease.expires).toBeGreaterThan(Date.now());
    releaseLockSync(lock, lease);
  });

  it("renewal: a persistent owner-record write failure surfaces a typed lock_error, never a raw fs error", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-renew-persistent"));
    const lease = acquireLockSync(lock);
    const expiresBefore = readLease(lock)?.expires;

    // Every owner-record write attempt fails: the bounded retry exhausts and
    // the renewal ends in the TYPED lock_error. (The raw fs error it used to
    // throw is what startLeaseHeartbeat caught and absorbed, silently killing
    // the heartbeat and letting the lease expire.)
    armWriteFailure(join(lock, "owner.json"), "EPERM", Number.POSITIVE_INFINITY);
    let error: unknown;
    try {
      renewLockSync(lock, lease);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      disarmInjections();
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_error");
    // The failed renewal did NOT touch the stored record.
    expect(readLease(lock)?.expires).toBe(expiresBefore);
    releaseLockSync(lock, lease);
  });

  it("a transient renewal failure does not silently kill the heartbeat (the lease stays renewed)", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-heartbeat-transient"));
    const lease = acquireLockSync(lock);
    expireLease(lock);

    // The first renewal attempt fails transiently (EPERM); the heartbeat must
    // survive it (bounded retry) and keep renewing. The old code caught the
    // raw fs error and stopped the heartbeat silently, letting the lease
    // expire and the live operation abort later with lock_lost.
    armWriteFailure(join(lock, "owner.json"), "EPERM", 1);
    const stop = startLeaseHeartbeat(lock, lease, 20);
    try {
      await sleep(120);
    } finally {
      stop();
      disarmInjections();
    }

    const record = readLease(lock);
    expect(record?.owner).toBe(lease.owner);
    expect(record?.expires).toBeGreaterThan(Date.now());
    releaseLockSync(lock, lease);
  });

  it("createLease: an owner-record write failure surfaces a typed lock_error and removes the bare lock (sync)", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-owner-write-fail-sync"));

    // The owner-record write fails persistently (EPERM): the acquire surfaces
    // the typed lock_error (never a raw fs error). The best-effort cleanup
    // removes the bare lock directory it just created (the rmdir succeeds
    // here: the directory is empty — the failed atomic write left no temp
    // file behind).
    // ABSORBED CASE (documented; pinned by the rmdir-failure test below):
    // when that best-effort rmdir ALSO fails transiently, the failure is
    // absorbed silently and the bare lock is left for the stale window —
    // the next writer reclaims it.
    armWriteFailure(join(lock, "owner.json"), "EPERM", Number.POSITIVE_INFINITY);
    let error: unknown;
    try {
      acquireLockSync(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      disarmInjections();
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_error");
    expect(existsSync(lock)).toBe(false);
  });

  it("createLease: an owner-record write failure surfaces a typed lock_error and removes the bare lock (async)", async () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-owner-write-fail-async"));

    armWriteFailure(join(lock, "owner.json"), "EPERM", Number.POSITIVE_INFINITY);
    let error: unknown;
    try {
      await acquireLock(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      disarmInjections();
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_error");
    expect(existsSync(lock)).toBe(false);
  });

  it("createLease: when the best-effort bare-lock rmdir ALSO fails, the typed lock_error still surfaces and the bare lock self-heals via the stale window", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-owner-write-fail-rmdir"));

    // The owner-record write fails persistently AND the best-effort rmdir of
    // the bare lock fails transiently (EPERM — an open handle on the fresh
    // directory). The rmdir failure is ABSORBED silently: the typed
    // lock_error still surfaces and the bare lock is left for the stale
    // window (it must never wedge the document).
    armWriteFailure(join(lock, "owner.json"), "EPERM", Number.POSITIVE_INFINITY);
    rmdirControl.inject = true;
    rmdirControl.target = lock;
    let error: unknown;
    try {
      acquireLockSync(lock);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      disarmInjections();
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_error");

    // The absorbed rmdir failure left the bare lock behind (empty: no owner
    // record). Once the stale window passes, the next writer reclaims it.
    expect(existsSync(lock)).toBe(true);
    expect(readdirSync(lock)).toHaveLength(0);
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(lock, old, old);
    const lease = acquireLockSync(lock);
    expect(readLease(lock)?.owner).toBe(lease.owner);
    releaseLockSync(lock, lease);
    expect(existsSync(lock)).toBe(false);
  });

  it("renewal: a steal landing between the ownership check and the owner-record write fails lock_lost and the new holder's record is NOT overwritten", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-renew-steal-race"));
    const leaseA = acquireLockSync(lock);
    expireLease(lock); // the lock is stealable: the renewal must extend it

    // The thief takes the lock and advances the fencing sidecar (what a real
    // steal's acquire does: nextFenceToken + a fresh owner record).
    const thief = {
      owner: "thief:B",
      fencing: leaseA.fencing + 1,
      expires: Date.now() + 60_000,
    };
    renewRaceControl.inject = true;
    renewRaceControl.lock = lock;
    renewRaceControl.thief = thief;
    let error: unknown;
    try {
      renewLockSync(lock, leaseA);
      expect.unreachable();
    } catch (e) {
      error = e;
    } finally {
      const installed = renewRaceControl.installed;
      renewRaceControl.inject = false;
      renewRaceControl.lock = "";
      renewRaceControl.thief = null;
      renewRaceControl.fired = false;
      renewRaceControl.installed = null;
      // The injection fired: the steal really landed between the ownership
      // check and the renewal write.
      expect(installed).not.toBeNull();
      // The new holder's record survived byte-identical: the stale owner's
      // renewal write never resurrected over it.
      expect(readFileSync(join(lock, "owner.json"), "utf8")).toBe(installed);
      // The fencing sidecar still holds the thief's token.
      expect(Number(readFileSync(`${lock}.fence`, "utf8"))).toBe(thief.fencing);
      rmSync(lock, { recursive: true, force: true });
      rmSync(`${lock}.fence`, { force: true });
    }
    // The renewal failed with the TYPED lock_lost (not a silent resurrect).
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_lost");
  });

  it("renewal: a non-steal renewal succeeds identically (record extended, fencing token and sidecar untouched)", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-renew-identical"));
    const leaseA = acquireLockSync(lock);
    expireLease(lock);
    const recordBefore = readLease(lock);
    const fenceBefore = readFileSync(`${lock}.fence`, "utf8");
    expect(recordBefore).not.toBeNull();

    renewLockSync(lock, leaseA);

    // The success path is unchanged: same owner, same fencing token, expiry
    // extended, and the fencing sidecar is byte-identical (the renewal never
    // touches it).
    const recordAfter = readLease(lock);
    expect(recordAfter?.owner).toBe(leaseA.owner);
    expect(recordAfter?.fencing).toBe(leaseA.fencing);
    expect(recordAfter?.expires).toBeGreaterThan(Date.now());
    expect(leaseA.expires).toBe(recordAfter?.expires);
    expect(readFileSync(`${lock}.fence`, "utf8")).toBe(fenceBefore);
    releaseLockSync(lock, leaseA);
  });

  it("assertLockCurrent: a sidecar re-seed write failure is absorbed — the check passes, the sidecar stays stale, and the next acquire self-heals", () => {
    const lock = documentLockPath(sceneFilePath(scenesDir, "page:lease-reseed-fail"));
    const lease = acquireLockSync(lock);

    // The sidecar goes stale (missing): the next fencing check re-seeds it.
    rmSync(`${lock}.fence`, { force: true });

    // The re-seed write fails persistently (EPERM): the failure is absorbed
    // (best effort) — the owner record is the authority and the check must
    // still pass for the confirmed-current holder.
    armWriteFailure(`${lock}.fence`, "EPERM", Number.POSITIVE_INFINITY);
    try {
      expect(() => assertLockCurrent(lock, lease)).not.toThrow();
    } finally {
      disarmInjections();
    }

    // The sidecar stayed stale: the failed re-seed never landed.
    expect(existsSync(`${lock}.fence`)).toBe(false);

    // Self-heal: the next acquire re-seeds the sidecar (nextFenceToken
    // writes it fresh) — the stale sidecar never contradicts a new holder.
    releaseLockSync(lock, lease);
    const next = acquireLockSync(lock);
    expect(existsSync(`${lock}.fence`)).toBe(true);
    expect(Number(readFileSync(`${lock}.fence`, "utf8"))).toBe(next.fencing);
    releaseLockSync(lock, next);
  });
});