/**
 * v0.6 contract: mid-run steering (odd/tasks/fathom-core-v0.6.md T2, S1-S4).
 *
 * Covers the pure domain mutator `steerSession` (core/src/sessions.ts):
 * queueing a steering instruction on a `running` session. The session must
 * exist (`unknown_session`) and be `running` (`invalid_session_state`) —
 * existence and state checks run BEFORE the instruction bounds, the same
 * precedence as the question channel (`questionSession`). The instruction is
 * a non-empty string after trim, bounded at 2000 CODE POINTS
 * (`Array.from(...).length`, the v0.5 convention) — a violation throws
 * `invalid_input` and leaves the board untouched. On success
 * `{ instruction, queued_at }` (ISO timestamp) is appended to the session's
 * additive `steer_queue[]` (S3: an additive board.json field; sessions
 * without the field start empty and stored 0.3.0 documents stay valid).
 *
 * The mutator is pure: it returns a NEW board and never mutates its input.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomValidationError,
  addAdapter,
  createBoard,
  openSession,
  questionSession,
  saveBoard,
  steerSession,
  transitionSession,
  validateBoard,
  type Board,
  type WorkSession,
} from "../../src/index.js";

const ADAPTER = {
  adapter_id: "adp:v06-steer",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: [],
  owner: "operator",
  permissions: [],
};

/** The frozen steer-instruction bound (v0.6 T2), counted in code points. */
const STEER_INSTRUCTION_MAX = 2000;

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v06-steer-"));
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

function sessionOf(board: Board, sessionId: string): WorkSession {
  const session = board.work_sessions.find((s) => s.session_id === sessionId);
  if (!session) throw new Error(`session '${sessionId}' missing from the fixture board`);
  return session;
}

/** Pure: opens a session over `spaceId` and moves it to `running`. */
function openRunning(board: Board, spaceId: string): { board: Board; sessionId: string } {
  const { board: opened, session } = openSession(board, {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: spaceId,
    scope_keys: ["A1"],
    goal: "steer fixture",
  });
  const next = transitionSession(opened, session.session_id, "running");
  return { board: next, sessionId: session.session_id };
}

/** The typed error thrown by `fn`, asserted to be a FathomError with `code`. */
function thrownCode(fn: () => unknown, errorType: new (...args: never[]) => unknown, code: string): unknown {
  let thrown: unknown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, `expected a ${errorType.name} with code '${code}'`).toBeInstanceOf(errorType);
  expect((thrown as { code: string }).code).toBe(code);
  return thrown;
}

describe("steerSession: queueing a mid-run steering instruction (v0.6 T2)", () => {
  it("appends { instruction, queued_at } to a running session's steer_queue and keeps the board schema-valid", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    const before = Date.now();
    const next = steerSession(board, { session_id: sessionId, instruction: "Prefer the dark theme" });
    const after = Date.now();

    const session = sessionOf(next, sessionId);
    // NEW: the additive steer_queue carries exactly the queued entry.
    expect(session.steer_queue).toHaveLength(1);
    expect(session.steer_queue![0].instruction).toBe("Prefer the dark theme");
    const queuedAt = session.steer_queue![0].queued_at;
    expect(typeof queuedAt).toBe("string");
    const parsed = Date.parse(queuedAt);
    expect(Number.isNaN(parsed)).toBe(false);
    expect(parsed).toBeGreaterThanOrEqual(before);
    expect(parsed).toBeLessThanOrEqual(after);
    // PRESERVE: every previous session field still holds.
    expect(session.state).toBe("running");
    expect(session.session_id).toBe(sessionId);
    expect(session.goal).toBe("steer fixture");
    expect(session.question).toBeUndefined();
    expect(session.answers).toBeUndefined();
    // The entry shape is exactly { instruction, queued_at } — nothing else.
    expect(Object.keys(session.steer_queue![0]).sort()).toEqual(["instruction", "queued_at"]);
    // The board stays schema-valid with the additive field present.
    expect(validateBoard(next).valid).toBe(true);
  });

  it("is pure: the input board is never mutated", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    const before = JSON.stringify(board);
    steerSession(board, { session_id: sessionId, instruction: "Slow down" });
    expect(JSON.stringify(board)).toBe(before);
  });

  it("appends multiple instructions in order and leaves earlier entries untouched", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    let next = steerSession(board, { session_id: sessionId, instruction: "first" });
    next = steerSession(next, { session_id: sessionId, instruction: "second" });
    next = steerSession(next, { session_id: sessionId, instruction: "third" });
    const queue = sessionOf(next, sessionId).steer_queue!;
    expect(queue.map((entry) => entry.instruction)).toEqual(["first", "second", "third"]);
    // Each entry carries its own ISO queued_at.
    for (const entry of queue) {
      expect(Number.isNaN(Date.parse(entry.queued_at))).toBe(false);
    }
  });

  it("starts sessions without the field empty and leaves other sessions untouched", () => {
    const base = boardWithSpaces("page:steer");
    const first = openRunning(base, "page:steer");
    const second = openRunning(first.board, "page:steer");
    // Neither session carries the field yet.
    expect(sessionOf(second.board, first.sessionId).steer_queue).toBeUndefined();
    expect(sessionOf(second.board, second.sessionId).steer_queue).toBeUndefined();
    const next = steerSession(second.board, { session_id: first.sessionId, instruction: "only here" });
    expect(sessionOf(next, first.sessionId).steer_queue).toHaveLength(1);
    // The sibling session still has no steer_queue.
    expect(sessionOf(next, second.sessionId).steer_queue).toBeUndefined();
  });

  it("stores the trimmed instruction", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    const next = steerSession(board, { session_id: sessionId, instruction: "  tighten the scope  " });
    expect(sessionOf(next, sessionId).steer_queue![0].instruction).toBe("tighten the scope");
  });

  it("rejects a non-running session with invalid_session_state and leaves the board untouched", () => {
    // requested (fresh open, never started)
    const base = boardWithSpaces("page:steer");
    const opened = openSession(base, {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:steer",
      scope_keys: ["A1"],
      goal: "g",
    });
    const requestedBoard = opened.board;
    const before = JSON.stringify(requestedBoard);
    thrownCode(
      () => steerSession(requestedBoard, { session_id: opened.session.session_id, instruction: "x" }),
      FathomValidationError,
      "invalid_session_state",
    );
    expect(JSON.stringify(requestedBoard)).toBe(before);

    // awaiting_input (question channel open)
    const running = openRunning(base, "page:steer");
    const asked = questionSession(running.board, {
      session_id: running.sessionId,
      prompt: "Which one?",
    });
    thrownCode(
      () => steerSession(asked, { session_id: running.sessionId, instruction: "x" }),
      FathomValidationError,
      "invalid_session_state",
    );

    // terminal states: completed, failed, cancelled
    for (const state of ["completed", "failed", "cancelled"] as const) {
      const started = openRunning(base, "page:steer");
      const terminal = transitionSession(started.board, started.sessionId, state);
      thrownCode(
        () => steerSession(terminal, { session_id: started.sessionId, instruction: "x" }),
        FathomValidationError,
        "invalid_session_state",
      );
    }
  });

  it("maps an unknown session to unknown_session", () => {
    const base = boardWithSpaces("page:steer");
    const { board } = openRunning(base, "page:steer");
    thrownCode(
      () => steerSession(board, { session_id: "ses:ghost", instruction: "x" }),
      FathomIntegrityError,
      "unknown_session",
    );
  });

  it("rejects an empty or whitespace-only instruction with invalid_input and leaves the board untouched", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    const before = JSON.stringify(board);
    for (const bad of ["", "   ", "\t\n "]) {
      thrownCode(
        () => steerSession(board, { session_id: sessionId, instruction: bad }),
        FathomValidationError,
        "invalid_input",
      );
    }
    // The board is untouched by every rejection.
    expect(JSON.stringify(board)).toBe(before);
    expect(sessionOf(board, sessionId).steer_queue).toBeUndefined();
  });

  it("bounds the instruction at 2000 code points (astral characters count 1, the v0.5 convention)", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    // Exactly at the bound: 2000 emoji are 2000 code points but 4000 UTF-16
    // units — accepted, proving the bound counts code points.
    const atBound = "🚀".repeat(STEER_INSTRUCTION_MAX);
    expect(atBound.length).toBe(STEER_INSTRUCTION_MAX * 2); // UTF-16 units
    const next = steerSession(board, { session_id: sessionId, instruction: atBound });
    expect(sessionOf(next, sessionId).steer_queue![0].instruction).toBe(atBound);
    // One code point over the bound: invalid_input, board untouched.
    const before = JSON.stringify(board);
    thrownCode(
      () => steerSession(board, { session_id: sessionId, instruction: "🚀".repeat(STEER_INSTRUCTION_MAX + 1) }),
      FathomValidationError,
      "invalid_input",
    );
    expect(JSON.stringify(board)).toBe(before);
  });

  it("caps the steer_queue at 100 entries per session (invalid_input beyond the cap, board untouched)", () => {
    // v0.7 hardening: the queue is bounded — at most 100 entries per session
    // (the bound convention of the channels: invalid_input, board untouched).
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    // Fill the queue to the cap: 100 entries are accepted (the cap is
    // inclusive — the 101st is the first rejection).
    let next = board;
    for (let i = 0; i < 100; i += 1) {
      next = steerSession(next, { session_id: sessionId, instruction: `entry ${i}` });
    }
    expect(sessionOf(next, sessionId).steer_queue).toHaveLength(100);
    // The 101st entry exceeds the cap: invalid_input, board untouched.
    const before = JSON.stringify(next);
    thrownCode(
      () => steerSession(next, { session_id: sessionId, instruction: "one too many" }),
      FathomValidationError,
      "invalid_input",
    );
    expect(JSON.stringify(next)).toBe(before);
    expect(sessionOf(next, sessionId).steer_queue).toHaveLength(100);
    // The cap is per session: a sibling session still accepts its first entry.
    const sibling = openRunning(next, "page:steer");
    const withSibling = steerSession(sibling.board, { session_id: sibling.sessionId, instruction: "fresh" });
    expect(sessionOf(withSibling, sibling.sessionId).steer_queue).toHaveLength(1);
  });

  it("checks existence and state before the instruction bounds (question-channel precedence)", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    // Unknown session + invalid instruction -> unknown_session (existence first).
    thrownCode(
      () => steerSession(board, { session_id: "ses:ghost", instruction: "" }),
      FathomIntegrityError,
      "unknown_session",
    );
    // Non-running session + invalid instruction -> invalid_session_state (state before bounds).
    const opened = openSession(base, {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:steer",
      scope_keys: ["A1"],
      goal: "g",
    });
    thrownCode(
      () => steerSession(opened.board, { session_id: opened.session.session_id, instruction: "" }),
      FathomValidationError,
      "invalid_session_state",
    );
  });

  it("rejects a non-object input with invalid_input", () => {
    const base = boardWithSpaces("page:steer");
    const { board } = openRunning(base, "page:steer");
    thrownCode(() => steerSession(board, null as never), FathomValidationError, "invalid_input");
    thrownCode(() => steerSession(board, undefined as never), FathomValidationError, "invalid_input");
  });
});

describe("steer_queue on the board document (v0.6 S3 additive field)", () => {
  it("round-trips through the board store and stays schema-valid", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    const steered = steerSession(board, { session_id: sessionId, instruction: "keep going" });
    saveBoard(scenesDir, steered);
    const stored = JSON.parse(readFileSync(join(scenesDir, "board.json"), "utf8")) as Board;
    const session = stored.work_sessions.find((s) => s.session_id === sessionId)!;
    expect(session.steer_queue).toHaveLength(1);
    expect(session.steer_queue![0].instruction).toBe("keep going");
    expect(Number.isNaN(Date.parse(session.steer_queue![0].queued_at))).toBe(false);
    expect(validateBoard(stored).valid).toBe(true);
  });

  it("keeps a stored board without steer_queue valid (the field is optional)", () => {
    const base = boardWithSpaces("page:legacy");
    const { board } = openRunning(base, "page:legacy");
    saveBoard(scenesDir, board);
    const stored = JSON.parse(readFileSync(join(scenesDir, "board.json"), "utf8")) as Board;
    expect(stored.work_sessions[0].steer_queue).toBeUndefined();
    expect(validateBoard(stored).valid).toBe(true);
  });

  it("rejects a malformed steer entry at the schema level", () => {
    const base = boardWithSpaces("page:steer");
    const { board, sessionId } = openRunning(base, "page:steer");
    const steered = steerSession(board, { session_id: sessionId, instruction: "ok" });
    // Hand-edited board: a steer entry missing queued_at is schema-invalid.
    const broken = JSON.parse(JSON.stringify(steered)) as Board;
    delete (broken.work_sessions[0].steer_queue![0] as { queued_at?: string }).queued_at;
    expect(validateBoard(broken).valid).toBe(false);
    // An empty instruction is schema-invalid too.
    const emptyInstruction = JSON.parse(JSON.stringify(steered)) as Board;
    emptyInstruction.work_sessions[0].steer_queue![0].instruction = "";
    expect(validateBoard(emptyInstruction).valid).toBe(false);
  });
});
