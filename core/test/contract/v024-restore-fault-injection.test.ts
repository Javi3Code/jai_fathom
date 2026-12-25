/**
 * v0.24 contract: fault injection during `restoreVersion`
 * (odd/tasks/fathom-eval-external-2.md T1 — S1, eval §5 verbatim):
 *
 * «Una prueba especialmente valiosa sería ejecutar escenarios de fallo durante
 * una restauración: interrupción después de guardar snapshots, después de
 * actualizar el board y antes de escribir la escena. El objetivo sería
 * demostrar que el sistema siempre puede identificar el estado resultante y
 * recuperarse sin perder información.»
 *
 * The documented write order of `restoreVersion` (R1-001/R3-001/R4-001):
 *
 *   1. persist the PRE-RESTORE backup snapshot (the current scene content);
 *   2. persist the restored version's own snapshot;
 *   3. commit BOTH version records (backup + restored) in ONE `updateBoard`;
 *   4. ONLY THEN `saveScene` (the live scene write is LAST).
 *
 * A fault is injected at each stage through the TEST-ONLY module-boundary seam
 * the v0.22 R4-003 probe established (`vi.mock` on the store module): every
 * document write in the codebase goes through `lockHelpers.writeAtomicChecked`
 * (store.ts), so the seam wraps it and fails the write of a chosen document
 * (keyed by file name), and replaces `saveScene` for the scene-write stage.
 * Production is never modified and never arms the probe; the assertions all go
 * through the public library surface (`restoreVersion`, `getScene`, `getBoard`,
 * `getVersionSnapshot`, `listCommands`, raw file reads for byte-identity — the
 * v022/v023 convention).
 *
 * What each failure point leaves behind (pinned below):
 *
 * - SNAPSHOT-PERSISTENCE failure (stage 1/2, before the board commit): the
 *   live scene and the board are BYTE-IDENTICAL (the scene write has not run);
 *   a snapshot already persisted is an ORPHAN (no board record) — never read
 *   by a version lookup, harmless; a later restore still succeeds.
 * - BOARD-COMMIT failure (stage 3): the live scene is BYTE-IDENTICAL; BOTH
 *   snapshots (backup + restored) are persisted but orphaned; a later restore
 *   still succeeds.
 * - SCENE-WRITE failure (stage 4, AFTER the board commit) — the
 *   partially-applied restore the eval names: the board ALREADY records the
 *   new version + the `pre_restore_version` backup, while the live scene still
 *   holds the pre-restore content. Recovery: restoring the `pre_restore_version`
 *   backup (or re-running the restore) yields a valid scene with NO information
 *   loss — the backup version carries its own snapshot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomError,
  FathomStoreError,
  boardFilePath,
  getBoard,
  getScene,
  getVersionSnapshot,
  listCommands,
  restoreVersion,
  sceneFilePath,
  versionSnapshotsFilePath,
  type Scene,
} from "../../src/index.js";
import { ACTOR, seedRestorableVersion } from "./v023-restore-fixtures.js";

/**
 * The fault-injection probe (TEST-ONLY seam, the v0.22 R4-003 pattern):
 * `failAt` arms which stage of the restore write order fails; the wrapped
 * `lockHelpers.writeAtomicChecked` fails the write of the matching document,
 * and the replaced `saveScene` fails the live-scene write. `snapshotWrites`
 * counts snapshot-store writes since arming, so `snapshotWriteIndex` selects
 * WHICH snapshot write fails (0 = the pre-restore backup, 1 = the restored
 * version's own snapshot).
 */
const faultProbe = vi.hoisted(() => ({
  /** The armed fault stage (null = no fault — every write passes through). */
  failAt: null as null | "snapshot" | "board" | "scene",
  /** For "snapshot": the 0-based snapshot-store write index to fail. */
  snapshotWriteIndex: 0,
  /** Snapshot-store writes observed since arming. */
  snapshotWrites: 0,
  /** Unique marker in the injected error message (identifies the fault). */
  marker: "FAULT-INJECTION-v024",
}));

vi.mock("../../src/store.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/store.js")>();
  const { FathomStoreError } = await import("../../src/errors.js");
  type WriteArgs = Parameters<typeof original.lockHelpers.writeAtomicChecked>;
  type SaveSceneArgs = Parameters<typeof original.saveScene>;
  return {
    ...original,
    lockHelpers: {
      ...original.lockHelpers,
      writeAtomicChecked(lockPath: WriteArgs[0], lease: WriteArgs[1], documentFile: string, value: unknown): void {
        // The frozen snapshot-store name (VERSION_SNAPSHOT_FILE) and the board
        // file name are the two documents the seam can fail by stage.
        if (faultProbe.failAt === "snapshot" && documentFile.endsWith("version-snapshots.json")) {
          const index = faultProbe.snapshotWrites++;
          if (index === faultProbe.snapshotWriteIndex) {
            throw new FathomStoreError(
              `${faultProbe.marker} snapshot: simulated snapshot-store write failure (write #${index})`,
              "snapshot_write_failed",
            );
          }
        }
        if (faultProbe.failAt === "board" && documentFile.endsWith("board.json")) {
          throw new FathomStoreError(
            `${faultProbe.marker} board: simulated board-commit failure`,
            "board_write_failed",
          );
        }
        original.lockHelpers.writeAtomicChecked(lockPath, lease, documentFile, value);
      },
    },
    saveScene(scenesDir: SaveSceneArgs[0], scene: SaveSceneArgs[1]): void {
      if (faultProbe.failAt === "scene") {
        throw new FathomStoreError(
          `${faultProbe.marker} scene: simulated live-scene write failure`,
          "scene_write_failed",
        );
      }
      original.saveScene(scenesDir, scene);
    },
  };
});

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v024-fault-"));
});

afterEach(() => {
  disarmFault();
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Arm the fault at a stage of the restore write order. */
function armFault(stage: "snapshot" | "board" | "scene", snapshotWriteIndex = 0): void {
  faultProbe.failAt = stage;
  faultProbe.snapshotWriteIndex = snapshotWriteIndex;
  faultProbe.snapshotWrites = 0;
}

/** Disarm the fault (every write passes through again). */
function disarmFault(): void {
  faultProbe.failAt = null;
  faultProbe.snapshotWriteIndex = 0;
  faultProbe.snapshotWrites = 0;
}

/**
 * Run the restore with the armed fault and capture the thrown error (the fault
 * is disarmed immediately after, so the recovery operations run clean).
 */
async function captureRestoreFailure(versionId: string): Promise<unknown> {
  let thrown: unknown;
  try {
    await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
  } catch (error) {
    thrown = error;
  } finally {
    disarmFault();
  }
  return thrown;
}

/** Assert the surfaced error is the injected typed store fault for a stage. */
function expectInjectedFault(thrown: unknown, code: string): void {
  expect(thrown).toBeInstanceOf(FathomStoreError);
  expect((thrown as FathomError).code).toBe(code);
  // The unique marker proves the surfaced error IS the injected fault (no
  // production code path produces it) — the seam fired at the right stage.
  expect((thrown as Error).message).toContain(faultProbe.marker);
}

/** Sorted node keys of a scene (the fixture's content fingerprint). */
function nodeKeys(scene: Scene): string[] {
  return scene.semantic_layer.nodes.map((n) => n.key).sort();
}

/** The stored snapshot document as JSON (raw, the v022/v023 convention). */
function rawSnapshotDoc(): {
  schema_version: string;
  snapshots: Array<{ version_id: string; space_id: string; scene: Scene; captured_at: string }>;
} {
  return JSON.parse(readFileSync(versionSnapshotsFilePath(scenesDir), "utf8"));
}

// ---------------------------------------------------------------------------
// Stage 1/2 — snapshot-persistence failure (before the board commit)
// ---------------------------------------------------------------------------

describe("v0.24 S1: fault injection — snapshot-persistence failure (before the board commit)", () => {
  it("failure on the FIRST snapshot write (pre-restore backup): typed error, live scene and board byte-identical, nothing orphaned, a later restore still succeeds", async () => {
    const spaceId = "page:v024-fault-snap-first";
    const { versionId, snapshotScene } = seedRestorableVersion(scenesDir, spaceId);
    // The pre-restore current content (A1 + A2 — evolved after the version).
    const preRestoreScene = getScene(scenesDir, spaceId);
    expect(nodeKeys(preRestoreScene)).toEqual(["A1", "A2"]);
    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const boardBefore = readFileSync(boardFilePath(scenesDir), "utf8");

    // Fail the FIRST snapshot-store write (the pre-restore backup snapshot).
    armFault("snapshot", 0);
    const thrown = await captureRestoreFailure(versionId);

    // The typed error surfaces (the injected FathomStoreError).
    expectInjectedFault(thrown, "snapshot_write_failed");

    // State left behind: NOTHING was written — the failure precedes the board
    // commit and the scene write, so the live scene and the board are
    // byte-identical, no version was recorded, no command was logged.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(readFileSync(boardFilePath(scenesDir), "utf8")).toBe(boardBefore);
    expect(getBoard(scenesDir).versions).toHaveLength(1);
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(0);
    // The snapshot store is intact: only v1's entry, unchanged (no orphan).
    const doc = rawSnapshotDoc();
    expect(doc.snapshots).toHaveLength(1);
    expect(doc.snapshots[0].version_id).toBe(versionId);
    expect(getVersionSnapshot(scenesDir, versionId)!.scene).toEqual(snapshotScene);

    // No orphan effect: a LATER restore still works end to end.
    const result = await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
    expect(result.scene).toEqual(snapshotScene);
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);
    expect(getBoard(scenesDir).versions).toHaveLength(3); // v1 + backup + restored
    expect(result.pre_restore_version).toBeDefined();
    expect(getVersionSnapshot(scenesDir, result.pre_restore_version!.version_id)!.scene).toEqual(preRestoreScene);
    expect(() => getBoard(scenesDir)).not.toThrow();
  });

  it("failure on the SECOND snapshot write (restored version's snapshot): the orphaned backup snapshot is harmless — board and live scene untouched, a later restore succeeds", async () => {
    const spaceId = "page:v024-fault-snap-second";
    const { versionId, snapshotScene } = seedRestorableVersion(scenesDir, spaceId);
    const preRestoreScene = getScene(scenesDir, spaceId);
    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const boardBefore = readFileSync(boardFilePath(scenesDir), "utf8");

    // Fail the SECOND snapshot-store write (the restored version's own
    // snapshot) — the pre-restore backup snapshot was already persisted.
    armFault("snapshot", 1);
    const thrown = await captureRestoreFailure(versionId);

    expectInjectedFault(thrown, "snapshot_write_failed");

    // State left behind: the pre-restore backup snapshot WAS persisted, but
    // the board commit never ran — the backup is an ORPHAN (no board record).
    // The live scene and the board are byte-identical.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(readFileSync(boardFilePath(scenesDir), "utf8")).toBe(boardBefore);
    expect(getBoard(scenesDir).versions).toHaveLength(1);
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(0);

    // The snapshot store now carries the orphan alongside v1 (the raw read is
    // the v022/v023 convention — the public surface has no snapshot listing).
    const doc = rawSnapshotDoc();
    expect(doc.snapshots).toHaveLength(2);
    const orphanIds = doc.snapshots.map((s) => s.version_id).filter((id) => id !== versionId);
    expect(orphanIds).toHaveLength(1);
    // The orphan holds the pre-restore content (A1 + A2).
    expect(nodeKeys(getVersionSnapshot(scenesDir, orphanIds[0])!.scene)).toEqual(["A1", "A2"]);
    // The orphan is never read by a version lookup: restoring its id fails
    // `unknown_version` (the board has no such record) — harmless.
    await expect(
      restoreVersion(scenesDir, { version_id: orphanIds[0], actor: ACTOR }),
    ).rejects.toMatchObject({ code: "unknown_version" });

    // A later restore still succeeds (the orphan is harmless).
    const result = await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
    expect(result.scene).toEqual(snapshotScene);
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);
    expect(getBoard(scenesDir).versions).toHaveLength(3);
    expect(result.pre_restore_version).toBeDefined();
    expect(() => getBoard(scenesDir)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Stage 3 — board-commit failure (updateBoard throws)
// ---------------------------------------------------------------------------

describe("v0.24 S1: fault injection — board-commit failure (updateBoard throws)", () => {
  it("typed error, live scene byte-identical, BOTH snapshots orphaned but harmless, a later restore still works", async () => {
    const spaceId = "page:v024-fault-board";
    const { versionId, snapshotScene } = seedRestorableVersion(scenesDir, spaceId);
    const preRestoreScene = getScene(scenesDir, spaceId);
    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const boardBefore = readFileSync(boardFilePath(scenesDir), "utf8");

    // Fail the board commit (the ONE updateBoard that records both versions).
    armFault("board");
    const thrown = await captureRestoreFailure(versionId);

    // The typed error surfaces (the injected FathomStoreError). This goes
    // deeper than the v0.22 lock_timeout board-failure test: the snapshot
    // store state is asserted and a later successful restore is proven.
    expectInjectedFault(thrown, "board_write_failed");

    // State left behind: BOTH snapshots (backup + restored) were persisted
    // BEFORE the board commit — both are orphans (no board record). The live
    // scene is byte-identical (the scene write is LAST and never ran) and the
    // board is byte-identical.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(readFileSync(boardFilePath(scenesDir), "utf8")).toBe(boardBefore);
    expect(getBoard(scenesDir).versions).toHaveLength(1);
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(0);

    // The snapshot store state: v1 + the two orphans (backup + restored).
    const doc = rawSnapshotDoc();
    expect(doc.snapshots).toHaveLength(3);
    const orphanIds = doc.snapshots.map((s) => s.version_id).filter((id) => id !== versionId);
    expect(orphanIds).toHaveLength(2);
    // The orphans carry valid scenes: the pre-restore content (A1 + A2) and
    // the restored content (A1) — both readable through the public surface.
    expect(nodeKeys(getVersionSnapshot(scenesDir, orphanIds[0])!.scene)).toEqual(["A1", "A2"]);
    expect(nodeKeys(getVersionSnapshot(scenesDir, orphanIds[1])!.scene)).toEqual(["A1"]);
    // The orphans are unreachable through version lookups (no board record).
    await expect(
      restoreVersion(scenesDir, { version_id: orphanIds[0], actor: ACTOR }),
    ).rejects.toMatchObject({ code: "unknown_version" });

    // A later restore still works end to end (the orphans are harmless).
    const result = await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
    expect(result.scene).toEqual(snapshotScene);
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);
    expect(getBoard(scenesDir).versions).toHaveLength(3); // v1 + backup + restored
    expect(result.pre_restore_version).toBeDefined();
    expect(getVersionSnapshot(scenesDir, result.pre_restore_version!.version_id)!.scene).toEqual(preRestoreScene);
    expect(() => getBoard(scenesDir)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Stage 4 — scene-write failure AFTER the board commit (the partially-applied
// restore the eval names)
// ---------------------------------------------------------------------------

describe("v0.24 S1: fault injection — scene-write failure after the board commit", () => {
  it("typed error, the board records the new version + pre_restore_version backup, and restoring the backup recovers the scene with no information loss", async () => {
    const spaceId = "page:v024-fault-scene";
    const { versionId, snapshotScene } = seedRestorableVersion(scenesDir, spaceId);
    // The pre-restore current content (A1 + A2 — the unversioned edit).
    const preRestoreScene = getScene(scenesDir, spaceId);
    expect(nodeKeys(preRestoreScene)).toEqual(["A1", "A2"]);
    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");

    // Fail the live-scene write (saveScene — the LAST step).
    armFault("scene");
    const thrown = await captureRestoreFailure(versionId);

    // The typed error surfaces (the injected FathomStoreError).
    expectInjectedFault(thrown, "scene_write_failed");

    // State left behind — the PARTIALLY-APPLIED restore: the board commit
    // SUCCEEDED, so the board records the new version AND the pre-restore
    // backup; the live scene write failed, so the live scene still holds the
    // pre-restore content. The state is fully identifiable from the board.
    const board = getBoard(scenesDir);
    expect(board.versions).toHaveLength(3); // v1 + backup + new version
    const children = board.versions.filter((v) => v.parent_version_id === versionId);
    expect(children).toHaveLength(2);
    const backup = children.find((v) => v.label !== undefined && v.label.includes("Pre-restore"));
    const restored = children.find((v) => v !== backup);
    expect(backup).toBeDefined();
    expect(restored).toBeDefined();
    expect(backup!.parent_version_id).toBe(versionId);
    expect(restored!.parent_version_id).toBe(versionId);

    // The live scene is still the pre-restore content (the write failed).
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(nodeKeys(getScene(scenesDir, spaceId))).toEqual(["A1", "A2"]);
    // No lifecycle command: the log write runs AFTER the scene write.
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(0);

    // Both recorded versions carry their snapshots (persisted before the
    // board commit): the backup holds the pre-restore content, the restored
    // version holds the restored content.
    expect(getVersionSnapshot(scenesDir, backup!.version_id)!.scene).toEqual(preRestoreScene);
    expect(getVersionSnapshot(scenesDir, restored!.version_id)!.scene).toEqual(snapshotScene);

    // Recovery: restoring the pre_restore_version backup yields a valid scene
    // with NO information loss — the unversioned edit (A2) comes back. (The
    // alternative recovery — re-running the original restore — also works: the
    // restored version's snapshot is intact.)
    const recovered = await restoreVersion(scenesDir, { version_id: backup!.version_id, actor: ACTOR });
    expect(recovered.scene).toEqual(preRestoreScene);
    expect(getScene(scenesDir, spaceId)).toEqual(preRestoreScene);
    expect(nodeKeys(getScene(scenesDir, spaceId))).toEqual(["A1", "A2"]);
    // The board stays consistent (integrity holds; the chain stays acyclic).
    expect(() => getBoard(scenesDir)).not.toThrow();
    expect(getBoard(scenesDir).versions).toHaveLength(5); // + the recovery's backup + version
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(1);
  });
});