/**
 * T2 contract v0.11: lock concurrency safety for the async store path.
 *
 * Pins the audit finding on core/src/store.ts: the async stale-lock steal in
 * acquireLock must match the sync path's safety — a NON-recursive removal, so
 * a lock directory that is not empty (a holder wrote into it) fails safely
 * instead of being destroyed.
 *
 * Pinned:
 * (a) mutual exclusion — concurrent updateScene calls for the same space
 *     serialize; every mutate lands (no lost update);
 * (b) a FRESH lock (within the 30s stale window) is NOT stolen: the writer
 *     waits and proceeds only when the holder releases;
 * (c) a STALE lock (>30s old) IS stolen and the next writer proceeds;
 * (d) a stale lock directory that is NOT empty is NOT stolen: the writer
 *     times out with lock_timeout and the lock contents survive.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, rmdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomStoreError,
  addElement,
  getScene,
  saveScene,
  sceneFilePath,
  updateScene,
} from "../../src/index.js";
import { documentLockPath } from "../../src/store.js";
import { HUMAN, addNode, makeScene } from "./helpers.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v011-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Backdate a lock directory's mtime past the 30s stale window. */
function makeLockStale(lockPath: string): void {
  const old = (Date.now() - 60_000) / 1000;
  utimesSync(lockPath, old, old);
}

describe("store v0.11: mutual exclusion (no lost update)", () => {
  it("concurrent updateScene calls serialize: every mutate lands", async () => {
    let scene = makeScene("page:conc-inc");
    scene = addNode(scene, "A1", "counter");
    saveScene(scenesDir, scene);

    const N = 8;
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        updateScene(scenesDir, "page:conc-inc", (s) => {
          // Each mutate stamps the node count it observed: if two writers
          // interleave (lost update), two nodes share the same stamp.
          const seen = s.semantic_layer.nodes.length;
          return addNode(s, `B${i + 1}`, `increment-${seen}`);
        }),
      ),
    );

    const final = getScene(scenesDir, "page:conc-inc");
    expect(final.semantic_layer.nodes).toHaveLength(1 + N);
    const stamps = final.semantic_layer.nodes
      .filter((n) => n.key !== "A1")
      .map((n) => n.title);
    // Distinct observed counts => every writer read the previous writer's
    // result: no lost update.
    expect(new Set(stamps).size).toBe(N);
    expect(stamps.map((t) => Number(t.replace("increment-", ""))).sort((a, b) => a - b)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8],
    );
  });

  it("concurrent writers adding distinct comments all apply", async () => {
    let scene = makeScene("page:conc-comments");
    scene = addNode(scene, "A1", "anchor");
    saveScene(scenesDir, scene);
    const anchorId = scene.semantic_layer.nodes[0].id;

    await Promise.all(
      [0, 1, 2, 3, 4].map((i) =>
        updateScene(scenesDir, "page:conc-comments", (current) =>
          addElement(current, "comments", {
            semantic_type: "note",
            title: `note ${i}`,
            provenance: HUMAN,
            anchor: anchorId,
            body: `c${i}`,
          }),
        ),
      ),
    );

    const final = getScene(scenesDir, "page:conc-comments");
    expect(final.semantic_layer.comments).toHaveLength(5);
    expect(final.semantic_layer.comments.map((c) => c.body).sort()).toEqual([
      "c0",
      "c1",
      "c2",
      "c3",
      "c4",
    ]);
  });
});

describe("store v0.11: fresh lock is respected", () => {
  it("a held lock within the stale window is NOT stolen: the writer waits, then proceeds on release", async () => {
    const space = "page:conc-fresh";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));
    mkdirSync(lock); // fresh: mtime is now, well inside the 30s window

    let done = false;
    const pending = updateScene(scenesDir, space, (s) => addNode(s, "A1", "x")).then((r) => {
      done = true;
      return r;
    });

    await new Promise((resolve) => setTimeout(resolve, 300));
    // Still waiting: the fresh lock was neither stolen nor bypassed.
    expect(done).toBe(false);
    expect(existsSync(lock)).toBe(true);

    rmdirSync(lock); // the holder releases
    await pending;
    expect(done).toBe(true);
    expect(getScene(scenesDir, space).semantic_layer.nodes.map((n) => n.title)).toEqual(["x"]);
  });
});

describe("store v0.11: stale lock is stolen", () => {
  it("a lock older than 30s is stolen and the next writer proceeds", async () => {
    const space = "page:conc-stale";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));
    mkdirSync(lock);
    makeLockStale(lock);

    const result = await updateScene(scenesDir, space, (s) => addNode(s, "A1", "after steal"));
    expect(result.semantic_layer.nodes.map((n) => n.title)).toContain("after steal");
    // The writer released the lock it acquired.
    expect(existsSync(lock)).toBe(false);
  });

  it("saveScene (sync path) steals a stale lock and writes", () => {
    const space = "page:conc-stale-sync";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));
    mkdirSync(lock);
    makeLockStale(lock);

    // The sync steal must remove the empty stale lock (rmdir semantics) and
    // the write proceeds; it must not time out.
    saveScene(scenesDir, addNode(makeScene(space), "A1", "sync after steal"));
    expect(getScene(scenesDir, space).semantic_layer.nodes[0].title).toBe("sync after steal");
    expect(existsSync(lock)).toBe(false);
  });
});

describe("store v0.11: non-recursive steal safety (audit finding)", () => {
  it("a stale lock directory that is NOT empty is NOT stolen: writer times out, contents survive", async () => {
    const space = "page:conc-held";
    saveScene(scenesDir, makeScene(space));
    const lock = documentLockPath(sceneFilePath(scenesDir, space));
    mkdirSync(lock);
    writeFileSync(join(lock, "holder-marker"), "held", "utf8");
    makeLockStale(lock);

    // The steal must fail safely (non-recursive removal on a non-empty dir);
    // the writer retries until the lock deadline and then times out.
    let error: unknown;
    try {
      await updateScene(scenesDir, space, (s) => addNode(s, "A1", "x"));
      expect.unreachable();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FathomStoreError);
    expect((error as FathomStoreError).code).toBe("lock_timeout");
    // The lock directory and its contents were NOT destroyed.
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(join(lock, "holder-marker"))).toBe(true);
    // The stored scene was never touched.
    expect(getScene(scenesDir, space).semantic_layer.nodes).toHaveLength(0);

    rmSync(lock, { recursive: true, force: true });
  }, 20_000);
});