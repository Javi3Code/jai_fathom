/**
 * T3 contract: v0.5 hardening (odd/tasks/fathom-core-v0.5.md, advisories
 * frozen by the parent, landed in core/src by W27 at a593f32).
 *
 * Pinned through the public API (../../src/index.js) only, with typed error
 * codes and byte-identical / unchanged stored state on every rejection:
 *
 * - recordContext FULL-shape validation (v0.5 advisory): `included` members
 *   must be objects with non-empty element_id/category/semantic_type/title;
 *   `scope_keys`/`excluded` members must be non-empty strings; `provenance`
 *   must be an object with non-empty kind/origin; non-cloneable members
 *   (functions, class instances, symbols) throw FathomValidationError
 *   `invalid_input` — never a raw DOMException DataCloneError; a valid
 *   minimal context is accepted and appended; the board is untouched on
 *   every rejection (pure value AND byte-identical board.json through the
 *   store).
 * - Code-point bounds (v0.5 advisory): the question/answer channel counts
 *   CODE POINTS (Array.from(str).length), not UTF-16 units — prompt 2000 /
 *   option 200 / answer 4000 emoji (astral, 2 units each) are accepted at
 *   the bound and +1 is rejected; mixed astral+ASCII strings pin the rule as
 *   code-point counting; the ASCII boundaries still hold; state and
 *   existence errors still take precedence over bound violations.
 * - Grammar PRESERVE (v0.5 single-source refactor): the page/xspace/space
 *   accept-reject matrix is identical to the previous behavior (the pre-v0.5
 *   local PAGE_ID_PATTERN/XSPACE_PATTERN constants had the same regex
 *   bodies); prefixedSlugPattern is the single source; the patterns equal
 *   the grammar frozen in core/schema/*.json.
 * - Batch grammar single source (v0.5 advisory): the invalid batch_id error
 *   message of every site (proposeAction, listBatch, recordBatchVersion)
 *   contains the pattern text derived from BATCH_ID_PATTERN.source; valid
 *   ids at the 64-char slug boundary pass everywhere, 65 is rejected.
 * - PRESERVE compact re-pins of the v0.4 behavior the v0.5 changes touch
 *   (target_mismatch, bound precedence, recordContext integrity errors,
 *   createPrimarySpace errors). The full v0.4 PRESERVE suite is the
 *   unchanged v04-*.test.ts files, re-run as-is by the contract command.
 *
 * Import note: PAGE_ID_PATTERN, XSPACE_PATTERN and prefixedSlugPattern are
 * contract grammar constants frozen in the schemas but are NOT re-exported
 * from src/index.ts (only SPACE_ID_PATTERN and BATCH_ID_PATTERN are), so
 * their direct matrix is pinned from ../../src/types.js (read-only import);
 * the observable accept/reject behavior is additionally pinned through the
 * public createPrimarySpace/deriveSpace.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BATCH_ID_PATTERN,
  FathomIntegrityError,
  FathomProposalError,
  FathomValidationError,
  REDACTION_POLICY_NO_SECRETS,
  SPACE_ID_PATTERN,
  addAdapter,
  addBranch,
  addElement,
  answerSessionQuestion,
  boardFilePath,
  buildAgentContext,
  createBoard,
  createPrimarySpace,
  deriveSpace,
  getBoard,
  listBatch,
  openSession,
  proposeAction,
  proposalFromComment,
  questionSession,
  recordBatchVersion,
  recordContext,
  saveBoard,
  transitionSession,
  updateBoard,
  validateBoard,
  validateScene,
} from "../../src/index.js";
import type { AgentActionVariant, AgentContext, Board, ProposalPayload, Scene } from "../../src/index.js";
// Contract grammar constants frozen in the schemas but not re-exported from
// index.ts (see the import note above). SPACE_ID_PATTERN comes from the
// public index.js export (scene.ts re-exports the very same types.ts constant).
import {
  PAGE_ID_PATTERN,
  SPACE_ID_PATTERN as SPACE_ID_PATTERN_FROM_TYPES,
  XSPACE_PATTERN,
  prefixedSlugPattern,
} from "../../src/types.js";
import { HUMAN, addNode, makeScene } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v05-hardening-"));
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

/** Frozen-grammar texts (mirrored from core/schema/*.json, pinned below). */
const FROZEN_SPACE_ID = "^(page|xspace):[a-z0-9][a-z0-9_-]*$";
const FROZEN_BATCH_ID = "^btc:[a-z0-9][a-z0-9-]{0,63}$";

/** Astral characters: 1 code point, 2 UTF-16 units (v0.5 counts code points). */
const BRAIN = "\u{1F9E0}";
const CJK_EXT_B = "\u{20000}";

/**
 * v0.7c hardening (odd/tasks/fathom-core-v0.5.md L5): a missing $defs entry
 * or an unreadable schema file fails with a NAMED, actionable error — the
 * message names the schema file, the missing definition and the definitions
 * that ARE available — instead of an opaque bare Error.
 */
class SchemaPatternError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaPatternError";
  }
}

function schemaPattern(file: string, def: string): string {
  const schemaFile = fileURLToPath(new URL(`../../schema/${file}`, import.meta.url));
  let schema: { $defs?: Record<string, { pattern?: string }> };
  try {
    schema = JSON.parse(readFileSync(schemaFile, "utf8")) as {
      $defs?: Record<string, { pattern?: string }>;
    };
  } catch (error) {
    throw new SchemaPatternError(
      `cannot read schema ${file} (${schemaFile}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const defs = schema.$defs ?? {};
  const pattern = defs[def]?.pattern;
  if (pattern === undefined) {
    const available = Object.keys(defs);
    throw new SchemaPatternError(
      `schema ${file} has no $defs.${def}.pattern (available $defs: ${
        available.length > 0 ? available.join(", ") : "none"
      })`,
    );
  }
  return pattern;
}

// ---------------------------------------------------------------------------
// recordContext: full-shape validation (v0.5 advisory)
// ---------------------------------------------------------------------------

function contextBoard(spaceId = "page:v05-ctx"): { board: Board; context: AgentContext } {
  const scene = addNode(makeScene(spaceId), "A1");
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Ctx", status: "open" });
  const context = buildAgentContext(scene, { scope_keys: ["A1"] });
  return { board, context };
}

/** A hand-built minimal valid context (not produced by buildAgentContext). */
function minimalContext(spaceId = "page:v05-ctx", contextId = "ctx:minimal-v05"): AgentContext {
  return {
    context_id: contextId,
    space_id: spaceId,
    scope_keys: ["A1"],
    included: [
      {
        element_id: "el:a1-node",
        category: "nodes",
        semantic_type: "concept",
        title: "node",
      },
    ],
    excluded: [],
    redaction_policy: REDACTION_POLICY_NO_SECRETS,
    provenance: { kind: "agent", origin: "agent:contract" },
  };
}

describe("recordContext v0.5: full-shape validation", () => {
  it("included: non-object members (number, string, null, nested array) are invalid_input", () => {
    const { board, context } = contextBoard();
    const entry = context.included[0];
    const bad: unknown[] = [
      { ...context, included: [1] },
      { ...context, included: ["el:x"] },
      { ...context, included: [null] },
      { ...context, included: [[entry]] },
      { ...context, included: [1, ...context.included] },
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

  it("included: an entry missing or emptying any required field is invalid_input", () => {
    const { board, context } = contextBoard();
    const entry = context.included[0];
    const bad: unknown[] = [
      { ...context, included: [{ ...entry, element_id: undefined }] },
      { ...context, included: [{ ...entry, element_id: "" }] },
      { ...context, included: [{ ...entry, category: "" }] },
      { ...context, included: [{ ...entry, semantic_type: undefined }] },
      { ...context, included: [{ ...entry, title: "   " }] },
      { ...context, included: [{ element_id: "el:x" }] },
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

  it("scope_keys/excluded: non-string or empty members are invalid_input; an empty excluded is valid", () => {
    const { board, context } = contextBoard();
    const bad: unknown[] = [
      { ...context, scope_keys: [1] },
      { ...context, scope_keys: [""] },
      { ...context, scope_keys: [null] },
      { ...context, excluded: [1] },
      { ...context, excluded: [""] },
      { ...context, excluded: [{}] },
    ];
    for (const value of bad) {
      expectCode(
        () => recordContext(board, value as AgentContext),
        "invalid_input",
        FathomValidationError,
      );
    }
    expect(board.agent_contexts).toHaveLength(0);
    // An empty excluded array is allowed (the bound validator admits it).
    const ok = recordContext(board, { ...context, excluded: [] });
    expect(ok.agent_contexts).toHaveLength(1);
    expect(validateBoard(ok).valid).toBe(true);
  });

  it("provenance: empty object, missing/empty/whitespace kind or origin, array, string and null are invalid_input", () => {
    const { board, context } = contextBoard();
    const bad: unknown[] = [
      { ...context, provenance: {} },
      { ...context, provenance: { kind: "agent" } },
      { ...context, provenance: { origin: "op" } },
      { ...context, provenance: { kind: "", origin: "op" } },
      { ...context, provenance: { kind: "agent", origin: "" } },
      { ...context, provenance: { kind: "agent", origin: "   " } },
      { ...context, provenance: { kind: 42, origin: "op" } },
      { ...context, provenance: [] },
      { ...context, provenance: "agent" },
      { ...context, provenance: null },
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

  it("non-cloneable members throw FathomValidationError invalid_input, never a DOMException DataCloneError", () => {
    const { board, context } = contextBoard();
    const entry = context.included[0];
    const bad: unknown[] = [
      { ...context, hook: () => "no" },
      { ...context, included: [{ ...entry, extra: function () {} }] },
      { ...context, included: [{ ...entry, relations: [{ target_element_id: "el:x", fn: () => 1 }] }] },
      { ...context, meta: new Map() },
      { ...context, meta: new (class Wrapper { value = 1; })() },
      { ...context, sym: Symbol("s") },
      { ...context, provenance: { kind: "agent", origin: { nested: () => 1 } } },
    ];
    for (const value of bad) {
      let thrown: unknown;
      try {
        recordContext(board, value as AgentContext);
        expect.unreachable();
      } catch (error) {
        thrown = error;
      }
      expect(thrown, JSON.stringify(Object.keys(value as object))).toBeInstanceOf(FathomValidationError);
      expect((thrown as FathomValidationError).code).toBe("invalid_input");
      // The v0.5 advisory: structuredClone never sees exotic data, so the raw
      // DOMException DataCloneError cannot leak from recordContext.
      expect(thrown).not.toBeInstanceOf(DOMException);
    }
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("a valid minimal context is accepted and appended: pure, cloned, board valid", () => {
    const { board } = contextBoard();
    const frozen = structuredClone(board);
    const context = minimalContext();
    const next = recordContext(board, context);
    expect(next.agent_contexts).toHaveLength(1);
    expect(next.agent_contexts[0]).toEqual(context);
    expect(next.agent_contexts[0]).not.toBe(context); // cloned
    expect(next).not.toBe(board);
    expect(validateBoard(next).valid).toBe(true);
    expect(board).toEqual(frozen); // pure: the input board is untouched
    // An empty included list is also a valid shape (no members to validate).
    const empty = recordContext(next, { ...minimalContext("page:v05-ctx", "ctx:minimal-empty"), included: [] });
    expect(empty.agent_contexts).toHaveLength(2);
    expect(validateBoard(empty).valid).toBe(true);
  });

  it("every rejection leaves the input board untouched (pure value, no appended context)", () => {
    const { board, context } = contextBoard();
    const frozen = structuredClone(board);
    const bad: unknown[] = [
      { ...context, included: [1] },
      { ...context, excluded: [1] },
      { ...context, scope_keys: [1] },
      { ...context, provenance: {} },
      { ...context, provenance: { kind: "agent" } },
      { ...context, hook: () => "no" },
    ];
    for (const value of bad) {
      expectCode(
        () => recordContext(board, value as AgentContext),
        "invalid_input",
        FathomValidationError,
      );
      expect(board).toEqual(frozen);
      expect(board.agent_contexts).toHaveLength(0);
    }
  });

  it("through the store: rejections leave board.json byte-identical; the happy path persists", async () => {
    const { board, context } = contextBoard();
    saveBoard(scenesDir, board);
    const file = boardFilePath(scenesDir);
    const before = readFileSync(file);

    const bad: unknown[] = [
      { ...context, included: [1] },
      { ...context, excluded: [1] },
      { ...context, provenance: {} },
      { ...context, hook: () => "no" },
    ];
    for (const value of bad) {
      await expect(
        updateBoard(scenesDir, (b) => recordContext(b, value as AgentContext)),
      ).rejects.toThrow(FathomValidationError);
      expect(readFileSync(file).equals(before)).toBe(true);
    }
    expect(getBoard(scenesDir).agent_contexts).toHaveLength(0);

    // The happy path persists the minimal context.
    const minimal = minimalContext();
    const next = await updateBoard(scenesDir, (b) => recordContext(b, minimal));
    expect(next.agent_contexts).toHaveLength(1);
    expect(getBoard(scenesDir).agent_contexts[0].context_id).toBe(minimal.context_id);
    expect(validateBoard(getBoard(scenesDir)).valid).toBe(true);
  });

  it("PRESERVE: a dangling space is dangling_reference and a duplicate context_id is duplicate_id", () => {
    const { context } = contextBoard();
    expectCode(
      () => recordContext(createBoard(), context),
      "dangling_reference",
      FathomIntegrityError,
    );
    const dup = contextBoard("page:v05-ctx-dup");
    const once = recordContext(dup.board, dup.context);
    expectCode(
      () => recordContext(once, dup.context),
      "duplicate_id",
      FathomIntegrityError,
    );
  });
});

// ---------------------------------------------------------------------------
// Question/answer channel bounds: code points, not UTF-16 units (v0.5)
// ---------------------------------------------------------------------------

const ADAPTER = {
  adapter_id: "adp:v05-bounds",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: [],
  owner: "operator",
  permissions: [],
};

/** A board with one primary space and the test adapter registered. */
function boundsBoard(spaceId = "page:v05-bounds"): Board {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Main", status: "open" });
  return addAdapter(board, ADAPTER);
}

/** Opens a skeleton session and moves it to `running`. */
function runningSession(spaceId = "page:v05-bounds"): { board: Board; sessionId: string } {
  const { board: opened, session } = openSession(boundsBoard(spaceId), {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: spaceId,
    scope_keys: ["A1"],
    goal: "g",
  });
  return { board: transitionSession(opened, session.session_id, "running"), sessionId: session.session_id };
}

/** A session in `awaiting_input` with a real open question. */
function awaitingSession(spaceId = "page:v05-bounds"): { board: Board; sessionId: string } {
  const running = runningSession(spaceId);
  const asked = questionSession(running.board, { session_id: running.sessionId, prompt: "Which one?" });
  return { board: asked, sessionId: running.sessionId };
}

describe("question/answer bounds v0.5: code points, not UTF-16 units", () => {
  it("astral characters count one code point and two UTF-16 units (premise of the rule)", () => {
    expect(BRAIN.length).toBe(2);
    expect(Array.from(BRAIN)).toHaveLength(1);
    expect(CJK_EXT_B.length).toBe(2);
    expect(Array.from(CJK_EXT_B)).toHaveLength(1);
    expect(Array.from(BRAIN + CJK_EXT_B)).toHaveLength(2);
  });

  it("prompt: 2000 emoji accepted at the bound (4000 UTF-16 units), 2001 emoji rejected", () => {
    const { board, sessionId } = runningSession();
    // Under the pre-v0.5 UTF-16 rule this prompt was 4000 units and rejected;
    // the v0.5 rule counts 2000 code points and accepts it.
    const ok = questionSession(board, { session_id: sessionId, prompt: BRAIN.repeat(2000) });
    const question = ok.work_sessions[0].question;
    expect(question).toBeDefined();
    expect(ok.work_sessions[0].state).toBe("awaiting_input");
    expect(question!.prompt.length).toBe(4000); // UTF-16 units, stored verbatim
    expect(Array.from(question!.prompt)).toHaveLength(2000); // code points
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: BRAIN.repeat(2001) }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("prompt: mixed astral+ASCII counts code points (1999 ASCII + 1 astral accepted; 1500+501 rejected)", () => {
    const { board, sessionId } = runningSession("page:v05-bounds-mix");
    // 2000 code points but 4000 UTF-16 units: the pre-v0.5 rule rejected it.
    const accepted = questionSession(board, {
      session_id: sessionId,
      prompt: "a".repeat(1999) + BRAIN,
    });
    expect(Array.from(accepted.work_sessions[0].question!.prompt)).toHaveLength(2000);
    // A second astral character (CJK ext-B, not an emoji) counts the same.
    const accepted2 = questionSession(board, {
      session_id: sessionId,
      prompt: "a".repeat(1999) + CJK_EXT_B,
    });
    expect(Array.from(accepted2.work_sessions[0].question!.prompt)).toHaveLength(2000);
    // 2001 code points (1500 ASCII + 501 astral): rejected.
    expectCode(
      () =>
        questionSession(board, {
          session_id: sessionId,
          prompt: "a".repeat(1500) + BRAIN.repeat(501),
        }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("option: 200 emoji accepted, 201 emoji rejected; 199 ASCII + 1 astral (201 units) accepted", () => {
    const { board, sessionId } = runningSession("page:v05-bounds-opt");
    const ok = questionSession(board, { session_id: sessionId, prompt: "p", options: [BRAIN.repeat(200)] });
    expect(Array.from(ok.work_sessions[0].question!.options![0])).toHaveLength(200);
    expect(ok.work_sessions[0].question!.options![0].length).toBe(400); // units, stored verbatim
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: "p", options: [BRAIN.repeat(201)] }),
      "invalid_input",
      FathomValidationError,
    );
    // 200 code points / 201 UTF-16 units: accepted (the old rule rejected it).
    const mixed = questionSession(board, {
      session_id: sessionId,
      prompt: "p",
      options: ["x".repeat(199) + BRAIN],
    });
    expect(Array.from(mixed.work_sessions[0].question!.options![0])).toHaveLength(200);
    // 201 code points: rejected.
    expectCode(
      () =>
        questionSession(board, {
          session_id: sessionId,
          prompt: "p",
          options: ["x".repeat(200) + BRAIN],
        }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("answer: 4000 emoji accepted, 4001 rejected; 3999 ASCII + 1 astral (4001 units) accepted", () => {
    const { board, sessionId } = awaitingSession("page:v05-bounds-ans");
    const ok = answerSessionQuestion(board, { session_id: sessionId, answer: BRAIN.repeat(4000) });
    expect(ok.work_sessions[0].state).toBe("running");
    expect(Array.from(ok.work_sessions[0].answers![0].answer)).toHaveLength(4000);
    expect(ok.work_sessions[0].answers![0].answer.length).toBe(8000); // units, stored verbatim
    expectCode(
      () => answerSessionQuestion(board, { session_id: sessionId, answer: BRAIN.repeat(4001) }),
      "invalid_input",
      FathomValidationError,
    );
    // 4000 code points / 4001 UTF-16 units: accepted (the old rule rejected it).
    const mixed = awaitingSession("page:v05-bounds-ans2");
    const answered = answerSessionQuestion(mixed.board, {
      session_id: mixed.sessionId,
      answer: "a".repeat(3999) + BRAIN,
    });
    expect(Array.from(answered.work_sessions[0].answers![0].answer)).toHaveLength(4000);
    // 4001 code points: rejected, the open question stays in place.
    const third = awaitingSession("page:v05-bounds-ans3");
    const frozen = structuredClone(third.board);
    expectCode(
      () =>
        answerSessionQuestion(third.board, {
          session_id: third.sessionId,
          answer: "a".repeat(3500) + BRAIN.repeat(501),
        }),
      "invalid_input",
      FathomValidationError,
    );
    expect(third.board).toEqual(frozen);
  });

  it("ASCII boundaries still hold under the code-point rule (2000/2001 prompt, 4000/4001 answer)", () => {
    const { board, sessionId } = runningSession("page:v05-bounds-ascii");
    const ok = questionSession(board, { session_id: sessionId, prompt: "p".repeat(2000) });
    expect(Array.from(ok.work_sessions[0].question!.prompt)).toHaveLength(2000);
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: "p".repeat(2001) }),
      "invalid_input",
      FathomValidationError,
    );
    const asked = questionSession(board, { session_id: sessionId, prompt: "q" });
    const answered = answerSessionQuestion(asked, { session_id: sessionId, answer: "a".repeat(4000) });
    expect(Array.from(answered.work_sessions[0].answers![0].answer)).toHaveLength(4000);
    const asked2 = questionSession(board, { session_id: sessionId, prompt: "q2" });
    expectCode(
      () => answerSessionQuestion(asked2, { session_id: sessionId, answer: "a".repeat(4001) }),
      "invalid_input",
      FathomValidationError,
    );
  });

  it("every bound violation leaves the board untouched (state, question, answers)", () => {
    const { board, sessionId } = runningSession("page:v05-bounds-pure");
    const frozen = structuredClone(board);
    expectCode(
      () => questionSession(board, { session_id: sessionId, prompt: BRAIN.repeat(2001) }),
      "invalid_input",
      FathomValidationError,
    );
    expectCode(
      () =>
        questionSession(board, {
          session_id: sessionId,
          prompt: "p",
          options: [BRAIN.repeat(201)],
        }),
      "invalid_input",
      FathomValidationError,
    );
    expect(board).toEqual(frozen);
    expect(board.work_sessions[0].state).toBe("running");
    expect(board.work_sessions[0].question).toBeUndefined();

    const asked = questionSession(board, { session_id: sessionId, prompt: "q" });
    const awaitingFrozen = structuredClone(asked);
    expectCode(
      () => answerSessionQuestion(asked, { session_id: sessionId, answer: BRAIN.repeat(4001) }),
      "invalid_input",
      FathomValidationError,
    );
    expect(asked).toEqual(awaitingFrozen);
    expect(asked.work_sessions[0].state).toBe("awaiting_input");
    expect(asked.work_sessions[0].question).toBeDefined();
    expect(asked.work_sessions[0].answers).toBeUndefined();
  });

  it("state and existence errors still take precedence over code-point violations", () => {
    // Unknown session beats an over-bound prompt.
    expectCode(
      () => questionSession(createBoard(), { session_id: "ses:missing", prompt: BRAIN.repeat(2001) }),
      "unknown_session",
      FathomIntegrityError,
    );
    // Wrong state beats over-bound prompts and options.
    const opened = openSession(boundsBoard("page:v05-bounds-pre"), {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:v05-bounds-pre",
      scope_keys: ["A1"],
      goal: "g",
    });
    expectCode(
      () =>
        questionSession(opened.board, {
          session_id: opened.session.session_id,
          prompt: BRAIN.repeat(2001),
        }),
      "invalid_session_state",
      FathomValidationError,
    );
    expectCode(
      () =>
        questionSession(opened.board, {
          session_id: opened.session.session_id,
          prompt: "p",
          options: [BRAIN.repeat(201)],
        }),
      "invalid_session_state",
      FathomValidationError,
    );
    // Unknown session beats an over-bound answer; wrong state beats it too.
    expectCode(
      () => answerSessionQuestion(createBoard(), { session_id: "ses:missing", answer: BRAIN.repeat(4001) }),
      "unknown_session",
      FathomIntegrityError,
    );
    const running = runningSession("page:v05-bounds-pre2");
    expectCode(
      () => answerSessionQuestion(running.board, { session_id: running.sessionId, answer: BRAIN.repeat(4001) }),
      "invalid_session_state",
      FathomValidationError,
    );
  });

  it("through the store: bound rejections leave board.json byte-identical and the open question in place", async () => {
    const { board, sessionId } = runningSession("page:v05-bounds-store");
    saveBoard(scenesDir, board);
    const file = boardFilePath(scenesDir);
    const before = readFileSync(file);

    await expect(
      updateBoard(scenesDir, (b) => questionSession(b, { session_id: sessionId, prompt: BRAIN.repeat(2001) })),
    ).rejects.toThrow(FathomValidationError);
    expect(readFileSync(file).equals(before)).toBe(true);

    // A question that fits persists; an over-bound answer is rejected and the
    // stored question stays open.
    const asked = await updateBoard(scenesDir, (b) =>
      questionSession(b, { session_id: sessionId, prompt: BRAIN.repeat(2000) }),
    );
    expect(asked.work_sessions[0].state).toBe("awaiting_input");
    const afterAsk = readFileSync(file);
    await expect(
      updateBoard(scenesDir, (b) => answerSessionQuestion(b, { session_id: sessionId, answer: BRAIN.repeat(4001) })),
    ).rejects.toThrow(FathomValidationError);
    expect(readFileSync(file).equals(afterAsk)).toBe(true);
    const stored = getBoard(scenesDir);
    expect(stored.work_sessions[0].state).toBe("awaiting_input");
    expect(stored.work_sessions[0].question).toBeDefined();
    expect(stored.work_sessions[0].answers).toBeUndefined();

    // The happy path persists the answer.
    const answered = await updateBoard(scenesDir, (b) =>
      answerSessionQuestion(b, { session_id: sessionId, answer: "a".repeat(4000) }),
    );
    expect(answered.work_sessions[0].state).toBe("running");
    expect(getBoard(scenesDir).work_sessions[0].answers).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Contract-test schema-file dependency (v0.7c hardening)
// ---------------------------------------------------------------------------

describe("schemaPattern fails with a named, actionable error (v0.7c)", () => {
  it("a missing $defs entry throws SchemaPatternError naming the file, the definition and the available ones", () => {
    let caught: unknown;
    try {
      schemaPattern("scene.schema.json", "no_such_definition");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SchemaPatternError);
    expect(caught).toBeInstanceOf(Error);
    const error = caught as Error;
    expect(error.name).toBe("SchemaPatternError");
    expect(error.message).toContain("scene.schema.json");
    expect(error.message).toContain("no_such_definition");
    // Actionable: the failure lists the definitions that ARE available.
    expect(error.message).toContain("space_id");
    expect(error.message).toContain("batch_id");
  });

  it("an unreadable schema file throws the same named error, not an opaque ENOENT", () => {
    expect(() => schemaPattern("no-such-schema.json", "space_id")).toThrow(SchemaPatternError);
    try {
      schemaPattern("no-such-schema.json", "space_id");
      expect.unreachable();
    } catch (error) {
      expect((error as Error).name).toBe("SchemaPatternError");
      expect((error as Error).message).toContain("no-such-schema.json");
    }
  });

  it("the happy path still returns the frozen pattern text", () => {
    expect(schemaPattern("scene.schema.json", "space_id")).toBe(FROZEN_SPACE_ID);
    expect(schemaPattern("board.schema.json", "batch_id")).toBe(FROZEN_BATCH_ID);
  });
});

// ---------------------------------------------------------------------------
// Variants payload presence (v0.7c pin: the domain rejects payload-less variants)
// ---------------------------------------------------------------------------

describe("variants payload presence: the domain candidate-set rules reject a payload-less variant (v0.7c pin)", () => {
  // v0.7c verification (odd/tasks/fathom-core-v0.5.md L5): the MCP boundary
  // carries `payload: z.unknown()` (the boundary is never stricter than the
  // domain for the payload SHAPE), but the domain's candidate-set rules
  // (proposeAction's validateVariants) reject a variant whose payload is
  // missing/undefined or not an object with `invalid_variant` — pinned here
  // at the domain level, since the zod 4 boundary rejects an OMITTED payload
  // key before the domain sees it (pinned in mcp/server.test.ts).

  function variantScene(): Scene {
    return addNode(makeScene("page:v07c-variants"), "A1");
  }

  function variantsWith(scene: Scene, payload: unknown): AgentActionVariant[] {
    return [
      { variant_id: "v-a", label: "A", payload },
      {
        variant_id: "v-b",
        label: "B",
        payload: { element_id: scene.semantic_layer.nodes[0].id, patch: { title: "B" } },
      },
    ] as unknown as AgentActionVariant[];
  }

  it("a variant with payload undefined is rejected with invalid_variant and the scene is unchanged", () => {
    const scene = variantScene();
    expectCode(
      () =>
        proposeAction(scene, {
          change_kind: "modify",
          target: "A1",
          preview: "Payload-less variant",
          origin: "agent:architect",
          variants: variantsWith(scene, undefined),
        }),
      "invalid_variant",
      FathomProposalError,
    );
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
  });

  it("a variant with a non-object payload (string, number, array, null) is rejected with invalid_variant and the scene is unchanged", () => {
    const scene = variantScene();
    for (const payload of ["not-an-object", 42, ["array"], null] as unknown[]) {
      expectCode(
        () =>
          proposeAction(scene, {
            change_kind: "modify",
            target: "A1",
            preview: "Non-object variant payload",
            origin: "agent:architect",
            variants: variantsWith(scene, payload),
          }),
        "invalid_variant",
        FathomProposalError,
      );
    }
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Space-id grammar PRESERVE (v0.5 single-source factory)
// ---------------------------------------------------------------------------

describe("space-id grammar PRESERVE: single-source factory, identical accept/reject matrix", () => {
  it("pattern sources are the frozen grammar and equal the schema-frozen patterns", () => {
    expect(prefixedSlugPattern("page").source).toBe("^page:[a-z0-9][a-z0-9_-]*$");
    expect(prefixedSlugPattern("xspace").source).toBe("^xspace:[a-z0-9][a-z0-9_-]*$");
    expect(PAGE_ID_PATTERN.source).toBe("^page:[a-z0-9][a-z0-9_-]*$");
    expect(XSPACE_PATTERN.source).toBe("^xspace:[a-z0-9][a-z0-9_-]*$");
    expect(SPACE_ID_PATTERN.source).toBe(FROZEN_SPACE_ID);
    // The public SPACE_ID_PATTERN (index.ts via scene.ts) IS the types.ts
    // constant — one source, no re-declaration.
    expect(SPACE_ID_PATTERN).toBe(SPACE_ID_PATTERN_FROM_TYPES);
    // The grammars equal the patterns frozen in the schemas.
    expect(schemaPattern("scene.schema.json", "space_id")).toBe(FROZEN_SPACE_ID);
    expect(schemaPattern("board.schema.json", "space_id")).toBe(FROZEN_SPACE_ID);
    // The slug body shared by every prefixed grammar is the schema-frozen slug.
    const slug = schemaPattern("scene.schema.json", "slug");
    expect(prefixedSlugPattern("page").source).toBe(`^page:${slug.slice(1, -1)}$`);
    expect(prefixedSlugPattern("xspace").source).toBe(`^xspace:${slug.slice(1, -1)}$`);
  });

  it("prefixedSlugPattern is behaviorally identical to PAGE_ID_PATTERN/XSPACE_PATTERN", () => {
    const ids = [
      "page:demo", "page:my_page-01", "page:a-b", "page:0", "page:9x", "page:a_b-c_1",
      "page:", "page:-lead", "page:_lead", "page:UPPER", "page:Demo", "Page:demo",
      "page:a b", "page:a.b", "page:a/b", "xspace:demo", "xspace:dev-01", "", "nope",
    ];
    for (const id of ids) {
      expect(prefixedSlugPattern("page").test(id)).toBe(PAGE_ID_PATTERN.test(id));
      expect(prefixedSlugPattern("xspace").test(id)).toBe(XSPACE_PATTERN.test(id));
    }
    // Prefixes do not cross: a page id is not an xspace id and vice versa.
    expect(PAGE_ID_PATTERN.test("xspace:demo")).toBe(false);
    expect(XSPACE_PATTERN.test("page:demo")).toBe(false);
  });

  it("escapes regex metacharacters in the prefix (v0.7c): a metacharacter prefix cannot silently widen the grammar", () => {
    // v0.7c hardening (odd/tasks/fathom-core-v0.5.md L5): the exported
    // factory escapes the prefix before interpolation, so a metacharacter
    // prefix cannot produce a different grammar than intended. The literal
    // prefixes in use ("page", "xspace") contain no metacharacters, so their
    // pattern sources stay byte-identical (pinned above and in the
    // behaviorally-identical test).
    const dot = prefixedSlugPattern("a.b");
    expect(dot.source).toBe("^a\\.b:[a-z0-9][a-z0-9_-]*$");
    expect(dot.test("a.b:x1")).toBe(true);
    // An unescaped '.' would make "axb:x1" match — the grammar must not widen.
    expect(dot.test("axb:x1")).toBe(false);

    const alt = prefixedSlugPattern("x|y");
    expect(alt.source).toBe("^x\\|y:[a-z0-9][a-z0-9_-]*$");
    // The escaped prefix matches the LITERAL "x|y" only — an unescaped
    // alternation would silently widen the grammar to x:/y: ids.
    expect(alt.test("x|y:x1")).toBe(true);
    expect(alt.test("x:x1")).toBe(false);
    expect(alt.test("y:x1")).toBe(false);

    // Quantifier/anchor metacharacters are escaped too.
    const star = prefixedSlugPattern("a*");
    expect(star.source).toBe("^a\\*:[a-z0-9][a-z0-9_-]*$");
    expect(star.test("a*:x1")).toBe(true);
    expect(star.test("aa:x1")).toBe(false);

    // Literal prefixes are untouched by the escaping (byte-identical sources).
    expect(prefixedSlugPattern("page").source).toBe("^page:[a-z0-9][a-z0-9_-]*$");
    expect(prefixedSlugPattern("xspace").source).toBe("^xspace:[a-z0-9][a-z0-9_-]*$");
  });

  it("page/xspace/space accept-reject matrix unchanged (underscore, uppercase, leading dash, prefix)", () => {
    // Identical to the pre-v0.5 behavior: the old local constants in
    // spaces.ts were /^page:[a-z0-9][a-z0-9_-]*$/ and /^xspace:.../ — same bodies.
    const pageAccepted = [
      "page:demo", "page:my_page-01", "page:a-b", "page:0", "page:9", "page:a_b-c_1", "page:abc123",
    ];
    const pageRejected = [
      "page:", "page:-lead", "page:_lead", "page:UPPER", "page:Demo", "Page:demo", "PAGE:demo",
      "page:a b", "page:a.b", "page:a/b", "page:a:b", "page:demo ", " page:demo",
      "page:ünïcode", "xspace:demo", "", "nope", "btc:demo",
    ];
    for (const id of pageAccepted) expect(PAGE_ID_PATTERN.test(id), id).toBe(true);
    for (const id of pageRejected) expect(PAGE_ID_PATTERN.test(id), id).toBe(false);

    const xspaceAccepted = ["xspace:dev", "xspace:my_dev-01", "xspace:a-b", "xspace:0", "xspace:dev-2"];
    const xspaceRejected = [
      "xspace:", "xspace:-lead", "xspace:_lead", "xspace:UPPER", "XSPACE:dev",
      "xspace:a b", "page:demo", "", "nope",
    ];
    for (const id of xspaceAccepted) expect(XSPACE_PATTERN.test(id), id).toBe(true);
    for (const id of xspaceRejected) expect(XSPACE_PATTERN.test(id), id).toBe(false);

    const spaceAccepted = ["page:demo", "xspace:dev", "page:my_page-01", "xspace:dev-01"];
    const spaceRejected = ["btc:demo", "el:x", "Page:demo", "XSPACE:dev", "space:demo", "", "nope"];
    for (const id of spaceAccepted) expect(SPACE_ID_PATTERN.test(id), id).toBe(true);
    for (const id of spaceRejected) expect(SPACE_ID_PATTERN.test(id), id).toBe(false);
  });

  it("createPrimarySpace keeps the same accept/reject behavior (xspace hint, duplicate, grammar)", () => {
    // Underscore and dash slugs still pass.
    let board = createPrimarySpace(createBoard(), { space_id: "page:demo", title: "Demo" });
    board = createPrimarySpace(board, { space_id: "page:my_page-01", title: "Underscore" });
    expect(board.spaces.map((s) => s.space_id)).toEqual(["page:demo", "page:my_page-01"]);
    expect(validateBoard(board).valid).toBe(true);
    // xspace ids: typed rejection pointing at deriveSpace (unchanged message).
    let thrown: unknown;
    try {
      createPrimarySpace(board, { space_id: "xspace:dev", title: "Dev" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expect((thrown as FathomValidationError).code).toBe("invalid_space_id");
    expect((thrown as FathomValidationError).message).toContain("deriveSpace");
    // Out-of-grammar ids and duplicates keep their codes.
    for (const bad of ["page:UPPER", "page:-lead", "page:", "Page:x", "nope"]) {
      expectCode(
        () => createPrimarySpace(board, { space_id: bad, title: "T" }),
        "invalid_space_id",
        FathomValidationError,
      );
    }
    expectCode(
      () => createPrimarySpace(board, { space_id: "page:demo", title: "Again" }),
      "duplicate_space",
      FathomIntegrityError,
    );
  });

  it("deriveSpace keeps the same accept/reject behavior", () => {
    let board = createPrimarySpace(createBoard(), { space_id: "page:parent", title: "Parent" });
    board = deriveSpace(board, {
      from_space_id: "page:parent",
      space_id: "xspace:dev",
      title: "Dev",
      element_keys: ["A1"],
      label: "derivation",
    });
    board = deriveSpace(board, {
      from_space_id: "page:parent",
      space_id: "xspace:my_dev-01",
      title: "Underscore",
      element_keys: ["A1"],
      label: "derivation",
    });
    expect(board.spaces.map((s) => s.space_id)).toEqual(["page:parent", "xspace:dev", "xspace:my_dev-01"]);
    // A page id is not a valid derived space id.
    expectCode(
      () =>
        deriveSpace(board, {
          from_space_id: "page:parent",
          space_id: "page:other",
          title: "T",
          element_keys: ["A1"],
          label: "l",
        }),
      "invalid_space_id",
      FathomValidationError,
    );
    // Out-of-grammar xspace ids keep the same rejection.
    for (const bad of ["xspace:", "xspace:UPPER", "xspace:-lead"]) {
      expectCode(
        () =>
          deriveSpace(board, {
            from_space_id: "page:parent",
            space_id: bad,
            title: "T",
            element_keys: ["A1"],
            label: "l",
          }),
        "invalid_space_id",
        FathomValidationError,
      );
    }
    // A duplicate exploration id keeps duplicate_space.
    expectCode(
      () =>
        deriveSpace(board, {
          from_space_id: "page:parent",
          space_id: "xspace:dev",
          title: "T",
          element_keys: ["A1"],
          label: "l",
        }),
      "duplicate_space",
      FathomIntegrityError,
    );
  });
});

// ---------------------------------------------------------------------------
// Batch grammar single source (v0.5 advisory)
// ---------------------------------------------------------------------------

describe("batch_id grammar single source: messages derive from BATCH_ID_PATTERN.source", () => {
  it("BATCH_ID_PATTERN.source is the frozen grammar, equal to both schemas", () => {
    expect(BATCH_ID_PATTERN.source).toBe(FROZEN_BATCH_ID);
    expect(schemaPattern("scene.schema.json", "batch_id")).toBe(FROZEN_BATCH_ID);
    expect(schemaPattern("board.schema.json", "batch_id")).toBe(FROZEN_BATCH_ID);
  });

  function batchScene(): Scene {
    return addNode(makeScene("page:v05-batch"), "A1");
  }

  const GRAMMAR_INVALID_BATCH_IDS: string[] = [
    "BTC:nope", // uppercase prefix
    "btc:", // empty slug
    "btc:-lead", // leading dash after the prefix
    "btc:UPPER",
    "btc:bad id",
    "notbtc:x",
    "btc:" + "a" + "b".repeat(64), // 65-char slug: past the boundary
  ];
  // Non-string ids: proposeAction/listBatch report invalid_batch_id (their
  // grammar check admits non-strings into the same error); recordBatchVersion
  // checks requireNonEmptyString FIRST, so those report invalid_input there
  // (the same precedence as before v0.5 — pinned below, not a drift).
  const NON_STRING_BATCH_IDS: unknown[] = [42, null, ""];

  it("proposeAction: invalid batch ids report invalid_batch_id with the pattern text; scene unchanged", () => {
    const scene = batchScene();
    const frozen = structuredClone(scene);
    const invalid = [...GRAMMAR_INVALID_BATCH_IDS, ...NON_STRING_BATCH_IDS];
    for (const batchId of invalid) {
      let thrown: unknown;
      try {
        proposeAction(scene, {
          change_kind: "split",
          target: "t",
          preview: "p",
          origin: "op",
          batch_id: batchId as string,
        });
        expect.unreachable();
      } catch (error) {
        thrown = error;
      }
      expect(thrown, String(batchId)).toBeInstanceOf(FathomProposalError);
      expect((thrown as FathomProposalError).code, String(batchId)).toBe("invalid_batch_id");
      // The grammar text in the message IS the frozen pattern source.
      expect((thrown as FathomProposalError).message, String(batchId)).toContain(BATCH_ID_PATTERN.source);
      expect((thrown as FathomProposalError).message, String(batchId)).toContain(FROZEN_BATCH_ID);
      expect(scene).toEqual(frozen);
      expect(scene.semantic_layer.agent_actions).toHaveLength(0);
    }
  });

  it("listBatch: invalid batch ids report invalid_batch_id with the pattern text", () => {
    const scene = batchScene();
    const invalid = [...GRAMMAR_INVALID_BATCH_IDS, ...NON_STRING_BATCH_IDS];
    for (const batchId of invalid) {
      expectCode(
        () => listBatch(scene, batchId as string),
        "invalid_batch_id",
        FathomValidationError,
      );
      try {
        listBatch(scene, batchId as string);
        expect.unreachable();
      } catch (error) {
        expect((error as FathomValidationError).message, String(batchId)).toContain(BATCH_ID_PATTERN.source);
      }
    }
  });

  it("recordBatchVersion: invalid batch ids report invalid_batch_id with the pattern text; board unchanged", () => {
    const board = addBranch(
      (() => {
        const b = createBoard();
        b.spaces.push({ space_id: "page:v05-batch", kind: "primary", title: "Main", status: "open" });
        return b;
      })(),
      { space_id: "page:v05-batch", label: "main line" },
    );
    const frozen = structuredClone(board);
    for (const batchId of GRAMMAR_INVALID_BATCH_IDS) {
      expectCode(
        () => recordBatchVersion(board, { space_id: "page:v05-batch", batch_id: batchId, actor: "op" }),
        "invalid_batch_id",
        FathomValidationError,
      );
      try {
        recordBatchVersion(board, { space_id: "page:v05-batch", batch_id: batchId, actor: "op" });
        expect.unreachable();
      } catch (error) {
        expect((error as FathomValidationError).message, String(batchId)).toContain(BATCH_ID_PATTERN.source);
      }
      expect(board).toEqual(frozen);
      expect(board.versions).toHaveLength(0);
    }
    // Precedence pinned as implemented (unchanged by v0.5): the non-empty
    // string check runs BEFORE the grammar check, so a non-string or empty
    // batch_id is invalid_input here, not invalid_batch_id.
    for (const batchId of NON_STRING_BATCH_IDS) {
      expectCode(
        () =>
          recordBatchVersion(board, {
            space_id: "page:v05-batch",
            batch_id: batchId as string,
            actor: "op",
          }),
        "invalid_input",
        FathomValidationError,
      );
    }
    expect(board).toEqual(frozen);
    expect(board.versions).toHaveLength(0);
  });

  it("valid ids at the 64-char slug boundary pass everywhere; a 65-char slug is rejected", () => {
    // The schema description freezes "1..64 chars after the prefix".
    const slug64 = "a" + "b".repeat(63); // 64 chars after "btc:"
    const batchId = `btc:${slug64}`;
    expect(batchId.length).toBe(4 + 64);
    expect(BATCH_ID_PATTERN.test(batchId)).toBe(true);
    expect(BATCH_ID_PATTERN.test(`btc:${slug64}c`)).toBe(false); // 65-char slug

    // proposeAction accepts and records it.
    let scene = batchScene();
    scene = proposeAction(scene, {
      change_kind: "split",
      target: "t",
      preview: "p",
      origin: "op",
      batch_id: batchId,
    });
    expect(scene.semantic_layer.agent_actions[0].batch_id).toBe(batchId);
    expect(validateScene(scene).valid).toBe(true);
    // listBatch returns it across states.
    expect(listBatch(scene, batchId)).toHaveLength(1);
    // A 65-char slug from the same site is rejected with the pattern text.
    try {
      listBatch(scene, `btc:${slug64}c`);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("invalid_batch_id");
      expect((error as FathomValidationError).message).toContain(BATCH_ID_PATTERN.source);
    }

    // recordBatchVersion accepts the boundary id.
    const board = addBranch(
      (() => {
        const b = createBoard();
        b.spaces.push({ space_id: "page:v05-batch-ver", kind: "primary", title: "Main", status: "open" });
        return b;
      })(),
      { space_id: "page:v05-batch-ver", label: "main line" },
    );
    const withVersion = recordBatchVersion(board, {
      space_id: "page:v05-batch-ver",
      batch_id: batchId,
      actor: "op",
    });
    expect(withVersion.versions[0].batch_id).toBe(batchId);
    expect(validateBoard(withVersion).valid).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// PRESERVE compact: v0.4 behavior the v0.5 changes touch
// ---------------------------------------------------------------------------

describe("PRESERVE compact: v0.4 behavior touched by v0.5", () => {
  /** Scene: keyed A1 (anchor), A2 and one comment anchored to A1. */
  function anchoredScene(spaceId = "page:v05-anchor"): {
    scene: Scene;
    commentId: string;
    anchorId: string;
    otherId: string;
  } {
    let scene = makeScene(spaceId);
    scene = addNode(scene, "A1", "anchored");
    scene = addNode(scene, "A2", "other");
    const anchorId = scene.semantic_layer.nodes[0].id;
    const otherId = scene.semantic_layer.nodes[1].id;
    scene = addElement(scene, "comments", {
      semantic_type: "note",
      title: "note on A1",
      provenance: HUMAN,
      anchor: anchorId,
      body: "please refine this",
    });
    return { scene, commentId: scene.semantic_layer.comments[0].id, anchorId, otherId };
  }

  it("proposalFromComment target_mismatch matrix still holds (v0.5 touched only the batch message)", () => {
    const { scene, commentId, anchorId, otherId } = anchoredScene();
    // The anchor passes.
    const ok = proposalFromComment(scene, {
      comment_id: commentId,
      change_kind: "modify",
      payload: { element_id: anchorId, patch: { title: "refined" } },
    });
    expect(ok.semantic_layer.agent_actions[0].state).toBe("pending");
    // A non-anchor element is target_mismatch (checked before unknown_target).
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { element_id: otherId, patch: { title: "x" } },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { element_id: "el:does-not-exist", patch: { title: "x" } },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    // connect: both endpoints free is target_mismatch.
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "connect",
          payload: { source: otherId, target: "el:ghost" },
        }),
      "target_mismatch",
      FathomProposalError,
    );
    expect(scene.semantic_layer.agent_actions).toHaveLength(0); // pure: the input scene is untouched
    expect(ok.semantic_layer.agent_actions).toHaveLength(1); // the passing modify lives in the returned scene
  });

  it("a batch_id on a comment-derived proposal keeps the single-source grammar error", () => {
    const { scene, commentId, anchorId } = anchoredScene("page:v05-anchor-batch");
    expectCode(
      () =>
        proposalFromComment(scene, {
          comment_id: commentId,
          change_kind: "modify",
          payload: { element_id: anchorId, patch: { title: "x" } },
          batch_id: "BTC:bad",
        }),
      "invalid_batch_id",
      FathomProposalError,
    );
    try {
      proposalFromComment(scene, {
        comment_id: commentId,
        change_kind: "modify",
        payload: { element_id: anchorId, patch: { title: "x" } },
        batch_id: "BTC:bad",
      });
      expect.unreachable();
    } catch (error) {
      expect((error as FathomProposalError).message).toContain(BATCH_ID_PATTERN.source);
    }
    expect(scene.semantic_layer.agent_actions).toHaveLength(0);
  });
});