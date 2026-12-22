/**
 * T2 contract v0.16: the board and command-log stores thread the v0.15 lease
 * discipline through their checked write and ownership-checked release.
 *
 * The v0.15 suite pins the lock itself (owner token, fencing, renewal,
 * ownership-checked release). This suite pins that the CONSUMERS actually use
 * it — externally observable assertions, no internals:
 *
 * (a) updateScene / updateBoard: a lease stolen mid-operation (the operation
 *     runs past the stale window) aborts the write with the typed `lock_lost`
 *     error and the stored document is byte-identical — the fencing-checked
 *     write path is really threaded;
 * (b) the same operation's ownership-checked release leaves the NEW holder's
 *     live lock untouched (the stale owner never deletes B's lock);
 * (c) recordCommand / compactCommandLog respect a live foreign lock (they
 *     wait and then time out with `lock_timeout` — they never write under
 *     someone else's lock) and leave the stored log byte-identical;
 * (d) the happy paths land their writes and release the lock (the release
 *     really runs).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomStoreError,
  saveScene,
  sceneFilePath,
  updateScene,
} from "../../src/index.js";
import { documentLockPath } from "../../src/store.js";
import { boardFilePath, createBoard, saveBoard, updateBoard } from "../../src/board.js";
import {
  commandLogFilePath,
  compactCommandLog,
  listCommands,
  recordCommand,
} from "../../src/command-log.js";
import { acquireLockSync, readLease, releaseLockSync, type LockLease } from "../../src/lock.js";
import { addNode, makeScene } from "./helpers.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v016-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/**
 * Steal the lock a running operation holds: backdate its owner record's
 * `expires` into the past and the directory mtime past the stale window, then
 * take the lock as a new owner. Mirrors what a >30s operation leaves behind
 * when it does not renew.
 */
function stealLiveLock(lockPath: string): LockLease {
  const lease = readLease(lockPath);
  if (!lease) throw new Error("stealLiveLock: no lease record to steal");
  writeFileSync(
    join(lockPath, "owner.json"),
    JSON.stringify({ ...lease, expires: Date.now() - 1000 }),
    "utf8",
  );
  const old = (Date.now() - 60_000) / 1000;
  utimesSync(lockPath, old, old);
  return acquireLockSync(lockPath);
}

describe("v0.16 lease consumers: updateScene threads the checked write", () => {
  it("a lease stolen mid-mutate aborts the write (lock_lost), the scene is byte-identical, and the new holder's lock survives the release", async () => {
    const space = "page:consumers-scene";
    saveScene(scenesDir, makeScene(space));
    const sceneFile = sceneFilePath(scenesDir, space);
    const lock = documentLockPath(sceneFile);
    const before = readFileSync(sceneFile, "utf8");

    let thief: LockLease | undefined;
    let error: unknown;
    try {
      await updateScene(scenesDir, space, (s) => {
        // The operation runs long: its lease expires and another writer
        // steals the lock while the mutate is still running.
        thief = stealLiveLock(lock);
        return addNode(s, "S1", "should never land");
      });
      expect.unreachable();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_lost");

    // The fencing-checked write aborted BEFORE writing: byte-identical.
    expect(readFileSync(sceneFile, "utf8")).toBe(before);

    // The ownership-checked release left the new holder's live lock intact.
    expect(thief).toBeDefined();
    const record = readLease(lock);
    expect(record?.owner).toBe(thief!.owner);
    releaseLockSync(lock, thief!);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("v0.16 lease consumers: updateBoard threads the checked write", () => {
  it("a lease stolen mid-mutate aborts the write (lock_lost), the board is byte-identical, and the new holder's lock survives the release", async () => {
    saveBoard(scenesDir, createBoard());
    const boardFile = boardFilePath(scenesDir);
    const lock = documentLockPath(boardFile);
    const before = readFileSync(boardFile, "utf8");

    let thief: LockLease | undefined;
    let error: unknown;
    try {
      await updateBoard(scenesDir, (board) => {
        thief = stealLiveLock(lock);
        return {
          ...board,
          spaces: [
            ...board.spaces,
            { space_id: "page:stolen-board", kind: "primary", title: "Stolen", status: "open" },
          ],
        };
      });
      expect.unreachable();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_lost");

    // The stored board is byte-identical: the poisoned mutate never landed.
    expect(readFileSync(boardFile, "utf8")).toBe(before);

    // The ownership-checked release left the new holder's live lock intact.
    expect(thief).toBeDefined();
    const record = readLease(lock);
    expect(record?.owner).toBe(thief!.owner);
    releaseLockSync(lock, thief!);
    expect(existsSync(lock)).toBe(false);
  });
});

describe("v0.16 lease consumers: recordCommand threads the lease", () => {
  it("a live foreign lock blocks the append (lock_timeout) and the log stays byte-identical", () => {
    const logFile = commandLogFilePath(scenesDir);
    const lock = documentLockPath(logFile);
    const foreign = acquireLockSync(lock);
    const content = `${JSON.stringify({ schema_version: "0.1.0", entries: [] }, null, 2)}\n`;
    writeFileSync(logFile, content, "utf8");

    let error: unknown;
    try {
      recordCommand(scenesDir, { kind: "cmd:append-pin", actor: "tester", payload: { n: 1 } });
      expect.unreachable();
    } catch (e) {
      error = e;
    }
    // The append waits for the live foreign lock and then times out: it
    // never writes under someone else's lock.
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    expect(readFileSync(logFile, "utf8")).toBe(content);
    expect(readLease(lock)?.owner).toBe(foreign.owner);

    releaseLockSync(lock, foreign);
  }, 20_000);

  it("the happy-path append lands under the log lease and the lock is released", () => {
    const entry = recordCommand(scenesDir, {
      kind: "cmd:append-pin",
      actor: "tester",
      payload: { n: 1 },
    });
    expect(entry.kind).toBe("cmd:append-pin");
    expect(listCommands(scenesDir).entries).toHaveLength(1);
    // The ownership-checked release ran: no lock directory is left behind.
    expect(existsSync(documentLockPath(commandLogFilePath(scenesDir)))).toBe(false);
  });
});

describe("v0.16 lease consumers: compactCommandLog threads the lease", () => {
  /** A fresh scenes directory per test: the log is shared state otherwise. */
  function freshScenesDir(name: string): string {
    return mkdtempSync(join(scenesDir, `v016-compact-${name}-`));
  }

  it("a live foreign lock blocks the compaction (lock_timeout) and the log stays byte-identical", () => {
    const dir = freshScenesDir("foreign");
    // Seed a log to compact.
    for (let i = 0; i < 3; i++) {
      recordCommand(dir, { kind: "cmd:seed", actor: "tester", payload: { i } });
    }
    const logFile = commandLogFilePath(dir);
    const lock = documentLockPath(logFile);
    const foreign = acquireLockSync(lock);
    const before = readFileSync(logFile, "utf8");

    let error: unknown;
    try {
      compactCommandLog(dir, { keep: 1 });
      expect.unreachable();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    expect(readFileSync(logFile, "utf8")).toBe(before);

    releaseLockSync(lock, foreign);
  }, 20_000);

  it("the happy-path compaction lands under the log lease and the lock is released", () => {
    const dir = freshScenesDir("happy");
    for (let i = 0; i < 5; i++) {
      recordCommand(dir, { kind: "cmd:compact-seed", actor: "tester", payload: { i } });
    }
    const result = compactCommandLog(dir, { keep: 2 });
    expect(result.total_before).toBe(5);
    expect(result.removed).toBe(3);
    expect(result.total_after).toBe(2);
    expect(listCommands(dir).entries).toHaveLength(2);
    // The ownership-checked release ran: no lock directory is left behind.
    expect(existsSync(documentLockPath(commandLogFilePath(dir)))).toBe(false);
  });
});