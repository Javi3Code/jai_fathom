/**
 * v0.7b hardening contract (odd/tasks/fathom-core-v0.5.md L5 advisories —
 * the two that touch core/src/sessions.ts):
 *
 * 1. assertCloneableData is BOUNDED: a depth limit (64 levels of nested
 *    objects/arrays below the context root) and cycle detection (an object
 *    appearing twice along the current recursion path). Cyclic or over-deep
 *    context input throws the typed FathomValidationError code
 *    `invalid_input` — never a raw RangeError stack overflow — and leaves the
 *    board untouched. The pre-v0.7b rejections (functions, class instances,
 *    Maps, symbols) stay intact.
 *
 * 2. The code-point bound scan is BOUNDED: it iterates UTF-16 code units
 *    (a surrogate pair counts as one code point) and stops at limit + 1,
 *    without materializing an array of the whole string (the pre-v0.7b
 *    `Array.from(text).length` allocated one element per code point before
 *    the bound was applied). Accept/reject semantics are unchanged: 2000
 *    emoji accepted / 2001 rejected, astral strings just under the bound
 *    still accepted; a huge (100k char) string is rejected with the typed
 *    error. The full accept/reject matrix of every bound channel is pinned
 *    by the unchanged v05-hardening/v06-steering suites.
 *
 * Pinned through the public API (../../src/index.js) only.
 */
import { describe, expect, it } from "vitest";

import {
  FathomValidationError,
  REDACTION_POLICY_NO_SECRETS,
  addAdapter,
  createBoard,
  openSession,
  questionSession,
  recordContext,
  transitionSession,
} from "../../src/index.js";
import type { AgentContext, Board } from "../../src/index.js";

/** Astral character: 1 code point, 2 UTF-16 units (bounds count code points). */
const BRAIN = "\u{1F9E0}";

/**
 * Assert the call throws the typed `invalid_input` validation error and
 * NEVER a raw RangeError (the v0.7b advisory: the stack overflow must not
 * leak from the cloneable guard).
 */
function expectTypedInvalidInput(fn: () => unknown): void {
  let thrown: unknown;
  try {
    fn();
    expect.unreachable();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(FathomValidationError);
  expect((thrown as FathomValidationError).code).toBe("invalid_input");
  expect(thrown).not.toBeInstanceOf(RangeError);
}

/** A hand-built minimal valid context (same shape as the v0.5 suite's). */
function minimalContext(spaceId = "page:v07b-ctx", contextId = "ctx:v07b-minimal"): AgentContext {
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

/** A board carrying the context's space (so recordContext's integrity holds). */
function contextBoard(spaceId = "page:v07b-ctx"): { board: Board; context: AgentContext } {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Ctx", status: "open" });
  return { board, context: minimalContext(spaceId) };
}

/** A chain of exactly `levels` nested plain objects (outermost wrapper first). */
function deepChain(levels: number): Record<string, unknown> {
  let node: unknown = "leaf";
  for (let i = 0; i < levels; i += 1) {
    node = { [`n${i}`]: node };
  }
  return node as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// recordContext: the cloneable guard is bounded (depth + cycles) — v0.7b
// ---------------------------------------------------------------------------

describe("recordContext v0.7b: bounded cloneable guard (depth + cycles)", () => {
  it("a self-referential context field throws typed invalid_input, never a RangeError; the board is untouched", () => {
    const { board, context } = contextBoard();
    const frozen = structuredClone(board);
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expectTypedInvalidInput(() => recordContext(board, { ...context, meta: cyclic } as AgentContext));
    expect(board).toEqual(frozen);
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("a two-node cycle (a -> b -> a) and a cycle through an included entry are typed invalid_input", () => {
    const { board, context } = contextBoard();
    const frozen = structuredClone(board);
    const a: Record<string, unknown> = {};
    const b: Record<string, unknown> = { a };
    a.b = b;
    expectTypedInvalidInput(() => recordContext(board, { ...context, meta: a } as AgentContext));
    const entry = context.included[0];
    const entryCycle: Record<string, unknown> = { ...entry };
    entryCycle.self = entryCycle;
    expectTypedInvalidInput(() =>
      recordContext(board, { ...context, included: [entryCycle] } as AgentContext),
    );
    expect(board).toEqual(frozen);
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("an over-deep context (65 nested levels) throws typed invalid_input, never a RangeError; the board is untouched", () => {
    const { board, context } = contextBoard();
    const frozen = structuredClone(board);
    expectTypedInvalidInput(() =>
      recordContext(board, { ...context, meta: deepChain(65) } as AgentContext),
    );
    expect(board).toEqual(frozen);
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("the depth bound is exactly 64 nested levels: 64 accepted, 65 rejected", () => {
    const { board, context } = contextBoard();
    // 64 levels of nested objects/arrays below the context root: accepted.
    const ok = recordContext(board, { ...context, meta: deepChain(64) } as AgentContext);
    expect(ok.agent_contexts).toHaveLength(1);
    expect(ok.agent_contexts[0]).toEqual({ ...context, meta: deepChain(64) });
    // 65 levels: the typed rejection.
    expectTypedInvalidInput(() =>
      recordContext(board, { ...context, meta: deepChain(65) } as AgentContext),
    );
    expect(board.agent_contexts).toHaveLength(0);
  });

  it("PRESERVE: the pre-v0.7b rejections stay intact (functions, class instances, Maps, symbols)", () => {
    const { board, context } = contextBoard();
    const frozen = structuredClone(board);
    const bad: unknown[] = [
      { ...context, hook: () => "no" },
      { ...context, meta: new Map() },
      { ...context, meta: new (class Wrapper { value = 1; })() },
      { ...context, sym: Symbol("s") },
    ];
    for (const value of bad) {
      expectTypedInvalidInput(() => recordContext(board, value as AgentContext));
    }
    expect(board).toEqual(frozen);
    expect(board.agent_contexts).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Code-point bounds: bounded scan, unchanged accept/reject semantics — v0.7b
// ---------------------------------------------------------------------------

const ADAPTER = {
  adapter_id: "adp:v07b-bounds",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: [],
  owner: "operator",
  permissions: [],
};

/** A board with one primary space and the test adapter registered. */
function boundsBoard(spaceId = "page:v07b-bounds"): Board {
  const board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Main", status: "open" });
  return addAdapter(board, ADAPTER);
}

/** Opens a skeleton session and moves it to `running`. */
function runningSession(spaceId = "page:v07b-bounds"): { board: Board; sessionId: string } {
  const { board: opened, session } = openSession(boundsBoard(spaceId), {
    adapter_id: ADAPTER.adapter_id,
    originating_space_id: spaceId,
    scope_keys: ["A1"],
    goal: "g",
  });
  return { board: transitionSession(opened, session.session_id, "running"), sessionId: session.session_id };
}

describe("code-point bounds v0.7b: bounded scan, unchanged semantics", () => {
  it("a huge (100k char) prompt is rejected with the typed error; the board is untouched", () => {
    const { board, sessionId } = runningSession("page:v07b-huge");
    const frozen = structuredClone(board);
    // 100k ASCII chars: the pre-v0.7b scan materialized 100k array elements
    // before the bound was applied; the bounded scan stops at limit + 1.
    expectTypedInvalidInput(() =>
      questionSession(board, { session_id: sessionId, prompt: "a".repeat(100_000) }),
    );
    // 50k emoji = 100k UTF-16 units = 50k code points: also over the bound.
    expectTypedInvalidInput(() =>
      questionSession(board, { session_id: sessionId, prompt: BRAIN.repeat(50_000) }),
    );
    expect(board).toEqual(frozen);
    expect(board.work_sessions[0].state).toBe("running");
    expect(board.work_sessions[0].question).toBeUndefined();
  });

  it("an astral string just under the bound is still accepted (2000 emoji = 4000 UTF-16 units)", () => {
    const { board, sessionId } = runningSession("page:v07b-astral");
    const ok = questionSession(board, { session_id: sessionId, prompt: BRAIN.repeat(2000) });
    const question = ok.work_sessions[0].question;
    expect(question).toBeDefined();
    expect(question!.prompt.length).toBe(4000); // UTF-16 units, stored verbatim
    expect(Array.from(question!.prompt)).toHaveLength(2000); // code points
    expect(ok.work_sessions[0].state).toBe("awaiting_input");
  });

  it("equivalence re-pin: 2000 accepted / 2001 rejected; mixed 1999 ASCII + 1 astral accepted", () => {
    const { board, sessionId } = runningSession("page:v07b-equiv");
    expect(questionSession(board, { session_id: sessionId, prompt: BRAIN.repeat(2000) })).toBeDefined();
    expectTypedInvalidInput(() =>
      questionSession(board, { session_id: sessionId, prompt: BRAIN.repeat(2001) }),
    );
    const mixed = questionSession(board, {
      session_id: sessionId,
      prompt: "a".repeat(1999) + BRAIN,
    });
    expect(Array.from(mixed.work_sessions[0].question!.prompt)).toHaveLength(2000);
  });
});