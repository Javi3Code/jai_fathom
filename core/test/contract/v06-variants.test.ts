/**
 * v0.6 contract: crazy 8s candidate-variant set requests (odd/tasks/fathom-core-v0.6.md T3, S1-S4).
 *
 * Covers the pure domain mutator `requestSessionVariants` (core/src/sessions.ts):
 * registering a candidate-variant set request over a semantic scope on a
 * `running` session — the "sketch one direction, spin N variations, curate"
 * pattern. The session must exist (`unknown_session`) and be `running`
 * (`invalid_session_state`) — existence and state checks run BEFORE the count
 * bounds, the same precedence as the question channel (`questionSession`) and
 * mid-run steering (`steerSession`). `count` is an integer 2..8 (default 4) —
 * the `_scene_search`/`_session_question` limit convention; a violation throws
 * `invalid_input` and leaves the board untouched. On success the additive
 * `session.variant_request` field records `{ scope_keys, count, requested_at }`
 * (S3: an additive board.json field; sessions without the field have no
 * request and stored 0.3.0 documents stay valid). A re-request REPLACES the
 * previous request — the request is a live directive, not history.
 *
 * The request is a record, never a design write (S4/ADR 0005): candidate
 * content reaches a scene only through a proposal and a human decision. The
 * scope-key RESOLUTION against the originating scene lives in the MCP surface
 * (the board store holds no scene data — the `_space_derive` convention
 * assigns resolution to the caller); the domain re-validates the scope_keys
 * SHAPE and normalizes them (trim + uppercase + dedupe, the shared
 * `normalizeScopeKeys` helper). Resolution errors are covered in the MCP
 * contract tests (mcp/server.test.ts).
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
  requestSessionVariants,
  type Board,
  type WorkSession,
} from "../../src/index.js";
// Lluvia delivery (Gap 1): the delivery-ledger mutator is new in this task;
// it is imported from the module directly (the v02-sessions.test.ts precedent)
// because core/src/index.ts is outside this task's allowed edit surfaces.
import { markVariantRequestDelivered } from "../../src/sessions.js";

const ADAPTER = {
  adapter_id: "adp:v06-variants",
  kind: "mcp" as const,
  endpoint: "http://127.0.0.1:9",
  capabilities: [],
  owner: "operator",
  permissions: [],
};

/** The frozen crazy-8s count bounds (v0.6 T3). */
const COUNT_MIN = 2;
const COUNT_MAX = 8;
const COUNT_DEFAULT = 4;

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v06-variants-"));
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
    goal: "variants fixture",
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

describe("requestSessionVariants: registering a candidate-variant set request (v0.6 T3)", () => {
  it("records { scope_keys, count, requested_at } on a running session and keeps the board schema-valid", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const before = Date.now();
    const next = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    const after = Date.now();

    const session = sessionOf(next, sessionId);
    // NEW: the additive variant_request carries the request record.
    expect(session.variant_request).toBeDefined();
    expect(session.variant_request!.scope_keys).toEqual(["A1"]);
    // NEW: the default count is 4.
    expect(session.variant_request!.count).toBe(COUNT_DEFAULT);
    const requestedAt = session.variant_request!.requested_at;
    expect(typeof requestedAt).toBe("string");
    const parsed = Date.parse(requestedAt);
    expect(Number.isNaN(parsed)).toBe(false);
    expect(parsed).toBeGreaterThanOrEqual(before);
    expect(parsed).toBeLessThanOrEqual(after);
    // The record shape is exactly { scope_keys, count, requested_at } — nothing else.
    expect(Object.keys(session.variant_request!).sort()).toEqual(["count", "requested_at", "scope_keys"]);
    // PRESERVE: every previous session field still holds.
    expect(session.state).toBe("running");
    expect(session.session_id).toBe(sessionId);
    expect(session.goal).toBe("variants fixture");
    expect(session.question).toBeUndefined();
    expect(session.answers).toBeUndefined();
    expect(session.steer_queue).toBeUndefined();
    // The board stays schema-valid with the additive field present.
    expect(validateBoard(next).valid).toBe(true);
  });

  it("is pure: the input board is never mutated", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const before = JSON.stringify(board);
    requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"], count: 8 });
    expect(JSON.stringify(board)).toBe(before);
  });

  it("honors an explicit count in 2..8 and normalizes scope_keys (trim + uppercase + dedupe)", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const next = requestSessionVariants(board, {
      session_id: sessionId,
      scope_keys: [" a1 ", "A1", "b2"],
      count: COUNT_MAX,
    });
    const request = sessionOf(next, sessionId).variant_request!;
    expect(request.count).toBe(COUNT_MAX);
    // The shared normalizeScopeKeys normalization: trim + uppercase + dedupe.
    expect(request.scope_keys).toEqual(["A1", "B2"]);
    // The lower bound is accepted too.
    const low = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"], count: COUNT_MIN });
    expect(sessionOf(low, sessionId).variant_request!.count).toBe(COUNT_MIN);
  });

  it("replaces a previous request: the latest request wins (the request is a live directive, not history)", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const first = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"], count: 2 });
    const second = requestSessionVariants(first, { session_id: sessionId, scope_keys: ["B2"], count: 6 });
    const request = sessionOf(second, sessionId).variant_request!;
    expect(request.scope_keys).toEqual(["B2"]);
    expect(request.count).toBe(6);
  });

  it("starts sessions without the field empty and leaves other sessions untouched", () => {
    const base = boardWithSpaces("page:variants");
    const first = openRunning(base, "page:variants");
    const second = openRunning(first.board, "page:variants");
    // Neither session carries the field yet.
    expect(sessionOf(second.board, first.sessionId).variant_request).toBeUndefined();
    expect(sessionOf(second.board, second.sessionId).variant_request).toBeUndefined();
    const next = requestSessionVariants(second.board, { session_id: first.sessionId, scope_keys: ["A1"] });
    expect(sessionOf(next, first.sessionId).variant_request).toBeDefined();
    // The sibling session still has no variant_request.
    expect(sessionOf(next, second.sessionId).variant_request).toBeUndefined();
  });

  it("does not interfere with the steering queue or the question channel", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const steered = steerSession(board, { session_id: sessionId, instruction: "keep going" });
    const requested = requestSessionVariants(steered, { session_id: sessionId, scope_keys: ["A1"] });
    const session = sessionOf(requested, sessionId);
    // PRESERVE: the steering queue survives the variant request.
    expect(session.steer_queue).toHaveLength(1);
    expect(session.steer_queue![0].instruction).toBe("keep going");
    expect(session.variant_request).toBeDefined();
    // PRESERVE: the question channel still works on the same session.
    const asked = questionSession(requested, { session_id: sessionId, prompt: "Which one?" });
    expect(sessionOf(asked, sessionId).state).toBe("awaiting_input");
    expect(sessionOf(asked, sessionId).variant_request).toBeDefined();
  });

  it("rejects a non-running session with invalid_session_state and leaves the board untouched", () => {
    // requested (fresh open, never started)
    const base = boardWithSpaces("page:variants");
    const opened = openSession(base, {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:variants",
      scope_keys: ["A1"],
      goal: "g",
    });
    const requestedBoard = opened.board;
    const before = JSON.stringify(requestedBoard);
    thrownCode(
      () => requestSessionVariants(requestedBoard, { session_id: opened.session.session_id, scope_keys: ["A1"] }),
      FathomValidationError,
      "invalid_session_state",
    );
    expect(JSON.stringify(requestedBoard)).toBe(before);

    // awaiting_input (question channel open)
    const running = openRunning(base, "page:variants");
    const asked = questionSession(running.board, {
      session_id: running.sessionId,
      prompt: "Which one?",
    });
    thrownCode(
      () => requestSessionVariants(asked, { session_id: running.sessionId, scope_keys: ["A1"] }),
      FathomValidationError,
      "invalid_session_state",
    );

    // terminal states: completed, failed, cancelled
    for (const state of ["completed", "failed", "cancelled"] as const) {
      const started = openRunning(base, "page:variants");
      const terminal = transitionSession(started.board, started.sessionId, state);
      thrownCode(
        () => requestSessionVariants(terminal, { session_id: started.sessionId, scope_keys: ["A1"] }),
        FathomValidationError,
        "invalid_session_state",
      );
    }
  });

  it("maps an unknown session to unknown_session", () => {
    const base = boardWithSpaces("page:variants");
    const { board } = openRunning(base, "page:variants");
    thrownCode(
      () => requestSessionVariants(board, { session_id: "ses:ghost", scope_keys: ["A1"] }),
      FathomIntegrityError,
      "unknown_session",
    );
  });

  it("rejects an out-of-range or non-integer count with invalid_input and leaves the board untouched", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const before = JSON.stringify(board);
    const badCounts: unknown[] = [0, 1, -1, 9, 100, 2.5, 7.9, NaN, "4", null, true];
    for (const bad of badCounts) {
      thrownCode(
        () => requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"], count: bad as number }),
        FathomValidationError,
        "invalid_input",
      );
    }
    // The board is untouched by every rejection.
    expect(JSON.stringify(board)).toBe(before);
    expect(sessionOf(board, sessionId).variant_request).toBeUndefined();
  });

  it("rejects malformed scope_keys with invalid_input", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const before = JSON.stringify(board);
    const badScopes: unknown[] = [null, undefined, "A1", [], [1], [""], ["  "], ["A1", 2]];
    for (const bad of badScopes) {
      thrownCode(
        () => requestSessionVariants(board, { session_id: sessionId, scope_keys: bad as string[] }),
        FathomValidationError,
        "invalid_input",
      );
    }
    expect(JSON.stringify(board)).toBe(before);
    expect(sessionOf(board, sessionId).variant_request).toBeUndefined();
  });

  it("rejects a grammar-malformed scope key with invalid_input and leaves the board untouched (the domain boundary closes the grammar gate)", () => {
    // v0.7 hardening: the element-key grammar gate closes the domain
    // boundary — a grammar-malformed key stored here would make the board
    // schema-invalid (board.schema.json constrains variant_request.scope_keys
    // items to the element_key pattern). The domain reports it as
    // invalid_input (input validation at the mutator boundary); the MCP
    // surface reports malformed grammar as invalid_key through resolveKey
    // BEFORE this mutator runs, so its frozen behavior is unchanged.
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const before = JSON.stringify(board);
    const badScopes: unknown[] = [
      ["not-a-key"], // non-alphanumeric
      ["A1", "bad"], // one malformed entry among valid ones
      ["A12345"], // 5 digits: over the 1..4 digit bound
      ["ABC1"], // 3-letter prefix
      ["1A"], // starts with a digit
      ["A 1"], // inner space (normalizeKey only trims the ends)
    ];
    for (const bad of badScopes) {
      thrownCode(
        () => requestSessionVariants(board, { session_id: sessionId, scope_keys: bad as string[] }),
        FathomValidationError,
        "invalid_input",
      );
    }
    // The board is untouched by every rejection.
    expect(JSON.stringify(board)).toBe(before);
    expect(sessionOf(board, sessionId).variant_request).toBeUndefined();
    // PRESERVE: valid keys (including lowercase, which normalizes into the
    // grammar) still record.
    const ok = requestSessionVariants(board, { session_id: sessionId, scope_keys: [" a1 ", "B2"] });
    expect(sessionOf(ok, sessionId).variant_request!.scope_keys).toEqual(["A1", "B2"]);
  });

  it("checks existence and state before the count bounds (question-channel precedence)", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    // Unknown session + invalid count -> unknown_session (existence first).
    thrownCode(
      () => requestSessionVariants(board, { session_id: "ses:ghost", scope_keys: ["A1"], count: 99 }),
      FathomIntegrityError,
      "unknown_session",
    );
    // Non-running session + invalid count -> invalid_session_state (state before bounds).
    const opened = openSession(base, {
      adapter_id: ADAPTER.adapter_id,
      originating_space_id: "page:variants",
      scope_keys: ["A1"],
      goal: "g",
    });
    thrownCode(
      () => requestSessionVariants(opened.board, { session_id: opened.session.session_id, scope_keys: ["A1"], count: 99 }),
      FathomValidationError,
      "invalid_session_state",
    );
    // Running session + invalid count + malformed scope -> the count bound
    // reports first (count bounds run before the scope_keys shape).
    const thrown = thrownCode(
      () => requestSessionVariants(board, { session_id: sessionId, scope_keys: [], count: 99 }),
      FathomValidationError,
      "invalid_input",
    );
    expect((thrown as Error).message).toContain("count");
  });

  it("rejects a non-object input with invalid_input", () => {
    const base = boardWithSpaces("page:variants");
    const { board } = openRunning(base, "page:variants");
    thrownCode(() => requestSessionVariants(board, null as never), FathomValidationError, "invalid_input");
    thrownCode(() => requestSessionVariants(board, undefined as never), FathomValidationError, "invalid_input");
  });
});

describe("variant_request on the board document (v0.6 S3 additive field)", () => {
  it("round-trips through the board store and stays schema-valid", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"], count: 8 });
    saveBoard(scenesDir, requested);
    const stored = JSON.parse(readFileSync(join(scenesDir, "board.json"), "utf8")) as Board;
    const session = stored.work_sessions.find((s) => s.session_id === sessionId)!;
    expect(session.variant_request).toBeDefined();
    expect(session.variant_request!.scope_keys).toEqual(["A1"]);
    expect(session.variant_request!.count).toBe(8);
    expect(Number.isNaN(Date.parse(session.variant_request!.requested_at))).toBe(false);
    expect(validateBoard(stored).valid).toBe(true);
  });

  it("keeps a stored board without variant_request valid (the field is optional)", () => {
    const base = boardWithSpaces("page:legacy");
    const { board } = openRunning(base, "page:legacy");
    saveBoard(scenesDir, board);
    const stored = JSON.parse(readFileSync(join(scenesDir, "board.json"), "utf8")) as Board;
    expect(stored.work_sessions[0].variant_request).toBeUndefined();
    expect(validateBoard(stored).valid).toBe(true);
  });

  it("rejects a malformed variant_request at the schema level", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    // Hand-edited board: a request missing requested_at is schema-invalid.
    const missingTimestamp = JSON.parse(JSON.stringify(requested)) as Board;
    delete (missingTimestamp.work_sessions[0].variant_request as { requested_at?: string }).requested_at;
    expect(validateBoard(missingTimestamp).valid).toBe(false);
    // A count outside the frozen 2..8 bounds is schema-invalid too.
    const tooMany = JSON.parse(JSON.stringify(requested)) as Board;
    tooMany.work_sessions[0].variant_request!.count = 9;
    expect(validateBoard(tooMany).valid).toBe(false);
    const tooFew = JSON.parse(JSON.stringify(requested)) as Board;
    tooFew.work_sessions[0].variant_request!.count = 1;
    expect(validateBoard(tooFew).valid).toBe(false);
    // An empty scope_keys array is schema-invalid.
    const emptyScope = JSON.parse(JSON.stringify(requested)) as Board;
    emptyScope.work_sessions[0].variant_request!.scope_keys = [];
    expect(validateBoard(emptyScope).valid).toBe(false);
  });
});

/**
 * Lluvia delivery (Gap 1, odd/tasks/fathom-lluvia-delivery.md T2): the
 * variant_request delivery ledger — `markVariantRequestDelivered` appends the
 * delivered `prp:` proposal ids to `session.variant_request.proposal_ids`
 * (additive optional board field within board schema 0.3.0, no version bump).
 * Best-effort semantics (the v0.9 T4 routine-ledger precedent): the mutator
 * NEVER throws — a missing session and a session without a variant_request
 * are no-ops. The ledger is deduped and bounded at VARIANTS_COUNT_MAX (8)
 * entries, most-recent-wins at the cap.
 */
describe("markVariantRequestDelivered: the variant_request delivery ledger (lluvia Gap 1)", () => {
  it("appends the delivered proposal ids to the request and keeps the board schema-valid", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    const next = markVariantRequestDelivered(requested, sessionId, ["prp:aaaa1111", "prp:bbbb2222"]);

    const session = sessionOf(next, sessionId);
    // NEW: the additive proposal_ids ledger records the delivered proposals.
    expect(session.variant_request!.proposal_ids).toEqual(["prp:aaaa1111", "prp:bbbb2222"]);
    // PRESERVE: the request record itself is untouched.
    expect(session.variant_request!.scope_keys).toEqual(["A1"]);
    expect(session.variant_request!.count).toBe(COUNT_DEFAULT);
    expect(Number.isNaN(Date.parse(session.variant_request!.requested_at))).toBe(false);
    // The board stays schema-valid with the additive field present.
    expect(validateBoard(next).valid).toBe(true);
  });

  it("dedupes: an id already recorded is never appended twice", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    // Duplicates WITHIN one call collapse to one entry.
    const once = markVariantRequestDelivered(requested, sessionId, ["prp:aaaa1111", "prp:aaaa1111"]);
    expect(sessionOf(once, sessionId).variant_request!.proposal_ids).toEqual(["prp:aaaa1111"]);
    // An id already recorded is not appended again; new ids append after.
    const twice = markVariantRequestDelivered(once, sessionId, ["prp:aaaa1111", "prp:bbbb2222"]);
    expect(sessionOf(twice, sessionId).variant_request!.proposal_ids).toEqual([
      "prp:aaaa1111",
      "prp:bbbb2222",
    ]);
    // Re-delivering the SAME id again is a no-op (the ledger is unchanged).
    const again = markVariantRequestDelivered(twice, sessionId, ["prp:aaaa1111"]);
    expect(sessionOf(again, sessionId).variant_request!.proposal_ids).toEqual([
      "prp:aaaa1111",
      "prp:bbbb2222",
    ]);
  });

  it("stays bounded at 8 entries (VARIANTS_COUNT_MAX), most-recent-wins at the cap", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    const ids = Array.from({ length: COUNT_MAX }, (_, i) => `prp:p${i + 1}`);
    const full = markVariantRequestDelivered(requested, sessionId, ids);
    expect(sessionOf(full, sessionId).variant_request!.proposal_ids).toHaveLength(COUNT_MAX);
    expect(sessionOf(full, sessionId).variant_request!.proposal_ids).toEqual(ids);
    // Two more deliveries: the ledger stays at 8 and the most recent win.
    const over = markVariantRequestDelivered(full, sessionId, ["prp:p9", "prp:p10"]);
    const ledger = sessionOf(over, sessionId).variant_request!.proposal_ids!;
    expect(ledger).toHaveLength(COUNT_MAX);
    expect(ledger).toEqual(ids.slice(2).concat(["prp:p9", "prp:p10"]));
    // The board stays schema-valid at the cap.
    expect(validateBoard(over).valid).toBe(true);
  });

  it("is a no-op when the session has no variant_request (nothing to link)", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    // The session exists but carries no variant_request.
    expect(sessionOf(board, sessionId).variant_request).toBeUndefined();
    const before = JSON.stringify(board);
    const next = markVariantRequestDelivered(board, sessionId, ["prp:aaaa1111"]);
    // No request, no ledger: the board is unchanged and stays valid.
    expect(JSON.stringify(next)).toBe(before);
    expect(sessionOf(next, sessionId).variant_request).toBeUndefined();
    expect(validateBoard(next).valid).toBe(true);
  });

  it("is a no-op on a missing session and never throws (best-effort semantics)", () => {
    const base = boardWithSpaces("page:variants");
    const { board } = openRunning(base, "page:variants");
    const before = JSON.stringify(board);
    // A missing session is a silent no-op — the routine-ledger precedent:
    // the linkage is a delivery ledger, never a gate.
    let thrown: unknown;
    let next: Board | undefined;
    try {
      next = markVariantRequestDelivered(board, "ses:ghost", ["prp:aaaa1111"]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeUndefined();
    expect(JSON.stringify(next)).toBe(before);
  });

  it("ignores blank/non-string ids and is a no-op when nothing new is recorded", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    // An empty list records nothing.
    const empty = markVariantRequestDelivered(requested, sessionId, []);
    expect(JSON.stringify(empty)).toBe(JSON.stringify(requested));
    // Blank and non-string entries are ignored (defensive: the mutator never
    // throws and never stores a malformed ledger entry).
    const messy = markVariantRequestDelivered(
      requested,
      sessionId,
      ["", "  ", "prp:aaaa1111", 42 as unknown as string, null as unknown as string],
    );
    expect(sessionOf(messy, sessionId).variant_request!.proposal_ids).toEqual(["prp:aaaa1111"]);
  });

  it("is pure: the input board is never mutated", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    const before = JSON.stringify(requested);
    markVariantRequestDelivered(requested, sessionId, ["prp:aaaa1111", "prp:bbbb2222"]);
    expect(JSON.stringify(requested)).toBe(before);
  });

  it("round-trips through the board store and stays schema-valid", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    const delivered = markVariantRequestDelivered(requested, sessionId, ["prp:aaaa1111"]);
    saveBoard(scenesDir, delivered);
    const stored = JSON.parse(readFileSync(join(scenesDir, "board.json"), "utf8")) as Board;
    const session = stored.work_sessions.find((s) => s.session_id === sessionId)!;
    expect(session.variant_request!.proposal_ids).toEqual(["prp:aaaa1111"]);
    expect(validateBoard(stored).valid).toBe(true);
  });

  it("rejects a malformed proposal_ids ledger at the schema level", () => {
    const base = boardWithSpaces("page:variants");
    const { board, sessionId } = openRunning(base, "page:variants");
    const requested = requestSessionVariants(board, { session_id: sessionId, scope_keys: ["A1"] });
    const delivered = markVariantRequestDelivered(requested, sessionId, [
      "prp:p1",
      "prp:p2",
      "prp:p3",
      "prp:p4",
      "prp:p5",
      "prp:p6",
      "prp:p7",
      "prp:p8",
    ]);
    // More than 8 entries violates the bounded ledger (maxItems 8).
    const overCap = JSON.parse(JSON.stringify(delivered)) as Board;
    overCap.work_sessions[0].variant_request!.proposal_ids = [
      ...overCap.work_sessions[0].variant_request!.proposal_ids!,
      "prp:p9",
    ];
    expect(validateBoard(overCap).valid).toBe(false);
    // A malformed id (not prp:<slug>) is schema-invalid.
    const badId = JSON.parse(JSON.stringify(delivered)) as Board;
    badId.work_sessions[0].variant_request!.proposal_ids = ["not-a-proposal-id"];
    expect(validateBoard(badId).valid).toBe(false);
    // Duplicate ids violate uniqueItems.
    const dupes = JSON.parse(JSON.stringify(delivered)) as Board;
    dupes.work_sessions[0].variant_request!.proposal_ids = ["prp:p1", "prp:p1"];
    expect(validateBoard(dupes).valid).toBe(false);
  });
});
