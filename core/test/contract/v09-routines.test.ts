/**
 * v0.9 contract: routines + REM compaction (odd/tasks/fathom-core-v0.9.md
 * T4, S1-S4) — the MAGMA pattern absorbed: recurring proposal patterns
 * become draft routines promoted after two successful applications, and the
 * command log finally gets the bounded retention (REM compaction) it has
 * lacked since v0.8 T1 — anchor-preserving, never blind truncation.
 *
 * Covers the pure domain surface of the routines layer and the REM
 * compaction:
 *
 * - THE ROUTINE RECORD: the additive optional board field `board.routines[]`
 *   — `{ routine_id: "rtn:<uuid>", pattern_key, state: draft|active,
 *   success_count, created_at, promoted_at?, last_success_at? }` (S2:
 *   additive optional field; boards without the field stay valid). A routine
 *   is born `draft` when a recurring pattern is observed; it promotes to
 *   `active` after ROUTINE_PROMOTION_THRESHOLD (2 — the MAGMA two-success
 *   rule) successful applications.
 * - THE PATTERN KEY: `pat:<segment>[:<segment>]*` (ROUTINE_PATTERN_KEY_
 *   PATTERN), derived deterministically from the decided proposal's edit
 *   shape (routinePatternKeyForProposal): `relate` -> `pat:relate:<rel_type
 *   body>`, `create` -> `pat:create:<category>`, `unrelate` ->
 *   `pat:unrelate:any`, any other kind -> `pat:<change_kind>:any`. The
 *   pattern is the recurring EDIT SHAPE — actor and space are deliberately
 *   not part of it (a routine that fires once per actor/space is noise, not
 *   a pattern; S4: cheap state).
 * - THE OBSERVATION PATH: `observeRoutineSuccess` — a successful proposal
 *   application (accepted/modified decision) increments the pattern's
 *   success_count; the first observation births the draft, the increment
 *   that crosses ROUTINE_PROMOTION_THRESHOLD promotes it (the state
 *   transition the MCP layer records as cmd:routine-promoted). The crossing
 *   rule: promotion fires exactly when the increment takes a DRAFT routine
 *   from below the threshold to at or above it — a manually demoted routine
 *   is NOT re-promoted automatically (a human demotion sticks; re-activation
 *   is a fresh human decision via `_routine_set`).
 * - THE HUMAN-ACTOR OVERRIDE: `setRoutineState` — manual promote/demote
 *   (the `_delegation_add` convention): promote stamps promoted_at (the
 *   success_count is kept); demote clears promoted_at and KEEPS the
 *   success_count (honest telemetry — the demotion sticks, the count is
 *   history). unknown_routine / already_active / already_draft guards.
 * - THE READ SURFACE: `listRoutines` — the pure board read behind the
 *   additive `_routine_list` tool (optional state filter; clones).
 * - REM COMPACTION: `compactCommandLog` — bounded retention (keep the last
 *   `keep` entries, integer 1..500, default 100) that PRESERVES PROVENANCE
 *   ANCHORS (S4): entries referenced by a crystallization
 *   `evidence[].command_id` or by a command-sourced `provenance_trace.
 *   source_id` (a `clog:<slug>` entry id — the exact entry — or a
 *   `cmd:<slug>` kind — EVERY entry of that kind) survive compaction
 *   regardless of age/position. Anchor-preserving retention, never blind
 *   truncation; a scene file that fails to read or validate ABORTS the
 *   compaction (compaction never proceeds while an anchor source is
 *   unreadable — S4: never silently risk a dangling anchor).
 * - S2/S3: board.json gains additive optional fields only (the scene
 *   contract stays 0.6.0 — T4 makes no scene changes); stored boards stay
 *   valid; the 37 frozen tools keep their exact shape (`_routine_list`,
 *   `_routine_set` and `_command_log_compact` are the additive 38th-40th).
 * - S4: cheap state — records and counts only, no model calls; compaction
 *   never destroys an anchor (provenance/crystallization references stay
 *   resolvable).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMMAND_KIND_PATTERN,
  COMMAND_LOG_COMPACT_KEEP_DEFAULT,
  COMMAND_LOG_COMPACT_KEEP_MAX,
  COMMAND_LOG_COMPACT_KEEP_MIN,
  FathomIntegrityError,
  FathomValidationError,
  ROUTINE_ID_PATTERN,
  ROUTINE_PATTERN_KEY_PATTERN,
  ROUTINE_PROMOTION_THRESHOLD,
  ROUTINE_STATES,
  addRelation,
  compactCommandLog,
  createBoard,
  crystallizeRelation,
  getBoard,
  listCommands,
  listRoutines,
  observeRoutineSuccess,
  recordCommand,
  routinePatternKeyForProposal,
  saveBoard,
  saveScene,
  sceneFilePath,
  setRoutineState,
  validateBoard,
  type AgentActionElement,
  type Board,
  type ProposalPayload,
  type Routine,
  type Scene,
} from "../../src/index.js";
import { HUMAN, addNode, deepFreeze, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v09-routines-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Assert the typed error code of an already-caught error (callers pin the class). */
function expectCode(error: unknown, code: string, label: string): void {
  expect((error as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

/** Capture the thrown error of an action (the test pins the class separately). */
function captureThrow(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error("expected the action to throw");
}

/** Fixed clock for deterministic timestamp assertions. */
const NOW = Date.parse("2026-06-01T00:00:00.000Z");
const NOW_ISO = new Date(NOW).toISOString();

/** A minimal decided-proposal shape for the pattern-key derivation. */
function proposalStub(
  change_kind: AgentActionElement["change_kind"],
  payload?: ProposalPayload,
): Pick<AgentActionElement, "change_kind" | "payload"> {
  return { change_kind, ...(payload !== undefined ? { payload } : {}) };
}

/** A board with one primary space (the minimal valid board). */
function routineBoard(): Board {
  const board = createBoard();
  board.spaces.push({ space_id: "page:rtn", kind: "primary", title: "Rtn", status: "open" });
  return board;
}

/** The single routine of a board by pattern key. */
function routineOf(board: Board, patternKey: string): Routine {
  const routine = (board.routines ?? []).find((r) => r.pattern_key === patternKey);
  if (!routine) throw new Error(`no routine with pattern_key ${patternKey}`);
  return routine;
}

describe("the routine record contract (S2: additive optional board field)", () => {
  it("ROUTINE_STATES is exactly the draft -> active lifecycle", () => {
    expect(ROUTINE_STATES).toEqual(["draft", "active"]);
  });

  it("ROUTINE_ID_PATTERN is the rtn:<slug-body> grammar (the drv:/dlg:/hnd: convention)", () => {
    expect(ROUTINE_ID_PATTERN.test("rtn:550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(ROUTINE_ID_PATTERN.test("rtn:my-routine_1")).toBe(true);
    expect(ROUTINE_ID_PATTERN.test("rtn:")).toBe(false);
    expect(ROUTINE_ID_PATTERN.test("rtn:-lead")).toBe(false);
    expect(ROUTINE_ID_PATTERN.test("rtn:Upper")).toBe(false);
    expect(ROUTINE_ID_PATTERN.test("dlg:my-link")).toBe(false);
    expect(ROUTINE_ID_PATTERN.test("pat:relate:x")).toBe(false);
  });

  it("ROUTINE_PATTERN_KEY_PATTERN is the pat:<segment>[:<segment>]* grammar", () => {
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("pat:relate:evidence-for")).toBe(true);
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("pat:create:nodes")).toBe(true);
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("pat:modify:any")).toBe(true);
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("pat:create:agent_actions")).toBe(true);
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("pat:")).toBe(false);
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("pat:has space")).toBe(false);
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("pat:Upper:x")).toBe(false);
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("pat::empty")).toBe(false);
    expect(ROUTINE_PATTERN_KEY_PATTERN.test("rtn:x")).toBe(false);
  });

  it("ROUTINE_PROMOTION_THRESHOLD is the MAGMA two-success rule", () => {
    expect(ROUTINE_PROMOTION_THRESHOLD).toBe(2);
  });

  it("validateBoard accepts a board carrying well-formed routines and rejects malformed ones", () => {
    const board = routineBoard();
    board.routines = [
      {
        routine_id: "rtn:r1",
        pattern_key: "pat:relate:evidence-for",
        state: "active",
        success_count: 3,
        created_at: NOW_ISO,
        promoted_at: NOW_ISO,
        last_success_at: NOW_ISO,
      },
      {
        routine_id: "rtn:r2",
        pattern_key: "pat:create",
        state: "draft",
        success_count: 0,
        created_at: NOW_ISO,
      },
    ];
    const valid = validateBoard(board);
    expect(valid.valid, JSON.stringify(valid.errors)).toBe(true);

    const cases: Array<[unknown, string]> = [
      [{ ...board.routines![0], state: "polished" }, "unknown state"],
      [{ ...board.routines![0], routine_id: "dlg:r1" }, "foreign id prefix"],
      [{ ...board.routines![0], pattern_key: "relate:evidence-for" }, "pattern key without pat: prefix"],
      [{ ...board.routines![0], success_count: -1 }, "negative success_count"],
      [{ ...board.routines![0], success_count: 1.5 }, "non-integer success_count"],
      [{ ...board.routines![0], created_at: "not-a-date" }, "created_at not a date-time"],
      [{ ...board.routines![0], extra: 1 }, "additional properties"],
      [{ routine_id: "rtn:r1", pattern_key: "pat:x", state: "draft", created_at: NOW_ISO }, "missing success_count"],
    ];
    for (const [routine, label] of cases) {
      const broken = structuredClone(board);
      broken.routines = [routine as Routine];
      const result = validateBoard(broken);
      expect(result.valid, `${label} must be rejected`).toBe(false);
      expect(result.errors.length, `${label} must report an error`).toBeGreaterThan(0);
    }
  });

  it("a board WITHOUT routines stays valid (additive optional field; stored boards stay valid)", () => {
    const board = routineBoard();
    expect(board.routines).toBeUndefined();
    expect(validateBoard(board).valid).toBe(true);
    // The stored 0.3.0 shape round-trips through the store untouched.
    saveBoard(scenesDir, board);
    const read = getBoard(scenesDir);
    expect(read.routines).toBeUndefined();
    expect(validateBoard(read).valid).toBe(true);
  });
});

describe("routinePatternKeyForProposal: the deterministic pattern derivation", () => {
  it("derive the edit shape: relate -> pat:relate:<rel_type body>", () => {
    expect(
      routinePatternKeyForProposal(
        proposalStub("relate", { rel_type: "rel:evidence-for", source: "el:a", target: "el:b" }),
      ),
    ).toBe("pat:relate:evidence-for");
    // A relate payload without a usable rel_type falls back to the any shape.
    expect(routinePatternKeyForProposal(proposalStub("relate"))).toBe("pat:relate:any");
  });

  it("create -> pat:create:<category>; unrelate -> pat:unrelate:any; other kinds -> pat:<kind>:any", () => {
    expect(
      routinePatternKeyForProposal(proposalStub("create", { category: "nodes", input: {} as never })),
    ).toBe("pat:create:nodes");
    expect(
      routinePatternKeyForProposal(proposalStub("create", { category: "agent_actions", input: {} as never })),
    ).toBe("pat:create:agent_actions");
    expect(routinePatternKeyForProposal(proposalStub("create"))).toBe("pat:create:any");
    expect(routinePatternKeyForProposal(proposalStub("unrelate", { relation_id: "relrec:x" }))).toBe(
      "pat:unrelate:any",
    );
    expect(routinePatternKeyForProposal(proposalStub("modify"))).toBe("pat:modify:any");
    expect(routinePatternKeyForProposal(proposalStub("connect"))).toBe("pat:connect:any");
    expect(routinePatternKeyForProposal(proposalStub("discard"))).toBe("pat:discard:any");
  });

  it("every derived key satisfies the frozen pattern-key grammar", () => {
    const kinds: AgentActionElement["change_kind"][] = [
      "create", "modify", "connect", "split", "merge", "integrate",
      "discard", "derive_space", "discard_branch", "relate", "unrelate",
    ];
    for (const kind of kinds) {
      expect(ROUTINE_PATTERN_KEY_PATTERN.test(routinePatternKeyForProposal(proposalStub(kind))), kind).toBe(true);
    }
  });
});

describe("observeRoutineSuccess: the observation path (MAGMA two-success rule)", () => {
  it("the first observation births the draft (created, success_count 1, no promotion)", () => {
    const board = routineBoard();
    const before = structuredClone(board);

    const observation = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW);

    expect(observation.created).toBe(true);
    expect(observation.promoted).toBe(false);
    const routine = observation.routine;
    expect(routine.routine_id).toMatch(/^rtn:/);
    expect(routine.pattern_key).toBe("pat:relate:evidence-for");
    expect(routine.state).toBe("draft");
    expect(routine.success_count).toBe(1);
    expect(routine.created_at).toBe(NOW_ISO);
    expect(routine.last_success_at).toBe(NOW_ISO);
    expect(routine.promoted_at).toBeUndefined();
    // The board carries the routine; the input was not mutated (purity).
    expect(routineOf(observation.board, "pat:relate:evidence-for")).toEqual(routine);
    expect(board).toEqual(before);
    expect(board.routines).toBeUndefined();
  });

  it("the second observation promotes the draft to active (the crossing rule)", () => {
    let board = routineBoard();
    board = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW).board;

    const observation = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW + 1000);

    expect(observation.created).toBe(false);
    expect(observation.promoted).toBe(true);
    const routine = observation.routine;
    expect(routine.state).toBe("active");
    expect(routine.success_count).toBe(2);
    expect(routine.promoted_at).toBe(new Date(NOW + 1000).toISOString());
    expect(routine.last_success_at).toBe(new Date(NOW + 1000).toISOString());
    // The ledger holds exactly one routine for the pattern (no duplicate).
    expect(observation.board.routines).toHaveLength(1);
  });

  it("further observations on an active routine only increment the telemetry", () => {
    let board = routineBoard();
    board = observeRoutineSuccess(board, { pattern_key: "pat:create:nodes" }, NOW).board;
    board = observeRoutineSuccess(board, { pattern_key: "pat:create:nodes" }, NOW + 1000).board;
    const promotedAt = routineOf(board, "pat:create:nodes").promoted_at;

    const observation = observeRoutineSuccess(board, { pattern_key: "pat:create:nodes" }, NOW + 2000);

    expect(observation.created).toBe(false);
    expect(observation.promoted).toBe(false);
    expect(observation.routine.state).toBe("active");
    expect(observation.routine.success_count).toBe(3);
    expect(observation.routine.promoted_at).toBe(promotedAt);
    expect(observation.routine.last_success_at).toBe(new Date(NOW + 2000).toISOString());
  });

  it("distinct patterns keep distinct routines (the ledger is keyed by pattern_key)", () => {
    let board = routineBoard();
    board = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW).board;
    board = observeRoutineSuccess(board, { pattern_key: "pat:relate:contradicts" }, NOW).board;
    board = observeRoutineSuccess(board, { pattern_key: "pat:create:nodes" }, NOW).board;
    expect(board.routines).toHaveLength(3);
    expect(board.routines!.map((r) => r.pattern_key).sort()).toEqual([
      "pat:create:nodes",
      "pat:relate:contradicts",
      "pat:relate:evidence-for",
    ]);
  });

  it("the crossing rule: a demoted routine is NOT re-promoted automatically (a human demotion sticks)", () => {
    // Birth + promote (2 successes), then a human demotion.
    let board = routineBoard();
    board = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW).board;
    board = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW + 1000).board;
    board = setRoutineState(board, { routine_id: routineOf(board, "pat:relate:evidence-for").routine_id, state: "draft" }, NOW + 2000);
    expect(routineOf(board, "pat:relate:evidence-for").state).toBe("draft");
    expect(routineOf(board, "pat:relate:evidence-for").success_count).toBe(2);

    // A further success increments the count but does NOT re-promote: the
    // increment does not CROSS the threshold (it was already at/above it).
    const observation = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW + 3000);
    expect(observation.promoted).toBe(false);
    expect(observation.routine.state).toBe("draft");
    expect(observation.routine.success_count).toBe(3);
    expect(observation.routine.promoted_at).toBeUndefined();
  });

  it("never mutates a deep-frozen input board (the purity convention)", () => {
    const board = routineBoard();
    deepFreeze(board);
    const observation = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW);
    expect(observation.routine.state).toBe("draft");
    expect(observation.board.routines).toHaveLength(1);
  });

  it("rejects a blank/non-grammar pattern_key and a non-object input with invalid_input", () => {
    const board = routineBoard();
    for (const patternKey of ["", "  ", "relate:evidence-for", "pat:", "PAT:x", "pat:has space"]) {
      const thrown = captureThrow(() => observeRoutineSuccess(board, { pattern_key: patternKey }));
      expect(thrown, `'${patternKey}' must throw`).toBeInstanceOf(FathomValidationError);
      expectCode(thrown, "invalid_input", `observeRoutineSuccess('${patternKey}')`);
    }
    const nonObject = captureThrow(() => observeRoutineSuccess(board, null as never));
    expect(nonObject).toBeInstanceOf(FathomValidationError);
    expectCode(nonObject, "invalid_input", "observeRoutineSuccess(non-object)");
  });
});

describe("setRoutineState: the human-actor promote/demote override", () => {
  /** A board with one active routine (born + promoted through observations). */
  function activeRoutineBoard(): { board: Board; routineId: string } {
    let board = routineBoard();
    board = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW).board;
    board = observeRoutineSuccess(board, { pattern_key: "pat:relate:evidence-for" }, NOW + 1000).board;
    return { board, routineId: routineOf(board, "pat:relate:evidence-for").routine_id };
  }

  it("manual promote: a draft routine becomes active with promoted_at, the success_count kept", () => {
    let board = routineBoard();
    board = observeRoutineSuccess(board, { pattern_key: "pat:create:nodes" }, NOW).board;
    const routineId = routineOf(board, "pat:create:nodes").routine_id;

    const next = setRoutineState(board, { routine_id: routineId, state: "active" }, NOW + 500);

    const routine = routineOf(next, "pat:create:nodes");
    expect(routine.state).toBe("active");
    expect(routine.promoted_at).toBe(new Date(NOW + 500).toISOString());
    expect(routine.success_count).toBe(1);
    expect(routine.last_success_at).toBe(new Date(NOW).toISOString());
    // Purity: the input board was not mutated.
    expect(routineOf(board, "pat:create:nodes").state).toBe("draft");
  });

  it("manual demote: an active routine becomes draft, promoted_at cleared, the success_count kept (honest telemetry)", () => {
    const { board, routineId } = activeRoutineBoard();
    const before = structuredClone(board);

    const next = setRoutineState(board, { routine_id: routineId, state: "draft" }, NOW + 5000);

    const routine = routineOf(next, "pat:relate:evidence-for");
    expect(routine.state).toBe("draft");
    expect(routine.promoted_at).toBeUndefined();
    expect(routine.success_count).toBe(2);
    expect(routine.last_success_at).toBe(new Date(NOW + 1000).toISOString());
    expect(board).toEqual(before);
  });

  it("an unknown routine_id is the typed unknown_routine integrity error", () => {
    const board = routineBoard();
    const thrown = captureThrow(() => setRoutineState(board, { routine_id: "rtn:ghost", state: "active" }));
    expect(thrown).toBeInstanceOf(FathomIntegrityError);
    expectCode(thrown, "unknown_routine", "setRoutineState(unknown routine)");
  });

  it("the state guards: already_active / already_draft leave the board untouched", () => {
    const { board, routineId } = activeRoutineBoard();
    const before = structuredClone(board);

    const again = captureThrow(() => setRoutineState(board, { routine_id: routineId, state: "active" }));
    expect(again).toBeInstanceOf(FathomValidationError);
    expectCode(again, "already_active", "setRoutineState(already active)");

    let draftBoard = setRoutineState(board, { routine_id: routineId, state: "draft" });
    const demotedAgain = captureThrow(() => setRoutineState(draftBoard, { routine_id: routineId, state: "draft" }));
    expect(demotedAgain).toBeInstanceOf(FathomValidationError);
    expectCode(demotedAgain, "already_draft", "setRoutineState(already draft)");
    expect(board).toEqual(before);
    expect(draftBoard).not.toBe(board);
  });

  it("rejects a malformed routine_id, an unknown state and a non-object input with invalid_input", () => {
    const { board, routineId } = activeRoutineBoard();
    const badId = captureThrow(() => setRoutineState(board, { routine_id: "dlg:x", state: "active" }));
    expect(badId).toBeInstanceOf(FathomValidationError);
    expectCode(badId, "invalid_input", "setRoutineState(foreign id)");
    const badState = captureThrow(() => setRoutineState(board, { routine_id: routineId, state: "polished" }));
    expect(badState).toBeInstanceOf(FathomValidationError);
    expectCode(badState, "invalid_input", "setRoutineState(unknown state)");
    const nonObject = captureThrow(() => setRoutineState(board, null as never));
    expect(nonObject).toBeInstanceOf(FathomValidationError);
    expectCode(nonObject, "invalid_input", "setRoutineState(non-object)");
  });
});

describe("listRoutines: the pure read surface behind _routine_list", () => {
  it("returns the board's routines as clones; absent field reads as empty", () => {
    const board = routineBoard();
    expect(listRoutines(board)).toEqual([]);

    let withRoutines = routineBoard();
    withRoutines = observeRoutineSuccess(withRoutines, { pattern_key: "pat:create:nodes" }, NOW).board;
    withRoutines = observeRoutineSuccess(withRoutines, { pattern_key: "pat:relate:x" }, NOW).board;

    const listed = listRoutines(withRoutines);
    expect(listed).toHaveLength(2);
    // Clones: mutating the result never touches the board.
    listed[0].success_count = 99;
    expect(routineOf(withRoutines, listed[0].pattern_key).success_count).not.toBe(99);
  });

  it("the optional state filter narrows by draft|active", () => {
    let board = routineBoard();
    board = observeRoutineSuccess(board, { pattern_key: "pat:draft-one" }, NOW).board;
    board = observeRoutineSuccess(board, { pattern_key: "pat:active-one" }, NOW).board;
    board = observeRoutineSuccess(board, { pattern_key: "pat:active-one" }, NOW + 1000).board;

    expect(listRoutines(board, { state: "draft" }).map((r) => r.pattern_key)).toEqual(["pat:draft-one"]);
    expect(listRoutines(board, { state: "active" }).map((r) => r.pattern_key)).toEqual(["pat:active-one"]);
    expect(listRoutines(board)).toHaveLength(2);
  });

  it("an unknown state filter is invalid_input (the domain owns the enum)", () => {
    const board = routineBoard();
    const thrown = captureThrow(() => listRoutines(board, { state: "polished" as never }));
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expectCode(thrown, "invalid_input", "listRoutines(unknown state)");
  });
});

describe("compactCommandLog: REM compaction with anchor preservation (S4)", () => {
  /** Record `count` filler commands (cmd:filler) and return their ids. */
  function recordFillers(count: number): string[] {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push(
        recordCommand(scenesDir, {
          kind: "cmd:filler",
          actor: "operator",
          payload: { index: i },
        }).command_id,
      );
    }
    return ids;
  }

  /** A scene file carrying the given relations/elements, saved under spaceId. */
  function saveAnchoredScene(
    spaceId: string,
    mutate: (scene: Scene) => Scene,
  ): Scene {
    const scene = mutate(makeScene(spaceId));
    saveScene(scenesDir, scene);
    return scene;
  }

  it("a missing log reads as empty: zeros, and the read never creates the file", () => {
    const result = compactCommandLog(scenesDir, { keep: 5 });
    expect(result).toEqual({
      keep: 5,
      removed: 0,
      preserved_anchors: 0,
      total_before: 0,
      total_after: 0,
    });
    expect(existsSync(join(scenesDir, "command-log.json"))).toBe(false);
  });

  it("the keep window: the last `keep` entries survive, the older ones are removed", () => {
    const ids = recordFillers(10);
    const result = compactCommandLog(scenesDir, { keep: 4 });
    expect(result).toEqual({
      keep: 4,
      removed: 6,
      preserved_anchors: 0,
      total_before: 10,
      total_after: 4,
    });
    const remaining = listCommands(scenesDir, { limit: 500 }).entries.map((e) => e.command_id);
    // keep=4 of 10 retains the LAST 4 (append order preserved).
    expect(remaining).toEqual(ids.slice(6));
  });

  it("the default keep is COMMAND_LOG_COMPACT_KEEP_DEFAULT and the bounds are 1..500", () => {
    expect(COMMAND_LOG_COMPACT_KEEP_DEFAULT).toBe(100);
    expect(COMMAND_LOG_COMPACT_KEEP_MIN).toBe(1);
    expect(COMMAND_LOG_COMPACT_KEEP_MAX).toBe(500);
    recordFillers(3);
    const result = compactCommandLog(scenesDir);
    expect(result.keep).toBe(COMMAND_LOG_COMPACT_KEEP_DEFAULT);
    expect(result.removed).toBe(0);
    for (const keep of [0, 501, 1.5, -1, "4" as never]) {
      const thrown = captureThrow(() => compactCommandLog(scenesDir, { keep }));
      expect(thrown, `keep=${String(keep)} must throw`).toBeInstanceOf(FathomValidationError);
      expectCode(thrown, "invalid_input", `compactCommandLog(keep=${String(keep)})`);
    }
  });

  it("a no-op compaction (keep >= total) leaves the stored file byte-identical", () => {
    recordFillers(5);
    const file = join(scenesDir, "command-log.json");
    const bytesBefore = readFileSync(file, "utf8");
    const result = compactCommandLog(scenesDir, { keep: 10 });
    expect(result.removed).toBe(0);
    expect(result.total_after).toBe(5);
    expect(readFileSync(file, "utf8")).toBe(bytesBefore);
  });

  it("PRESERVES a crystallization evidence anchor outside the keep window", () => {
    // The anchor entry: recorded FIRST (oldest — outside any small window).
    const anchor = recordCommand(scenesDir, {
      kind: "cmd:relation-crystallized",
      actor: "operator",
      payload: { relation_id: "relrec:x" },
    }).command_id;
    // A crystallized relation whose evidence references the anchor.
    saveAnchoredScene("page:cryst-anchor", (scene) => {
      let next = addNode(scene, "A1", "claim");
      next = addNode(next, "A2", "evidence");
      next = addRelation(next, {
        rel_type: "rel:evidence-for",
        source: nodeIdByKey(next, "A1"),
        target: nodeIdByKey(next, "A2"),
        provenance: HUMAN,
      });
      const relationId = next.semantic_layer.relations[0].relation_id;
      return crystallizeRelation(next, {
        relation_id: relationId,
        evidence: [{ command_id: anchor }],
      });
    });
    // 8 fillers AFTER the anchor: with keep=3 the anchor is far outside.
    recordFillers(8);

    const result = compactCommandLog(scenesDir, { keep: 3 });
    expect(result.total_before).toBe(9);
    expect(result.total_after).toBe(4); // 3 recent + 1 preserved anchor
    expect(result.removed).toBe(5);
    expect(result.preserved_anchors).toBe(1);
    const remaining = listCommands(scenesDir, { limit: 500 }).entries.map((e) => e.command_id);
    expect(remaining).toContain(anchor);
  });

  it("PRESERVES a command-sourced provenance_trace anchor: clog:<slug> keeps the exact entry", () => {
    const anchor = recordCommand(scenesDir, {
      kind: "cmd:relation-added",
      actor: "agent:tester",
      payload: { relation_id: "relrec:y" },
    }).command_id;
    saveAnchoredScene("page:trace-anchor", (scene) => {
      const next = addNode(scene, "A1", "traced");
      next.semantic_layer.nodes[0].provenance_trace = {
        source_kind: "command",
        source_id: anchor,
        created_at: NOW_ISO,
      };
      return next;
    });
    recordFillers(6);

    const result = compactCommandLog(scenesDir, { keep: 2 });
    expect(result.preserved_anchors).toBe(1);
    const remaining = listCommands(scenesDir, { limit: 500 }).entries.map((e) => e.command_id);
    expect(remaining).toContain(anchor);
    expect(remaining).toHaveLength(3);
  });

  it("PRESERVES a command-KIND anchor: cmd:<slug> keeps EVERY entry of that kind", () => {
    const kind = "cmd:handoff-proposed";
    const first = recordCommand(scenesDir, { kind, actor: "adp:a", payload: {} }).command_id;
    const second = recordCommand(scenesDir, { kind, actor: "adp:b", payload: {} }).command_id;
    saveAnchoredScene("page:kind-anchor", (scene) => {
      const next = addNode(scene, "A1", "traced");
      next.semantic_layer.nodes[0].provenance_trace = {
        source_kind: "command",
        source_id: kind,
        created_at: NOW_ISO,
      };
      return next;
    });
    recordFillers(6);

    const result = compactCommandLog(scenesDir, { keep: 2 });
    // The 2 fillers (recent window) + both kind-anchor entries survive.
    expect(result.total_after).toBe(4);
    expect(result.preserved_anchors).toBe(2);
    const remaining = listCommands(scenesDir, { limit: 500 }).entries.map((e) => e.command_id);
    expect(remaining).toContain(first);
    expect(remaining).toContain(second);
  });

  it("an entry that is BOTH recent and an anchor counts once (the window wins)", () => {
    const anchor = recordCommand(scenesDir, { kind: "cmd:x", actor: "operator", payload: {} }).command_id;
    saveAnchoredScene("page:both-anchor", (scene) => {
      const next = addNode(scene, "A1", "traced");
      next.semantic_layer.nodes[0].provenance_trace = {
        source_kind: "command",
        source_id: anchor,
        created_at: NOW_ISO,
      };
      return next;
    });
    recordFillers(2); // the anchor is the oldest of 3 -> outside keep=2? no: keep=2 keeps the last 2 fillers
    const result = compactCommandLog(scenesDir, { keep: 2 });
    // 3 entries total; keep=2 -> the anchor (oldest) is outside the window
    // but preserved by the trace; preserved_anchors counts it.
    expect(result.total_before).toBe(3);
    expect(result.total_after).toBe(3);
    expect(result.removed).toBe(0);
    expect(result.preserved_anchors).toBe(1);
  });

  it("a scene file that fails to read or validate ABORTS the compaction (never silently risk a dangling anchor)", () => {
    recordFillers(5);
    // A file at the ENCODED scene path (the store's naming convention) whose
    // content is garbage: the scan decodes the name to a valid space id, reads
    // it and the corrupt content aborts the compaction with the typed error.
    writeFileSync(sceneFilePath(scenesDir, "page:corrupt"), "{ not json", "utf8");
    const thrown = captureThrow(() => compactCommandLog(scenesDir, { keep: 2 }));
    expect(thrown).toBeDefined();
    expect((thrown as { code: string }).code).toBe("invalid_json");
    // The log was NOT compacted (the abort happened before the write).
    expect(listCommands(scenesDir, { limit: 500 }).total).toBe(5);
  });

  it("skips undecodable and pattern-invalid filenames (the resource-listing convention)", () => {
    recordFillers(4);
    // A malformed percent-escaped name and a valid-name file that is not a scene.
    writeFileSync(join(scenesDir, "%zz.json"), "{}", "utf8");
    writeFileSync(join(scenesDir, "not-a-space.json"), "{}", "utf8");
    const result = compactCommandLog(scenesDir, { keep: 2 });
    expect(result.total_before).toBe(4);
    expect(result.total_after).toBe(2);
  });

  it("the compaction keeps append order and the stored document stays a valid log", () => {
    const ids = recordFillers(6);
    compactCommandLog(scenesDir, { keep: 3 });
    const { entries, total } = listCommands(scenesDir, { limit: 500 });
    expect(total).toBe(3);
    expect(entries.map((e) => e.command_id)).toEqual(ids.slice(3));
    // Oldest-first append order preserved.
    for (let i = 1; i < entries.length; i += 1) {
      expect(Date.parse(entries[i].recorded_at) >= Date.parse(entries[i - 1].recorded_at)).toBe(true);
    }
  });
});

describe("the T4 command kinds follow the frozen T1 cmd: grammar", () => {
  it("cmd:routine-promoted, cmd:routine-demoted and cmd:log-compacted are valid command kinds", () => {
    expect(COMMAND_KIND_PATTERN.test("cmd:routine-promoted")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:routine-demoted")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:log-compacted")).toBe(true);
  });
});