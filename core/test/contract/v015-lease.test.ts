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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  FathomStoreError,
  addElement,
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
  renewLockSync,
} from "../../src/lock.js";
import { addNode, makeScene } from "./helpers.js";

const execFileAsync = promisify(execFile);
/** The core package directory (test/contract -> core). */
const CORE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** tsx availability gates the multiprocess stress (tolerant in CI). */
const HAS_TSX = existsSync(join(CORE_DIR, "node_modules", "tsx"));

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
        `import { updateScene, addElement } from ${JSON.stringify(join(CORE_DIR, "src", "index.ts"))};`,
        `const HUMAN = { kind: "human", origin: "operator" };`,
        `const [scenesDir, spaceId, childArg, opsArg] = process.argv.slice(2);`,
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
            ["--import", "tsx", childScriptPath, scenesDir, space, String(c), String(OPS)],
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