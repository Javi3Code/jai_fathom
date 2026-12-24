/**
 * Shared restore fixtures for the v0.23 contract suites
 * (v023-consistency.test.ts and v023-restore-concurrency.test.ts).
 *
 * Not a test file (vitest includes only `*.test.ts`); the single canonical
 * copy of the restore-era fixtures both suites seed from:
 *
 * - seedScene: a scene with one keyed node A1, saved;
 * - seedBoard: the space + one active branch, saved;
 * - recordVersionWithoutSnapshot: a board version with NO snapshot (the
 *   pre-change era), returning the version id;
 * - seedRestorableVersion: the full post-change batch-close shape (version v1
 *   WITH its snapshot) plus a scene that evolves afterwards (A2 added).
 *
 * Every helper goes through the public API exported from `../../src/index.js`
 * and writes into the caller's isolated temp scenes dir.
 */
import {
  addBranch,
  addElement,
  createBoard,
  createScene,
  getBoard,
  getScene,
  recordBatchVersion,
  saveBoard,
  saveScene,
  saveVersionSnapshot,
  type Board,
  type Scene,
} from "../../src/index.js";

export const HUMAN = { kind: "human", origin: "operator" } as const;
export const ACTOR = "operator";

/** Seed a scene with one keyed node A1 and save it. */
export function seedScene(scenesDir: string, spaceId: string): Scene {
  let scene = createScene(spaceId);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Captura de contexto",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
  return scene;
}

/** Seed the board: the space, one active branch (the public mutator), saved. */
export function seedBoard(scenesDir: string, spaceId: string): Board {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Restore fixture workspace", status: "open" });
  const withBranch = addBranch(board, { space_id: spaceId, label: "main" });
  saveBoard(scenesDir, withBranch);
  return getBoard(scenesDir);
}

/**
 * Record a board version for the space WITHOUT a snapshot (the pre-change
 * era: version records carry no content) and save the board. Returns the
 * version id.
 */
export function recordVersionWithoutSnapshot(scenesDir: string, spaceId: string, batchId: string): string {
  const board = getBoard(scenesDir);
  const before = new Set(board.versions.map((v) => v.version_id));
  const next = recordBatchVersion(board, { space_id: spaceId, batch_id: batchId, actor: ACTOR });
  saveBoard(scenesDir, next);
  const created = next.versions.find((v) => !before.has(v.version_id));
  if (!created) throw new Error("recordVersionWithoutSnapshot: no version created");
  return created.version_id;
}

/**
 * Full restore fixture: seeded scene (A1) + board (space, active branch) + a
 * recorded version v1 WITH its snapshot (the post-change batch-close shape),
 * then the scene evolves (A2 added). Returns { versionId, snapshotScene }.
 */
export function seedRestorableVersion(
  scenesDir: string,
  spaceId: string,
  batchId = "btc:v023-restore-seed-batch",
): { versionId: string; snapshotScene: Scene } {
  const scene = seedScene(scenesDir, spaceId);
  seedBoard(scenesDir, spaceId);
  const versionId = recordVersionWithoutSnapshot(scenesDir, spaceId, batchId);
  saveVersionSnapshot(scenesDir, { version_id: versionId, space_id: spaceId, scene });
  // The scene evolves after the version was recorded.
  let evolved = getScene(scenesDir, spaceId);
  evolved = addElement(evolved, "nodes", {
    semantic_type: "task",
    title: "Evolved after the version",
    provenance: HUMAN,
    key: "A2",
  });
  saveScene(scenesDir, evolved);
  return { versionId, snapshotScene: scene };
}