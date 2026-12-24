/**
 * v0.23 contract: adversarial concurrency for the version-restore path
 * (odd/tasks/fathom-core-consistency.md, T2 — S2, eval §11 P0: «Ejecutar
 * pruebas adversariales de concurrencia», extended to the restore path — the
 * v0.20 lock suite covers the store lock, not restore-vs-write interleavings).
 *
 * Pinned here (all deterministic — no sleeps beyond the lock's own bounded
 * waits; stale-lock fixtures use the lock's stale-reclaim mechanism via
 * backdated mtimes, the v0.20 lock-stress pattern):
 *
 * 1. CONCURRENT RESTORE + saveScene on the same space: the scene lock
 *    serializes the two writers; the final scene is VALID (validateScene +
 *    assertSceneIntegrity) and equals ONE of the two writes — never torn or
 *    merged content.
 * 2. A snapshot whose embedded `scene.space_id` mismatches the version's:
 *    `invalid_version_snapshot` (typed, before any write) and the live scene
 *    file is byte-identical before/after.
 * 3. Restore of a version recorded WITHOUT a snapshot (the pre-snapshot era):
 *    `version_snapshot_unavailable` (typed error, never a crash), the live
 *    scene untouched.
 * 4. A stale lock (a lock directory older than the reclaim threshold, and an
 *    interrupted-release `.releasing.*` residue) present during a restore:
 *    the operation completes and the snapshot store still validates after it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomError,
  FathomIntegrityError,
  addElement,
  assertSceneIntegrity,
  boardFilePath,
  getBoard,
  getScene,
  getVersionSnapshot,
  listCommands,
  restoreVersion,
  saveScene,
  sceneFilePath,
  validateScene,
  versionSnapshotsFilePath,
  type Scene,
} from "../../src/index.js";
import {
  ACTOR,
  HUMAN,
  recordVersionWithoutSnapshot,
  seedBoard,
  seedRestorableVersion,
  seedScene,
} from "./v023-restore-fixtures.js";
import { documentLockPath } from "../../src/store.js";
import { LOCK_STALE_MS } from "../../src/lock.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v023-restore-conc-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Deep-equality probe through vitest's matcher (no internals). */
function tryEquals(actual: Scene, expected: Scene): boolean {
  try {
    expect(actual).toEqual(expected);
    return true;
  } catch {
    return false;
  }
}

/** Backdate a path's mtime past the lock's stale window (the v0.20 pattern). */
function backdatePastStaleWindow(path: string): void {
  const old = (Date.now() - LOCK_STALE_MS - 5_000) / 1000;
  utimesSync(path, old, old);
}

// ---------------------------------------------------------------------------
// S2 — concurrent restore + saveScene: the scene lock serializes, no torn scene
// ---------------------------------------------------------------------------

describe("v0.23 S2: concurrent restore + saveScene on the same space", () => {
  it("the final scene is valid and equals one of the two writes (no torn or merged content)", async () => {
    const spaceId = "page:v023-conc-restore-save";
    const { versionId, snapshotScene } = seedRestorableVersion(scenesDir, spaceId);
    // The concurrent writer's scene: the evolved content PLUS a new node —
    // clearly distinct from the restored snapshot (A1 only).
    let concurrentWrite = getScene(scenesDir, spaceId);
    concurrentWrite = addElement(concurrentWrite, "nodes", {
      semantic_type: "concept",
      title: "Concurrent write",
      provenance: HUMAN,
      key: "B1",
    });
    expect(concurrentWrite.semantic_layer.nodes.map((n) => n.key).sort()).toEqual(["A1", "A2", "B1"]);

    // Both writers fire together: the scene lock must serialize them.
    await Promise.all([
      restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR }),
      saveScene(scenesDir, concurrentWrite),
    ]);

    const final = getScene(scenesDir, spaceId);
    // The deep-equality checks below pin the final scene to one of the two
    // writers' exact shapes; a torn/merged scene differing from both fails.
    const matchesSnapshot = tryEquals(final, snapshotScene);
    const matchesConcurrent = tryEquals(final, concurrentWrite);
    expect(
      matchesSnapshot || matchesConcurrent,
      `the final scene must equal one of the two writes (keys: ${final.semantic_layer.nodes.map((n) => n.key).join(",")})`,
    ).toBe(true);

    // The final scene is valid and integral (the lock discipline held).
    expect(validateScene(final).valid).toBe(true);
    expect(() => assertSceneIntegrity(final)).not.toThrow();

    // The restore committed its side of the operation: the board carries the
    // restored version + its pre-restore backup, and the lifecycle is logged.
    const board = getBoard(scenesDir);
    expect(board.versions).toHaveLength(3); // v1 + restore + pre-restore backup
    expect(() => getBoard(scenesDir)).not.toThrow();
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(1);

    // No lock residue at the scene lock path.
    expect(existsSync(documentLockPath(sceneFilePath(scenesDir, spaceId)))).toBe(false);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// S2 — space_id mismatch in the embedded snapshot scene
// ---------------------------------------------------------------------------

describe("v0.23 S2: a snapshot whose embedded scene.space_id mismatches", () => {
  it("fails invalid_version_snapshot and leaves the live scene byte-identical", async () => {
    const spaceId = "page:v023-conc-mismatch";
    const { versionId } = seedRestorableVersion(scenesDir, spaceId);

    // Hand-corrupt the stored snapshot: the entry-level space_id is correct
    // but the embedded scene belongs to another space (R1-002 adversarial
    // fixture — the restore must refuse BEFORE any write).
    const doc = JSON.parse(readFileSync(versionSnapshotsFilePath(scenesDir), "utf8")) as {
      schema_version: string;
      snapshots: Array<{ version_id: string; space_id: string; scene: Scene; captured_at: string }>;
    };
    const entry = doc.snapshots.find((s) => s.version_id === versionId)!;
    entry.scene = { ...entry.scene, space_id: "page:v023-other-space" } as Scene;
    writeFileSync(versionSnapshotsFilePath(scenesDir), JSON.stringify(doc), "utf8");

    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const boardBefore = readFileSync(boardFilePath(scenesDir), "utf8");
    const versionsBefore = getBoard(scenesDir).versions.length;

    let thrown: unknown;
    try {
      await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomError);
    expect((thrown as FathomError).code).toBe("invalid_version_snapshot");

    // Nothing was written: the live scene and the board are byte-identical,
    // no new version, no command recorded.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(readFileSync(boardFilePath(scenesDir), "utf8")).toBe(boardBefore);
    expect(getBoard(scenesDir).versions).toHaveLength(versionsBefore);
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(0);

    // The snapshot store itself is still well-formed (the corruption is a
    // domain mismatch, not a malformed document).
    expect(getVersionSnapshot(scenesDir, versionId)).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// S2 — pre-snapshot-era version
// ---------------------------------------------------------------------------

describe("v0.23 S2: restore of a version recorded without a snapshot", () => {
  it("fails version_snapshot_unavailable (typed, never a crash) and leaves the live scene untouched", async () => {
    const spaceId = "page:v023-conc-nosnap";
    seedScene(scenesDir, spaceId);
    seedBoard(scenesDir, spaceId);
    const versionId = recordVersionWithoutSnapshot(scenesDir, spaceId, "btc:v023-conc-legacy-batch");
    expect(getVersionSnapshot(scenesDir, versionId)).toBeUndefined();

    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const boardBefore = readFileSync(boardFilePath(scenesDir), "utf8");
    const versionsBefore = getBoard(scenesDir).versions.length;

    let thrown: unknown;
    try {
      await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expect((thrown as FathomError).code).toBe("version_snapshot_unavailable");

    // Nothing was written: the live scene and the board are byte-identical,
    // no new version, no command recorded.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(readFileSync(boardFilePath(scenesDir), "utf8")).toBe(boardBefore);
    expect(getBoard(scenesDir).versions).toHaveLength(versionsBefore);
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// S2 — stale locks during a restore: the snapshot store survives
// ---------------------------------------------------------------------------

describe("v0.23 S2: a stale lock during restore does not corrupt the snapshot store", () => {
  it("a stale lock directory (older than the reclaim threshold) is reclaimed and the store still validates", async () => {
    const spaceId = "page:v023-conc-stale-lock";
    const { versionId, snapshotScene } = seedRestorableVersion(scenesDir, spaceId);

    // A stale bare lock directory at the snapshot store's lock path: no owner
    // record, mtime backdated past the stale window — the state a dead
    // process leaves behind. The restore's snapshot write must steal/reclaim
    // it and complete.
    const snapshotLock = documentLockPath(versionSnapshotsFilePath(scenesDir));
    mkdirSync(snapshotLock);
    backdatePastStaleWindow(snapshotLock);

    const result = await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });

    // The restore completed: the live scene is the restored snapshot.
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);
    expect(result.version.parent_version_id).toBe(versionId);

    // The stale lock was reclaimed and released: no residue at the path.
    expect(existsSync(snapshotLock)).toBe(false);

    // The snapshot store still validates: every entry reads through the
    // public surface and the stored document parses with the expected shape.
    const doc = JSON.parse(readFileSync(versionSnapshotsFilePath(scenesDir), "utf8")) as {
      schema_version: string;
      snapshots: Array<{ version_id: string; space_id: string; scene: Scene; captured_at: string }>;
    };
    expect(Array.isArray(doc.snapshots)).toBe(true);
    expect(doc.snapshots).toHaveLength(3); // v1 + pre-restore backup + restored version
    expect(getVersionSnapshot(scenesDir, versionId)!.scene).toEqual(snapshotScene);
    expect(getVersionSnapshot(scenesDir, result.pre_restore_version!.version_id)).toBeDefined();
    expect(getVersionSnapshot(scenesDir, result.version.version_id)!.scene).toEqual(snapshotScene);
    // The board is consistent with the store.
    expect(getBoard(scenesDir).versions).toHaveLength(3);
  }, 30_000);

  it("an interrupted-release residue (.releasing.* trash) is swept and the store still validates", async () => {
    const spaceId = "page:v023-conc-stale-trash";
    const { versionId, snapshotScene } = seedRestorableVersion(scenesDir, spaceId);

    // Simulate interrupted-release residue at the snapshot store's lock path:
    // a `.releasing.*` trash directory older than the stale window whose
    // owner record has expired (the v0.20 residue pattern).
    const snapshotLock = documentLockPath(versionSnapshotsFilePath(scenesDir));
    const residue = `${snapshotLock}.releasing.4242.11111111-1111-4111-8111-111111111111`;
    mkdirSync(residue, { recursive: true });
    writeFileSync(
      join(residue, "owner.json"),
      JSON.stringify({ owner: "dead:1", fencing: 1, expires: Date.now() - 60_000 }),
      "utf8",
    );
    backdatePastStaleWindow(residue);

    const result = await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });

    // The restore completed and the bounded sweep reclaimed the residue.
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);
    expect(existsSync(residue)).toBe(false);
    expect(existsSync(snapshotLock)).toBe(false);

    // The snapshot store still validates after the operation.
    const doc = JSON.parse(readFileSync(versionSnapshotsFilePath(scenesDir), "utf8")) as {
      schema_version: string;
      snapshots: Array<{ version_id: string; space_id: string; scene: Scene; captured_at: string }>;
    };
    expect(Array.isArray(doc.snapshots)).toBe(true);
    expect(doc.snapshots).toHaveLength(3);
    expect(getVersionSnapshot(scenesDir, versionId)!.scene).toEqual(snapshotScene);
    expect(getVersionSnapshot(scenesDir, result.pre_restore_version!.version_id)).toBeDefined();
    expect(getVersionSnapshot(scenesDir, result.version.version_id)!.scene).toEqual(snapshotScene);
    expect(getBoard(scenesDir).versions).toHaveLength(3);
  }, 30_000);
});