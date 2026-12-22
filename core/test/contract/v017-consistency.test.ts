/**
 * v0.17 contract: the INTEGRATION consistency suite — the interacting
 * capabilities (command log, provenance traces, version chain,
 * crystallization, routines, REM compaction) exercised TOGETHER, proving the
 * invariants hold when they interact (external review point #5):
 *
 * "what happens when you compact the history of a space that has crystallized
 * relations, old provenance, versions and active routines?"
 *
 * ONE rich fixture per test (rebuilt per test for independence):
 * - a scene whose elements carry provenance traces of every origin
 *   (session / proposal / command / manual);
 * - a typed relation CRYSTALLIZED with evidence pointing at REAL command-log
 *   entries recorded in the log;
 * - a version chain: one element updated twice, each update stamped with the
 *   exact `clog:` entry that produced it (payload-referenced too);
 * - command-KIND anchors (`cmd:node-added`, `cmd:relation-added` traces);
 * - filler commands AFTER the anchors, so a small keep window genuinely
 *   targets the anchored entries for removal;
 * - a board with an ACTIVE routine (the MAGMA two-success promotion).
 *
 * Then `compactCommandLog` with a small keep window, asserting:
 * 1. the crystallized relation's evidence entries SURVIVE (the provenance
 *    anchor is protected — S4: compaction never destroys an anchor);
 * 2. the command-kind and exact-entry trace anchors survive too;
 * 3. the version chain remains navigable: getScene resolves, the scene passes
 *    schema + referential integrity, and buildSceneHistory still lists the
 *    records with their command-log spine links;
 * 4. the active routine is untouched (compaction is log-only);
 * 5. compaction is idempotent (a second pass is a no-op, byte-identical);
 * 6. compaction does not corrupt the board or the scene file (every stored
 *    document still parses and reads through its public surface).
 *
 * THE ORPHANED-PREVIOUS-TRACE RULE (pinned, not a violation): `updateElement`
 * re-stamps `provenance_trace` ("the latest production wins"), so an update
 * entry whose trace a LATER update replaced is no longer referenced by any
 * CURRENT anchor source. The documented S4 retention rule protects exactly
 * the current references — crystallization `evidence[].command_id` and the
 * CURRENT `provenance_trace.source_id` (exact `clog:` id or `cmd:` kind);
 * an orphaned previous-trace entry outside the keep window is removed by the
 * bounded retention (the record itself stays navigable: the history entry,
 * its `updated_at` and its current trace + link survive). The fixture pins
 * both halves: the current trace anchor survives, the orphaned previous one
 * is removed, and the version-chain record remains in the history.
 *
 * These are demonstration pins of the documented S4 anchor-preserving
 * retention rule (v0.9 T4) under the FULL capability interaction; the unit
 * level pins live in v09-routines.test.ts (compactCommandLog) and
 * v09-crystallization.test.ts / v09-provenance.test.ts (the anchors' sources).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  addElement,
  addRelation,
  assertSceneIntegrity,
  boardFilePath,
  buildSceneHistory,
  commandLogFilePath,
  compactCommandLog,
  createBoard,
  crystallizeRelation,
  getBoard,
  getCommand,
  getScene,
  listCommands,
  listRoutines,
  observeRoutineSuccess,
  recordCommand,
  saveBoard,
  saveScene,
  sceneFilePath,
  updateElement,
  validateScene,
  type CommandLogEntry,
  type Routine,
  type Scene,
} from "../../src/index.js";
import {
  commandProvenanceTrace,
  proposalProvenanceTrace,
  sessionProvenanceTrace,
} from "../../src/index.js";
import { HUMAN, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v017-consistency-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Fixed clock for the routine observations (deterministic timestamps). */
const NOW = Date.parse("2026-06-01T00:00:00.000Z");

/** The frozen evidence command ids the crystallized relation references. */
const EV_1 = "clog:v017-ev-1";
const EV_2 = "clog:v017-ev-2";
/** The version-chain update entry ids (exact-entry trace anchors). */
const UPD_1 = "clog:v017-upd-1";
const UPD_2 = "clog:v017-upd-2";
/** The relation-added kind anchor entry id. */
const REL_ADDED = "clog:v017-rel-added";

interface Fixture {
  scene: Scene;
  relationId: string;
  /** The version-chain element (created with a cmd:node-added kind trace). */
  versionedId: string;
  /** The crystallization evidence entries (recorded, real log entries). */
  evidenceIds: string[];
  /** The version-chain update entries: [orphaned previous, current anchor]. */
  updateIds: string[];
  /** The cmd:node-added kind-anchor entries. */
  kindAnchorIds: string[];
  /** The cmd:relation-added kind-anchor entry. */
  relAddedId: string;
  /** The filler entries recorded AFTER the anchors. */
  fillerIds: string[];
  /** The active routine (post two-success promotion). */
  routine: Routine;
  /** Total log entries before compaction. */
  totalBefore: number;
}

/**
 * Build ONE rich scene exercising every interacting capability, record the
 * command log (anchors first, fillers last), and store a board with an active
 * routine. Everything is saved through the public store surface.
 */
function buildFixture(): Fixture {
  // --- the scene: elements with traces of every origin -------------------
  let scene = makeScene("page:v017");
  // session origin
  scene = addElement(
    scene,
    "nodes",
    { semantic_type: "concept", title: "Session claim", provenance: HUMAN, key: "A1" },
    sessionProvenanceTrace("ses:ops-1"),
  );
  // proposal origin
  scene = addElement(
    scene,
    "nodes",
    { semantic_type: "concept", title: "Proposed evidence", provenance: HUMAN, key: "A2" },
    proposalProvenanceTrace("prp:plan-1"),
  );
  // manual origin (no trace passed -> the documented manual default)
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Manual note",
    provenance: HUMAN,
    key: "A3",
  });
  const a1 = nodeIdByKey(scene, "A1");
  const a2 = nodeIdByKey(scene, "A2");

  // the version-chain element: born with a manual trace, then updated twice,
  // each update stamped with the exact clog entry that produced it (the
  // LATEST one is the current trace anchor; the previous one is orphaned by
  // the re-stamp — the pinned orphan rule above).
  scene = addElement(scene, "nodes", {
    semantic_type: "decision",
    title: "Versioned rev 0",
    provenance: HUMAN,
    key: "A4",
  });
  const versionedId = nodeIdByKey(scene, "A4");
  // a second element whose command-KIND trace is CURRENT (never updated): the
  // cmd:node-added kind anchor keeps EVERY entry of that kind.
  scene = addElement(
    scene,
    "nodes",
    { semantic_type: "concept", title: "Kind-traced node", provenance: HUMAN, key: "A5" },
    commandProvenanceTrace("cmd:node-added"),
  );
  const kindTracedId = nodeIdByKey(scene, "A5");

  // the typed relation, crystallized with evidence pointing at real entries.
  scene = addRelation(scene, {
    rel_type: "rel:evidence-for",
    source: a1,
    target: a2,
    provenance: HUMAN,
  });
  const relationId = scene.semantic_layer.relations[0].relation_id;
  // command-KIND trace on the relation itself (a second anchor source).
  scene.semantic_layer.relations[0].provenance_trace = commandProvenanceTrace("cmd:relation-added");
  scene = crystallizeRelation(scene, {
    relation_id: relationId,
    evidence: [{ command_id: EV_1 }, { command_id: EV_2 }],
  });

  // --- the command log: anchors first, fillers last -----------------------
  const ev1 = recordCommand(scenesDir, {
    kind: "cmd:relation-crystallized",
    actor: "operator",
    command_id: EV_1,
    payload: { relation_id: relationId },
  }).command_id;
  const ev2 = recordCommand(scenesDir, {
    kind: "cmd:relation-crystallized",
    actor: "operator",
    command_id: EV_2,
    payload: { relation_id: relationId },
  }).command_id;
  const relAdded = recordCommand(scenesDir, {
    kind: "cmd:relation-added",
    actor: "operator",
    command_id: REL_ADDED,
    payload: { relation_id: relationId },
  }).command_id;
  const kindA = recordCommand(scenesDir, {
    kind: "cmd:node-added",
    actor: "operator",
    payload: { source: kindTracedId },
  }).command_id;
  const kindB = recordCommand(scenesDir, {
    kind: "cmd:node-added",
    actor: "operator",
    payload: { source: kindTracedId },
  }).command_id;
  // the version chain: each update references the entry that produced it.
  const upd1 = recordCommand(scenesDir, {
    kind: "cmd:element-updated",
    actor: "operator",
    command_id: UPD_1,
    payload: { source: versionedId },
  }).command_id;
  scene = updateElement(scene, versionedId, { title: "Versioned rev 1" }, commandProvenanceTrace(UPD_1));
  const upd2 = recordCommand(scenesDir, {
    kind: "cmd:element-updated",
    actor: "operator",
    command_id: UPD_2,
    payload: { source: versionedId },
  }).command_id;
  scene = updateElement(scene, versionedId, { title: "Versioned rev 2" }, commandProvenanceTrace(UPD_2));

  // fillers AFTER every anchor: a small keep window genuinely targets them.
  const fillerIds: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    fillerIds.push(
      recordCommand(scenesDir, {
        kind: "cmd:filler",
        actor: "operator",
        payload: { index: i },
      }).command_id,
    );
  }

  // --- the board: an ACTIVE routine (MAGMA two-success promotion) ---------
  const board = createBoard();
  board.spaces.push({ space_id: "page:v017", kind: "primary", title: "V017", status: "open" });
  let boardWithRoutines = observeRoutineSuccess(
    board,
    { pattern_key: "pat:relate:evidence-for" },
    NOW,
  ).board;
  const observation = observeRoutineSuccess(
    boardWithRoutines,
    { pattern_key: "pat:relate:evidence-for" },
    NOW + 1000,
  );
  boardWithRoutines = observation.board;
  expect(observation.promoted).toBe(true);
  saveBoard(scenesDir, boardWithRoutines);

  saveScene(scenesDir, scene);

  return {
    scene,
    relationId,
    versionedId,
    evidenceIds: [ev1, ev2],
    updateIds: [upd1, upd2],
    kindAnchorIds: [kindA, kindB],
    relAddedId: relAdded,
    fillerIds,
    routine: observation.routine,
    totalBefore: listCommands(scenesDir, { limit: 500 }).total,
  };
}

/** Read the stored command log through the public read surface. */
function storedCommands(): CommandLogEntry[] {
  return listCommands(scenesDir, { limit: 500 }).entries;
}

describe("v0.17 integration: compaction over a space with crystallized relations, provenance, versions and active routines", () => {
  it("PRESERVES the crystallized relation's evidence entries (the provenance anchor survives a small keep window)", () => {
    const fixture = buildFixture();
    // keep=2: the fillers alone fill the window; every anchor is outside it.
    const result = compactCommandLog(scenesDir, { keep: 2 });
    expect(result.total_before).toBe(fixture.totalBefore);
    expect(result.removed).toBeGreaterThan(0);
    // 6 anchors outside the keep=2 window: 2 evidence ids, the relation-added
    // kind anchor, the 2 node-added kind anchors, the current update anchor.
    expect(result.preserved_anchors).toBe(6);

    // the evidence entries SURVIVE: the audit lookup resolves them and the
    // crystallized relation's evidence stays resolvable (S4 — never a
    // dangling anchor).
    const remaining = new Set(storedCommands().map((entry) => entry.command_id));
    for (const evidenceId of fixture.evidenceIds) {
      expect(getCommand(scenesDir, evidenceId), `evidence ${evidenceId} must survive`).toBeDefined();
      expect(remaining.has(evidenceId), `evidence ${evidenceId} must remain in the log`).toBe(true);
    }
    // the stored relation still carries the crystal record with the same
    // evidence (compaction never rewrites scene state).
    const scene = getScene(scenesDir, "page:v017");
    const relation = scene.semantic_layer.relations.find((r) => r.relation_id === fixture.relationId);
    expect(relation?.crystallization?.state).toBe("crystal");
    expect(relation?.crystallization?.evidence.map((e) => e.command_id)).toEqual(fixture.evidenceIds);
    // every evidence id still resolves against the compacted log (the
    // existence gate the MCP boundary enforces before promotion).
    for (const evidenceId of fixture.evidenceIds) {
      expect(getCommand(scenesDir, evidenceId)).toBeDefined();
    }
  });

  it("PRESERVES the command-kind and exact-entry trace anchors (the version chain's spine)", () => {
    const fixture = buildFixture();
    compactCommandLog(scenesDir, { keep: 2 });
    const remaining = new Set(storedCommands().map((entry) => entry.command_id));
    // cmd:<slug> kind anchors keep EVERY entry of the kind (the current
    // cmd:node-added trace on the kind-traced element).
    for (const kindId of fixture.kindAnchorIds) {
      expect(remaining.has(kindId), `cmd:node-added anchor ${kindId} must survive`).toBe(true);
    }
    expect(remaining.has(fixture.relAddedId), "cmd:relation-added anchor must survive").toBe(true);
    // the CURRENT clog:<slug> exact-entry anchor survives.
    const [orphanedUpdate, currentUpdate] = fixture.updateIds;
    expect(remaining.has(currentUpdate), `exact-entry anchor ${currentUpdate} must survive`).toBe(true);
    // the ORPHANED previous-trace entry is removed by the bounded retention:
    // updateElement re-stamped the trace (latest production wins), so no
    // CURRENT anchor source references it anymore (the pinned orphan rule).
    expect(remaining.has(orphanedUpdate), `orphaned previous-trace entry ${orphanedUpdate} must be removed`).toBe(false);
    // the fillers: the recency window (keep=2) keeps the LAST two; the older
    // ones (no anchor, outside the window) are the ones removed.
    const removedFillers = fixture.fillerIds.slice(0, 4);
    const keptFillers = fixture.fillerIds.slice(4);
    for (const fillerId of removedFillers) {
      expect(remaining.has(fillerId), `old filler ${fillerId} must be removed`).toBe(false);
    }
    for (const fillerId of keptFillers) {
      expect(remaining.has(fillerId), `recent-window filler ${fillerId} must survive`).toBe(true);
    }
  });

  it("keeps the version chain navigable and the scene schema + referential integrity intact after compaction", () => {
    const fixture = buildFixture();
    compactCommandLog(scenesDir, { keep: 2 });

    // the scene still reads through the public store (validate + integrity).
    const scene = getScene(scenesDir, "page:v017");
    const validation = validateScene(scene);
    expect(validation.valid, `scene must stay valid: ${JSON.stringify(validation.errors)}`).toBe(true);
    expect(() => assertSceneIntegrity(scene)).not.toThrow();

    // the version chain: every record is listed, the versioned element keeps
    // its updated_at and its command-sourced trace, and the spine links
    // resolve against the COMPACTED log.
    const history = buildSceneHistory(scene, storedCommands(), { limit: 500 });
    expect(history.total).toBe(6); // 5 nodes + 1 typed relation
    const versioned = history.entries.find((entry) => entry.record_id === fixture.versionedId);
    expect(versioned, "the versioned element must stay in the history").toBeDefined();
    expect(versioned?.updated_at).toBeDefined();
    expect(versioned?.provenance_trace?.source_kind).toBe("command");
    expect(versioned?.provenance_trace?.source_id).toBe(UPD_2);
    const linked = new Set((versioned?.commands ?? []).map((link) => link.command_id));
    expect(linked.has(UPD_2), "the exact-entry trace must link its entry").toBe(true);
    // the orphaned previous update entry was compacted away (the pinned
    // orphan rule): its link is gone, but the RECORD stays navigable — the
    // history entry, its updated_at and its current trace + link survive.
    // the crystallized relation record is in the history with its kind anchor.
    const relationEntry = history.entries.find((entry) => entry.record_id === fixture.relationId);
    expect(relationEntry?.category).toBe("relation");
    expect((relationEntry?.commands ?? []).map((link) => link.command_id)).toContain(fixture.relAddedId);
  });

  it("leaves the active routine untouched (compaction is log-only, board state is not scene content)", () => {
    const fixture = buildFixture();
    compactCommandLog(scenesDir, { keep: 2 });
    const board = getBoard(scenesDir);
    const routines = listRoutines(board);
    expect(routines).toHaveLength(1);
    const routine = routines[0];
    expect(routine.routine_id).toBe(fixture.routine.routine_id);
    expect(routine.state).toBe("active");
    expect(routine.success_count).toBe(2);
    expect(routine.promoted_at).toBeDefined();
    expect(routine.pattern_key).toBe("pat:relate:evidence-for");
  });

  it("is idempotent: a second compaction with the same keep window is a no-op", () => {
    const fixture = buildFixture();
    const first = compactCommandLog(scenesDir, { keep: 2 });
    expect(first.removed).toBeGreaterThan(0);
    const logFile = commandLogFilePath(scenesDir);
    const bytesAfterFirst = readFileSync(logFile, "utf8");
    const totalAfterFirst = listCommands(scenesDir, { limit: 500 }).total;

    const second = compactCommandLog(scenesDir, { keep: 2 });
    expect(second.removed).toBe(0);
    expect(second.total_before).toBe(totalAfterFirst);
    expect(second.total_after).toBe(totalAfterFirst);
    // the stored file stays byte-identical (a no-op never rewrites).
    expect(readFileSync(logFile, "utf8")).toBe(bytesAfterFirst);
    // and the anchors are still intact after the second pass.
    const remaining = new Set(storedCommands().map((entry) => entry.command_id));
    const [, currentUpdate] = fixture.updateIds;
    for (const anchorId of [...fixture.evidenceIds, currentUpdate, fixture.relAddedId, ...fixture.kindAnchorIds]) {
      expect(remaining.has(anchorId), `anchor ${anchorId} must survive both passes`).toBe(true);
    }
  });

  it("does not corrupt the board or the scene file (every stored document still parses and reads)", () => {
    const fixture = buildFixture();
    compactCommandLog(scenesDir, { keep: 2 });

    // every stored document is still valid JSON and reads through its public
    // surface (no corruption, no partial write).
    const sceneFile = sceneFilePath(scenesDir, "page:v017");
    const boardFile = boardFilePath(scenesDir);
    const logFile = commandLogFilePath(scenesDir);
    expect(() => JSON.parse(readFileSync(sceneFile, "utf8"))).not.toThrow();
    expect(() => JSON.parse(readFileSync(boardFile, "utf8"))).not.toThrow();
    expect(() => JSON.parse(readFileSync(logFile, "utf8"))).not.toThrow();

    const scene = getScene(scenesDir, "page:v017");
    expect(scene.space_id).toBe("page:v017");
    expect(scene.semantic_layer.relations).toHaveLength(1);
    const board = getBoard(scenesDir);
    expect(board.spaces.map((space) => space.space_id)).toContain("page:v017");
    expect(() => listCommands(scenesDir, { limit: 500 })).not.toThrow();
  });
});