/**
 * v0.6 contract: Agent Inbox (odd/tasks/fathom-core-v0.6.md T1, S1-S4).
 *
 * Covers the pure domain module `listInbox` (core/src/inbox.ts): the
 * board-wide decision queue aggregating (a) pending proposals from the scene
 * files of every space, (b) `awaiting_input` sessions with their open
 * question and (c) `returned` results not yet decided — each item carrying
 * kind, space_id/session_id, id, preview, origin and a cheap queue age
 * computed from the stored timestamp (proposal `created_at` / question
 * `asked_at` / result `recorded_at`) vs the query clock (S4: age + counts,
 * never a model judge), plus per-kind totals over the full queue.
 *
 * Also covers the additive `recorded_at` field on results (S3: an additive
 * board.json field; stored 0.3.0 documents stay valid): `recordResult` stamps
 * it, the board schema accepts it, and stored results predating the field
 * report a null queue age instead of guessing.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomStoreError,
  FathomValidationError,
  addAdapter,
  createBoard,
  decideProposal,
  decideResult,
  listInbox,
  openSession,
  proposeAction,
  questionSession,
  recordResult,
  saveBoard,
  saveScene,
  transitionSession,
  validateBoard,
  type Board,
} from "../../src/index.js";
import { addNode, makeScene } from "./helpers.js";

const ADAPTER = {
  adapter_id: "adp:v06-inbox",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: [],
  owner: "operator",
  permissions: [],
};

/** Fixed query clock: every queue age asserted in this file is exact. */
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
/** Pinned stored timestamps (all in the past relative to NOW). */
const PROPOSAL_CREATED_AT = "2026-12-20T11:55:00.000Z"; // 5 min old
const QUESTION_ASKED_AT = "2026-12-20T11:50:00.000Z"; // 10 min old
const RESULT_RECORDED_AT = "2026-12-20T11:59:00.000Z"; // 1 min old

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v06-inbox-"));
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
 * A saved scene carrying one pending proposal whose `created_at` is pinned to
 * `createdAt` (deterministic queue age). Returns the proposal id.
 */
function saveSceneWithProposal(spaceId: string, createdAt: string, preview = "Rename A1"): string {
  const scene = addNode(makeScene(spaceId), "A1");
  const nodeId = scene.semantic_layer.nodes[0].id;
  const proposed = proposeAction(scene, {
    change_kind: "modify",
    target: "A1",
    preview,
    origin: "agent:architect",
    payload: { element_id: nodeId, patch: { title: "Renamed" } },
  });
  const action = proposed.semantic_layer.agent_actions[0];
  action.created_at = createdAt; // pin the stored timestamp
  saveScene(scenesDir, proposed);
  return action.proposal_id;
}

function sessionOf(board: Board, sessionId: string) {
  const session = board.work_sessions.find((s) => s.session_id === sessionId);
  if (!session) throw new Error(`session '${sessionId}' missing from the fixture board`);
  return session;
}

/**
 * Pure: opens a session over `spaceId`, moves it to `running`, asks a
 * question and pins `question.asked_at` to `askedAt`. Returns the new board
 * and the session id.
 */
function addAwaitingQuestion(board: Board, spaceId: string, askedAt: string): { board: Board; sessionId: string } {
  const { board: opened, session } = openSession(board, {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: spaceId,
    scope_keys: ["A1"],
    goal: "g",
  });
  let next = transitionSession(opened, session.session_id, "running");
  next = questionSession(next, { session_id: session.session_id, prompt: "Which one?" });
  const target = sessionOf(next, session.session_id);
  if (!target.question) throw new Error("fixture session lost its open question");
  target.question.asked_at = askedAt; // pin the stored timestamp
  return { board: next, sessionId: session.session_id };
}

/**
 * Pure: opens a session over `spaceId`, moves it to `running` and records a
 * `returned` result, pinning `recorded_at` to `recordedAt` — or removing it
 * entirely when `recordedAt` is null (a stored result predating the additive
 * field). Returns the new board, the session id and the result id.
 */
function addReturnedResult(
  board: Board,
  spaceId: string,
  summary: string,
  recordedAt: string | null,
): { board: Board; sessionId: string; resultId: string } {
  const { board: opened, session } = openSession(board, {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: spaceId,
    scope_keys: ["A1"],
    goal: "g",
  });
  let next = transitionSession(opened, session.session_id, "running");
  next = recordResult(next, { session_id: session.session_id, kind: "report", summary });
  const result = next.results[next.results.length - 1];
  if (recordedAt === null) {
    delete result.recorded_at;
  } else {
    result.recorded_at = recordedAt;
  }
  return { board: next, sessionId: session.session_id, resultId: result.result_id };
}

describe("recordResult stamps the additive recorded_at (v0.6, S3)", () => {
  it("stamps a valid ISO date-time and keeps the board schema-valid (PRESERVE: previous fields intact)", () => {
    let board = boardWithSpaces("page:stamp");
    const { board: opened, session } = openSession(board, {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:stamp",
      scope_keys: ["A1"],
      goal: "g",
    });
    board = transitionSession(opened, session.session_id, "running");
    const before = Date.now();
    board = recordResult(board, {
      session_id: session.session_id,
      kind: "report",
      summary: "the findings",
      artifact_refs: ["artifacts/report.md"],
    });
    const after = Date.now();
    const result = board.results[0];
    // PRESERVE: every previous recordResult field still holds.
    expect(result.result_id).toMatch(/^res:/);
    expect(result.session_id).toBe(session.session_id);
    expect(result.kind).toBe("report");
    expect(result.summary).toBe("the findings");
    expect(result.artifact_refs).toEqual(["artifacts/report.md"]);
    expect(result.state).toBe("returned");
    expect(result.decision).toBeUndefined();
    expect(board.results).toHaveLength(1);
    // NEW: the additive recorded_at is stamped with the recording clock.
    const recordedAt = result.recorded_at;
    expect(typeof recordedAt).toBe("string");
    const parsed = Date.parse(recordedAt as string);
    expect(Number.isNaN(parsed)).toBe(false);
    expect(parsed).toBeGreaterThanOrEqual(before);
    expect(parsed).toBeLessThanOrEqual(after);
    // The board stays schema-valid with the additive field present.
    expect(validateBoard(board).valid).toBe(true);
  });

  it("keeps a stored board without recorded_at valid (the field is optional)", () => {
    const withResult = addReturnedResult(boardWithSpaces("page:legacy"), "page:legacy", "s", null);
    saveBoard(scenesDir, withResult.board);
    const board = JSON.parse(readFileSync(join(scenesDir, "board.json"), "utf8")) as Board;
    const stored = board.results.find((r) => r.result_id === withResult.resultId);
    expect(stored).toBeDefined();
    expect(stored.recorded_at).toBeUndefined();
    expect(validateBoard(board).valid).toBe(true);
  });
});

describe("listInbox: board-wide decision queue", () => {
  it("aggregates pending proposals, open questions and returned results with exact ages and totals", () => {
    const proposalA = saveSceneWithProposal("page:inbox-a", PROPOSAL_CREATED_AT, "Rename A1 in space A");
    saveSceneWithProposal("page:inbox-b", PROPOSAL_CREATED_AT, "Rename B1 in space B");

    let board = boardWithSpaces("page:inbox-a", "page:inbox-b");
    const asked = addAwaitingQuestion(board, "page:inbox-a", QUESTION_ASKED_AT);
    board = asked.board;
    const recorded = addReturnedResult(board, "page:inbox-a", "The findings", RESULT_RECORDED_AT);
    board = recorded.board;
    saveBoard(scenesDir, board);

    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.totals).toEqual({ proposals: 2, questions: 1, results: 1, events: 0, total: 4 });
    expect(inbox.truncated).toBeUndefined();
    expect(inbox.items).toHaveLength(4);

    const byId = new Map(inbox.items.map((item) => [item.id, item]));
    const proposalItem = byId.get(proposalA);
    expect(proposalItem).toBeDefined();
    expect(proposalItem!.kind).toBe("proposal");
    expect(proposalItem!.space_id).toBe("page:inbox-a");
    expect(proposalItem!.preview).toBe("Rename A1 in space A");
    expect(proposalItem!.origin).toBe("agent:architect");
    expect(proposalItem!.queued_at).toBe(PROPOSAL_CREATED_AT);
    expect(proposalItem!.queued_age_ms).toBe(NOW - Date.parse(PROPOSAL_CREATED_AT));

    const questionItem = byId.get(asked.sessionId);
    expect(questionItem).toBeDefined();
    expect(questionItem!.kind).toBe("question");
    expect(questionItem!.session_id).toBe(asked.sessionId);
    expect(questionItem!.preview).toBe("Which one?");
    expect(questionItem!.origin).toBe(ADAPTER.adapter_id);
    expect(questionItem!.queued_at).toBe(QUESTION_ASKED_AT);
    expect(questionItem!.queued_age_ms).toBe(NOW - Date.parse(QUESTION_ASKED_AT));

    const resultItem = byId.get(recorded.resultId);
    expect(resultItem).toBeDefined();
    expect(resultItem!.kind).toBe("result");
    expect(resultItem!.session_id).toBe(recorded.sessionId);
    expect(resultItem!.preview).toBe("The findings");
    expect(resultItem!.origin).toBe(ADAPTER.adapter_id);
    expect(resultItem!.queued_at).toBe(RESULT_RECORDED_AT);
    expect(resultItem!.queued_age_ms).toBe(NOW - Date.parse(RESULT_RECORDED_AT));
  });

  it("excludes decided proposals, decided results and sessions that are not awaiting_input", () => {
    // A scene with one accepted and one still-pending proposal.
    const scene = addNode(makeScene("page:inbox-a"), "A1");
    const nodeId = scene.semantic_layer.nodes[0].id;
    const proposed = proposeAction(scene, {
      change_kind: "modify",
      target: "A1",
      preview: "Decided one",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Renamed" } },
    });
    const decidedId = proposed.semantic_layer.agent_actions[0].proposal_id;
    const decided = decideProposal(proposed, {
      proposal_id: decidedId,
      outcome: "accepted",
      actor: "operator",
    });
    const withPending = proposeAction(decided, {
      change_kind: "modify",
      target: "A1",
      preview: "Still pending",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Renamed again" } },
    });
    saveScene(scenesDir, withPending);

    // A board with a running session (not awaiting) and one returned + one
    // accepted result.
    let board = boardWithSpaces("page:inbox-a");
    const running = addReturnedResult(board, "page:inbox-a", "Returned", RESULT_RECORDED_AT);
    board = running.board;
    board = recordResult(board, { session_id: running.sessionId, kind: "code", summary: "To be decided" });
    board = decideResult(board, {
      result_id: board.results[1].result_id,
      outcome: "accepted",
      actor: "operator",
    });
    saveBoard(scenesDir, board);

    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.totals).toEqual({ proposals: 1, questions: 0, results: 1, events: 0, total: 2 });
    expect(inbox.items.map((item) => item.kind).sort()).toEqual(["proposal", "result"]);
    // The accepted proposal and the accepted result are gone; the running
    // session contributes no question item.
    expect(inbox.items.some((item) => item.id === decidedId)).toBe(false);
    expect(inbox.items.some((item) => item.preview === "To be decided")).toBe(false);
    expect(inbox.items.some((item) => item.preview === "Still pending")).toBe(true);
    expect(inbox.items.some((item) => item.preview === "Returned")).toBe(true);
  });

  it("reports a null queue age for stored results predating recorded_at (never guesses)", () => {
    const legacy = addReturnedResult(boardWithSpaces("page:legacy"), "page:legacy", "Old result", null);
    saveBoard(scenesDir, legacy.board);
    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.totals.results).toBe(1);
    const item = inbox.items.find((entry) => entry.id === legacy.resultId);
    expect(item).toBeDefined();
    expect(item!.kind).toBe("result");
    expect(item!.queued_at).toBeNull();
    expect(item!.queued_age_ms).toBeNull();
  });

  it("orders items oldest-first and sorts null ages last", () => {
    saveSceneWithProposal("page:inbox-a", PROPOSAL_CREATED_AT, "Proposal 5 min old");
    let board = boardWithSpaces("page:inbox-a");
    const asked = addAwaitingQuestion(board, "page:inbox-a", QUESTION_ASKED_AT);
    board = asked.board;
    const fresh = addReturnedResult(board, "page:inbox-a", "Result 1 min old", RESULT_RECORDED_AT);
    board = fresh.board;
    const legacy = addReturnedResult(board, "page:inbox-a", "Legacy result", null);
    board = legacy.board;
    saveBoard(scenesDir, board);

    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.items.map((item) => item.preview)).toEqual([
      "Which one?", // question, 10 min old
      "Proposal 5 min old", // proposal, 5 min old
      "Result 1 min old", // result, 1 min old
      "Legacy result", // null age last
    ]);
    expect(inbox.items[3].queued_age_ms).toBeNull();
  });

  it("clamps a stored timestamp ahead of the query clock to a zero queue age (never negative)", () => {
    // v0.7 hardening: a proposal stored with a created_at 5 minutes in the
    // FUTURE of NOW (clock skew, hand-edited scene) yields a clamped zero
    // age, never a negative one — and the oldest-first ordering (null ages
    // last) still holds with the clamped item.
    const futureCreatedAt = "2026-12-20T12:05:00.000Z"; // NOW + 5 min
    saveSceneWithProposal("page:inbox-a", futureCreatedAt, "Future proposal");
    let board = boardWithSpaces("page:inbox-a");
    const asked = addAwaitingQuestion(board, "page:inbox-a", QUESTION_ASKED_AT);
    board = asked.board;
    const fresh = addReturnedResult(board, "page:inbox-a", "Result 1 min old", RESULT_RECORDED_AT);
    board = fresh.board;
    const legacy = addReturnedResult(board, "page:inbox-a", "Legacy result", null);
    board = legacy.board;
    saveBoard(scenesDir, board);

    const inbox = listInbox(scenesDir, {}, NOW);
    const futureItem = inbox.items.find((item) => item.preview === "Future proposal");
    expect(futureItem).toBeDefined();
    expect(futureItem!.queued_at).toBe(futureCreatedAt);
    expect(futureItem!.queued_age_ms).toBe(0); // clamped, never negative
    expect(inbox.items.every((item) => (item.queued_age_ms ?? 0) >= 0)).toBe(true);
    // Oldest first: the 10-min-old question, the 1-min-old result, the
    // clamped (age 0) proposal, then the null-age legacy result last.
    expect(inbox.items.map((item) => item.preview)).toEqual([
      "Which one?",
      "Result 1 min old",
      "Future proposal",
      "Legacy result",
    ]);
  });

  it("filters by space_id: proposals by space, sessions and results by originating space", () => {
    saveSceneWithProposal("page:inbox-a", PROPOSAL_CREATED_AT, "Proposal in A");
    saveSceneWithProposal("page:inbox-b", PROPOSAL_CREATED_AT, "Proposal in B");
    let board = boardWithSpaces("page:inbox-a", "page:inbox-b");
    const asked = addAwaitingQuestion(board, "page:inbox-a", QUESTION_ASKED_AT);
    board = asked.board;
    const recorded = addReturnedResult(board, "page:inbox-a", "Result in A", RESULT_RECORDED_AT);
    board = recorded.board;
    saveBoard(scenesDir, board);

    const onlyA = listInbox(scenesDir, { space_id: "page:inbox-a" }, NOW);
    expect(onlyA.totals).toEqual({ proposals: 1, questions: 1, results: 1, events: 0, total: 3 });
    expect(onlyA.items.some((item) => item.preview === "Proposal in B")).toBe(false);
    expect(onlyA.items.some((item) => item.preview === "Proposal in A")).toBe(true);
    expect(onlyA.items.some((item) => item.preview === "Which one?")).toBe(true);
    expect(onlyA.items.some((item) => item.preview === "Result in A")).toBe(true);

    const onlyB = listInbox(scenesDir, { space_id: "page:inbox-b" }, NOW);
    expect(onlyB.totals).toEqual({ proposals: 1, questions: 0, results: 0, events: 0, total: 1 });
    expect(onlyB.items).toHaveLength(1);
    expect(onlyB.items[0].preview).toBe("Proposal in B");
    expect(onlyB.items[0].space_id).toBe("page:inbox-b");
  });

  it("counts pending proposals from scene files even for a space the board does not list (scene files are the proposal source)", () => {
    saveSceneWithProposal("page:orphan", PROPOSAL_CREATED_AT, "Orphan proposal");
    saveBoard(scenesDir, boardWithSpaces("page:inbox-a"));
    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.totals.proposals).toBe(1);
    expect(inbox.items[0].space_id).toBe("page:orphan");
  });

  it("defaults to a 100-item page and reports truncated when the queue is longer", () => {
    let scene = addNode(makeScene("page:inbox-a"), "A1");
    const nodeId = scene.semantic_layer.nodes[0].id;
    for (let i = 0; i < 101; i += 1) {
      scene = proposeAction(scene, {
        change_kind: "modify",
        target: "A1",
        preview: `Proposal ${i}`,
        origin: "agent:architect",
        payload: { element_id: nodeId, patch: { title: `Renamed ${i}` } },
      });
    }
    saveScene(scenesDir, scene);
    saveBoard(scenesDir, boardWithSpaces("page:inbox-a"));

    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.items).toHaveLength(100);
    expect(inbox.truncated).toBe(true);
    expect(inbox.totals.total).toBe(101);
    expect(inbox.totals.proposals).toBe(101);
  });

  it("truncates at the limit after aggregation and keeps the full-queue totals", () => {
    saveSceneWithProposal("page:inbox-a", PROPOSAL_CREATED_AT, "One");
    let board = boardWithSpaces("page:inbox-a");
    const asked = addAwaitingQuestion(board, "page:inbox-a", QUESTION_ASKED_AT);
    board = asked.board;
    saveBoard(scenesDir, board);

    const inbox = listInbox(scenesDir, { limit: 1 }, NOW);
    expect(inbox.items).toHaveLength(1);
    expect(inbox.truncated).toBe(true);
    expect(inbox.totals.total).toBe(2);
    // A limit that fits everything reports no truncation.
    const full = listInbox(scenesDir, { limit: 500 }, NOW);
    expect(full.truncated).toBeUndefined();
    expect(full.items).toHaveLength(2);
  });

  it("rejects invalid limits with invalid_input before any read", () => {
    // v0.7 hardening: an explicit null limit is rejected like every other
    // invalid limit (uniform domain guard for library callers — the MCP zod
    // boundary already rejects null; the domain must not coerce it to the
    // default).
    for (const bad of [0, -1, 501, 2.5, 1.5, Number.NaN, null]) {
      let thrown: unknown;
      try {
        listInbox(scenesDir, { limit: bad }, NOW);
      } catch (error) {
        thrown = error;
      }
      expect(thrown, `limit ${String(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expect((thrown as { code: string }).code).toBe("invalid_input");
    }
    // The frozen bounds themselves are valid (a saved board keeps the
    // valid-bound calls honest).
    saveBoard(scenesDir, boardWithSpaces("page:inbox-a"));
    expect(() => listInbox(scenesDir, { limit: 1 }, NOW)).not.toThrow();
    expect(() => listInbox(scenesDir, { limit: 500 }, NOW)).not.toThrow();
  });

  it("yields an empty queue with zero totals for an empty workspace", () => {
    saveBoard(scenesDir, boardWithSpaces("page:inbox-a"));
    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.items).toEqual([]);
    expect(inbox.totals).toEqual({ proposals: 0, questions: 0, results: 0, events: 0, total: 0 });
    expect(inbox.truncated).toBeUndefined();
  });

  it("maps a missing board to board_not_found", () => {
    let thrown: unknown;
    try {
      listInbox(scenesDir, {}, NOW);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomStoreError);
    expect((thrown as { code: string }).code).toBe("board_not_found");
  });

  it("never treats board.json or pattern-invalid files as scenes", () => {
    saveSceneWithProposal("page:inbox-a", PROPOSAL_CREATED_AT);
    saveBoard(scenesDir, boardWithSpaces("page:inbox-a"));
    // A pattern-invalid filename with invalid JSON content must be skipped,
    // never crash the listing (the scene resource listing skips it too).
    writeFileSync(join(scenesDir, "not-a-space.json"), "{ not json", "utf8");
    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.totals.proposals).toBe(1);
  });

  // POSIX-only simulation: chmod w+x-without-r makes the directory listing
  // fail with EACCES. Windows does not enforce directory mode bits for the
  // owner (the listing would succeed and the typed error never fires), so
  // this pin runs on linux/macos only.
  (process.platform === "win32" ? it.skip : it)(
    "surfaces an unreadable scenes directory as scenes_dir_unreadable instead of a successful empty inbox",
    () => {
      // v0.7 hardening: an unreadable scenes directory is a typed error, never
      // a successful empty inbox. w+x without r: the board read (by exact file
      // name) still succeeds, but the directory listing fails with EACCES.
      saveSceneWithProposal("page:inbox-a", PROPOSAL_CREATED_AT, "Visible proposal");
      saveBoard(scenesDir, boardWithSpaces("page:inbox-a"));
      chmodSync(scenesDir, 0o300);
      let thrown: unknown;
      try {
        listInbox(scenesDir, {}, NOW);
      } catch (error) {
        thrown = error;
      } finally {
        chmodSync(scenesDir, 0o700); // restore so the teardown rmSync works
      }
      expect(thrown).toBeInstanceOf(FathomStoreError);
      expect((thrown as { code: string }).code).toBe("scenes_dir_unreadable");
    },
  );

  it("surfaces a corrupt scene file as its typed error instead of hiding the space", () => {
    saveBoard(scenesDir, boardWithSpaces("page:inbox-a"));
    writeFileSync(join(scenesDir, `${encodeURIComponent("page:broken")}.json`), "{ not json", "utf8");
    let thrown: unknown;
    try {
      listInbox(scenesDir, {}, NOW);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomStoreError);
    expect((thrown as { code: string }).code).toBe("invalid_json");
  });

  it("with a space_id filter reads only the matching scene: an unrelated corrupt scene file never fails the call", () => {
    // v0.36 regression guard (baseline ffc2b53): the space filter skips
    // non-matching spaces BEFORE getScene, so an unrelated corrupt scene is
    // never read/validated and the filtered inbox still succeeds with its
    // baseline items and totals.
    const base = addNode(makeScene("page:inbox-a"), "A1");
    const nodeId = base.semantic_layer.nodes[0].id;
    const first = proposeAction(base, {
      change_kind: "modify",
      target: "A1",
      preview: "First A proposal",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Renamed once" } },
    });
    const second = proposeAction(first, {
      change_kind: "modify",
      target: "A1",
      preview: "Second A proposal",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Renamed twice" } },
    });
    const actions = second.semantic_layer.agent_actions;
    for (const action of actions) action.created_at = PROPOSAL_CREATED_AT; // pin stored timestamp
    saveScene(scenesDir, second);
    saveBoard(scenesDir, boardWithSpaces("page:inbox-a", "page:gamma"));
    writeFileSync(join(scenesDir, `${encodeURIComponent("page:gamma")}.json`), "{ not json", "utf8");

    const inbox = listInbox(scenesDir, { space_id: "page:inbox-a" }, NOW);
    expect(inbox.truncated).toBeUndefined();
    expect(inbox.totals).toEqual({ proposals: 2, questions: 0, results: 0, events: 0, total: 2 });
    const previewById = new Map([
      [actions[0].proposal_id, "First A proposal"],
      [actions[1].proposal_id, "Second A proposal"],
    ]);
    const expectedIds = [...previewById.keys()].sort();
    expect(inbox.items).toEqual(
      expectedIds.map((id) => ({
        kind: "proposal",
        space_id: "page:inbox-a",
        id,
        preview: previewById.get(id),
        origin: "agent:architect",
        queued_at: PROPOSAL_CREATED_AT,
        queued_age_ms: NOW - Date.parse(PROPOSAL_CREATED_AT),
      })),
    );
  });

  it("skips an awaiting_input session that carries no open question", () => {
    let board = boardWithSpaces("page:inbox-a");
    const { board: opened, session } = openSession(board, {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:inbox-a",
      scope_keys: ["A1"],
      goal: "g",
    });
    board = transitionSession(opened, session.session_id, "running");
    // Hand-edited board: awaiting_input without a question (schema-valid).
    sessionOf(board, session.session_id).state = "awaiting_input";
    saveBoard(scenesDir, board);
    const inbox = listInbox(scenesDir, {}, NOW);
    expect(inbox.totals.questions).toBe(0);
    expect(inbox.items).toEqual([]);
  });

  it("is read-only: the stored board and scenes are byte-identical after a call", () => {
    saveSceneWithProposal("page:inbox-a", PROPOSAL_CREATED_AT);
    const asked = addAwaitingQuestion(boardWithSpaces("page:inbox-a"), "page:inbox-a", QUESTION_ASKED_AT);
    saveBoard(scenesDir, asked.board);
    const boardBefore = readFileSync(join(scenesDir, "board.json"), "utf8");
    const sceneBefore = readFileSync(
      join(scenesDir, `${encodeURIComponent("page:inbox-a")}.json`),
      "utf8",
    );
    listInbox(scenesDir, {}, NOW);
    expect(readFileSync(join(scenesDir, "board.json"), "utf8")).toBe(boardBefore);
    expect(
      readFileSync(join(scenesDir, `${encodeURIComponent("page:inbox-a")}.json`), "utf8"),
    ).toBe(sceneBefore);
  });

  it("carries exactly the inbox item shape (no payloads, no visual data)", () => {
    const proposalId = saveSceneWithProposal("page:inbox-a", PROPOSAL_CREATED_AT);
    const asked = addAwaitingQuestion(boardWithSpaces("page:inbox-a"), "page:inbox-a", QUESTION_ASKED_AT);
    saveBoard(scenesDir, asked.board);
    const inbox = listInbox(scenesDir, {}, NOW);
    const proposalItem = inbox.items.find((item) => item.id === proposalId);
    const questionItem = inbox.items.find((item) => item.id === asked.sessionId);
    expect(Object.keys(proposalItem as object).sort()).toEqual([
      "id",
      "kind",
      "origin",
      "preview",
      "queued_age_ms",
      "queued_at",
      "space_id",
    ]);
    expect(Object.keys(questionItem as object).sort()).toEqual([
      "id",
      "kind",
      "origin",
      "preview",
      "queued_age_ms",
      "queued_at",
      "session_id",
    ]);
  });
});
