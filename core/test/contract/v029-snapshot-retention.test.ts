/**
 * v0.29 contract: version-snapshot retention (odd/tasks/fathom-snapshot-retention.md,
 * T1 A1 dedup + T2 A2 compaction; S1 «Retención de snapshots (memoria)»,
 * S2 additive-only design constraint).
 *
 * The version-snapshot store (`<scenesDir>/version-snapshots.json`) keeps a
 * FULL scene copy per version and grew unboundedly. This contract bounds it
 * with the conservative domain-function delivery (NO new MCP tool; the frozen
 * 41-tool surface is untouched):
 *
 * - A1 DEDUP (non-destructive): `saveVersionSnapshot` stores an additive
 *   optional `scene_ref: { version_id }` instead of a duplicate `scene` copy
 *   when the incoming scene is deep-equal to the last snapshot of the same
 *   space. `getVersionSnapshot` resolves the ref so callers see the identical
 *   scene. Additive-only: old entries (no scene_ref) read unchanged; a
 *   dangling ref is the typed `invalid_version_snapshot` — never silent.
 *   Zero data loss: overwriting a referenced entry materializes its referrers
 *   (the referrer keeps its ORIGINAL content).
 * - A2 COMPACTION (explicit-only domain function): `compactVersionSnapshots`
 *   keeps the newest `keep_per_space` snapshots PER SPACE plus the protected
 *   entries (the current live scene's latest version, pre-restore backups at
 *   or newer than the cut line, the newest snapshot per parent_version_id
 *   chain head, and every scene_ref target of a kept entry). It REMOVES the
 *   rest and returns `{ removed, kept, total_before, total_after }` —
 *   removals are reported, never silent. NO automatic sweep on write. Bad
 *   `keep_per_space` / blank `actor` fail the typed `invalid_input` BEFORE
 *   any filesystem access.
 * - DEGRADATION: a pruned version restores through the ALREADY-EXISTING typed
 *   `version_snapshot_unavailable` path — never a crash, never a silent
 *   no-op (S2).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomError,
  FathomValidationError,
  addBranch,
  addElement,
  compactVersionSnapshots,
  createBoard,
  createScene,
  getBoard,
  getScene,
  getVersionSnapshot,
  listCommands,
  restoreVersion,
  saveBoard,
  saveScene,
  saveVersionSnapshot,
  versionSnapshotsFilePath,
  type Scene,
} from "../../src/index.js";

/**
 * The report-fault probe (TEST-ONLY seam, the v022 R4-003 / v024 pattern):
 * when `failRecord` is armed, `recordCommand` throws a PLAIN Error (NOT a
 * FathomStoreError) — the R4-COMPACT-LOG-COMMIT-GAP case: the durable
 * `cmd:snapshots-compacted` report is written OUTSIDE the lock, AFTER the
 * removals commit, so any error it throws would surface an exception AFTER
 * the compaction already succeeded. The report is advisory; the removals are
 * the durable effect.
 */
const reportProbe = vi.hoisted(() => ({
  /** Armed: recordCommand throws a plain (non-typed) Error. */
  failRecord: false,
  /** Unique marker in the injected error message (identifies the fault). */
  marker: "FAULT-INJECTION-v029-report",
}));

vi.mock("../../src/command-log.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/command-log.js")>();
  type RecordArgs = Parameters<typeof original.recordCommand>;
  return {
    ...original,
    recordCommand(scenesDir: RecordArgs[0], input: RecordArgs[1]) {
      if (reportProbe.failRecord) {
        throw new Error(`${reportProbe.marker} simulated command-log record failure`);
      }
      return original.recordCommand(scenesDir, input);
    },
  };
});

const HUMAN = { kind: "human", origin: "operator" } as const;
const ACTOR = "operator";

let scenesDir: string;

/** Seed a scene with one keyed node A1 and save it. */
function seedScene(spaceId: string): Scene {
  const scene = addElement(createScene(spaceId), "nodes", {
    semantic_type: "concept",
    title: "Captura de contexto",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
  return scene;
}

/** Seed the board: the space, one active branch (the public mutator), saved. */
function seedBoard(spaceId: string): void {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Retention workspace", status: "open" });
  saveBoard(scenesDir, addBranch(board, { space_id: spaceId, label: "main" }));
}

/** Add a version record to the board (fixed timestamp/label/parent for fixtures). */
function addVersion(
  spaceId: string,
  versionId: string,
  opts: { parent?: string; timestamp?: string; label?: string } = {},
): void {
  const board = getBoard(scenesDir);
  const branch = board.branches.find((b) => b.space_id === spaceId && b.status === "active");
  if (!branch) throw new Error(`addVersion: no active branch for ${spaceId}`);
  board.versions.push({
    version_id: versionId,
    space_id: spaceId,
    branch_id: branch.branch_id,
    author: ACTOR,
    timestamp: opts.timestamp ?? new Date().toISOString(),
    ...(opts.parent !== undefined ? { parent_version_id: opts.parent } : {}),
    ...(opts.label !== undefined ? { label: opts.label } : {}),
  });
  saveBoard(scenesDir, board);
}

/** Evolve a scene with one more keyed node (distinct content per snapshot). */
function evolve(scene: Scene, key: string): Scene {
  return addElement(scene, "nodes", {
    semantic_type: "task",
    title: `Evolved ${key}`,
    provenance: HUMAN,
    key,
  });
}

/** The raw stored snapshot document (the v022/v023 raw-read convention). */
function rawSnapshotDoc(): { schema_version: string; snapshots: Array<Record<string, unknown>> } {
  return JSON.parse(readFileSync(versionSnapshotsFilePath(scenesDir), "utf8"));
}

/** Write a raw snapshot document fixture (controlled captured_at values). */
function writeRawSnapshotDoc(
  entries: Array<{ version_id: string; space_id: string; scene: Scene; captured_at: string }>,
): void {
  writeFileSync(
    versionSnapshotsFilePath(scenesDir),
    JSON.stringify({ schema_version: "0.1.0", snapshots: entries }),
    "utf8",
  );
}

/** A minimal valid scene for a fixture entry (shape validation only). */
function fixtureScene(spaceId: string, key: string): Scene {
  return addElement(createScene(spaceId), "nodes", {
    semantic_type: "concept",
    title: `Fixture ${key}`,
    provenance: HUMAN,
    key: `F${key}`,
  });
}

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v029-retention-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// T1 (A1) — content dedup: scene_ref instead of a duplicate scene copy
// ---------------------------------------------------------------------------

describe("v0.29 T1 (A1): content dedup via scene_ref (non-destructive)", () => {
  it("an identical consecutive scene stores scene_ref (no duplicate scene) and resolves byte-identically", () => {
    const spaceId = "page:v029-dedup";
    seedScene(spaceId);
    seedBoard(spaceId);
    const scene = getScene(scenesDir, spaceId);

    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a1", space_id: spaceId, scene });
    const second = saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a2", space_id: spaceId, scene });

    // The stored shape: the first entry holds the scene; the second carries
    // the additive scene_ref and NO duplicate scene copy.
    const doc = rawSnapshotDoc();
    const first = doc.snapshots.find((s) => s.version_id === "ver:v029-a1")!;
    const entry2 = doc.snapshots.find((s) => s.version_id === "ver:v029-a2")!;
    expect(first.scene).toBeDefined();
    expect(first.scene_ref).toBeUndefined();
    expect(entry2.scene).toBeUndefined();
    expect(entry2.scene_ref).toEqual({ version_id: "ver:v029-a1" });
    // The dedup saved the duplicate: the store holds ONE scene copy.
    expect(doc.snapshots.filter((s) => s.scene !== undefined)).toHaveLength(1);

    // The returned entry reports the ref (additive shape).
    expect(second.scene).toBeUndefined();
    expect(second.scene_ref).toEqual({ version_id: "ver:v029-a1" });

    // getVersionSnapshot resolves the ref: callers see the identical scene.
    const read = getVersionSnapshot(scenesDir, "ver:v029-a2")!;
    expect(read.scene).toEqual(scene);
    expect(JSON.stringify(read.scene)).toBe(JSON.stringify(scene));
    // The first entry reads unchanged (additive-only compat).
    expect(getVersionSnapshot(scenesDir, "ver:v029-a1")!.scene).toEqual(scene);
  });

  it("restore of a deduped version succeeds (the resolved scene is the restore source)", async () => {
    const spaceId = "page:v029-dedup-restore";
    seedScene(spaceId);
    seedBoard(spaceId);
    const scene = getScene(scenesDir, spaceId);
    addVersion(spaceId, "ver:v029-a1r");
    addVersion(spaceId, "ver:v029-a2r");
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a1r", space_id: spaceId, scene });
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a2r", space_id: spaceId, scene });
    // The second entry is deduped (a ref, no scene copy).
    expect(rawSnapshotDoc().snapshots.find((s) => s.version_id === "ver:v029-a2r")!.scene).toBeUndefined();

    const result = await restoreVersion(scenesDir, { version_id: "ver:v029-a2r", actor: ACTOR });
    expect(result.scene).toEqual(scene);
    expect(getScene(scenesDir, spaceId)).toEqual(scene);
    expect(result.version.parent_version_id).toBe("ver:v029-a2r");
  });

  it("a changed scene stores a full copy (dedup only for identical consecutive content)", () => {
    const spaceId = "page:v029-dedup-changed";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a3", space_id: spaceId, scene });
    const evolved = evolve(scene, "A2");
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a4", space_id: spaceId, scene: evolved });

    const doc = rawSnapshotDoc();
    const entry = doc.snapshots.find((s) => s.version_id === "ver:v029-a4")!;
    expect(entry.scene).toEqual(evolved);
    expect(entry.scene_ref).toBeUndefined();
    expect(getVersionSnapshot(scenesDir, "ver:v029-a4")!.scene).toEqual(evolved);
  });

  it("overwriting a referenced entry materializes the referrer (zero data loss)", () => {
    const spaceId = "page:v029-dedup-overwrite";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a5", space_id: spaceId, scene });
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a6", space_id: spaceId, scene });
    // v6 refs v5.
    expect(rawSnapshotDoc().snapshots.find((s) => s.version_id === "ver:v029-a6")!.scene_ref).toEqual({
      version_id: "ver:v029-a5",
    });

    // Re-save v5 with DIFFERENT content: the referrer keeps its ORIGINAL
    // content (materialized), never silently follows the overwrite.
    const changed = evolve(scene, "A2");
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a5", space_id: spaceId, scene: changed });

    const doc = rawSnapshotDoc();
    const entry5 = doc.snapshots.find((s) => s.version_id === "ver:v029-a5")!;
    const entry6 = doc.snapshots.find((s) => s.version_id === "ver:v029-a6")!;
    expect(entry5.scene).toEqual(changed);
    expect(entry5.scene_ref).toBeUndefined();
    expect(entry6.scene).toEqual(scene);
    expect(entry6.scene_ref).toBeUndefined();
    expect(getVersionSnapshot(scenesDir, "ver:v029-a6")!.scene).toEqual(scene);
    expect(getVersionSnapshot(scenesDir, "ver:v029-a5")!.scene).toEqual(changed);
  });

  it("an upsert of the same version never self-references", () => {
    const spaceId = "page:v029-dedup-self";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a7", space_id: spaceId, scene });
    // The last snapshot of the space IS the incoming version: no self-ref.
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a7", space_id: spaceId, scene });
    const entry = rawSnapshotDoc().snapshots.find((s) => s.version_id === "ver:v029-a7")!;
    expect(entry.scene).toEqual(scene);
    expect(entry.scene_ref).toBeUndefined();
    expect(rawSnapshotDoc().snapshots).toHaveLength(1);
  });

  it("write-time refs flatten to the scene holder (resolution stays one lookup)", () => {
    const spaceId = "page:v029-dedup-chain";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a8", space_id: spaceId, scene });
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a9", space_id: spaceId, scene });
    // The third identical save: the last entry (a9) is itself a ref; the new
    // ref points at the HOLDER (a8), not at the intermediate ref.
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-a10", space_id: spaceId, scene });
    const doc = rawSnapshotDoc();
    expect(doc.snapshots.find((s) => s.version_id === "ver:v029-a9")!.scene_ref).toEqual({
      version_id: "ver:v029-a8",
    });
    expect(doc.snapshots.find((s) => s.version_id === "ver:v029-a10")!.scene_ref).toEqual({
      version_id: "ver:v029-a8",
    });
    expect(getVersionSnapshot(scenesDir, "ver:v029-a10")!.scene).toEqual(scene);
  });

  it("an old store file (no scene_ref) reads and restores unchanged (additive-only compat)", async () => {
    const spaceId = "page:v029-compat-old";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    addVersion(spaceId, "ver:v029-old");
    // A pre-A1 store document: entries carry a scene and NO scene_ref.
    writeRawSnapshotDoc([
      { version_id: "ver:v029-old", space_id: spaceId, scene, captured_at: "2025-01-01T00:00:00.000Z" },
    ]);

    const read = getVersionSnapshot(scenesDir, "ver:v029-old")!;
    expect(read.scene).toEqual(scene);
    expect(read.scene_ref).toBeUndefined();

    const result = await restoreVersion(scenesDir, { version_id: "ver:v029-old", actor: ACTOR });
    expect(result.scene).toEqual(scene);
    expect(getScene(scenesDir, spaceId)).toEqual(scene);
  });

  it("a dangling scene_ref is the typed invalid_version_snapshot — never silent", async () => {
    const spaceId = "page:v029-dangling";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    addVersion(spaceId, "ver:v029-dang");
    // A hand-crafted store: the entry references a version that has no entry.
    writeRawSnapshotDoc([
      {
        version_id: "ver:v029-dang",
        space_id: spaceId,
        scene: undefined as unknown as Scene,
        scene_ref: { version_id: "ver:v029-missing" },
        captured_at: "2025-01-01T00:00:00.000Z",
      },
    ]);

    // The read surfaces the typed error (never an undefined, never a crash).
    let thrown: unknown;
    try {
      getVersionSnapshot(scenesDir, "ver:v029-dang");
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomError);
    expect((thrown as FathomError).code).toBe("invalid_version_snapshot");

    // The restore degrades through the same typed error (never a crash).
    await expect(restoreVersion(scenesDir, { version_id: "ver:v029-dang", actor: ACTOR })).rejects.toMatchObject({
      code: "invalid_version_snapshot",
    });
    // The unrelated entry still reads (the error is entry-scoped, not store-wide).
    expect(getVersionSnapshot(scenesDir, "ver:v029-other")).toBeUndefined();
    // The live scene is untouched.
    expect(getScene(scenesDir, spaceId)).toEqual(scene);
  });
});

// ---------------------------------------------------------------------------
// T2 (A2) — explicit-only compaction
// ---------------------------------------------------------------------------

describe("v0.29 T2 (A2): compactVersionSnapshots (explicit-only, reported removals)", () => {
  it("keeps the newest keep_per_space snapshots per space and reports the exact removed list", () => {
    const spaceId = "page:v029-cap";
    let scene = seedScene(spaceId);
    seedBoard(spaceId);
    // Five distinct-content snapshots (no dedup refs): v1..v5, saved in order.
    const ids = ["ver:v029-c1", "ver:v029-c2", "ver:v029-c3", "ver:v029-c4", "ver:v029-c5"];
    for (let i = 0; i < ids.length; i++) {
      saveVersionSnapshot(scenesDir, { version_id: ids[i], space_id: spaceId, scene });
      scene = evolve(scene, `A${i + 2}`);
    }

    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 2, actor: ACTOR });
    expect(result).toEqual({
      removed: ["ver:v029-c1", "ver:v029-c2", "ver:v029-c3"],
      kept: 2,
      total_before: 5,
      total_after: 2,
    });
    const doc = rawSnapshotDoc();
    expect(doc.snapshots.map((s) => s.version_id)).toEqual(["ver:v029-c4", "ver:v029-c5"]);
    // The kept entries still read.
    expect(getVersionSnapshot(scenesDir, "ver:v029-c5")).toBeDefined();
    // The pruned versions are gone from the store.
    expect(getVersionSnapshot(scenesDir, "ver:v029-c1")).toBeUndefined();
  });

  it("the cap is per space (another space is untouched)", () => {
    const spaceA = "page:v029-cap-a";
    const spaceB = "page:v029-cap-b";
    let sceneA = seedScene(spaceA);
    seedBoard(spaceA);
    seedBoard(spaceB);
    for (let i = 0; i < 3; i++) {
      saveVersionSnapshot(scenesDir, { version_id: `ver:v029-a${i + 1}`, space_id: spaceA, scene: sceneA });
      sceneA = evolve(sceneA, `A${i + 2}`);
    }
    let sceneB = seedScene(spaceB);
    for (let i = 0; i < 2; i++) {
      saveVersionSnapshot(scenesDir, { version_id: `ver:v029-b${i + 1}`, space_id: spaceB, scene: sceneB });
      sceneB = evolve(sceneB, `B${i + 2}`);
    }

    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    // Space A keeps its newest (v3), space B keeps its newest (b2).
    expect(result.total_before).toBe(5);
    expect(result.kept).toBe(2);
    expect(result.removed.sort()).toEqual(["ver:v029-a1", "ver:v029-a2", "ver:v029-b1"].sort());
    const doc = rawSnapshotDoc();
    expect(doc.snapshots.map((s) => s.version_id).sort()).toEqual(["ver:v029-a3", "ver:v029-b2"].sort());
  });

  it("the current live scene's latest version snapshot is always protected", () => {
    const spaceId = "page:v029-protect-latest";
    seedBoard(spaceId);
    // Board versions: vL is the LATEST (ts 01-09) but its snapshot was stored
    // FIRST (captured_at 01-01 — the oldest): without the protection it would
    // fall outside the top-N cap.
    addVersion(spaceId, "ver:v029-l1", { timestamp: "2025-01-02T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-l2", { timestamp: "2025-01-03T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-latest", { timestamp: "2025-01-09T00:00:00.000Z" });
    writeRawSnapshotDoc([
      { version_id: "ver:v029-latest", space_id: spaceId, scene: fixtureScene(spaceId, "L1"), captured_at: "2025-01-01T00:00:00.000Z" },
      { version_id: "ver:v029-l1", space_id: spaceId, scene: fixtureScene(spaceId, "1"), captured_at: "2025-01-02T00:00:00.000Z" },
      { version_id: "ver:v029-l2", space_id: spaceId, scene: fixtureScene(spaceId, "2"), captured_at: "2025-01-03T00:00:00.000Z" },
    ]);

    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    // Top-1 by captured_at = l2; the protected current-latest stays.
    expect(result.removed).toEqual(["ver:v029-l1"]);
    expect(result.kept).toBe(2);
    expect(rawSnapshotDoc().snapshots.map((s) => s.version_id).sort()).toEqual(["ver:v029-l2", "ver:v029-latest"].sort());
  });

  it("a pre_restore backup at or newer than the cut line is protected (the failed-restore recovery anchor)", () => {
    const spaceId = "page:v029-protect-backup";
    seedBoard(spaceId);
    // Versions: vD (parent v1, ts 01-05) keeps backupB from being a chain
    // head, so ONLY the cut-line backup protection can keep backupB.
    addVersion(spaceId, "ver:v029-bv1", { timestamp: "2025-01-01T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-bv2", { timestamp: "2025-01-02T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-bv3", { timestamp: "2025-01-04T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-bbackup", {
      parent: "ver:v029-bv1",
      timestamp: "2025-01-03T00:00:00.000Z",
      label: "Pre-restore snapshot of ver:v029-bv1",
    });
    addVersion(spaceId, "ver:v029-bvd", { parent: "ver:v029-bv1", timestamp: "2025-01-05T00:00:00.000Z" });
    // Snapshots (document order): the backup ties the cut line (01-04) but
    // sits OUTSIDE the top-1 (later document order wins the tie).
    writeRawSnapshotDoc([
      { version_id: "ver:v029-bv1", space_id: spaceId, scene: fixtureScene(spaceId, "1"), captured_at: "2025-01-01T00:00:00.000Z" },
      { version_id: "ver:v029-bv2", space_id: spaceId, scene: fixtureScene(spaceId, "2"), captured_at: "2025-01-02T00:00:00.000Z" },
      { version_id: "ver:v029-bbackup", space_id: spaceId, scene: fixtureScene(spaceId, "B1"), captured_at: "2025-01-04T00:00:00.000Z" },
      { version_id: "ver:v029-bv3", space_id: spaceId, scene: fixtureScene(spaceId, "3"), captured_at: "2025-01-04T00:00:00.000Z" },
    ]);

    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    // Top-1 = bv3 (tie broken by document order); the backup (captured_at ==
    // the cut line) stays protected; the older entries go.
    expect(result.removed).toEqual(["ver:v029-bv1", "ver:v029-bv2"]);
    expect(result.kept).toBe(2);
    expect(getVersionSnapshot(scenesDir, "ver:v029-bbackup")).toBeDefined();
  });

  it("a pre_restore backup strictly older than the cut line is NOT protected (the cap still bites)", () => {
    const spaceId = "page:v029-protect-backup-old";
    seedBoard(spaceId);
    addVersion(spaceId, "ver:v029-obv1", { timestamp: "2025-01-01T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-obv2", { timestamp: "2025-01-02T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-obv3", { timestamp: "2025-01-04T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-obbackup", {
      parent: "ver:v029-obv1",
      timestamp: "2025-01-02T00:00:00.000Z",
      label: "Pre-restore snapshot of ver:v029-obv1",
    });
    addVersion(spaceId, "ver:v029-obvd", { parent: "ver:v029-obv1", timestamp: "2025-01-05T00:00:00.000Z" });
    // The backup is strictly older than the cut line (01-04): removed.
    writeRawSnapshotDoc([
      { version_id: "ver:v029-obv1", space_id: spaceId, scene: fixtureScene(spaceId, "1"), captured_at: "2025-01-01T00:00:00.000Z" },
      { version_id: "ver:v029-obv2", space_id: spaceId, scene: fixtureScene(spaceId, "2"), captured_at: "2025-01-02T00:00:00.000Z" },
      { version_id: "ver:v029-obbackup", space_id: spaceId, scene: fixtureScene(spaceId, "B1"), captured_at: "2025-01-02T00:00:00.000Z" },
      { version_id: "ver:v029-obv3", space_id: spaceId, scene: fixtureScene(spaceId, "3"), captured_at: "2025-01-04T00:00:00.000Z" },
    ]);

    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    expect(result.removed).toEqual(["ver:v029-obv1", "ver:v029-obv2", "ver:v029-obbackup"]);
    expect(result.kept).toBe(1);
    expect(getVersionSnapshot(scenesDir, "ver:v029-obbackup")).toBeUndefined();
  });

  it("the newest snapshot per parent_version_id chain head is protected", () => {
    const spaceId = "page:v029-protect-chain";
    seedBoard(spaceId);
    // Versions: v1 (root), v2 + v3 (children of v1 — v3 is the newest child,
    // the chain head), v4 (root, the latest overall).
    addVersion(spaceId, "ver:v029-hv1", { timestamp: "2025-01-01T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-hv2", { parent: "ver:v029-hv1", timestamp: "2025-01-02T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-hv3", { parent: "ver:v029-hv1", timestamp: "2025-01-03T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-hv4", { timestamp: "2025-01-04T00:00:00.000Z" });
    writeRawSnapshotDoc([
      { version_id: "ver:v029-hv1", space_id: spaceId, scene: fixtureScene(spaceId, "1"), captured_at: "2025-01-01T00:00:00.000Z" },
      { version_id: "ver:v029-hv2", space_id: spaceId, scene: fixtureScene(spaceId, "2"), captured_at: "2025-01-02T00:00:00.000Z" },
      { version_id: "ver:v029-hv3", space_id: spaceId, scene: fixtureScene(spaceId, "3"), captured_at: "2025-01-03T00:00:00.000Z" },
      { version_id: "ver:v029-hv4", space_id: spaceId, scene: fixtureScene(spaceId, "4"), captured_at: "2025-01-04T00:00:00.000Z" },
    ]);

    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    // Top-1 + current-latest = hv4; the chain head of parent hv1 (hv3) stays.
    expect(result.removed).toEqual(["ver:v029-hv1", "ver:v029-hv2"]);
    expect(result.kept).toBe(2);
    expect(getVersionSnapshot(scenesDir, "ver:v029-hv3")).toBeDefined();
  });

  it("a kept entry's scene_ref target is protected (compaction never creates a dangling ref)", async () => {
    const spaceId = "page:v029-protect-ref";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    // Board: v2 (older) and v3 (latest) — v2 is prunable, v3 is not.
    addVersion(spaceId, "ver:v029-rv2", { timestamp: "2025-01-01T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-rv3", { timestamp: "2025-01-02T00:00:00.000Z" });
    // Identical consecutive scenes: v2 and v3 both dedup-ref the holder v1.
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-rv1", space_id: spaceId, scene });
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-rv2", space_id: spaceId, scene });
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-rv3", space_id: spaceId, scene });

    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    // Top-1 + current-latest = rv3; its ref target (rv1) stays protected;
    // the redundant ref entry rv2 is removed.
    expect(result.removed).toEqual(["ver:v029-rv2"]);
    expect(result.kept).toBe(2);
    // No dangling ref: the kept ref entry still resolves.
    expect(getVersionSnapshot(scenesDir, "ver:v029-rv3")!.scene).toEqual(scene);
    // The pruned version degrades through the EXISTING typed error (S2).
    await expect(restoreVersion(scenesDir, { version_id: "ver:v029-rv2", actor: ACTOR })).rejects.toMatchObject({
      code: "version_snapshot_unavailable",
    });
  });

  it("a pruned version restores through the typed version_snapshot_unavailable (never a crash)", async () => {
    const spaceId = "page:v029-pruned-restore";
    let scene = seedScene(spaceId);
    seedBoard(spaceId);
    addVersion(spaceId, "ver:v029-pv1", { timestamp: "2025-01-01T00:00:00.000Z" });
    addVersion(spaceId, "ver:v029-pv2", { timestamp: "2025-01-02T00:00:00.000Z" });
    for (let i = 0; i < 3; i++) {
      saveVersionSnapshot(scenesDir, { version_id: `ver:v029-pv${i + 1}`, space_id: spaceId, scene });
      scene = evolve(scene, `A${i + 2}`);
    }
    // pv1 is NOT the latest board version (pv2 is) and falls outside the cap.
    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    expect(result.removed).toContain("ver:v029-pv1");

    const sceneBefore = getScene(scenesDir, spaceId);
    let thrown: unknown;
    try {
      await restoreVersion(scenesDir, { version_id: "ver:v029-pv1", actor: ACTOR });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomError);
    expect((thrown as FathomError).code).toBe("version_snapshot_unavailable");
    // Nothing was written: the live scene is byte-identical.
    expect(getScene(scenesDir, spaceId)).toEqual(sceneBefore);
  });

  it("bad keep_per_space fails the typed invalid_input before any filesystem access (store byte-identical)", () => {
    const spaceId = "page:v029-bad-cap";
    let scene = seedScene(spaceId);
    seedBoard(spaceId);
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-bc1", space_id: spaceId, scene });
    scene = evolve(scene, "A2");
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-bc2", space_id: spaceId, scene });
    const before = readFileSync(versionSnapshotsFilePath(scenesDir), "utf8");

    for (const bad of [0, -1, 1001, 1.5, NaN, Infinity, "2", null, {}]) {
      let thrown: unknown;
      try {
        compactVersionSnapshots(scenesDir, { keep_per_space: bad as number, actor: ACTOR });
      } catch (error) {
        thrown = error;
      }
      expect(thrown, `keep_per_space=${String(bad)}`).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomError).code, `keep_per_space=${String(bad)}`).toBe("invalid_input");
    }
    // The store is byte-identical: validation ran before any write.
    expect(readFileSync(versionSnapshotsFilePath(scenesDir), "utf8")).toBe(before);
  });

  it("a blank actor fails the typed invalid_input (the command-log actor convention)", () => {
    const spaceId = "page:v029-bad-actor";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-ba1", space_id: spaceId, scene });
    const before = readFileSync(versionSnapshotsFilePath(scenesDir), "utf8");

    for (const bad of ["", "   "]) {
      let thrown: unknown;
      try {
        compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: bad });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomError).code).toBe("invalid_input");
    }
    expect(readFileSync(versionSnapshotsFilePath(scenesDir), "utf8")).toBe(before);
  });

  it("a missing store reads as an empty result and is never created", () => {
    const result = compactVersionSnapshots(scenesDir, { actor: ACTOR });
    expect(result).toEqual({ removed: [], kept: 0, total_before: 0, total_after: 0 });
    expect(existsSync(versionSnapshotsFilePath(scenesDir))).toBe(false);
  });

  it("removals are reported durably (cmd:snapshots-compacted) and never silent", () => {
    const spaceId = "page:v029-report";
    let scene = seedScene(spaceId);
    seedBoard(spaceId);
    for (let i = 0; i < 3; i++) {
      saveVersionSnapshot(scenesDir, { version_id: `ver:v029-rp${i + 1}`, space_id: spaceId, scene });
      scene = evolve(scene, `A${i + 2}`);
    }

    const result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    expect(result.removed).toEqual(["ver:v029-rp1", "ver:v029-rp2"]);
    const log = listCommands(scenesDir, { kind: "cmd:snapshots-compacted" });
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0].actor).toBe(ACTOR);
    expect(log.entries[0].payload).toMatchObject({
      keep_per_space: 1,
      removed: ["ver:v029-rp1", "ver:v029-rp2"],
      total_before: 3,
      total_after: 1,
    });

    // A compaction with nothing to remove records no command (nothing to report).
    const quiet = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    expect(quiet.removed).toEqual([]);
    expect(listCommands(scenesDir, { kind: "cmd:snapshots-compacted" }).entries).toHaveLength(1);
  });

  it("a report write failure never throws after the removals commit (the report is advisory — R4-COMPACT-LOG-COMMIT-GAP)", () => {
    const spaceId = "page:v029-report-fault";
    let scene = seedScene(spaceId);
    seedBoard(spaceId);
    for (let i = 0; i < 3; i++) {
      saveVersionSnapshot(scenesDir, { version_id: `ver:v029-rf${i + 1}`, space_id: spaceId, scene });
      scene = evolve(scene, `A${i + 2}`);
    }

    // Arm the fault: the durable cmd:snapshots-compacted report write throws a
    // PLAIN Error (not a FathomStoreError) — the case the old catch re-threw.
    reportProbe.failRecord = true;
    let thrown: unknown;
    let result: ReturnType<typeof compactVersionSnapshots> | undefined;
    try {
      result = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    } catch (error) {
      thrown = error;
    } finally {
      reportProbe.failRecord = false;
    }

    // NO exception propagates: the removals are the durable effect, the report
    // is advisory — the compaction succeeded and the caller sees the result.
    expect(thrown).toBeUndefined();
    expect(result).toEqual({
      removed: ["ver:v029-rf1", "ver:v029-rf2"],
      kept: 1,
      total_before: 3,
      total_after: 1,
    });
    // The removals are durable: the store holds only the kept entry.
    expect(rawSnapshotDoc().snapshots.map((s) => s.version_id)).toEqual(["ver:v029-rf3"]);
    // No command recorded (the report write failed) — reported, never silent.
    expect(listCommands(scenesDir, { kind: "cmd:snapshots-compacted" }).entries).toHaveLength(0);
    // The fault is disarmed: a later compaction that DOES remove records its
    // report again (the advisory path still works).
    saveVersionSnapshot(scenesDir, { version_id: "ver:v029-rf4", space_id: spaceId, scene: evolve(scene, "A5") });
    const later = compactVersionSnapshots(scenesDir, { keep_per_space: 1, actor: ACTOR });
    expect(later.removed).toEqual(["ver:v029-rf3"]);
    const log = listCommands(scenesDir, { kind: "cmd:snapshots-compacted" });
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0].payload).toMatchObject({ removed: ["ver:v029-rf3"] });
  });

  it("there is NO automatic sweep on write (saveVersionSnapshot never compacts)", () => {
    const spaceId = "page:v029-no-sweep";
    let scene = seedScene(spaceId);
    seedBoard(spaceId);
    for (let i = 0; i < 6; i++) {
      saveVersionSnapshot(scenesDir, { version_id: `ver:v029-ns${i + 1}`, space_id: spaceId, scene });
      scene = evolve(scene, `A${i + 2}`);
    }
    // Six saves, default cap 100: every entry stays (explicit-only, S2).
    expect(rawSnapshotDoc().snapshots).toHaveLength(6);
    expect(listCommands(scenesDir, { kind: "cmd:snapshots-compacted" }).entries).toHaveLength(0);
  });
});