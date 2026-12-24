/**
 * v0.23 contract: cross-document consistency over the library + MCP-facing
 * surfaces (odd/tasks/fathom-core-consistency.md, T1 — S1, eval §8/§11 P0:
 * «Transacciones globales — Riesgos de consistencia entre documentos» and
 * «Validar consistencia entre escenas y command log»).
 *
 * The v0.22 suite pins the version-restore contract per surface; this file
 * pins the AGREEMENT BETWEEN the documents a single operation touches —
 * board.json, the version-snapshot store, the scene file and the command log
 * are four documents and one operation must leave them coherent:
 *
 * 1. BATCH-CLOSE DECISION (S1): after a proposal batch is decided to a
 *    terminal outcome through the decision path, the board `versions[]`
 *    entry, the version-snapshot store entry (same version_id, same space_id,
 *    embedded scene = the committed scene content) and the live scene all
 *    agree — one version, one space, one content.
 * 2. VERSION RESTORE (S1): after `restoreVersion`, the live scene equals the
 *    restored version's snapshot; the `pre_restore_version` backup exists in
 *    the snapshot store and holds the PRE-restore content; sessions on the
 *    board are untouched («conservar la sesión», INV-17); the command log
 *    carries a `cmd:version-restored` entry whose payload references the
 *    `pre_restore_version_id`.
 * 3. COMMAND-LOG COMPACTION (S1): after `_command_log_compact`-equivalent
 *    compaction with a small keep window, every provenance anchor survives —
 *    crystallization evidence command ids and command-sourced
 *    `provenance_trace.source_id` references still resolve in the log (the
 *    S4 anchor-preserving guarantee, verified cross-document: the scene
 *    references and the log entries agree after the rewrite).
 *
 * Every assertion goes through the public read surfaces (getBoard,
 * getVersionSnapshot, getScene, getCommand, listCommands) — stored content,
 * counts and ids, never internals. Isolated temp scenes dir per test (the
 * existing contract-suite pattern).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  addAdapter,
  addBranch,
  addElement,
  addRelation,
  assertSceneIntegrity,
  commandProvenanceTrace,
  compactCommandLog,
  createBoard,
  createScene,
  crystallizeRelation,
  getBoard,
  getCommand,
  getScene,
  getVersionSnapshot,
  listCommands,
  openSession,
  recordBatchVersion,
  recordCommand,
  restoreVersion,
  saveBoard,
  saveScene,
  saveVersionSnapshot,
  transitionSession,
  updateElement,
  validateScene,
  type Board,
  type Scene,
} from "../../src/index.js";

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
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Consistency workspace", status: "open" });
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
  const versionId = recordVersionWithoutSnapshot(spaceId, "btc:v023-seed-batch");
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
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v023-consistency-"));
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v023-consistency", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// S1 — batch-close decision: board versions[] + snapshot store + live scene
// ---------------------------------------------------------------------------

describe("v0.23 S1: batch-close decision leaves board, snapshot store and live scene consistent", () => {
  it("the decided batch's version agrees across board versions[], the snapshot store and the committed scene", async () => {
    const spaceId = "page:v023-batch-consistency";
    seedScene(spaceId);
    seedBoard(spaceId);

    // Drive a two-action batch through the decision path: the first decision
    // leaves a pending action (no version), the second CLOSES the batch and
    // records the batch-anchored version (outcome "modified" — the other
    // terminal apply outcome; no patch, the payload applies as proposed).
    const p1 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "B1",
      preview: "Add B",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_B,
      batch_id: "btc:v023-batch",
    });
    const p2 = await call("_scene_propose", {
      space_id: spaceId,
      change_kind: "create",
      target: "C1",
      preview: "Add C",
      origin: "agent:tester",
      payload: CREATE_PAYLOAD_C,
      batch_id: "btc:v023-batch",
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
    expect(jsonOf<{ version_id?: string }>(d1).version_id).toBeUndefined();

    const d2 = await call("_proposal_decide", {
      space_id: spaceId,
      proposal_id: jsonOf<{ proposal_id: string }>(p2).proposal_id,
      outcome: "modified",
      actor: ACTOR,
    });
    expect(d2.isError).toBeFalsy();
    const versionId = jsonOf<{ version_id?: string }>(d2).version_id;
    expect(versionId).toMatch(/^ver:/);

    // --- the board versions[] entry ---
    const board = getBoard(scenesDir);
    const entry = board.versions.find((v) => v.version_id === versionId);
    expect(entry, "the batch-close decision must record the version on the board").toBeDefined();
    expect(entry!.space_id).toBe(spaceId);
    expect(entry!.batch_id).toBe("btc:v023-batch");
    const activeBranch = board.branches.find((b) => b.space_id === spaceId && b.status === "active");
    expect(activeBranch).toBeDefined();
    expect(entry!.branch_id).toBe(activeBranch!.branch_id);

    // --- the version-snapshot store entry ---
    const snapshot = getVersionSnapshot(scenesDir, versionId!);
    expect(snapshot, "the recorded version must carry its content snapshot").toBeDefined();
    expect(snapshot!.version_id).toBe(versionId);
    expect(snapshot!.space_id).toBe(spaceId);
    expect(snapshot!.space_id).toBe(entry!.space_id);

    // --- the live scene ---
    const live = getScene(scenesDir, spaceId);
    expect(live.space_id).toBe(spaceId);
    // The embedded snapshot scene IS the committed scene content (the
    // post-decision scene: both created nodes are in it).
    expect(snapshot!.scene).toEqual(live);
    expect(snapshot!.scene.space_id).toBe(entry!.space_id);
    const keys = live.semantic_layer.nodes.map((n) => n.key).sort();
    expect(keys).toEqual(["A1", "B1", "C1"]);
    // The committed scene is valid and integral (the write discipline held).
    expect(validateScene(live).valid).toBe(true);
    expect(() => assertSceneIntegrity(live)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// S1 — version restore: scene, backup snapshot, sessions and command log agree
// ---------------------------------------------------------------------------

describe("v0.23 S1: restoreVersion leaves scene, snapshot store, sessions and command log consistent", () => {
  it("after restore: live scene = restored snapshot, the pre_restore backup holds the prior content, sessions untouched, cmd:version-restored references the backup", async () => {
    const spaceId = "page:v023-restore-consistency";
    const { versionId, snapshotScene } = seedRestorableVersion(spaceId);
    // The pre-restore current content (A1 + A2 — evolved after the version).
    const preRestoreScene = getScene(scenesDir, spaceId);
    expect(preRestoreScene.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);

    // A running session on the board («conservar la sesión» — INV-17).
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

    const result = await restoreVersion(scenesDir, {
      version_id: versionId,
      actor: ACTOR,
      label: "v023 consistency restore",
    });

    // --- the live scene equals the restored version's snapshot ---
    const live = getScene(scenesDir, spaceId);
    expect(live).toEqual(snapshotScene);
    expect(live).toEqual(getVersionSnapshot(scenesDir, versionId)!.scene);
    expect(live.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1"]);

    // --- the pre_restore_version backup exists in the snapshot store and
    // holds the PRE-restore content (the unversioned A2 edit is recoverable).
    const backup = result.pre_restore_version;
    expect(backup, "the restore must record the pre-restore backup version").toBeDefined();
    expect(backup!.version_id).toMatch(/^ver:/);
    expect(backup!.space_id).toBe(spaceId);
    const backupSnapshot = getVersionSnapshot(scenesDir, backup!.version_id);
    expect(backupSnapshot, "the backup version must carry its own snapshot").toBeDefined();
    expect(backupSnapshot!.space_id).toBe(spaceId);
    expect(backupSnapshot!.scene).toEqual(preRestoreScene);
    expect(backupSnapshot!.scene.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);

    // --- the board carries both new version records (backup + restored) ---
    const boardAfter = getBoard(scenesDir);
    expect(boardAfter.versions.some((v) => v.version_id === backup!.version_id)).toBe(true);
    expect(boardAfter.versions.some((v) => v.version_id === result.version.version_id)).toBe(true);
    expect(result.version.parent_version_id).toBe(versionId);
    expect(backup!.parent_version_id).toBe(versionId);

    // --- sessions are untouched (count, ids and state) ---
    const sessionsAfter = boardAfter.work_sessions;
    expect(sessionsAfter).toHaveLength(sessionsBefore.length);
    expect(sessionsAfter.map((s) => s.session_id)).toEqual(sessionsBefore.map((s) => s.session_id));
    expect(sessionsAfter.map((s) => s.state)).toEqual(sessionsBefore.map((s) => s.state));
    expect(sessionsAfter).toEqual(sessionsBefore);

    // --- the command log carries cmd:version-restored referencing the backup ---
    const log = listCommands(scenesDir, { kind: "cmd:version-restored", space_id: spaceId });
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0].actor).toBe(ACTOR);
    expect(log.entries[0].payload).toMatchObject({
      version_id: result.version.version_id,
      restored_version_id: versionId,
      pre_restore_version_id: backup!.version_id,
    });
    expect(result.command_id).toBe(log.entries[0].command_id);
  });
});

// ---------------------------------------------------------------------------
// S1 — compaction: every provenance anchor survives and still resolves
// ---------------------------------------------------------------------------

describe("v0.23 S1: compaction with a small keep preserves every provenance anchor", () => {
  it("crystallization evidence ids and command-sourced trace source_ids still resolve after compactCommandLog(keep=1)", () => {
    const spaceId = "page:v023-compaction";

    // The anchor sources, recorded FIRST (outside the keep=1 window):
    // - the crystallization evidence command id;
    // - the command-sourced provenance_trace target id.
    const evidenceId = "clog:v023-evidence";
    const traceTargetId = "clog:v023-trace-target";
    recordCommand(scenesDir, {
      kind: "cmd:relation-added",
      actor: ACTOR,
      command_id: evidenceId,
      payload: { note: "observed the pattern" },
    });
    recordCommand(scenesDir, {
      kind: "cmd:scene-note",
      actor: ACTOR,
      command_id: traceTargetId,
      payload: { note: "the traced mutation" },
    });

    // A scene with a crystallized relation (evidence = evidenceId) and a
    // command-sourced trace on a node (source_id = traceTargetId).
    let scene = createScene(spaceId);
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "Node A", provenance: HUMAN, key: "A1" });
    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "Node B", provenance: HUMAN, key: "A2" });
    const nodeA = scene.semantic_layer.nodes.find((n) => n.key === "A1")!;
    const nodeB = scene.semantic_layer.nodes.find((n) => n.key === "A2")!;
    scene = addRelation(scene, {
      rel_type: "rel:relates-to",
      source: nodeA.id,
      target: nodeB.id,
      provenance: HUMAN,
    });
    const relationId = scene.semantic_layer.relations[0].relation_id;
    scene = crystallizeRelation(scene, {
      relation_id: relationId,
      evidence: [{ command_id: evidenceId }],
    });
    scene = updateElement(scene, nodeA.id, { title: "Node A (traced)" }, commandProvenanceTrace(traceTargetId));
    saveScene(scenesDir, scene);

    // Four filler entries recorded AFTER the anchors: with keep=1 the window
    // covers only the last filler, so both anchors are genuine removal
    // candidates without the S4 guarantee.
    const fillerIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      fillerIds.push(
        recordCommand(scenesDir, {
          kind: "cmd:filler",
          actor: ACTOR,
          payload: { index: i },
        }).command_id,
      );
    }
    expect(listCommands(scenesDir, { limit: 500 }).total).toBe(6);

    const result = compactCommandLog(scenesDir, { keep: 1 });
    expect(result.total_before).toBe(6);
    // The two anchors survive outside the window; the three old fillers go.
    expect(result.removed).toBe(3);
    expect(result.total_after).toBe(3);
    expect(result.preserved_anchors).toBe(2);

    // --- the anchors still resolve in the log (cross-document agreement) ---
    expect(getCommand(scenesDir, evidenceId), "the crystallization evidence entry must survive").toBeDefined();
    expect(getCommand(scenesDir, traceTargetId), "the command-sourced trace target must survive").toBeDefined();
    for (const fillerId of fillerIds.slice(0, 3)) {
      expect(getCommand(scenesDir, fillerId), `old filler ${fillerId} must be removed`).toBeUndefined();
    }
    expect(getCommand(scenesDir, fillerIds[3] as string), "the recent-window filler must survive").toBeDefined();

    // --- the scene references still resolve against the compacted log ---
    const stored = getScene(scenesDir, spaceId);
    const relation = stored.semantic_layer.relations[0];
    expect(relation.crystallization?.state).toBe("crystal");
    const evidenceCommandIds = relation.crystallization!.evidence.map((e) => e.command_id);
    expect(evidenceCommandIds).toEqual([evidenceId]);
    for (const id of evidenceCommandIds) {
      expect(getCommand(scenesDir, id), `evidence ${id} must resolve in the compacted log`).toBeDefined();
    }
    const storedNodeA = stored.semantic_layer.nodes.find((n) => n.key === "A1")!;
    expect(storedNodeA.provenance_trace?.source_kind).toBe("command");
    expect(storedNodeA.provenance_trace?.source_id).toBe(traceTargetId);
    expect(getCommand(scenesDir, traceTargetId), "the trace source must resolve in the compacted log").toBeDefined();

    // The scene itself is untouched by the compaction and stays valid.
    expect(validateScene(stored).valid).toBe(true);
    expect(() => assertSceneIntegrity(stored)).not.toThrow();
    expect(listCommands(scenesDir, { limit: 500 }).total).toBe(3);
  });
});