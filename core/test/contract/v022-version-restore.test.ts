/**
 * v0.22 contract: the version-restore API (backlog sweep T1, S2 B1 —
 * odd/tasks/fathom-backlog-sweep.md; INV-17 «restaurar escena, conservar la
 * sesión», BRD FR-19 Time Travel / FR-26 Version history).
 *
 * Covers the deferred version-restore contract that v0.4 documented without
 * shipping («Version restore is a documented contract, not an API yet»):
 *
 * - THE SNAPSHOT STORE: version content lives in a separate document
 *   (`<scenesDir>/version-snapshots.json`, frozen name VERSION_SNAPSHOT_FILE —
 *   the command-log storage rationale: board.json stays small), written and
 *   read through the same INV-13 discipline (validate before writing, atomic
 *   temp+rename under the shared lock). A missing store reads as "no
 *   snapshots" (undefined), never an error; a corrupt one surfaces its typed
 *   error (`invalid_json` / `invalid_version_snapshot`).
 * - BATCH-CLOSE SNAPSHOT PERSISTENCE: the MCP batch-close version recording
 *   path persists the content snapshot for the version it records (best-effort,
 *   like the version itself).
 * - THE RESTORE APPLIER (`restoreVersion`): writes the snapshot content into
 *   the space scene (atomically, under the scene lock, validate-before-write),
 *   creates a NEW immutable version record (parent_version_id = the restored
 *   version id) anchored to the space's active branch with its own snapshot,
 *   records the lifecycle in the command log (`cmd:version-restored`,
 *   best-effort) and NEVER touches sessions («conservar la sesión»).
 * - THE TYPED ERRORS: a version recorded without a snapshot (the pre-change
 *   era) fails `version_snapshot_unavailable` — never a crash, never a silent
 *   no-op; an unknown id fails `unknown_version`; a blank `actor` or a
 *   malformed `version_id` fails `invalid_input` BEFORE any filesystem access
 *   (the command-log actor convention + the VERSION_ID_PATTERN grammar).
 * - THE LOCKED/ATOMIC BEHAVIOUR: concurrent restores serialize on the scene
 *   and board locks (no lost version, no lost write); a snapshot whose scene
 *   fails validation aborts the restore with the stored scene byte-identical.
 * - S3: the frozen 40-tool MCP surface keeps its exact shape; `_version_restore`
 *   is the additive 41st tool (human-actor operation, the _routine_set
 *   convention — never a silent agent write, ADR 0005 untouched); the scene
 *   contract stays 0.6.0 and board.json gains no new field (the snapshot lives
 *   in its own document; the new version record is an existing versions[]
 *   entry with the existing parent_version_id field).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  FathomError,
  FathomIntegrityError,
  FathomStoreError,
  FathomValidationError,
  VERSION_ID_PATTERN,
  VERSION_SNAPSHOT_FILE,
  addAdapter,
  addBranch,
  addElement,
  boardFilePath,
  createBoard,
  createScene,
  getBoard,
  getScene,
  getVersionSnapshot,
  listCommands,
  openSession,
  recordBatchVersion,
  recordRestoredVersion,
  restoreVersion,
  saveBoard,
  saveScene,
  saveVersionSnapshot,
  sceneFilePath,
  setBranchVerdict,
  transitionSession,
  versionSnapshotsFilePath,
  type Board,
  type Scene,
  type SpaceVersion,
} from "../../src/index.js";
import { documentLockPath } from "../../src/store.js";
import { acquireLockSync, releaseLockSync } from "../../src/lock.js";

/**
 * R4-003 test probe (backlog sweep T1 correction — a TEST-ONLY seam driven
 * through the existing `vi.mock` module-boundary pattern the MCP suite already
 * uses; production never arms it and the production surface is unchanged).
 *
 * The batch-close snapshot race (R4-003): `recordBatchVersionForDecidedBatch`
 * records the version on the board and only afterward reads the current scene
 * and writes its content snapshot. When `concurrentRestoreVersion` is armed,
 * the batch-close board write fires a concurrent `_version_restore` of that
 * version right AFTER the version record and BEFORE the content snapshot
 * persistence — the exact window the review flags (a snapshot re-read would
 * then capture the restored scene instead of the post-decision scene).
 *
 * `batchVersionRecorded` is set by the recordBatchVersion probe when the
 * batch-close mutate records the version, so the updateBoard probe knows the
 * write that followed was the version record (not the routine-observation or
 * session board writes) and fires the restore at the right moment.
 */
const r4003Probe = vi.hoisted(() => ({
  /** The version id of the concurrent restore to fire (null = probe disarmed). */
  concurrentRestoreVersion: null as string | null,
  /** Set by the recordBatchVersion probe when the batch-close mutate records
   *  the version; reset by the updateBoard probe before each mutate. */
  batchVersionRecorded: false,
}));

vi.mock("../../src/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/index.js")>();
  return {
    ...original,
    recordBatchVersion: (...args: Parameters<typeof original.recordBatchVersion>) => {
      // R4-003 probe: the batch-close mutate records the version — mark it so
      // the updateBoard probe fires the concurrent restore after the write.
      r4003Probe.batchVersionRecorded = true;
      return original.recordBatchVersion(...args);
    },
    updateBoard: async (...args: Parameters<typeof original.updateBoard>) => {
      // R4-003 probe: reset the record flag before the mutate; after the board
      // write, if the batch-close recorded a version and a concurrent restore
      // is armed, fire it NOW — the window between the version record and the
      // content snapshot persistence.
      r4003Probe.batchVersionRecorded = false;
      const result = await original.updateBoard(...args);
      if (r4003Probe.batchVersionRecorded && r4003Probe.concurrentRestoreVersion !== null) {
        const versionId = r4003Probe.concurrentRestoreVersion;
        r4003Probe.concurrentRestoreVersion = null;
        r4003Probe.batchVersionRecorded = false;
        await original.restoreVersion(args[0], { version_id: versionId, actor: "concurrent-restorer" });
      }
      return result;
    },
  };
});

const HUMAN = { kind: "human", origin: "operator" } as const;
const ACTOR = "operator";

/** A valid `create` proposal payload (the _scene_propose shape). */
const CREATE_PAYLOAD_B = {
  category: "nodes",
  input: {
    semantic_type: "concept",
    title: "Proposed node B",
    provenance: HUMAN,
    key: "B1",
  },
} as const;

const CREATE_PAYLOAD_C = {
  category: "nodes",
  input: {
    semantic_type: "task",
    title: "Proposed node C",
    provenance: HUMAN,
    key: "C1",
  },
} as const;

let scenesDir: string;
let server: McpServer;
let client: Client;

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function textOf(result: CallToolResult): string {
  return (result.content as Array<{ type: string; text?: string }>)
    .map((part) => part.text ?? "")
    .join("\n");
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

/** The stored snapshot document as JSON (raw, for corruption fixtures). */
function storedSnapshotDoc(): unknown {
  return JSON.parse(readFileSync(versionSnapshotsFilePath(scenesDir), "utf8"));
}

/** Seed a scene with one keyed node A1 and save it. */
function seedScene(spaceId: string): Scene {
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
function seedBoard(spaceId: string): Board {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Restore workspace", status: "open" });
  const withBranch = addBranch(board, { space_id: spaceId, label: "main" });
  saveBoard(scenesDir, withBranch);
  return getBoard(scenesDir);
}

/**
 * Record a board version for the space WITHOUT a snapshot (the pre-change
 * era: version records carry no content) and save the board. Returns the
 * version id.
 */
function recordVersionWithoutSnapshot(spaceId: string, batchId: string): string {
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
function seedRestorableVersion(spaceId: string): { versionId: string; snapshotScene: Scene } {
  const scene = seedScene(spaceId);
  seedBoard(spaceId);
  const versionId = recordVersionWithoutSnapshot(spaceId, "btc:seed-batch");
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

beforeEach(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v022-restore-"));
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v022-version-restore", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  r4003Probe.concurrentRestoreVersion = null;
  r4003Probe.batchVersionRecorded = false;
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// The snapshot store (library surface)
// ---------------------------------------------------------------------------

describe("version snapshot store", () => {
  it("round-trips a snapshot through the separate document (board.json stays untouched)", () => {
    const spaceId = "page:snap-roundtrip";
    const scene = seedScene(spaceId);
    seedBoard(spaceId);
    const boardFile = join(scenesDir, "board.json");
    const boardBefore = readFileSync(boardFile, "utf8");

    const entry = saveVersionSnapshot(scenesDir, {
      version_id: "ver:00000000-0000-4000-8000-000000000001",
      space_id: spaceId,
      scene,
    });
    expect(entry.version_id).toBe("ver:00000000-0000-4000-8000-000000000001");
    expect(entry.space_id).toBe(spaceId);
    expect(typeof entry.captured_at).toBe("string");
    expect(entry.captured_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const read = getVersionSnapshot(scenesDir, "ver:00000000-0000-4000-8000-000000000001");
    expect(read).toBeDefined();
    expect(read!.scene).toEqual(scene);

    // The snapshot lives in its OWN document — board.json is byte-identical.
    expect(readFileSync(boardFile, "utf8")).toBe(boardBefore);
    expect(existsSync(versionSnapshotsFilePath(scenesDir))).toBe(true);
    expect(versionSnapshotsFilePath(scenesDir)).toContain(VERSION_SNAPSHOT_FILE);
  });

  it("reads a missing store as no snapshot (undefined), never an error, and never creates the file", () => {
    expect(getVersionSnapshot(scenesDir, "ver:00000000-0000-4000-8000-000000000001")).toBeUndefined();
    expect(existsSync(versionSnapshotsFilePath(scenesDir))).toBe(false);
  });

  it("surfaces a corrupt store as typed errors (invalid_json / invalid_version_snapshot)", () => {
    writeFileSync(versionSnapshotsFilePath(scenesDir), "{ not json", "utf8");
    expect(() => getVersionSnapshot(scenesDir, "ver:x")).toThrow(FathomError);
    try {
      getVersionSnapshot(scenesDir, "ver:x");
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(FathomError);
      expect((error as FathomError).code).toBe("invalid_json");
    }

    writeFileSync(
      versionSnapshotsFilePath(scenesDir),
      JSON.stringify({ schema_version: "0.1.0", snapshots: "not-an-array" }),
      "utf8",
    );
    try {
      getVersionSnapshot(scenesDir, "ver:x");
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(FathomError);
      expect((error as FathomError).code).toBe("invalid_version_snapshot");
    }
  });

  it("validates its input before any filesystem access (invalid_input, the store is never created)", () => {
    const missingDir = join(scenesDir, "does-not-exist");
    expect(existsSync(missingDir)).toBe(false);
    const scene = seedScene("page:snap-validate");

    // Malformed version id grammar (VERSION_ID_PATTERN).
    expect(() =>
      saveVersionSnapshot(missingDir, { version_id: "ver:NOT OK!", space_id: "page:snap-validate", scene }),
    ).toThrow(FathomValidationError);
    // Blank space id / id outside the grammar.
    expect(() =>
      saveVersionSnapshot(missingDir, { version_id: "ver:00000000-0000-4000-8000-000000000002", space_id: "", scene }),
    ).toThrow(FathomValidationError);
    expect(() =>
      saveVersionSnapshot(missingDir, {
        version_id: "ver:00000000-0000-4000-8000-000000000002",
        space_id: "board:snap-validate",
        scene,
      }),
    ).toThrow(FathomValidationError);
    // A scene whose space_id disagrees with the input.
    expect(() =>
      saveVersionSnapshot(missingDir, {
        version_id: "ver:00000000-0000-4000-8000-000000000002",
        space_id: "page:other",
        scene,
      }),
    ).toThrow(FathomValidationError);
    // An invalid scene (unknown schema_version) is refused before any write.
    expect(() =>
      saveVersionSnapshot(missingDir, {
        version_id: "ver:00000000-0000-4000-8000-000000000002",
        space_id: "page:snap-validate",
        scene: { ...scene, schema_version: "9.9.9" } as Scene,
      }),
    ).toThrow(FathomError);
    // Nothing was created: validation ran before the filesystem.
    expect(existsSync(missingDir)).toBe(false);
  });

  it("upserts by version_id (a second save for the same version replaces, never duplicates)", () => {
    const spaceId = "page:snap-upsert";
    const scene = seedScene(spaceId);
    saveVersionSnapshot(scenesDir, { version_id: "ver:00000000-0000-4000-8000-000000000003", space_id: spaceId, scene });
    let evolved = addElement(scene, "nodes", {
      semantic_type: "task",
      title: "Evolved",
      provenance: HUMAN,
      key: "A2",
    });
    saveVersionSnapshot(scenesDir, { version_id: "ver:00000000-0000-4000-8000-000000000003", space_id: spaceId, scene: evolved });
    const doc = storedSnapshotDoc() as { snapshots: unknown[] };
    expect(doc.snapshots).toHaveLength(1);
    expect(getVersionSnapshot(scenesDir, "ver:00000000-0000-4000-8000-000000000003")!.scene).toEqual(evolved);
  });
});

// ---------------------------------------------------------------------------
// Batch-close version recording persists the snapshot (MCP wiring)
// ---------------------------------------------------------------------------

describe("batch-close version persists its content snapshot", () => {
  it("the decision that closes a batch records the version AND its snapshot (the post-decision scene)", async () => {
    const spaceId = "page:batch-snap";
    seedScene(spaceId);
    seedBoard(spaceId);

    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "B1",
      preview: "Add B",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_B,
      batch_id: "btc:batch-snap",
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "C1",
      preview: "Add C",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_C,
      batch_id: "btc:batch-snap",
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();

    // First decision: the batch still holds a pending action — no version.
    const d1 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p1).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    expect(d1.isError).toBeFalsy();
    expect(jsonOf<{ version_id?: string }>(d1).version_id).toBeUndefined();

    // Second decision closes the batch: version recorded + snapshot persisted.
    const d2 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p2).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    expect(d2.isError).toBeFalsy();
    const versionId = jsonOf<{ version_id?: string }>(d2).version_id;
    expect(versionId).toMatch(/^ver:/);

    const snapshot = getVersionSnapshot(scenesDir, versionId!);
    expect(snapshot).toBeDefined();
    expect(snapshot!.space_id).toBe(spaceId);
    // The snapshot is the POST-decision scene: both created nodes are in it.
    expect(snapshot!.scene).toEqual(getScene(scenesDir, spaceId));
    const keys = snapshot!.scene.semantic_layer.nodes.map((n) => n.key).sort();
    expect(keys).toEqual(["A1", "B1", "C1"]);
  });

  it("the batch-close snapshot carries the post-decision scene even when a concurrent restore overwrites the scene in the race window (R4-003)", async () => {
    const spaceId = "page:batch-race";
    seedScene(spaceId);
    seedBoard(spaceId);

    // A restorable v1 (snapshot = the A1 scene) for the concurrent restore.
    const v1 = recordVersionWithoutSnapshot(spaceId, "btc:r4003-v1");
    saveVersionSnapshot(scenesDir, { version_id: v1, space_id: spaceId, scene: getScene(scenesDir, spaceId) });

    // Arm the race-window probe: the batch-close board write fires a
    // concurrent _version_restore of v1 right after the version record.
    r4003Probe.concurrentRestoreVersion = v1;

    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "B1",
      preview: "Add B",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_B,
      batch_id: "btc:r4003-batch",
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "C1",
      preview: "Add C",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_C,
      batch_id: "btc:r4003-batch",
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();

    // First decision: the batch still holds a pending action — no version.
    const d1 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p1).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    expect(d1.isError).toBeFalsy();

    // Second decision closes the batch: the version is recorded, the probe
    // fires a concurrent restore of v1 (the scene becomes A1), and the
    // recorded version's snapshot must STILL be the post-decision scene
    // (A1 + B1 + C1) — never the restored (older) content.
    const d2 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p2).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    expect(d2.isError).toBeFalsy();
    const versionId = jsonOf<{ version_id?: string }>(d2).version_id;
    expect(versionId).toMatch(/^ver:/);

    // The concurrent restore overwrote the live scene back to A1.
    expect(getScene(scenesDir, spaceId).semantic_layer.nodes.map((n) => n.key)).toEqual(["A1"]);

    // The recorded version's snapshot is the POST-decision scene, not the
    // restored content (R4-003).
    const snapshot = getVersionSnapshot(scenesDir, versionId!);
    expect(snapshot).toBeDefined();
    const keys = snapshot!.scene.semantic_layer.nodes.map((n) => n.key).sort();
    expect(keys).toEqual(["A1", "B1", "C1"]);
  });

  it("a malformed snapshot store never fails the committed batch-close decision (R3-002)", async () => {
    const spaceId = "page:batch-malformed";
    seedScene(spaceId);
    seedBoard(spaceId);
    // Malform the snapshot store with a VALIDATION-level corruption (a
    // snapshots field that is not an array): the batch-close snapshot
    // persistence fails with invalid_version_snapshot, but the committed
    // decision and its reported version_id must never turn into an error
    // (R3-002 — fully best-effort snapshot persistence).
    writeFileSync(
      versionSnapshotsFilePath(scenesDir),
      JSON.stringify({ schema_version: "0.1.0", snapshots: "not-an-array" }),
      "utf8",
    );

    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "B1",
      preview: "Add B",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_B,
      batch_id: "btc:malformed-batch",
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "C1",
      preview: "Add C",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_C,
      batch_id: "btc:malformed-batch",
    });
    expect(p1.isError).toBeFalsy();
    expect(p2.isError).toBeFalsy();

    const d1 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p1).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    expect(d1.isError).toBeFalsy();

    // R3-002: the snapshot persistence fails (malformed store), but the
    // committed decision still succeeds and reports the recorded version.
    const d2 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p2).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    expect(d2.isError).toBeFalsy();
    const versionId = jsonOf<{ version_id?: string }>(d2).version_id;
    expect(versionId).toMatch(/^ver:/);
    // The version is recorded on the board even though its snapshot could not.
    expect(getBoard(scenesDir).versions.some((v) => v.version_id === versionId)).toBe(true);
  });

  it("a decision without a batch records no version and no snapshot", async () => {
    const spaceId = "page:batch-nosnap";
    seedScene(spaceId);
    seedBoard(spaceId);
    const p = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "B1",
      preview: "Add B",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_B,
    });
    const d = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    expect(d.isError).toBeFalsy();
    expect(jsonOf<{ version_id?: string }>(d).version_id).toBeUndefined();
    expect(existsSync(versionSnapshotsFilePath(scenesDir))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The restore applier (library)
// ---------------------------------------------------------------------------

describe("restoreVersion", () => {
  it("writes the snapshot content into the scene and creates a new version with parent lineage", async () => {
    const spaceId = "page:restore-happy";
    const { versionId, snapshotScene } = seedRestorableVersion(spaceId);
    // The pre-restore current content (A1 + A2 — evolved after the version).
    const preRestoreScene = getScene(scenesDir, spaceId);

    const result = await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR, label: "back to v1" });

    // The scene content is the snapshot content (A1 only — A2 is gone).
    expect(result.scene).toEqual(snapshotScene);
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);
    const keys = getScene(scenesDir, spaceId).semantic_layer.nodes.map((n) => n.key);
    expect(keys).toEqual(["A1"]);

    // A NEW version record: immutable, parent lineage, its own snapshot. The
    // pre-restore current content is ALSO recorded as a backup version, so the
    // unversioned edit (A2) is never lost (R4-002).
    const board = getBoard(scenesDir);
    expect(board.versions).toHaveLength(3);
    const original = board.versions.find((v) => v.version_id === versionId)!;
    expect(original.parent_version_id).toBeUndefined(); // the original stays untouched
    const restored = result.version;
    expect(restored.version_id).toMatch(/^ver:/);
    expect(restored.version_id).not.toBe(versionId);
    expect(restored.space_id).toBe(spaceId);
    expect(restored.parent_version_id).toBe(versionId);
    expect(restored.author).toBe(ACTOR);
    expect(restored.label).toBe("back to v1");
    expect(restored.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const activeBranch = board.branches.find((b) => b.space_id === spaceId && b.status === "active")!;
    expect(restored.branch_id).toBe(activeBranch.branch_id);
    // The new version carries its own snapshot (the restored content).
    const newSnapshot = getVersionSnapshot(scenesDir, restored.version_id);
    expect(newSnapshot).toBeDefined();
    expect(newSnapshot!.scene).toEqual(snapshotScene);
    // The pre-restore backup version: the current content (A1 + A2) is
    // recorded with its own snapshot and a clear label.
    const backup = result.pre_restore_version;
    expect(backup).toBeDefined();
    expect(backup!.version_id).toMatch(/^ver:/);
    expect(backup!.version_id).not.toBe(restored.version_id);
    expect(backup!.space_id).toBe(spaceId);
    expect(backup!.parent_version_id).toBe(versionId);
    expect(backup!.author).toBe(ACTOR);
    expect(backup!.label).toContain("Pre-restore");
    const backupSnapshot = getVersionSnapshot(scenesDir, backup!.version_id);
    expect(backupSnapshot).toBeDefined();
    expect(backupSnapshot!.scene).toEqual(preRestoreScene);

    // The lifecycle is recorded in the command log (cmd:version-restored).
    const log = listCommands(scenesDir, { kind: "cmd:version-restored", space_id: spaceId });
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0].actor).toBe(ACTOR);
    expect(log.entries[0].payload).toMatchObject({
      version_id: restored.version_id,
      restored_version_id: versionId,
      pre_restore_version_id: backup!.version_id,
    });
    expect(result.command_id).toBe(log.entries[0].command_id);
  });

  it("never touches sessions («conservar la sesión»)", async () => {
    const spaceId = "page:restore-sessions";
    const { versionId } = seedRestorableVersion(spaceId);

    // An adapter + a running session with an answer on the board.
    let board = getBoard(scenesDir);
    board = addAdapter(board, { adapter_id: "adp:worker", kind: "cli", endpoint: "local" });
    const opened = openSession(board, {
      adapter_id: "adp:worker",
      originating_space_id: spaceId,
      scope_keys: ["A1"],
      goal: "keep me",
      scene: getScene(scenesDir, spaceId),
    });
    board = transitionSession(opened.board, opened.session.session_id, "running");
    saveBoard(scenesDir, board);
    const sessionsBefore = structuredClone(getBoard(scenesDir).work_sessions);
    expect(sessionsBefore).toHaveLength(1);
    expect(sessionsBefore[0].state).toBe("running");

    await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });

    const sessionsAfter = getBoard(scenesDir).work_sessions;
    expect(sessionsAfter).toEqual(sessionsBefore);
  });

  it("fails a version recorded without a snapshot with version_snapshot_unavailable (never a crash, never a silent no-op)", async () => {
    const spaceId = "page:restore-nosnap";
    seedScene(spaceId);
    seedBoard(spaceId);
    const versionId = recordVersionWithoutSnapshot(spaceId, "btc:legacy-batch");
    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const versionsBefore = getBoard(scenesDir).versions.length;

    let thrown: unknown;
    try {
      await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expect((thrown as FathomError).code).toBe("version_snapshot_unavailable");

    // Nothing was written: the scene file is byte-identical, no new version,
    // no command recorded.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(getBoard(scenesDir).versions).toHaveLength(versionsBefore);
    expect(listCommands(scenesDir, { kind: "cmd:version-restored" }).entries).toHaveLength(0);
  });

  it("fails an unknown version id with unknown_version", async () => {
    const spaceId = "page:restore-unknown";
    seedScene(spaceId);
    seedBoard(spaceId);
    let thrown: unknown;
    try {
      await restoreVersion(scenesDir, { version_id: "ver:00000000-0000-4000-8000-00000000dead", actor: ACTOR });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expect((thrown as FathomError).code).toBe("unknown_version");
    expect(getBoard(scenesDir).versions).toHaveLength(0);
  });

  it("validates actor and version_id grammar before any filesystem access", async () => {
    const spaceId = "page:restore-precedence";
    seedScene(spaceId);
    seedBoard(spaceId);
    const missingDir = join(scenesDir, "does-not-exist");

    // Blank actor on a directory that does not exist: invalid_input (the
    // command-log actor convention), NOT board_not_found — no FS access.
    await expect(
      restoreVersion(missingDir, { version_id: "ver:00000000-0000-4000-8000-00000000000a", actor: "" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    // Whitespace-only actor is blank too.
    await expect(
      restoreVersion(missingDir, { version_id: "ver:00000000-0000-4000-8000-00000000000a", actor: "   " }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    // Malformed version_id grammar on a missing directory: invalid_input, NOT
    // board_not_found — the grammar check runs before the filesystem.
    for (const bad of ["not-a-version-id", "ver:", "ver:UPPER OK", "btc:batch-x", "ver:ok!"]) {
      await expect(
        restoreVersion(missingDir, { version_id: bad, actor: ACTOR }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(existsSync(missingDir)).toBe(false);

    // The actor check precedes the version lookup: an existing board with an
    // unknown version and a blank actor reports invalid_input, never
    // unknown_version.
    await expect(
      restoreVersion(scenesDir, { version_id: "ver:00000000-0000-4000-8000-00000000dead", actor: "" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("aborts on a snapshot whose scene fails validation (stored scene byte-identical)", async () => {
    const spaceId = "page:restore-invalid-snap";
    const { versionId } = seedRestorableVersion(spaceId);
    // Hand-corrupt the stored snapshot: a scene with an unknown schema_version.
    const doc = storedSnapshotDoc() as {
      schema_version: string;
      snapshots: Array<{ version_id: string; space_id: string; scene: Scene; captured_at: string }>;
    };
    const entry = doc.snapshots.find((s) => s.version_id === versionId)!;
    entry.scene = { ...entry.scene, schema_version: "9.9.9" } as Scene;
    writeFileSync(versionSnapshotsFilePath(scenesDir), JSON.stringify(doc), "utf8");

    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const boardBefore = readFileSync(join(scenesDir, "board.json"), "utf8");
    await expect(restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR })).rejects.toMatchObject({
      code: "unsupported_schema_version",
    });
    // The failed write left every stored document byte-identical.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(readFileSync(join(scenesDir, "board.json"), "utf8")).toBe(boardBefore);
    expect(getBoard(scenesDir).versions).toHaveLength(1);
  });

  it("records the pre-restore current content as a backup version that can itself be restored (no unversioned edit is lost)", async () => {
    const spaceId = "page:restore-backup";
    const { versionId, snapshotScene } = seedRestorableVersion(spaceId);
    // The scene now holds A1 + A2 (the evolved, unversioned content).
    const preRestoreScene = getScene(scenesDir, spaceId);
    expect(preRestoreScene.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);

    const result = await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });

    // The live scene is restored to the version's snapshot (A1).
    expect(result.scene).toEqual(snapshotScene);
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);

    // The pre-restore content is recorded as a backup version with its own
    // snapshot — the unversioned edit (A2) is recoverable.
    const backup = result.pre_restore_version;
    expect(backup).toBeDefined();
    expect(backup!.parent_version_id).toBe(versionId);
    expect(backup!.author).toBe(ACTOR);
    expect(backup!.label).toContain("Pre-restore");
    const backupSnapshot = getVersionSnapshot(scenesDir, backup!.version_id);
    expect(backupSnapshot).toBeDefined();
    expect(backupSnapshot!.scene).toEqual(preRestoreScene);

    // The backup can itself be restored: the unversioned edit (A2) comes back.
    const restored = await restoreVersion(scenesDir, { version_id: backup!.version_id, actor: ACTOR });
    expect(restored.scene).toEqual(preRestoreScene);
    expect(getScene(scenesDir, spaceId)).toEqual(preRestoreScene);
    expect(getScene(scenesDir, spaceId).semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);
  });

  it("rejects a snapshot whose embedded scene.space_id mismatches before any write (invalid_version_snapshot)", async () => {
    const spaceId = "page:restore-mismatch";
    const { versionId } = seedRestorableVersion(spaceId);
    // Hand-corrupt the stored snapshot: the entry-level space_id is correct but
    // the embedded scene belongs to another space (R1-002).
    const doc = storedSnapshotDoc() as {
      schema_version: string;
      snapshots: Array<{ version_id: string; space_id: string; scene: Scene; captured_at: string }>;
    };
    const entry = doc.snapshots.find((s) => s.version_id === versionId)!;
    entry.scene = { ...entry.scene, space_id: "page:other-space" } as Scene;
    writeFileSync(versionSnapshotsFilePath(scenesDir), JSON.stringify(doc), "utf8");

    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const boardBefore = readFileSync(boardFilePath(scenesDir), "utf8");

    let thrown: unknown;
    try {
      await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomError);
    expect((thrown as FathomError).code).toBe("invalid_version_snapshot");
    // Nothing was written: the live scene and the board are byte-identical.
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(readFileSync(boardFilePath(scenesDir), "utf8")).toBe(boardBefore);
    expect(getBoard(scenesDir).versions).toHaveLength(1);
  });

  it("a board-write failure leaves the live scene byte-identical and returns a typed error (the scene write is last)", async () => {
    const spaceId = "page:restore-boardfail";
    const { versionId } = seedRestorableVersion(spaceId);
    const sceneBefore = readFileSync(sceneFilePath(scenesDir, spaceId), "utf8");
    const boardBefore = readFileSync(boardFilePath(scenesDir), "utf8");

    // Hold the board lock: the restore's board commit (updateBoard) waits and
    // times out. The scene write is LAST (R1-001), so it never runs and the
    // live scene stays byte-identical.
    const boardLock = documentLockPath(boardFilePath(scenesDir));
    const foreign = acquireLockSync(boardLock);
    let thrown: unknown;
    try {
      await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });
    } catch (error) {
      thrown = error;
    } finally {
      releaseLockSync(boardLock, foreign);
    }

    expect(thrown).toBeInstanceOf(FathomStoreError);
    expect((thrown as FathomError).code).toBe("lock_timeout");
    expect(readFileSync(sceneFilePath(scenesDir, spaceId), "utf8")).toBe(sceneBefore);
    expect(readFileSync(boardFilePath(scenesDir), "utf8")).toBe(boardBefore);
  }, 30_000);

  it("serializes concurrent restores on the locks (no lost version, no lost write)", async () => {
    const spaceId = "page:restore-concurrent";
    const { versionId, snapshotScene } = seedRestorableVersion(spaceId);

    const [r1, r2] = await Promise.all([
      restoreVersion(scenesDir, { version_id: versionId, actor: "operator-1" }),
      restoreVersion(scenesDir, { version_id: versionId, actor: "operator-2" }),
    ]);

    expect(r1.version.version_id).not.toBe(r2.version.version_id);
    const board = getBoard(scenesDir);
    // v1 + two restore versions + their two pre-restore backups: nothing lost.
    expect(board.versions).toHaveLength(5);
    for (const restored of [r1.version, r2.version]) {
      expect(restored.parent_version_id).toBe(versionId);
      expect(getVersionSnapshot(scenesDir, restored.version_id)!.scene).toEqual(snapshotScene);
    }
    // Each restore recorded its pre-restore backup version (the scene existed).
    expect(r1.pre_restore_version).toBeDefined();
    expect(r2.pre_restore_version).toBeDefined();
    expect(r1.pre_restore_version!.version_id).not.toBe(r2.pre_restore_version!.version_id);
    // The scene content is the restored snapshot (both restores wrote it).
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);
    // Board integrity holds (the version chain stays acyclic, same-space).
    expect(() => getBoard(scenesDir)).not.toThrow();
  });

  it("anchors to a fresh active branch when the space has none (missing_branch never leaks)", async () => {
    const spaceId = "page:restore-nobranch";
    const { versionId, snapshotScene } = seedRestorableVersion(spaceId);
    // Discard the only active branch: the space now has no active branch.
    let board = getBoard(scenesDir);
    const branch = board.branches.find((b) => b.space_id === spaceId && b.status === "active")!;
    board = setBranchVerdict(board, { branch_id: branch.branch_id, verdict: "discarded", actor: ACTOR });
    saveBoard(scenesDir, board);

    const result = await restoreVersion(scenesDir, { version_id: versionId, actor: ACTOR });

    expect(result.scene).toEqual(snapshotScene);
    const after = getBoard(scenesDir);
    const active = after.branches.filter((b) => b.space_id === spaceId && b.status === "active");
    expect(active).toHaveLength(1);
    expect(result.version.branch_id).toBe(active[0].branch_id);
    expect(result.version.parent_version_id).toBe(versionId);
  });

  it("recordRestoredVersion is a pure board mutator with the recordBatchVersion guards", () => {
    const spaceId = "page:restore-pure";
    seedScene(spaceId);
    seedBoard(spaceId);
    const versionId = recordVersionWithoutSnapshot(spaceId, "btc:pure-batch");
    const board = getBoard(scenesDir);

    // Pure: the input board is untouched (deep-freeze discipline).
    const frozen = structuredClone(board);
    Object.freeze(frozen.versions);
    Object.freeze(frozen.branches);
    const next = recordRestoredVersion(frozen as Board, {
      space_id: spaceId,
      parent_version_id: versionId,
      actor: ACTOR,
    });
    expect(next.versions).toHaveLength(2);
    expect(next.versions[1].parent_version_id).toBe(versionId);
    expect(next.versions[1].author).toBe(ACTOR);
    expect(frozen.versions).toHaveLength(1);

    // Blank actor -> invalid_actor; unknown parent -> dangling_reference.
    expect(() =>
      recordRestoredVersion(board, { space_id: spaceId, parent_version_id: versionId, actor: "" }),
    ).toThrow(FathomValidationError);
    expect(() =>
      recordRestoredVersion(board, {
        space_id: spaceId,
        parent_version_id: "ver:00000000-0000-4000-8000-00000000dead",
        actor: ACTOR,
      }),
    ).toThrow(FathomError);
    try {
      recordRestoredVersion(board, {
        space_id: spaceId,
        parent_version_id: "ver:00000000-0000-4000-8000-00000000dead",
        actor: ACTOR,
      });
      throw new Error("expected a throw");
    } catch (error) {
      expect((error as FathomError).code).toBe("dangling_reference");
    }
    // A version id outside the grammar is refused (VERSION_ID_PATTERN).
    expect(() =>
      recordRestoredVersion(board, {
        space_id: spaceId,
        parent_version_id: versionId,
        actor: ACTOR,
        version_id: "ver:BAD ID",
      }),
    ).toThrow(FathomValidationError);
    expect(VERSION_ID_PATTERN.test("ver:0f7a4c32-1b6d-4e59-8a01-2c3d4e5f6a7b")).toBe(true);
    expect(VERSION_ID_PATTERN.test("ver:BAD ID")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The additive MCP tool _version_restore (the 41st tool)
// ---------------------------------------------------------------------------

describe("_version_restore (MCP tool)", () => {
  it("restores a batch-close version end to end (scene + new version + command_id)", async () => {
    const spaceId = "page:restore-mcp";
    seedScene(spaceId);
    seedBoard(spaceId);

    // Close a batch through the MCP flow: the version + snapshot are recorded.
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "B1",
      preview: "Add B",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_B,
      batch_id: "btc:restore-batch",
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "C1",
      preview: "Add C",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_C,
      batch_id: "btc:restore-batch",
    });
    await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p1).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    const d2 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p2).proposal_id,
      outcome: "accepted",
      actor: ACTOR,
    });
    const versionId = jsonOf<{ version_id?: string }>(d2).version_id!;
    expect(versionId).toMatch(/^ver:/);
    const snapshotScene = getVersionSnapshot(scenesDir, versionId)!.scene;

    // The scene evolves after the version.
    let evolved = getScene(scenesDir, spaceId);
    evolved = addElement(evolved, "nodes", {
      semantic_type: "task",
      title: "Evolved after the version",
      provenance: HUMAN,
      key: "A2",
    });
    saveScene(scenesDir, evolved);

    // Restore through the additive tool.
    const result = await call("_version_restore", { version_id: versionId, actor: ACTOR, label: "mcp restore" });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ scene: Scene; version: SpaceVersion; command_id?: string }>(result);
    expect(body.scene).toEqual(snapshotScene);
    expect(getScene(scenesDir, spaceId)).toEqual(snapshotScene);
    expect(body.version.parent_version_id).toBe(versionId);
    expect(body.version.author).toBe(ACTOR);
    expect(body.version.label).toBe("mcp restore");
    expect(body.command_id).toBeDefined();
    const log = listCommands(scenesDir, { kind: "cmd:version-restored" });
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0].command_id).toBe(body.command_id);
    // The board stays valid after the restore.
    expect(() => getBoard(scenesDir)).not.toThrow();
  });

  it("validates actor and version_id at the boundary before any filesystem access (precedence)", async () => {
    const spaceId = "page:restore-mcp-boundary";
    seedScene(spaceId);
    seedBoard(spaceId);

    // Blank actor beats everything (the _routine_set precedence convention):
    // an unknown version would report unknown_version only after the actor.
    const blankActor = await call("_version_restore", {
      version_id: "ver:00000000-0000-4000-8000-00000000dead",
      actor: "  ",
    });
    expect(blankActor.isError).toBe(true);
    expect(textOf(blankActor)).toContain("invalid_input");
    expect(textOf(blankActor)).not.toContain("unknown_version");

    // Malformed version_id grammar: invalid_input, never unknown_version.
    for (const bad of ["nope", "ver:", "ver:ok!", "btc:x"]) {
      const res = await call("_version_restore", { version_id: bad, actor: ACTOR });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain("invalid_input");
      expect(textOf(res)).not.toContain("unknown_version");
    }

    // A well-formed but unknown version: unknown_version (validation passed).
    const unknown = await call("_version_restore", {
      version_id: "ver:00000000-0000-4000-8000-00000000dead",
      actor: ACTOR,
    });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain("unknown_version");

    // The server keeps serving after the errors.
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(41);
  });
});

