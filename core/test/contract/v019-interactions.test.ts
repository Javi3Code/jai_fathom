/**
 * v0.19 contract: the INTERACTION-MATRIX integration suite — ONE coherent
 * scenario that CHAINS the capabilities (proposals → decisions → command log
 * → provenance traces → crystallization → routines → scheduler/priority →
 * REM compaction → version chain) and asserts the invariants hold IN
 * COMBINATION (external review point: consistency of interactions between
 * capabilities; v0.17 pins the compaction interaction alone, this suite pins
 * the whole chain).
 *
 * THE CHAIN (one scenario, deterministic, fixed clocks):
 *
 *  1. PROPOSAL → DECISION: an agent proposes a `relate` change; a SECOND
 *     proposal is REJECTED (a rejection leaves NO partial state — no relation,
 *     no log entry, content untouched); the first is ACCEPTED and the typed
 *     relation lands in the scene with the agent provenance, the mutation is
 *     recorded in the command log (`cmd:relation-added`) and the relation
 *     carries the command-sourced provenance trace (the production anchor);
 *     an element update extends the version chain (exact-entry trace anchor).
 *  2. CRYSTALLIZATION: the relation is promoted with evidence referencing
 *     REAL command-log entries (the MCP-boundary existence gate is exercised
 *     through getCommand/listCommandIds BEFORE the pure promotion); the
 *     crystal record + evidence survive and the relation's trace is untouched.
 *  3. ROUTINES: the accepted relate operations are observed through the
 *     proposal-derived pattern key (`pat:relate:evidence-for`); the first
 *     births the draft, the second (a second accepted relate) crosses the
 *     MAGMA threshold and promotes it to active; the routine registry is
 *     consistent with the log (the promotion is recorded, the success count
 *     equals the accepted decisions of the pattern).
 *  4. SCHEDULER/PRIORITY: a pending proposal is classified `realtime`
 *     (registry upsert, recorded `cmd:priority-set`); the scheduling state
 *     respects the class budget (not overdue inside the 15-minute window,
 *     overdue past it) and the priority change touches neither scene nor
 *     unrelated log entries.
 *  5. COMPACTION: the log is compacted with a small keep window that
 *     genuinely targets the anchors: the crystallization evidence survives
 *     (never orphaned), the current provenance anchors (relation-added
 *     entries — the routine's trigger operations — and the update entry)
 *     survive, the routine ledger is untouched (compaction is log-only), the
 *     version chain stays navigable (buildSceneHistory links resolve against
 *     the COMPACTED log) and the scene still passes schema + referential
 *     integrity through the public store.
 *
 * These are demonstration pins of the documented invariants under the FULL
 * capability interaction (no source fix was needed: every combination holds —
 * see the per-step assertions). The unit-level pins live in
 * v08-command-log / v09-crystallization / v09-routines / v09-provenance /
 * v09-scheduler; the compaction-over-rich-fixture pins in v017-consistency.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  assertSceneIntegrity,
  boardFilePath,
  buildSceneHistory,
  buildSchedulingState,
  commandLogFilePath,
  compactCommandLog,
  createBoard,
  crystallizeRelation,
  decideProposal,
  getBoard,
  getCommand,
  getScene,
  listCommands,
  listRoutines,
  observeRoutineSuccess,
  PRIORITY_DUE_MS,
  proposeAction,
  recordCommand,
  routinePatternKeyForProposal,
  ROUTINE_PROMOTION_THRESHOLD,
  saveBoard,
  saveScene,
  sceneFilePath,
  setPriority,
  updateElement,
  validateScene,
  commandProvenanceTrace,
  type CommandLogEntry,
  type Routine,
  type Scene,
} from "../../src/index.js";
// listCommandIds is the v0.10 T5 E3 single-read membership getter (not part
// of the index re-export surface; the v010/v012 suites import it the same way).
import { listCommandIds } from "../../src/command-log.js";
import { addNode, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v019-interactions-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Fixed clocks: routine observations and the scheduling query (deterministic). */
const NOW = Date.parse("2026-06-01T00:00:00.000Z");
const iso = (ms: number): string => new Date(ms).toISOString();

/** Frozen command ids (deterministic, caller-provided). */
const EV_1 = "clog:v019-ev-1";
const EV_2 = "clog:v019-ev-2";

interface Chain {
  sceneId: string;
  /** The accepted relation ids (1st and 2nd relate decisions). */
  rel1: string;
  rel2: string;
  /** The pending proposal used by the scheduler step. */
  pendingProposalId: string;
  /** The version-chain element (updated once, exact-entry trace anchor). */
  versionedId: string;
  /** Log entry ids: [relAdded1, upd1, ev1, ev2, relAdded2, routinePromoted, prioritySet]. */
  anchorIds: string[];
  /** The routine (post two-success promotion). */
  routine: Routine;
  /** Compaction result. */
  compact: { keep: number; removed: number; preserved_anchors: number; total_before: number; total_after: number };
}

function storedCommands(): CommandLogEntry[] {
  return listCommands(scenesDir, { limit: 500 }).entries;
}

/**
 * Run the FULL interaction chain (steps 1-5) with the per-step invariant
 * assertions inline. Deterministic: fixed clocks, frozen command ids, one
 * fresh scenesDir per call. Returns the artifacts the post-compaction pins
 * assert on.
 */
function runChain(): Chain {
  // --- setup: the scene (three keyed nodes) and the board -----------------
  let scene = makeScene("page:v019");
  scene = addNode(scene, "A1", "Claim");
  scene = addNode(scene, "A2", "Evidence");
  scene = addNode(scene, "A3", "Decision");
  const a1 = nodeIdByKey(scene, "A1");
  const a2 = nodeIdByKey(scene, "A2");
  const a3 = nodeIdByKey(scene, "A3");

  let board = createBoard();
  board.spaces.push({ space_id: "page:v019", kind: "primary", title: "V019", status: "open" });

  // === STEP 1: proposal -> human decision -> scene + log + provenance =====
  // An agent proposes a relate change; the proposal NEVER mutates content.
  const proposed = proposeAction(scene, {
    change_kind: "relate",
    target: `${a1} -> ${a2}`,
    preview: "Relate the claim to its evidence",
    origin: "agent:architect",
    payload: { source: a1, target: a2, rel_type: "rel:evidence-for" },
  });
  expect(proposed.semantic_layer.relations, "a pending proposal must not touch relation content").toHaveLength(0);
  const p1 = proposed.semantic_layer.agent_actions.find((action) => action.change_kind === "relate")!;
  expect(p1.state).toBe("pending");
  expect(p1.proposal_id).toMatch(/^prp:/);
  // No command is recorded for a proposal (the log records mutations).
  expect(listCommands(scenesDir).total, "propose records no command").toBe(0);

  // A REJECTED proposal leaves NO partial state: no relation, no log entry,
  // content untouched; only the decision is recorded on the proposal record.
  const second = proposeAction(proposed, {
    change_kind: "relate",
    target: `${a2} -> ${a3}`,
    preview: "Relate evidence to decision",
    origin: "agent:architect",
    payload: { source: a2, target: a3, rel_type: "rel:evidence-for" },
  });
  const p2 = second.semantic_layer.agent_actions.find(
    (action) => action.proposal_id !== p1.proposal_id,
  )!;
  const rejected = decideProposal(second, {
    proposal_id: p2.proposal_id,
    outcome: "rejected",
    actor: "operator",
    rationale: "not yet",
  });
  expect(rejected.semantic_layer.relations, "a rejected proposal must not touch relation content").toHaveLength(0);
  const rejectedRecord = rejected.semantic_layer.agent_actions.find(
    (action) => action.proposal_id === p2.proposal_id,
  )!;
  expect(rejectedRecord.state).toBe("rejected");
  expect(rejectedRecord.decision?.outcome).toBe("rejected");
  expect(rejectedRecord.decision?.actor).toBe("operator");
  expect(listCommands(scenesDir).total, "a rejected decision records no command").toBe(0);

  // The ACCEPTED decision applies the relation: scene content + decision record.
  let decided = decideProposal(rejected, {
    proposal_id: p1.proposal_id,
    outcome: "accepted",
    actor: "operator",
  });
  expect(decided.semantic_layer.relations).toHaveLength(1);
  const rel1 = decided.semantic_layer.relations[0].relation_id;
  expect(decided.semantic_layer.relations[0].rel_type).toBe("rel:evidence-for");
  expect(decided.semantic_layer.relations[0].source).toBe(a1);
  expect(decided.semantic_layer.relations[0].target).toBe(a2);
  // The relation carries the agent provenance of the proposal origin.
  expect(decided.semantic_layer.relations[0].provenance).toEqual({ kind: "agent", origin: "agent:architect" });
  const acceptedRecord = decided.semantic_layer.agent_actions.find(
    (action) => action.proposal_id === p1.proposal_id,
  )!;
  expect(acceptedRecord.state).toBe("accepted");
  expect(acceptedRecord.decision?.actor).toBe("operator");

  // The mutation is recorded in the append-only log (MCP-layer discipline)
  // and the relation carries the command-sourced provenance trace (the
  // production anchor; the pure decide path leaves the trace absent — the
  // stamp lives at the boundary, the v017 fixture convention).
  const relAdded1 = recordCommand(scenesDir, {
    kind: "cmd:relation-added",
    actor: "operator",
    payload: { relation_id: rel1, source: a1, target: a2 },
  }).command_id;
  decided.semantic_layer.relations[0].provenance_trace = commandProvenanceTrace(relAdded1);

  // The version chain: one element update stamped with the exact entry that
  // produced it (the current trace anchor; updateElement re-stamps, latest wins).
  const upd1 = recordCommand(scenesDir, {
    kind: "cmd:element-updated",
    actor: "operator",
    payload: { source: a1 },
  }).command_id;
  decided = updateElement(decided, a1, { title: "Claim rev 1" }, commandProvenanceTrace(upd1));
  const versionedEntry = decided.semantic_layer.nodes.find((node) => node.id === a1)!;
  expect(versionedEntry.updated_at, "the update stamps updated_at").toBeDefined();
  expect(versionedEntry.provenance_trace?.source_id).toBe(upd1);

  // === STEP 2: crystallization with evidence referencing REAL log entries ==
  const ev1 = recordCommand(scenesDir, {
    kind: "cmd:relation-crystallized",
    actor: "operator",
    command_id: EV_1,
    payload: { relation_id: rel1 },
  }).command_id;
  const ev2 = recordCommand(scenesDir, {
    kind: "cmd:relation-crystallized",
    actor: "operator",
    command_id: EV_2,
    payload: { relation_id: rel1 },
  }).command_id;
  // The MCP-boundary existence gate (the pure builder cannot read the log):
  // every evidence id resolves against the log BEFORE the promotion.
  const idsBefore = listCommandIds(scenesDir);
  expect(idsBefore.has(EV_1)).toBe(true);
  expect(idsBefore.has(EV_2)).toBe(true);
  expect(getCommand(scenesDir, EV_1)?.kind).toBe("cmd:relation-crystallized");
  expect(getCommand(scenesDir, "clog:v019-missing"), "an unknown id resolves to undefined, never an error").toBeUndefined();

  const crystallized = crystallizeRelation(decided, {
    relation_id: rel1,
    evidence: [{ command_id: EV_1 }, { command_id: EV_2 }],
  });
  const crystalRelation = crystallized.semantic_layer.relations.find((r) => r.relation_id === rel1)!;
  expect(crystalRelation.crystallization?.state).toBe("crystal");
  expect(crystalRelation.crystallization?.evidence.map((e) => e.command_id)).toEqual([EV_1, EV_2]);
  expect(crystalRelation.crystallization?.crystallized_at).toBeTruthy();
  // Crystallization is metadata promotion: topology and the production trace
  // are untouched, and the input scene is never mutated (purity).
  expect(crystalRelation.rel_type).toBe("rel:evidence-for");
  expect(crystalRelation.provenance_trace?.source_id).toBe(relAdded1);
  expect(decided.semantic_layer.relations[0].crystallization, "the input scene stays uncrystallized").toBeUndefined();

  // === STEP 3: routines from repeated accepted operations =================
  // The pattern key derives from the DECIDED proposal's edit shape.
  const patternKey = routinePatternKeyForProposal(acceptedRecord);
  expect(patternKey).toBe("pat:relate:evidence-for");

  // First success: the draft is born (count 1, no promotion).
  const obs1 = observeRoutineSuccess(board, { pattern_key: patternKey }, NOW);
  expect(obs1.created).toBe(true);
  expect(obs1.promoted).toBe(false);
  expect(obs1.routine.state).toBe("draft");
  expect(obs1.routine.success_count).toBe(1);

  // Second accepted operation of the SAME shape (the second relate decision):
  // the observation crosses the MAGMA threshold and promotes the routine.
  const third = proposeAction(crystallized, {
    change_kind: "relate",
    target: `${a2} -> ${a3}`,
    preview: "Relate evidence to decision",
    origin: "agent:architect",
    payload: { source: a2, target: a3, rel_type: "rel:evidence-for" },
  });
  const p3 = third.semantic_layer.agent_actions.find(
    (action) => action.state === "pending",
  )!;
  let sceneAfterSecond = decideProposal(third, {
    proposal_id: p3.proposal_id,
    outcome: "accepted",
    actor: "operator",
  });
  expect(sceneAfterSecond.semantic_layer.relations).toHaveLength(2);
  const rel2 = sceneAfterSecond.semantic_layer.relations.find((r) => r.relation_id !== rel1)!.relation_id;
  const relAdded2 = recordCommand(scenesDir, {
    kind: "cmd:relation-added",
    actor: "operator",
    payload: { relation_id: rel2, source: a2, target: a3 },
  }).command_id;
  sceneAfterSecond.semantic_layer.relations.find((r) => r.relation_id === rel2)!.provenance_trace =
    commandProvenanceTrace(relAdded2);

  const obs2 = observeRoutineSuccess(obs1.board, { pattern_key: patternKey }, NOW + 1000);
  expect(obs2.promoted).toBe(true);
  expect(obs2.routine.state).toBe("active");
  expect(obs2.routine.success_count).toBe(ROUTINE_PROMOTION_THRESHOLD);
  expect(obs2.routine.promoted_at).toBe(iso(NOW + 1000));
  board = obs2.board;

  // The promotion is recorded in the log; the registry is consistent with it:
  // one routine, active, and the success count equals the accepted decisions
  // of the pattern in the scene.
  const routinePromoted = recordCommand(scenesDir, {
    kind: "cmd:routine-promoted",
    actor: "operator",
    payload: { routine_id: obs2.routine.routine_id, pattern_key: patternKey },
  }).command_id;
  saveBoard(scenesDir, board);
  const routines = listRoutines(getBoard(scenesDir));
  expect(routines).toHaveLength(1);
  expect(routines[0].state).toBe("active");
  expect(routines[0].pattern_key).toBe(patternKey);
  expect(routines[0].success_count).toBe(2);
  expect(listCommands(scenesDir, { kind: "cmd:routine-promoted" }).total).toBe(1);
  const acceptedRelates = sceneAfterSecond.semantic_layer.agent_actions.filter(
    (action) => action.change_kind === "relate" && action.state === "accepted",
  );
  expect(acceptedRelates, "the registry count matches the accepted decisions of the pattern").toHaveLength(
    routines[0].success_count,
  );

  // === STEP 4: scheduler / priority interacts with the chain ==============
  // A pending proposal is classified realtime (registry upsert; the scene is
  // frozen, the class lives board-side).
  const fourth = proposeAction(sceneAfterSecond, {
    change_kind: "relate",
    target: `${a3} -> ${a1}`,
    preview: "Relate decision back to claim",
    origin: "agent:architect",
    payload: { source: a3, target: a1, rel_type: "rel:evidence-for" },
  });
  const p4 = fourth.semantic_layer.agent_actions.find((action) => action.state === "pending")!;
  const scheduled = setPriority(board, { entity_id: p4.proposal_id, priority: "realtime" }, NOW);
  expect(scheduled.proposal_priorities).toContainEqual(
    expect.objectContaining({ proposal_id: p4.proposal_id, priority: "realtime" }),
  );
  // The priority change touches neither the scene nor the other records.
  expect(fourth.semantic_layer.relations).toHaveLength(2);
  expect(p4.state).toBe("pending");
  const prioritySet = recordCommand(scenesDir, {
    kind: "cmd:priority-set",
    actor: "operator",
    payload: { entity_id: p4.proposal_id, priority: "realtime" },
  }).command_id;
  expect(listCommands(scenesDir, { kind: "cmd:priority-set" }).total).toBe(1);

  // The scheduling state respects the class budget: inside the realtime
  // window the pending proposal counts but is NOT overdue; past the frozen
  // budget it IS overdue (the age-based deadline, strict comparison).
  const fresh = buildSchedulingState(scheduled, {
    pending_proposals: [{ proposal_id: p4.proposal_id, created_at: iso(NOW) }],
    nowMs: NOW + 60_000,
  });
  expect(fresh.classes.realtime.pending_proposals).toBe(1);
  expect(fresh.classes.realtime.overdue_proposals).toBe(0);
  expect(fresh.totals.pending).toBeGreaterThanOrEqual(1);
  const pastBudget = buildSchedulingState(scheduled, {
    pending_proposals: [{ proposal_id: p4.proposal_id, created_at: iso(NOW) }],
    nowMs: NOW + PRIORITY_DUE_MS.realtime + 1,
  });
  expect(pastBudget.classes.realtime.overdue_proposals).toBe(1);

  // === STEP 5: compaction over the chained state ==========================
  // Persist the scene (the anchor scan reads scene files), then add fillers
  // AFTER every anchor so a small keep window genuinely targets them.
  // `fourth` is the latest scene state (sceneAfterSecond + the pending p4
  // proposal; the priority step never touches scene content).
  saveScene(scenesDir, fourth);
  for (let i = 0; i < 4; i += 1) {
    recordCommand(scenesDir, { kind: "cmd:filler", actor: "operator", payload: { index: i } });
  }
  const totalBefore = listCommands(scenesDir, { limit: 500 }).total;
  // Log order: relAdded1, upd1, ev1, ev2, relAdded2 (anchors), routinePromoted,
  // prioritySet (telemetry, NOT anchors), 4 fillers. keep=2 keeps the last two
  // fillers; the 5 anchors outside the window must survive (S4).
  const compact = compactCommandLog(scenesDir, { keep: 2 });
  expect(compact.total_before).toBe(totalBefore);
  expect(compact.preserved_anchors).toBe(5);
  expect(compact.removed).toBe(4); // routinePromoted, prioritySet, filler0, filler1
  expect(compact.total_after).toBe(totalBefore - 4);

  return {
    sceneId: "page:v019",
    rel1,
    rel2,
    pendingProposalId: p4.proposal_id,
    versionedId: a1,
    anchorIds: [relAdded1, upd1, EV_1, EV_2, relAdded2, routinePromoted, prioritySet],
    routine: obs2.routine,
    compact,
  };
}

describe("v0.19 interaction matrix: the chained capabilities hold their invariants in combination", () => {
  it("runs the full chain (proposal -> decision -> log -> crystallization -> routine -> priority -> compaction) with the per-step invariants inline", () => {
    // runChain() asserts every step's invariant as it goes (purity, no partial
    // state on rejection, evidence gate, threshold crossing, budget, anchor
    // preservation counts); reaching the return IS the chain passing.
    const chain = runChain();
    expect(chain.compact.removed).toBe(4);
    expect(chain.compact.preserved_anchors).toBe(5);
  });

  it("compaction does not orphan the crystallization evidence (the evidence entries survive and stay resolvable)", () => {
    const chain = runChain();
    // The evidence entries survive the keep=2 window (they are anchors).
    const remaining = new Set(storedCommands().map((entry) => entry.command_id));
    expect(remaining.has(EV_1), `evidence ${EV_1} must survive`).toBe(true);
    expect(remaining.has(EV_2), `evidence ${EV_2} must survive`).toBe(true);
    // The stored relation still carries the crystal record with the same
    // evidence, and every evidence id resolves against the COMPACTED log
    // (the existence gate stays satisfiable after compaction).
    const scene = getScene(scenesDir, chain.sceneId);
    const relation = scene.semantic_layer.relations.find((r) => r.relation_id === chain.rel1);
    expect(relation?.crystallization?.state).toBe("crystal");
    expect(relation?.crystallization?.evidence.map((e) => e.command_id)).toEqual([EV_1, EV_2]);
    for (const evidenceId of [EV_1, EV_2]) {
      expect(getCommand(scenesDir, evidenceId), `evidence ${evidenceId} must resolve post-compaction`).toBeDefined();
      expect(listCommandIds(scenesDir).has(evidenceId)).toBe(true);
    }
  });

  it("compaction does not destroy the routine's trigger entries or the routine ledger (the accepted operations stay auditable)", () => {
    const chain = runChain();
    const remaining = new Set(storedCommands().map((entry) => entry.command_id));
    // The routine's trigger operations are the two accepted relate decisions,
    // recorded as cmd:relation-added entries — anchored by the relations'
    // current provenance traces, so they survive compaction.
    expect(remaining.has(chain.anchorIds[0]), "the first relation-added trigger entry must survive").toBe(true);
    expect(remaining.has(chain.anchorIds[4]), "the second relation-added trigger entry must survive").toBe(true);
    // The routine ledger is board state: compaction is log-only and never
    // touches it (the active routine, its count and timestamps survive).
    const board = getBoard(scenesDir);
    const routines = listRoutines(board);
    expect(routines).toHaveLength(1);
    expect(routines[0].routine_id).toBe(chain.routine.routine_id);
    expect(routines[0].state).toBe("active");
    expect(routines[0].success_count).toBe(2);
    expect(routines[0].promoted_at).toBe(iso(NOW + 1000));
    // The routine lifecycle telemetry (cmd:routine-promoted) is NOT a
    // provenance anchor: the bounded retention may remove it — the board
    // ledger is the source of truth and stays intact regardless.
    expect(remaining.has(chain.anchorIds[5])).toBe(false);
  });

  it("the version chain stays navigable after compaction (history links resolve against the compacted log; scene passes schema + integrity)", () => {
    const chain = runChain();
    // The scene still reads through the public store and passes schema +
    // referential integrity post-compaction.
    const scene = getScene(scenesDir, chain.sceneId);
    const validation = validateScene(scene);
    expect(validation.valid, `scene must stay valid: ${JSON.stringify(validation.errors)}`).toBe(true);
    expect(() => assertSceneIntegrity(scene)).not.toThrow();

    // The version chain: every record is listed; the updated element keeps its
    // updated_at, its exact-entry trace anchor and its spine links (the update
    // entry AND the relation-added entry that references it by payload).
    const history = buildSceneHistory(scene, storedCommands(), { limit: 500 });
    expect(history.total).toBe(9); // 3 nodes + 4 agent_actions + 2 relations
    const versioned = history.entries.find((entry) => entry.record_id === chain.versionedId);
    expect(versioned, "the versioned element must stay in the history").toBeDefined();
    expect(versioned?.updated_at).toBeDefined();
    expect(versioned?.provenance_trace?.source_kind).toBe("command");
    expect(versioned?.provenance_trace?.source_id).toBe(chain.anchorIds[1]);
    const versionedLinks = new Set((versioned?.commands ?? []).map((link) => link.command_id));
    expect(versionedLinks.has(chain.anchorIds[1]), "the exact-entry trace must link its entry").toBe(true);
    expect(versionedLinks.has(chain.anchorIds[0]), "the payload-referencing relation-added entry must link").toBe(true);

    // The crystallized relation records are in the history, linked to their
    // surviving relation-added anchors.
    const rel1Entry = history.entries.find((entry) => entry.record_id === chain.rel1);
    expect(rel1Entry?.category).toBe("relation");
    expect((rel1Entry?.commands ?? []).map((link) => link.command_id)).toContain(chain.anchorIds[0]);
    const rel2Entry = history.entries.find((entry) => entry.record_id === chain.rel2);
    expect((rel2Entry?.commands ?? []).map((link) => link.command_id)).toContain(chain.anchorIds[4]);
  });

  it("the combination corrupts nothing: every stored document still parses and reads through its public surface", () => {
    runChain();
    // Every stored document is still valid JSON and reads through its public
    // surface (no corruption, no partial write from the chained operations).
    const sceneFile = sceneFilePath(scenesDir, "page:v019");
    const boardFile = boardFilePath(scenesDir);
    const logFile = commandLogFilePath(scenesDir);
    expect(() => JSON.parse(readFileSync(sceneFile, "utf8"))).not.toThrow();
    expect(() => JSON.parse(readFileSync(boardFile, "utf8"))).not.toThrow();
    expect(() => JSON.parse(readFileSync(logFile, "utf8"))).not.toThrow();

    const scene = getScene(scenesDir, "page:v019");
    expect(scene.space_id).toBe("page:v019");
    expect(scene.semantic_layer.relations).toHaveLength(2);
    const board = getBoard(scenesDir);
    expect(board.spaces.map((space) => space.space_id)).toContain("page:v019");
    expect(() => listCommands(scenesDir, { limit: 500 })).not.toThrow();
    // The rejected proposal left its decision record and nothing else.
    const rejected = scene.semantic_layer.agent_actions.find((action) => action.state === "rejected");
    expect(rejected?.decision?.outcome).toBe("rejected");
  });
});