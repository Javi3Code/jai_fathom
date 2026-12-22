/**
 * T2 contract: v0.3 session question channel, result state gate and the
 * advisory fixes (odd/tasks/fathom-core-v0.3.md «Contrato 0.3.0 congelado»,
 * ADR 0014 notify/question/review channel; advisories of reviews c2bb118 and
 * 6d148d2).
 *
 * Pinned through the public API only:
 * - questionSession: only from `running` (`invalid_session_state` otherwise),
 *   sets `awaiting_input` + `session.question = { prompt, options?, asked_at }`;
 * - answerSessionQuestion: requires `awaiting_input` with an open question,
 *   returns to `running`, appends `session.answers[]` and clears `question`;
 *   invalid transitions stay typed;
 * - recordResult: the state gate — only `running` or `completed` sessions
 *   (`invalid_session_state` otherwise);
 * - decideResult: outcome/actor are validated BEFORE the state check (an
 *   already-decided result with an invalid outcome reports the input error);
 * - buildAgentContext: real redaction of secret-shaped material (`sk-…`,
 *   `ghp_…`, `AKIA…`, `-----BEGIN … -----`) in titles, comment bodies and
 *   provenance origin -> `[redacted]`, with no false positives on ordinary
 *   words; a null/non-object derivation is a typed FathomValidationError;
 * - openSession: the returned session is not aliased to the board's copy;
 * - addAdapter: credential_ref is stored as the trimmed validated value;
 * - normalizeScopeKeys: shared trim + uppercase + dedupe (buildAgentContext
 *   and openSession alike), typed invalid_input on bad input.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  FathomProposalError,
  FathomValidationError,
  addAdapter,
  addElement,
  answerSessionQuestion,
  buildAgentContext,
  createBoard,
  decideResult,
  getBoard,
  openSession,
  questionSession,
  recordResult,
  saveBoard,
  transitionSession,
  validateBoard,
} from "../../src/index.js";
import type { Board, Scene, SessionState } from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v03-sessions-"));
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
  adapter_id: "adp:qa",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: ["execute"],
  owner: "operator",
  permissions: ["read"],
};

/** A board with one primary space and the test adapter registered. */
function boardWithAdapter(spaceId = "page:v03-sessions"): Board {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Main", status: "open" });
  return addAdapter(board, ADAPTER);
}

/** Opens a skeleton session (no scene) on the board's first space. */
function openSkeleton(board: Board): { board: Board; sessionId: string } {
  const { board: next, session } = openSession(board, {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: board.spaces[0].space_id,
    scope_keys: ["A1"],
    goal: "g",
  });
  return { board: next, sessionId: session.session_id };
}

/** A session forced into the given state through the legal path. */
function sessionInState(state: SessionState): { board: Board; sessionId: string } {
  const opened = openSkeleton(boardWithAdapter());
  let board = opened.board;
  const sessionId = opened.sessionId;
  if (state === "requested") return { board, sessionId };
  board = transitionSession(board, sessionId, "running");
  if (state === "running") return { board, sessionId };
  if (state === "awaiting_input") {
    // Raw transition: the state exists without an open question.
    return { board: transitionSession(board, sessionId, "awaiting_input"), sessionId };
  }
  // completed | failed | cancelled: terminal transitions from running.
  return { board: transitionSession(board, sessionId, state), sessionId };
}

describe("question/answer channel (ADR 0014)", () => {
  it("questionSession from running sets awaiting_input and attaches the question", () => {
    const { board, sessionId } = openSkeleton(boardWithAdapter());
    const running = transitionSession(board, sessionId, "running");
    const asked = questionSession(running, {
      session_id: sessionId,
      prompt: "Which variant?",
      options: ["a", "b"],
    });
    const session = asked.work_sessions[0];
    expect(session.state).toBe("awaiting_input");
    expect(session.question).toMatchObject({ prompt: "Which variant?", options: ["a", "b"] });
    expect(typeof session.question!.asked_at).toBe("string");
    expect(validateBoard(asked).valid).toBe(true);
    // Pure: the input board keeps running and carries no question.
    expect(running.work_sessions[0].state).toBe("running");
    expect(running.work_sessions[0].question).toBeUndefined();
  });

  it("questionSession without options attaches the question without an options field", () => {
    const { board, sessionId } = openSkeleton(boardWithAdapter());
    const running = transitionSession(board, sessionId, "running");
    const asked = questionSession(running, { session_id: sessionId, prompt: "Proceed?" });
    expect(asked.work_sessions[0].question).toMatchObject({ prompt: "Proceed?" });
    expect(asked.work_sessions[0].question).not.toHaveProperty("options");
  });

  it("questionSession is only allowed from running (invalid_session_state otherwise)", () => {
    // requested.
    const requested = openSkeleton(boardWithAdapter("page:qa-req"));
    expectCode(
      () => questionSession(requested.board, { session_id: requested.sessionId, prompt: "p" }),
      "invalid_session_state",
      FathomValidationError,
    );
    // awaiting_input (already asking).
    const runningBoard = openSkeleton(boardWithAdapter("page:qa-run"));
    const running = transitionSession(runningBoard.board, runningBoard.sessionId, "running");
    const awaiting = questionSession(running, { session_id: runningBoard.sessionId, prompt: "p" });
    expectCode(
      () => questionSession(awaiting, { session_id: runningBoard.sessionId, prompt: "p2" }),
      "invalid_session_state",
      FathomValidationError,
    );
    // terminal states.
    for (const terminal of ["completed", "failed", "cancelled"] as const) {
      const done = sessionInState(terminal);
      expectCode(
        () => questionSession(done.board, { session_id: done.sessionId, prompt: "p" }),
        "invalid_session_state",
        FathomValidationError,
      );
    }
    // Unknown session is its own typed error.
    expectCode(
      () => questionSession(running, { session_id: "ses:ghost", prompt: "p" }),
      "unknown_session",
      FathomIntegrityError,
    );
    // Empty prompt and bad options are input errors.
    expectCode(
      () => questionSession(running, { session_id: runningBoard.sessionId, prompt: "" }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () =>
        questionSession(running, { session_id: runningBoard.sessionId, prompt: "p", options: [""] }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () =>
        questionSession(running, {
          session_id: runningBoard.sessionId,
          prompt: "p",
          options: "a" as never,
        }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("answerSessionQuestion returns to running, appends answers[] and clears the question", () => {
    const { board, sessionId } = openSkeleton(boardWithAdapter("page:qa-answer"));
    const running = transitionSession(board, sessionId, "running");
    const asked = questionSession(running, { session_id: sessionId, prompt: "Which variant?", options: ["a", "b"] });

    const answered = answerSessionQuestion(asked, { session_id: sessionId, answer: "b" });
    const session = answered.work_sessions[0];
    expect(session.state).toBe("running");
    expect(session.question).toBeUndefined();
    expect(session.answers).toHaveLength(1);
    expect(session.answers![0]).toMatchObject({ prompt: "Which variant?", answer: "b" });
    expect(typeof session.answers![0].answered_at).toBe("string");
    expect(validateBoard(answered).valid).toBe(true);
    // Pure: the asked board still awaits its question.
    expect(asked.work_sessions[0].state).toBe("awaiting_input");
    expect(asked.work_sessions[0].answers).toBeUndefined();
  });

  it("a second question/answer round appends to the answers history", () => {
    const { board, sessionId } = openSkeleton(boardWithAdapter("page:qa-rounds"));
    let running = transitionSession(board, sessionId, "running");
    let asked = questionSession(running, { session_id: sessionId, prompt: "first?" });
    let answered = answerSessionQuestion(asked, { session_id: sessionId, answer: "one" });
    running = answered;
    asked = questionSession(running, { session_id: sessionId, prompt: "second?" });
    const final = answerSessionQuestion(asked, { session_id: sessionId, answer: "two" });
    expect(final.work_sessions[0].state).toBe("running");
    expect(final.work_sessions[0].question).toBeUndefined();
    expect(final.work_sessions[0].answers).toHaveLength(2);
    expect(final.work_sessions[0].answers!.map((a) => a.prompt)).toEqual(["first?", "second?"]);
    expect(final.work_sessions[0].answers!.map((a) => a.answer)).toEqual(["one", "two"]);
    expect(validateBoard(final).valid).toBe(true);
  });

  it("answerSessionQuestion requires awaiting_input with an open question", () => {
    const { board, sessionId } = openSkeleton(boardWithAdapter("page:qa-bad"));
    const running = transitionSession(board, sessionId, "running");
    // running: nothing is open.
    expectCode(
      () => answerSessionQuestion(running, { session_id: sessionId, answer: "x" }),
      "invalid_session_state",
      FathomValidationError,
    );
    // awaiting_input without a question (raw transition): still refused.
    const rawAwaiting = transitionSession(running, sessionId, "awaiting_input");
    expectCode(
      () => answerSessionQuestion(rawAwaiting, { session_id: sessionId, answer: "x" }),
      "invalid_session_state",
      FathomValidationError,
    );
    // Empty answer and unknown session.
    const asked = questionSession(running, { session_id: sessionId, prompt: "p" });
    expectCode(
      () => answerSessionQuestion(asked, { session_id: sessionId, answer: "" }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => answerSessionQuestion(asked, { session_id: "ses:ghost", answer: "x" }),
      "unknown_session",
      FathomIntegrityError,
    );
  });

  it("the transition machine covers awaiting_input: back to running only", () => {
    const { board, sessionId } = openSkeleton(boardWithAdapter("page:qa-machine"));
    const running = transitionSession(board, sessionId, "running");
    const awaiting = transitionSession(running, sessionId, "awaiting_input");
    expect(awaiting.work_sessions[0].state).toBe("awaiting_input");
    const back = transitionSession(awaiting, sessionId, "running");
    expect(back.work_sessions[0].state).toBe("running");
    // awaiting_input is not terminal: no other exit is legal.
    for (const illegal of ["requested", "completed", "failed", "cancelled"] as const) {
      expectCode(
        () => transitionSession(awaiting, sessionId, illegal),
        "invalid_session_transition",
        FathomProposalError,
      );
    }
    // requested cannot skip to awaiting_input.
    expectCode(
      () => transitionSession(board, sessionId, "awaiting_input"),
      "invalid_session_transition",
      FathomProposalError,
    );
  });

  it("a full question/answer round survives the board file", () => {
    const { board, sessionId } = openSkeleton(boardWithAdapter("page:qa-file"));
    const running = transitionSession(board, sessionId, "running");
    const asked = questionSession(running, { session_id: sessionId, prompt: "persist?" });
    const answered = answerSessionQuestion(asked, { session_id: sessionId, answer: "yes" });
    saveBoard(scenesDir, answered);
    const got = getBoard(scenesDir);
    expect(got.work_sessions[0].state).toBe("running");
    expect(got.work_sessions[0].question).toBeUndefined();
    expect(got.work_sessions[0].answers).toHaveLength(1);
    expect(got.work_sessions[0].answers![0]).toMatchObject({ prompt: "persist?", answer: "yes" });
    // The stored document really carries the history and no open question.
    const raw = JSON.parse(
      readFileSync(join(scenesDir, "board.json"), "utf8"),
    ) as { work_sessions: { question?: unknown; answers?: unknown[] }[] };
    expect(raw.work_sessions[0].question).toBeUndefined();
    expect(raw.work_sessions[0].answers).toHaveLength(1);
  });
});

describe("recordResult state gate (advisory fix): running|completed only", () => {
  it("a requested session cannot record a result (invalid_session_state)", () => {
    const { board, sessionId } = sessionInState("requested");
    expectCode(
      () => recordResult(board, { session_id: sessionId, kind: "report", summary: "s" }),
      "invalid_session_state",
      FathomValidationError,
    );
    // Purity: nothing was recorded and the input board is untouched.
    expect(board.results).toHaveLength(0);
  });

  it("awaiting_input, failed and cancelled sessions cannot record results", () => {
    for (const state of ["awaiting_input", "failed", "cancelled"] as const) {
      const { board, sessionId } = sessionInState(state);
      expectCode(
        () => recordResult(board, { session_id: sessionId, kind: "report", summary: "s" }),
        "invalid_session_state",
        FathomValidationError,
      );
      expect(board.results).toHaveLength(0);
    }
  });

  it("running and completed sessions can record results", () => {
    for (const state of ["running", "completed"] as const) {
      const { board, sessionId } = sessionInState(state);
      const next = recordResult(board, { session_id: sessionId, kind: "report", summary: "s" });
      expect(next.results).toHaveLength(1);
      expect(next.results[0].state).toBe("returned");
      expect(next.results[0].session_id).toBe(sessionId);
      expect(validateBoard(next).valid).toBe(true);
    }
  });

  it("the session existence check still precedes the state gate", () => {
    const { board } = sessionInState("running");
    expectCode(
      () => recordResult(board, { session_id: "ses:ghost", kind: "report", summary: "s" }),
      "unknown_session",
      FathomIntegrityError,
    );
  });
});

describe("decideResult validates outcome/actor before state (advisory fix)", () => {
  function decidedResult(): { board: Board; resultId: string } {
    const { board: opened, sessionId } = openSkeleton(boardWithAdapter("page:decide-order"));
    const running = transitionSession(opened, sessionId, "running");
    const withResult = recordResult(running, { session_id: sessionId, kind: "report", summary: "s" });
    const accepted = decideResult(withResult, {
      result_id: withResult.results[0].result_id,
      outcome: "accepted",
      actor: "operator",
    });
    return { board: accepted, resultId: accepted.results[0].result_id };
  }

  it("an already-decided result with an invalid outcome reports the input error", () => {
    const { board, resultId } = decidedResult();
    expectCode(
      () => decideResult(board, { result_id: resultId, outcome: "returned" as never, actor: "op" }),
      "invalid_outcome",
      FathomProposalError,
    );
    expectCode(
      () => decideResult(board, { result_id: resultId, outcome: "accepted", actor: "" }),
      "invalid_actor",
      FathomProposalError,
    );
    // Only a valid input on a decided result reaches already_decided.
    expectCode(
      () => decideResult(board, { result_id: resultId, outcome: "discarded", actor: "op" }),
      "already_decided",
      FathomProposalError,
    );
  });

  it("an unknown result with an invalid outcome reports invalid_outcome first", () => {
    const { board } = decidedResult();
    expectCode(
      () => decideResult(board, { result_id: "res:ghost", outcome: "nope" as never, actor: "op" }),
      "invalid_outcome",
      FathomProposalError,
    );
  });
});

describe("buildAgentContext redaction (INV-08 advisory fix): real secret scrubbing", () => {
  const SK = "sk-live0123456789abcd";
  const GHP = `ghp_${"aBcDeFgHiJkLmNoPqRsT".repeat(1)}`; // 20 chars after ghp_
  const AKIA = "AKIAIOSFODNN7EXAMPLE";
  const PEM = "-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----";

  /** Scene with secret-shaped titles on keyed nodes and a secret comment body. */
  function secretScene(): Scene {
    let scene = makeScene("page:redaction");
    scene = addNode(scene, "A1", `deploy runbook with key ${SK}`);
    scene = addNode(scene, "B2", `token ${GHP} here`);
    scene = addNode(scene, "C3", `aws ${AKIA} export`);
    scene = addNode(scene, "D4", `pem ${PEM} tail`);
    scene = addNode(scene, "E5", "task-management and risk-aware planning");
    scene = addNode(scene, "F6", `near-misses ghp_short AKIA123 sk-1234567`);
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "secret note",
      provenance: HUMAN,
      anchor: nodeIdByKey(scene, "A1"),
      body: `use token ${SK} now`,
    });
    return scene;
  }

  it("scrubs sk-, ghp_, AKIA and PEM material from titles, comment bodies and origin", () => {
    const scene = secretScene();
    const context = buildAgentContext(scene, {
      scope_keys: ["A1", "B2", "C3", "D4", "E5", "F6"],
      origin: `agent with ${SK} embedded`,
    });
    const byKey = new Map(context.included.map((el) => [el.key, el]));
    // Titles: the secret-shaped material became [redacted]; the rest of the
    // string travels untouched.
    expect(byKey.get("A1")!.title).toBe(`deploy runbook with key [redacted]`);
    expect(byKey.get("B2")!.title).toBe(`token [redacted] here`);
    expect(byKey.get("C3")!.title).toBe(`aws [redacted] export`);
    expect(byKey.get("D4")!.title).toBe(`pem [redacted] tail`);
    // Comment bodies travel scrubbed too.
    expect(byKey.get("A1")!.comments![0].body).toBe(`use token [redacted] now`);
    // Provenance origin is scrubbed as well.
    expect(context.provenance.origin).toBe(`agent with [redacted] embedded`);
    // Nothing secret-shaped survives anywhere in the context.
    const serialized = JSON.stringify(context);
    for (const secret of [SK, GHP, AKIA, "BEGIN PRIVATE KEY"]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain("[redacted]");
    expect(context.redaction_policy).toBe("no_secrets_inv_08");
  });

  it("does NOT false-positive on ordinary words and near-miss fragments", () => {
    const scene = secretScene();
    const context = buildAgentContext(scene, { scope_keys: ["E5", "F6"] });
    const byKey = new Map(context.included.map((el) => [el.key, el]));
    // "task-management" and "risk-aware" contain "sk-" behind an alphanumeric:
    // the lookbehind keeps them intact.
    expect(byKey.get("E5")!.title).toBe("task-management and risk-aware planning");
    // Near-miss fragments below every threshold stay as they are.
    expect(byKey.get("F6")!.title).toBe("near-misses ghp_short AKIA123 sk-1234567");
    const serialized = JSON.stringify(context);
    expect(serialized).not.toContain("[redacted]");
  });
});

describe("buildAgentContext derivation guard (advisory fix): typed error", () => {
  it("a null or non-object derivation is FathomValidationError invalid_derivation", () => {
    let scene = makeScene("page:derivation-guard");
    scene = addNode(scene, "A1", "node");
    for (const bad of [null, "string", 42, true]) {
      expectCode(
        () => buildAgentContext(scene, { scope_keys: ["A1"], derivation: bad as never }),
        "invalid_derivation",
        FathomValidationError,
      );
    }
    // An array passes the object guard but fails the parent-scene check.
    expectCode(
      () => buildAgentContext(scene, { scope_keys: ["A1"], derivation: [] as never }),
      "invalid_derivation",
      FathomValidationError,
    );
    // The scene is untouched by every rejection.
    expect(scene.semantic_layer.nodes).toHaveLength(1);
  });
});

describe("openSession returns an independent session (advisory fix: no aliasing)", () => {
  it("the returned session is a copy: mutating either side cannot corrupt the other", () => {
    const board = boardWithAdapter("page:no-aliasing");
    const { board: opened, session } = openSession(board, {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:no-aliasing",
      scope_keys: ["A1"],
      goal: "original goal",
    });
    expect(opened.work_sessions).toHaveLength(1);
    expect(session).not.toBe(opened.work_sessions[0]);

    // Mutating the returned session never reaches the board copy.
    session.goal = "mutated return";
    expect(opened.work_sessions[0].goal).toBe("original goal");
    // Mutating the board copy never reaches the returned session.
    opened.work_sessions[0].goal = "mutated board";
    expect(session.goal).toBe("mutated return");
    // The scope key arrays are independent too.
    expect(session.scope_keys).not.toBe(opened.work_sessions[0].scope_keys);
    session.scope_keys.push("B2");
    expect(opened.work_sessions[0].scope_keys).toEqual(["A1"]);
    // The board itself stays valid and untouched by the returned copy.
    expect(validateBoard(opened).valid).toBe(true);
  });
});

describe("addAdapter normalizes credential_ref (advisory fix)", () => {
  it("stores the trimmed validated reference, never the raw input", () => {
    const board = boardWithAdapter("page:cred-ref");
    const next = addAdapter(board, {
      adapter_id: "adp:trimmed",
      kind: "mcp",
      endpoint: "http://127.0.0.1:9",
      credential_ref: "  env:fathom_key  ",
    });
    const adapter = next.harness_adapters.find((a) => a.adapter_id === "adp:trimmed")!;
    expect(adapter.credential_ref).toBe("env:fathom_key");
    expect(validateBoard(next).valid).toBe(true);
    // Another scheme normalizes the same way.
    const next2 = addAdapter(next, {
      adapter_id: "adp:keychain",
      kind: "cli",
      endpoint: "http://127.0.0.1:9",
      credential_ref: "\tkeychain:main\n",
    });
    expect(
      next2.harness_adapters.find((a) => a.adapter_id === "adp:keychain")!.credential_ref,
    ).toBe("keychain:main");
  });

  it("rejects raw secret material and malformed references with invalid_credential_ref", () => {
    const board = boardWithAdapter("page:cred-ref-bad");
    expectCode(
      () =>
        addAdapter(board, {
          adapter_id: "adp:secret",
          kind: "mcp",
          endpoint: "http://127.0.0.1:9",
          credential_ref: "sk-rawsecretvalue123",
        }),
      "invalid_credential_ref",
      FathomValidationError,
    );
    expectCode(
      () =>
        addAdapter(board, {
          adapter_id: "adp:badref",
          kind: "mcp",
          endpoint: "http://127.0.0.1:9",
          credential_ref: "env:bad ref",
        }),
      "invalid_credential_ref",
      FathomValidationError,
    );
    // An empty reference is an input error.
    expectCode(
      () =>
        addAdapter(board, {
          adapter_id: "adp:empty",
          kind: "mcp",
          endpoint: "http://127.0.0.1:9",
          credential_ref: "   ",
        }),
      "invalid_input",
      FathomValidationError,
    );
    expect(board.harness_adapters).toHaveLength(1);
  });
});

describe("normalizeScopeKeys: shared trim + uppercase + dedupe (advisory fix)", () => {
  /** Scene with nodes A1 and B2. */
  function keyedScene(): Scene {
    let scene = makeScene("page:scope-keys");
    scene = addNode(scene, "A1", "one");
    scene = addNode(scene, "B2", "two");
    return scene;
  }

  it("buildAgentContext normalizes case, trims and dedupes (first occurrence wins)", () => {
    const scene = keyedScene();
    const context = buildAgentContext(scene, {
      scope_keys: [" a1 ", "A1", " b2 ", "a1"],
    });
    expect(context.scope_keys).toEqual(["A1", "B2"]);
    expect(context.included).toHaveLength(2);
    expect(context.included.map((el) => el.key)).toEqual(["A1", "B2"]);
  });

  it("openSession normalizes the same way on the skeleton path", () => {
    const board = boardWithAdapter("page:scope-open");
    const { board: opened, session } = openSession(board, {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:scope-open",
      scope_keys: [" b2 ", "B2", " a1 "],
      goal: "g",
    });
    expect(session.scope_keys).toEqual(["B2", "A1"]);
    expect(opened.work_sessions[0].scope_keys).toEqual(["B2", "A1"]);
    expect(validateBoard(opened).valid).toBe(true);
  });

  it("bad scope keys are typed invalid_input on both surfaces", () => {
    const scene = keyedScene();
    expectCode(
      () => buildAgentContext(scene, { scope_keys: [] }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => buildAgentContext(scene, { scope_keys: [""] }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () => buildAgentContext(scene, { scope_keys: [42 as never] }),
      "invalid_input",
      FathomValidationError,
    );
    const board = boardWithAdapter("page:scope-bad");
    expectCode(
      () =>
        openSession(board, {
          adapter_id: ADAPTER.adapter_id,
          originating_space_id: "page:scope-bad",
          scope_keys: [],
          goal: "g",
        }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () =>
        openSession(board, {
          adapter_id: ADAPTER.adapter_id,
          originating_space_id: "page:scope-bad",
          scope_keys: ["  "],
          goal: "g",
        }),
      "invalid_input",
      FathomValidationError,
    );
  });
});