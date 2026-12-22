/**
 * T3 contract: v0.4 question/answer channel bounds and the validated context
 * append (odd/tasks/fathom-core-v0.4.md «Contrato v0.4 congelado», advisory
 * of review 9f38201; ADR 0014 notify/question/review channel).
 *
 * Pinned through the public API only:
 * - questionSession bounds: prompt <= 2000 chars, options <= 20 entries of
 *   <= 200 chars each (empty entry / non-string entry -> invalid_input) —
 *   violations throw FathomValidationError `invalid_input` and leave the
 *   board untouched; exact bounds (2000 / 20 entries / 200 chars) accepted;
 * - answerSessionQuestion bounds: answer <= 4000 chars; exact bound accepted;
 *   a rejected answer leaves the open question in place;
 * - error precedence: unknown session -> `unknown_session` and wrong state ->
 *   `invalid_session_state` BOTH take precedence over the bound violations
 *   (state and existence are checked before the bounds);
 * - recordContext: appends a built context (clone, board integrity,
 *   persistence round-trip through the board store); malformed contexts ->
 *   `invalid_input`; a context whose space is not on the board ->
 *   `dangling_reference`; a duplicate context_id -> `duplicate_id`;
 *   a rejection through updateBoard leaves board.json byte-identical.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomValidationError,
  addAdapter,
  answerSessionQuestion,
  boardFilePath,
  buildAgentContext,
  createBoard,
  getBoard,
  openSession,
  questionSession,
  recordContext,
  saveBoard,
  transitionSession,
  updateBoard,
  validateBoard,
} from "../../src/index.js";
import type { AgentContext, Board, Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v04-sessions-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

function expectCode(fn: () => unknown, code: string, errorType?: new (...args: never[]) => Error): void {
  if (errorType) expect(fn).toThrow(errorType);
  else expect(fn).toThrow();
  try {
    fn();
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect((error as { code: string }).code).toBe(code);
  }
}

const ADAPTER = {
  adapter_id: "adp:v04-qa",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: [],
  owner: "operator",
  permissions: [],
};

/** A board with one primary space and the test adapter registered. */
function boardWithAdapter(spaceId = "page:v04-sessions"): Board {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Main", status: "open" });
  return addAdapter(board, ADAPTER);
}

/** Opens a skeleton session and moves it to `running`. */
function runningSession(): { board: Board; sessionId: string } {
  const { board: opened, session } = openSession(boardWithAdapter(), {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: "page:v04-sessions",
    scope_keys: ["A1"],
    goal: "g",
  });
  return { board: transitionSession(opened, session.session_id, "running"), sessionId: session.session_id };
}

/** A session in `awaiting_input` with a real open question. */
function awaitingSession(): { board: Board; sessionId: string } {
  const running = runningSession();
  const asked = questionSession(running.board, { session_id: running.sessionId, prompt: "Which one?" });
  return { board: asked, sessionId: running.sessionId };
}

describe("questionSession bounds (v0.4 advisory of 9f38201)", () => {
  it("prompt: 2000 chars accepted at the bound, 2001 rejected with invalid_input", () => {
    const { board, sessionId } = runningSession();
    const ok = questionSession(board, { session_id: sessionId, prompt: "p".repeat(2000) });
    expect(ok.work_sessions[0].question?.prompt).toHaveLength(2000);
    expect(ok.work_sessions[0].state).toBe("awaiting_input");
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: "p".repeat(2001) }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("prompt: empty or whitespace-only is invalid_input", () => {
    const { board, sessionId } = runningSession();
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: "" }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: "   " }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("options: 20 entries of 200 chars accepted at the bound; 21 entries or a 201-char entry rejected", () => {
    const { board, sessionId } = runningSession();
    const ok = questionSession(board, {
      session_id: sessionId,
      prompt: "p",
      options: Array.from({ length: 20 }, () => "x".repeat(200)),
    });
    expect(ok.work_sessions[0].question?.options).toHaveLength(20);
    expectCode(
      () =>
        questionSession(board, {
          session_id: sessionId,
          prompt: "p",
          options: Array.from({ length: 21 }, (_, i) => `o${i}`),
        }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: "p", options: ["o".repeat(201)] }),
      "invalid_input",
      FathomValidationError,
    );
    // Exactly 200 chars is fine.
    const exact = questionSession(board, {
      session_id: sessionId,
      prompt: "p",
      options: ["o".repeat(200)],
    });
    expect(exact.work_sessions[0].question?.options).toHaveLength(1);
  });

  it("options: empty entries, non-string entries and an empty array behave as implemented", () => {
    const { board, sessionId } = runningSession();
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: "p", options: [""] }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: "p", options: ["   "] }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () =>
        questionSession(board, {
          session_id: sessionId,
          prompt: "p",
          options: [42 as unknown as string],
        }),
      "invalid_input",
      FathomValidationError,
    );
    // An empty options array is allowed (a question without options).
    const empty = questionSession(board, { session_id: sessionId, prompt: "p", options: [] });
    expect(empty.work_sessions[0].question?.options).toEqual([]);
  });

  it("every bound violation leaves the input board untouched: still running, no question", () => {
    const { board, sessionId } = runningSession();
    const frozen = structuredClone(board);
    for (const bad of [
      { prompt: "p".repeat(2001) },
      { prompt: "p", options: Array.from({ length: 21 }, (_, i) => `o${i}`) },
      { prompt: "p", options: ["o".repeat(201)] },
      { prompt: "p", options: [""] },
    ]) {
      expectCode(() => questionSession(board, { session_id: sessionId, ...bad }), "invalid_input", FathomValidationError);
    }
    expect(board).toEqual(frozen);
    expect(board.work_sessions[0].state).toBe("running");
    expect(board.work_sessions[0].question).toBeUndefined();
  });
});

describe("answerSessionQuestion bounds (v0.4 advisory of 9f38201)", () => {
  it("answer: 4000 chars accepted at the bound, 4001 rejected with invalid_input", () => {
    const { board, sessionId } = awaitingSession();
    const ok = answerSessionQuestion(board, { session_id: sessionId, answer: "a".repeat(4000) });
    expect(ok.work_sessions[0].state).toBe("running");
    expect(ok.work_sessions[0].answers).toHaveLength(1);
    expect(ok.work_sessions[0].answers![0].answer).toHaveLength(4000);
    expect(ok.work_sessions[0].question).toBeUndefined();
    expectCode(
      () => answerSessionQuestion(board, { session_id: sessionId, answer: "a".repeat(4001) }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("an empty answer is invalid_input and the open question stays in place", () => {
    const { board, sessionId } = awaitingSession();
    const frozen = structuredClone(board);
    expectCode(
      () => answerSessionQuestion(board, { session_id: sessionId, answer: "" }),
      "invalid_input",
      FathomValidationError,
    );
    expect(board).toEqual(frozen);
    expect(board.work_sessions[0].state).toBe("awaiting_input");
    expect(board.work_sessions[0].question).toBeDefined();
    expect(board.work_sessions[0].answers).toBeUndefined();
  });

  it("a rejected over-bound answer leaves the open question in place", () => {
    const { board, sessionId } = awaitingSession();
    expectCode(
      () => answerSessionQuestion(board, { session_id: sessionId, answer: "a".repeat(4001) }),
      "invalid_input",
      FathomValidationError,
    );
    expect(board.work_sessions[0].state).toBe("awaiting_input");
    expect(board.work_sessions[0].question).toBeDefined();
    expect(board.work_sessions[0].answers).toBeUndefined();
  });
});

describe("bound precedence: state and existence errors win over the bounds", () => {
  it("questionSession: an unknown session is unknown_session even with an over-bound prompt", () => {
    expectCode(
      () => questionSession(createBoard(), { session_id: "ses:missing", prompt: "p".repeat(2001) }),
      "unknown_session",
      FathomIntegrityError,
    );
  });

  it("questionSession: a wrong state is invalid_session_state even with an over-bound prompt/options", () => {
    // requested: not running yet.
    const opened = openSession(boardWithAdapter("page:v04-pre"), {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:v04-pre",
      scope_keys: ["A1"],
      goal: "g",
    });
    expectCode(
      () => questionSession(opened.board, { session_id: opened.session.session_id, prompt: "p".repeat(2001) }),
      "invalid_session_state",
      FathomValidationError,
    );
    expectCode(
      () =>
        questionSession(opened.board, {
          session_id: opened.session.session_id,
          prompt: "p",
          options: Array.from({ length: 21 }, (_, i) => `o${i}`),
        }),
      "invalid_session_state",
      FathomValidationError,
    );
    // completed: terminal.
    const running = transitionSession(opened.board, opened.session.session_id, "running");
    const completed = transitionSession(running, opened.session.session_id, "completed");
    expectCode(
      () => questionSession(completed, { session_id: opened.session.session_id, prompt: "p".repeat(2001) }),
      "invalid_session_state",
      FathomValidationError,
    );
  });

  it("answerSessionQuestion: an unknown session is unknown_session even with an over-bound answer", () => {
    expectCode(
      () => answerSessionQuestion(createBoard(), { session_id: "ses:missing", answer: "a".repeat(4001) }),
      "unknown_session",
      FathomIntegrityError,
    );
  });

  it("answerSessionQuestion: a wrong state is invalid_session_state even with an over-bound answer", () => {
    // running: no open question at all.
    const running = runningSession();
    expectCode(
      () => answerSessionQuestion(running.board, { session_id: running.sessionId, answer: "a".repeat(4001) }),
      "invalid_session_state",
      FathomValidationError,
    );
    // awaiting_input without a question attached (raw transition): same error.
    const opened = openSession(boardWithAdapter("page:v04-pre2"), {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:v04-pre2",
      scope_keys: ["A1"],
      goal: "g",
    });
    const raw = transitionSession(
      transitionSession(opened.board, opened.session.session_id, "running"),
      opened.session.session_id,
      "awaiting_input",
    );
    expectCode(
      () => answerSessionQuestion(raw, { session_id: opened.session.session_id, answer: "a".repeat(4001) }),
      "invalid_session_state",
      FathomValidationError,
    );
  });
});

describe("recordContext (v0.4): validated context append", () => {
  function contextBoard(): { board: Board; scene: Scene; context: AgentContext } {
    const scene = addNode(makeScene("page:v04-ctx"), "A1");
    const board = createBoard();
    board.spaces.push({ space_id: "page:v04-ctx", kind: "primary", title: "Ctx", status: "open" });
    const context = buildAgentContext(scene, { scope_keys: ["A1"] });
    return { board, scene, context };
  }

  it("appends the built context: clone, board valid and the input untouched", () => {
    const { board, context } = contextBoard();
    const frozen = structuredClone(board);
    const next = recordContext(board, context);
    expect(next.agent_contexts).toHaveLength(1);
    expect(next.agent_contexts[0]).toEqual(context);
    expect(next).not.toBe(board);
    expect(validateBoard(next).valid).toBe(true);
    expect(board).toEqual(frozen); // pure: the input board is untouched
    // The recorded context is a copy: mutating it never touches the input.
    next.agent_contexts[0].scope_keys.push("A9");
    expect(context.scope_keys).toEqual(["A1"]);
    expect(board).toEqual(frozen);
  });

  it("persists through the board store: the round-trip returns the same context", async () => {
    const { board, context } = contextBoard();
    saveBoard(scenesDir, board);
    const next = recordContext(board, context);
    const storedBoard = await updateBoard(scenesDir, (b) => recordContext(b, context));
    expect(storedBoard.agent_contexts).toHaveLength(1);
    // A fresh read of the stored file returns the appended context.
    const roundTrip = getBoard(scenesDir);
    expect(roundTrip.agent_contexts).toHaveLength(1);
    expect(roundTrip.agent_contexts[0].context_id).toBe(context.context_id);
    expect(roundTrip.agent_contexts[0].space_id).toBe("page:v04-ctx");
    expect(roundTrip.agent_contexts[0].scope_keys).toEqual(["A1"]);
    expect(roundTrip.agent_contexts[0].redaction_policy).toBe(context.redaction_policy);
    expect(roundTrip.agent_contexts[0].included).toEqual(context.included);
    expect(validateBoard(next).valid).toBe(true);
  });

  it("rejects a malformed context with invalid_input", () => {
    const { board, context } = contextBoard();
    const bad: unknown[] = [
      null,
      undefined,
      "ctx",
      [],
      {},
      { ...context, context_id: "" },
      { ...context, context_id: "   " },
      { ...context, space_id: "" },
      { ...context, scope_keys: [] },
      { ...context, scope_keys: [""] },
      { ...context, scope_keys: [42] },
      { ...context, included: undefined },
      { ...context, included: "not-an-array" },
      { ...context, excluded: "not-an-array" },
      { ...context, redaction_policy: "" },
      { ...context, provenance: null },
      { ...context, provenance: "not-an-object" },
    ];
    for (const value of bad) {
      expectCode(
        () => recordContext(board, value as AgentContext),
        "invalid_input",
        FathomValidationError,
      );
    }
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("a context whose space is not on the board is dangling_reference", () => {
    const { context } = contextBoard();
    expectCode(
      () => recordContext(createBoard(), context),
      "dangling_reference",
      FathomIntegrityError,
    );
  });

  it("a duplicate context_id is duplicate_id", () => {
    const { board, context } = contextBoard();
    const once = recordContext(board, context);
    expectCode(
      () => recordContext(once, context),
      "duplicate_id",
      FathomIntegrityError,
    );
  });

  it("through the store: a rejection leaves board.json byte-identical, the happy path persists", async () => {
    const { board, context } = contextBoard();
    saveBoard(scenesDir, board);
    const file = boardFilePath(scenesDir);
    const before = readFileSync(file);

    // A dangling context: the mutate throws, nothing is written.
    await expect(
      updateBoard(scenesDir, (b) => recordContext(b, { ...context, space_id: "page:nowhere" })),
    ).rejects.toThrow(FathomIntegrityError);
    try {
      await updateBoard(scenesDir, (b) => recordContext(b, { ...context, space_id: "page:nowhere" }));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FathomIntegrityError);
      expect((error as FathomIntegrityError).code).toBe("dangling_reference");
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(getBoard(scenesDir).agent_contexts).toHaveLength(0);

    // A malformed context: same discipline.
    await expect(
      updateBoard(scenesDir, (b) => recordContext(b, { ...context, context_id: "" })),
    ).rejects.toThrow(FathomValidationError);
    expect(readFileSync(file).equals(before)).toBe(true);

    // The happy path persists the context.
    const next = await updateBoard(scenesDir, (b) => recordContext(b, context));
    expect(next.agent_contexts).toHaveLength(1);
    expect(getBoard(scenesDir).agent_contexts[0].context_id).toBe(context.context_id);
  });
});