/**
 * v0.6 contract: Control surface — the board pulse (odd/tasks/fathom-core-v0.6.md T4, S1-S4).
 *
 * Covers the pure domain query `boardPulse` (core/src/pulse.ts): the board's
 * live control-surface state, rendering RECOVERABILITY (what is draft and
 * revisable vs what is applied effect), never a risk score (S4). Every item
 * on the board is classified into exactly one side of the draft/applied
 * separation — never ambiguous:
 *
 * - DRAFT (revisable, awaiting a human decision or still live): pending
 *   proposals, active sessions (`requested`, `running`, `awaiting_input`) with
 *   their state, steering queue depth (`steer_queue.length`), the open question
 *   while `awaiting_input` and variant-request presence, and `returned`
 *   results not yet decided;
 * - APPLIED (effect, decided): decided proposals (`accepted`, `modified`,
 *   `rejected`), terminal sessions (`completed`, `failed`, `cancelled`) and
 *   decided results (`accepted`, `changes_requested`, `discarded`).
 *
 * Board-level totals align with the `_inbox_list` aggregation (the pending
 * side composes on top of `listInbox` — the single source of truth for "what
 * needs a human decision"; scene files are the proposal source, so a space the
 * board does not list still feeds the totals). Telemetry stays cheap (S4):
 * counts, depths and states only — no model calls, no timestamps beyond what
 * the stored documents already carry.
 *
 * The query is pure: it never writes the board or the scenes, and a missing
 * board is the typed `board_not_found` (the existing convention).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomStoreError,
  addAdapter,
  answerSessionQuestion,
  boardPulse,
  createBoard,
  decideProposal,
  decideResult,
  getBoard,
  getScene,
  listInbox,
  openSession,
  proposeAction,
  questionSession,
  recordResult,
  requestSessionVariants,
  saveBoard,
  saveScene,
  steerSession,
  transitionSession,
  type Board,
} from "../../src/index.js";
import { addNode, makeScene } from "./helpers.js";

const ADAPTER = {
  adapter_id: "adp:v06-pulse",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: [],
  owner: "operator",
  permissions: [],
};

/** Pinned stored timestamp for the fixture's open question (deterministic). */
const QUESTION_ASKED_AT = "2026-12-20T11:50:00.000Z";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v06-pulse-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** A board with the given primary spaces and the test adapter registered. */
function boardWithSpaces(...spaceIds: string[]): Board {
  const board = createBoard();
  for (const spaceId of spaceIds) {
    board.spaces.push({ space_id: spaceId, kind: "primary", title: spaceId, status: "open" });
  }
  return addAdapter(board, ADAPTER);
}

/**
 * Save a scene for `spaceId` carrying `pending` pending and `decided`
 * accepted proposals (the last `decided` proposals of the scene are decided
 * accepted; the rest stay pending).
 */
function saveSceneWithProposals(spaceId: string, pending: number, decided: number): void {
  let scene = addNode(makeScene(spaceId), "A1");
  const nodeId = scene.semantic_layer.nodes[0].id;
  for (let i = 0; i < pending + decided; i += 1) {
    scene = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: `Proposal ${i}`,
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: `Renamed ${i}` } },
    });
  }
  const actions = scene.semantic_layer.agent_actions;
  for (let i = 0; i < decided; i += 1) {
    scene = decideProposal(scene, {
      proposal_id: actions[actions.length - 1 - i].proposal_id,
      outcome: "accepted",
      actor: "operator",
    });
  }
  saveScene(scenesDir, scene);
}

/** Pure: opens a session over `spaceId` and moves it to `running`. */
function openRunning(board: Board, spaceId: string): { board: Board; sessionId: string } {
  const { board: opened, session } = openSession(board, {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: spaceId,
    scope_keys: ["A1"],
    goal: "pulse fixture",
  });
  const next = transitionSession(opened, session.session_id, "running");
  return { board: next, sessionId: session.session_id };
}

/** The ids of the seeded pulse fixture (see the test bodies for the shape). */
interface PulseFixture {
  runningSessionId: string; // running, 2 steer entries, variant request, returned result
  awaitingSessionId: string; // awaiting_input with the pinned open question
  requestedSessionId: string; // requested (opened, never started)
  completedSessionId: string; // completed (terminal), decided result
  returnedResultId: string; // returned, from the running session
  decidedResultId: string; // accepted, from the completed session
}

/**
 * Seed the full pulse fixture on disk:
 *
 * - scene `page:pulse-a`: 1 pending + 1 accepted proposal;
 * - S1 `running` in A: 2 steering instructions, a variant request, one
 *   `returned` result;
 * - S2 `awaiting_input` in A: the open question (asked_at pinned);
 * - S3 `completed` in A (terminal): one `accepted` (decided) result;
 * - S4 `requested` in A: opened, never started.
 */
function seedPulseBoard(): PulseFixture {
  saveSceneWithProposals("page:pulse-a", 1, 1);
  let board = boardWithSpaces("page:pulse-a");

  // S1: running, steered twice, variant request, returned result.
  const s1 = openRunning(board, "page:pulse-a");
  board = steerSession(s1.board, { session_id: s1.sessionId, instruction: "first" });
  board = steerSession(board, { session_id: s1.sessionId, instruction: "second" });
  board = requestSessionVariants(board, { session_id: s1.sessionId, scope_keys: ["A1"] });
  board = recordResult(board, { session_id: s1.sessionId, kind: "report", summary: "The findings" });
  const returnedResultId = board.results[board.results.length - 1].result_id;

  // S2: awaiting_input with the pinned open question.
  const s2 = openRunning(board, "page:pulse-a");
  board = questionSession(s2.board, { session_id: s2.sessionId, prompt: "Which one?" });
  const s2Session = board.work_sessions.find((s) => s.session_id === s2.sessionId)!;
  s2Session.question!.asked_at = QUESTION_ASKED_AT; // pin the stored timestamp

  // S3: completed (terminal) with one decided (accepted) result.
  const s3 = openRunning(board, "page:pulse-a");
  board = transitionSession(s3.board, s3.sessionId, "completed");
  board = recordResult(board, { session_id: s3.sessionId, kind: "code", summary: "Done" });
  const decidedResultId = board.results[board.results.length - 1].result_id;
  board = decideResult(board, { result_id: decidedResultId, outcome: "accepted", actor: "operator" });

  // S4: requested (opened, never started).
  const opened4 = openSession(board, {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: "page:pulse-a",
    scope_keys: ["A1"],
    goal: "pulse fixture",
  });
  board = opened4.board;

  saveBoard(scenesDir, board);
  return {
    runningSessionId: s1.sessionId,
    awaitingSessionId: s2.sessionId,
    requestedSessionId: opened4.session.session_id,
    completedSessionId: s3.sessionId,
    returnedResultId,
    decidedResultId,
  };
}

describe("boardPulse: the draft vs applied control surface (v0.6 T4)", () => {
  it("renders the per-space draft/applied separation with exact counts and session lines", () => {
    const ids = seedPulseBoard();
    const pulse = boardPulse(scenesDir);

    expect(pulse.spaces).toHaveLength(1);
    const row = pulse.spaces[0];
    expect(row.space_id).toBe("page:pulse-a");

    // DRAFT: the pending proposal, the three active sessions (in board order)
    // and the returned result.
    expect(row.draft.pending_proposals).toBe(1);
    expect(row.draft.returned_results).toBe(1);
    expect(row.draft.active_sessions).toHaveLength(3);
    expect(row.draft.active_sessions[0]).toEqual({
      session_id: ids.runningSessionId,
      state: "running",
      steer_queue_depth: 2,
      has_variant_request: true,
    });
    expect(row.draft.active_sessions[1]).toEqual({
      session_id: ids.awaitingSessionId,
      state: "awaiting_input",
      steer_queue_depth: 0,
      open_question: { prompt: "Which one?", asked_at: QUESTION_ASKED_AT },
      has_variant_request: false,
    });
    expect(row.draft.active_sessions[2]).toEqual({
      session_id: ids.requestedSessionId,
      state: "requested",
      steer_queue_depth: 0,
      has_variant_request: false,
    });

    // APPLIED: the accepted proposal, the terminal session and the decided result.
    expect(row.applied).toEqual({
      decided_proposals: 1,
      terminal_sessions: 1,
      decided_results: 1,
    });

    // Board-level totals (the pending side aligns with the inbox aggregation;
    // v0.8 T4: open_events is the additive pending-side key — 0 here, no events).
    expect(pulse.totals).toEqual({
      spaces: 1,
      pending_proposals: 1,
      open_questions: 1,
      returned_results: 1,
      pending_decisions: 3,
      active_sessions: 3,
      open_events: 0,
    });
  });

  it("classifies every item into exactly one side, never ambiguous", () => {
    seedPulseBoard();
    const pulse = boardPulse(scenesDir);
    const row = pulse.spaces[0];
    const scene = getScene(scenesDir, "page:pulse-a");
    const board = getBoard(scenesDir);

    // Proposals: pending (draft) + decided (applied) === every stored action.
    const actions = scene.semantic_layer.agent_actions;
    expect(row.draft.pending_proposals + row.applied.decided_proposals).toBe(actions.length);
    expect(actions.filter((a) => a.state === "pending")).toHaveLength(row.draft.pending_proposals);
    expect(actions.filter((a) => a.state !== "pending")).toHaveLength(row.applied.decided_proposals);

    // Sessions: active (draft) + terminal (applied) === every stored session.
    const sessions = board.work_sessions.filter((s) => s.originating_space_id === "page:pulse-a");
    expect(row.draft.active_sessions.length + row.applied.terminal_sessions).toBe(sessions.length);
    expect(sessions.filter((s) => s.state === "completed" || s.state === "failed" || s.state === "cancelled"))
      .toHaveLength(row.applied.terminal_sessions);

    // Results: returned (draft) + decided (applied) === every stored result.
    const sessionIds = new Set(sessions.map((s) => s.session_id));
    const results = board.results.filter((r) => sessionIds.has(r.session_id));
    expect(row.draft.returned_results + row.applied.decided_results).toBe(results.length);
    expect(results.filter((r) => r.state === "returned")).toHaveLength(row.draft.returned_results);
    expect(results.filter((r) => r.state !== "returned")).toHaveLength(row.applied.decided_results);
  });

  it("aligns the board-level pending totals with the _inbox_list aggregation (scene files are the proposal source)", () => {
    seedPulseBoard();
    // An orphan scene: a pending proposal for a space the board does not list.
    saveSceneWithProposals("page:orphan", 1, 0);

    const pulse = boardPulse(scenesDir);
    const inbox = listInbox(scenesDir);

    // The pending side IS the inbox aggregation (same numbers, same semantics).
    expect(pulse.totals.pending_proposals).toBe(inbox.totals.proposals);
    expect(pulse.totals.open_questions).toBe(inbox.totals.questions);
    expect(pulse.totals.returned_results).toBe(inbox.totals.results);
    expect(pulse.totals.pending_decisions).toBe(inbox.totals.total);
    expect(pulse.totals.pending_decisions).toBe(4); // A: 1+1+1, orphan: 1

    // Rows cover spaces on the board only; the orphan scene feeds the totals.
    expect(pulse.spaces).toHaveLength(1);
    expect(pulse.spaces[0].space_id).toBe("page:pulse-a");
  });

  it("derives per-space pending proposal counts from the single inbox aggregation (rows and totals align across spaces)", () => {
    // v0.7 hardening: the pulse composes on ONE listInbox call (the previous
    // per-space re-runs cost S+1 full scans). This test pins the guarantee
    // the single aggregation must keep: per-space row counts, board totals
    // and the space_id filter all derive from the same snapshot.
    saveSceneWithProposals("page:pulse-a", 2, 1); // 2 pending + 1 accepted
    saveSceneWithProposals("page:pulse-b", 1, 0); // 1 pending
    saveSceneWithProposals("page:orphan", 3, 0); // 3 pending, no board row
    saveBoard(scenesDir, boardWithSpaces("page:pulse-a", "page:pulse-b"));

    const pulse = boardPulse(scenesDir);
    const inbox = listInbox(scenesDir);

    // Rows: per-space pending counts derived from the same aggregation.
    expect(pulse.spaces).toHaveLength(2);
    const rowA = pulse.spaces.find((row) => row.space_id === "page:pulse-a")!;
    const rowB = pulse.spaces.find((row) => row.space_id === "page:pulse-b")!;
    expect(rowA.draft.pending_proposals).toBe(2);
    expect(rowB.draft.pending_proposals).toBe(1);
    // Totals: board-wide, including the orphan scene (no row for it).
    expect(pulse.totals.pending_proposals).toBe(inbox.totals.proposals);
    expect(pulse.totals.pending_proposals).toBe(6); // 2 + 1 + 3 orphan
    expect(pulse.totals.spaces).toBe(2);

    // The space_id filter narrows rows AND totals consistently (the same
    // single aggregation): the filtered row count equals the filtered totals.
    const filtered = boardPulse(scenesDir, { space_id: "page:pulse-b" });
    expect(filtered.spaces).toHaveLength(1);
    expect(filtered.spaces[0].draft.pending_proposals).toBe(1);
    expect(filtered.totals.pending_proposals).toBe(1);
    expect(filtered.totals.pending_decisions).toBe(
      listInbox(scenesDir, { space_id: "page:pulse-b" }).totals.total,
    );
  });

  it("narrows rows and totals with the space_id filter (the _inbox_list filter semantics)", () => {
    seedPulseBoard();
    // A second space on the board with its own pending proposals.
    saveSceneWithProposals("page:pulse-b", 2, 0);
    const board = getBoard(scenesDir);
    board.spaces.push({ space_id: "page:pulse-b", kind: "primary", title: "B", status: "open" });
    saveBoard(scenesDir, board);

    const filtered = boardPulse(scenesDir, { space_id: "page:pulse-a" });
    expect(filtered.spaces).toHaveLength(1);
    expect(filtered.spaces[0].space_id).toBe("page:pulse-a");
    expect(filtered.totals.spaces).toBe(1);
    const inboxA = listInbox(scenesDir, { space_id: "page:pulse-a" });
    expect(filtered.totals.pending_proposals).toBe(inboxA.totals.proposals);
    expect(filtered.totals.open_questions).toBe(inboxA.totals.questions);
    expect(filtered.totals.returned_results).toBe(inboxA.totals.results);
    expect(filtered.totals.pending_decisions).toBe(inboxA.totals.total);
    expect(filtered.totals.active_sessions).toBe(3); // the rows' active sessions

    // A filter for a space the board does not list: no rows, but the inbox-
    // aligned totals still see its scene file (the proposal source).
    const offBoard = boardPulse(scenesDir, { space_id: "page:orphan" });
    expect(offBoard.spaces).toEqual([]);
    expect(offBoard.totals.spaces).toBe(0);
    expect(offBoard.totals.pending_decisions).toBe(0); // no orphan scene in this fixture
    saveSceneWithProposals("page:orphan", 1, 0);
    const offBoardWithScene = boardPulse(scenesDir, { space_id: "page:orphan" });
    expect(offBoardWithScene.spaces).toEqual([]);
    expect(offBoardWithScene.totals.pending_decisions).toBe(1);
  });

  it("clears open_question when the question is answered and keeps the steer depth", () => {
    const ids = seedPulseBoard();
    let board = getBoard(scenesDir);
    board = answerSessionQuestion(board, { session_id: ids.awaitingSessionId, answer: "the first" });
    saveBoard(scenesDir, board);

    const pulse = boardPulse(scenesDir);
    const session = pulse.spaces[0].draft.active_sessions.find(
      (s) => s.session_id === ids.awaitingSessionId,
    )!;
    expect(session.state).toBe("running");
    expect(session.open_question).toBeUndefined();
    // The answered session carries exactly the base line shape.
    expect(Object.keys(session).sort()).toEqual([
      "has_variant_request",
      "session_id",
      "state",
      "steer_queue_depth",
    ]);
  });

  it("maps a missing board to board_not_found", () => {
    let thrown: unknown;
    try {
      boardPulse(scenesDir);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomStoreError);
    expect((thrown as { code: string }).code).toBe("board_not_found");
  });

  it("renders zero counts for a board space without a scene file (scene files are the proposal source)", () => {
    saveBoard(scenesDir, boardWithSpaces("page:noscene"));
    const pulse = boardPulse(scenesDir);
    expect(pulse.spaces).toEqual([
      {
        space_id: "page:noscene",
        draft: { pending_proposals: 0, active_sessions: [], returned_results: 0 },
        applied: { decided_proposals: 0, terminal_sessions: 0, decided_results: 0 },
      },
    ]);
    expect(pulse.totals).toEqual({
      spaces: 1,
      pending_proposals: 0,
      open_questions: 0,
      returned_results: 0,
      pending_decisions: 0,
      active_sessions: 0,
      open_events: 0,
    });
  });

  it("surfaces a corrupt scene file as its typed error instead of hiding the space (the _inbox_list discipline)", () => {
    saveBoard(scenesDir, boardWithSpaces("page:pulse-a"));
    writeFileSync(join(scenesDir, `${encodeURIComponent("page:broken")}.json`), "{ not json", "utf8");
    let thrown: unknown;
    try {
      boardPulse(scenesDir);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomStoreError);
    expect((thrown as { code: string }).code).toBe("invalid_json");
  });

  it("is read-only: the stored board and scenes are byte-identical after a call", () => {
    seedPulseBoard();
    const boardBefore = readFileSync(join(scenesDir, "board.json"), "utf8");
    const sceneBefore = readFileSync(
      join(scenesDir, `${encodeURIComponent("page:pulse-a")}.json`),
      "utf8",
    );
    boardPulse(scenesDir);
    boardPulse(scenesDir, { space_id: "page:pulse-a" });
    expect(readFileSync(join(scenesDir, "board.json"), "utf8")).toBe(boardBefore);
    expect(
      readFileSync(join(scenesDir, `${encodeURIComponent("page:pulse-a")}.json`), "utf8"),
    ).toBe(sceneBefore);
  });

  it("carries exactly the pulse shapes (no payloads, no visual data)", () => {
    seedPulseBoard();
    const pulse = boardPulse(scenesDir);
    // v0.8 T3: the additive org_chart team-view dimension joins the pulse
    // output; v0.8 T4: the additive events dimension joins it too (and
    // totals.open_events is the additive pending-side key); v0.9 T2: the
    // additive scheduling dimension joins it too (the scheduler with
    // priority classes); the spaces rows and the v0.6 totals keys keep their
    // exact v0.6 shape.
    expect(Object.keys(pulse).sort()).toEqual([
      "events",
      "org_chart",
      "scheduling",
      "spaces",
      "totals",
    ]);
    expect(Object.keys(pulse.totals).sort()).toEqual([
      "active_sessions",
      "open_events",
      "open_questions",
      "pending_decisions",
      "pending_proposals",
      "returned_results",
      "spaces",
    ]);
    const row = pulse.spaces[0];
    expect(Object.keys(row).sort()).toEqual(["applied", "draft", "space_id"]);
    expect(Object.keys(row.draft).sort()).toEqual([
      "active_sessions",
      "pending_proposals",
      "returned_results",
    ]);
    expect(Object.keys(row.applied).sort()).toEqual([
      "decided_proposals",
      "decided_results",
      "terminal_sessions",
    ]);
    const withQuestion = row.draft.active_sessions.find((s) => s.open_question !== undefined)!;
    expect(Object.keys(withQuestion).sort()).toEqual([
      "has_variant_request",
      "open_question",
      "session_id",
      "state",
      "steer_queue_depth",
    ]);
    expect(Object.keys(withQuestion.open_question!).sort()).toEqual(["asked_at", "prompt"]);

    // v0.8 T3: the org_chart dimension carries exactly the team-view shapes —
    // one member per adapter and session (adapters first, in board order),
    // cheap counts only, no payloads and no visual data.
    expect(Object.keys(pulse.org_chart).sort()).toEqual(["members", "totals"]);
    expect(Object.keys(pulse.org_chart.totals).sort()).toEqual([
      "adapters",
      "decided_handoffs",
      "delegation_links",
      "members",
      "pending_handoffs",
      "sessions",
    ]);
    const adapterMember = pulse.org_chart.members[0];
    expect(adapterMember.member_kind).toBe("adapter");
    expect(Object.keys(adapterMember).sort()).toEqual([
      "active_sessions",
      "decided_handoffs_in",
      "decided_handoffs_out",
      "delegation_links_in",
      "delegation_links_out",
      "member_id",
      "member_kind",
      "pending_handoffs_in",
      "pending_handoffs_out",
    ]);
    const sessionMember = pulse.org_chart.members.find((m) => m.member_kind === "session")!;
    expect(Object.keys(sessionMember).sort()).toEqual([
      "decided_handoffs_in",
      "decided_handoffs_out",
      "delegation_links_in",
      "delegation_links_out",
      "member_id",
      "member_kind",
      "pending_handoffs_in",
      "pending_handoffs_out",
      "state",
    ]);
  });
});
