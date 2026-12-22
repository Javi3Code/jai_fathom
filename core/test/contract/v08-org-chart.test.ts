/**
 * v0.8 contract: the agent org chart (odd/tasks/fathom-core-v0.8.md T3,
 * S1-S4) — delegation links and handoffs as first-class board state.
 *
 * Covers the pure domain module `core/src/org-chart.ts` and the contract
 * pieces it rides on:
 *
 * - the delegation LINK MODEL: board topology, not scene content — links are
 *   drawn/removed through a human-actor operation (the `_adapter_add`/
 *   `_adapter_remove` convention), NEVER through the proposal flow (the
 *   proposal→decision discipline of ADR 0005 gates scene content and board
 *   design writes; who works with whom is workspace topology, like the
 *   adapter registry itself). A link is
 *   `{ link_id: "dlg:<slug>", from, to, kind?, created_at }` where the
 *   endpoints are adapter ids (`adp:<slug>`) or session ids (`ses:<slug>`)
 *   that must exist on the board.
 * - the handoff MODEL: a handoff of work (scope + goal) between two
 *   adapters/sessions travels as a PROPOSAL — `proposeHandoff` appends a
 *   `pending` record (never a silent write) and only a human decision via
 *   `decideHandoff` reaches a terminal state (`accepted`/`rejected`), the
 *   board-level twin of the results discipline (`recordResult` +
 *   `decideResult`). The lifecycle is recorded in the append-only command
 *   log (`cmd:handoff-proposed` / `cmd:handoff-accepted` /
 *   `cmd:handoff-rejected`, the T1 `cmd:` grammar) by the MCP layer.
 * - S3: board.json gains ADDITIVE OPTIONAL fields only (`delegation_links`,
 *   `handoffs`); the scene schema stays 0.4.0 (no scene changes in this
 *   task) and stored boards without the fields stay valid.
 * - S4: cheap state — counts and records only, no model calls, no new gates
 *   beyond the existing proposal→decision discipline for handoffs.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMMAND_KIND_PATTERN,
  DELEGATION_ENDPOINT_PATTERN,
  DELEGATION_LINK_ID_PATTERN,
  HANDOFF_ID_PATTERN,
  HANDOFF_STATES,
  addAdapter,
  addDelegationLink,
  buildOrgChart,
  createBoard,
  decideHandoff,
  FathomProposalError,
  openSession,
  proposeHandoff,
  removeAdapter,
  removeDelegationLink,
  saveBoard,
  getBoard,
  transitionSession,
  validateBoard,
  FathomIntegrityError,
  FathomValidationError,
  type Board,
  type Handoff,
} from "../../src/index.js";
import { deepFreeze } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v08-org-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Assert the typed error code of an already-caught error (callers pin the class). */
function expectCode(error: unknown, code: string, label: string): void {
  expect((error as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

/**
 * A board with two adapters (adp:alpha, adp:beta) and two sessions over
 * adp:alpha (one running, one requested) in one primary space.
 */
function orgBoard(): { board: Board; alpha: string; beta: string; s1: string; s2: string } {
  let board = createBoard();
  board.spaces.push({ space_id: "page:org", kind: "primary", title: "Org", status: "open" });
  board = addAdapter(board, {
    adapter_id: "adp:alpha",
    kind: "mcp",
    endpoint: "http://127.0.0.1:1",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  board = addAdapter(board, {
    adapter_id: "adp:beta",
    kind: "acp",
    endpoint: "http://127.0.0.1:2",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  const s1 = openSession(board, {
    adapter_id: "adp:alpha",
    originating_space_id: "page:org",
    scope_keys: ["A1"],
    goal: "first",
  });
  board = s1.board;
  const s2 = openSession(board, {
    adapter_id: "adp:alpha",
    originating_space_id: "page:org",
    scope_keys: ["A1"],
    goal: "second",
  });
  board = s2.board;
  return { board, alpha: "adp:alpha", beta: "adp:beta", s1: s1.session.session_id, s2: s2.session.session_id };
}

describe("the org chart grammars (single source, batch_id/command convention)", () => {
  it("link ids, handoff ids and endpoints follow the prefixed-slug convention", () => {
    expect(DELEGATION_LINK_ID_PATTERN.source).toBe("^dlg:[a-z0-9][a-z0-9_-]*$");
    expect(HANDOFF_ID_PATTERN.source).toBe("^hnd:[a-z0-9][a-z0-9_-]*$");
    expect(DELEGATION_ENDPOINT_PATTERN.source).toBe("^(adp|ses):[a-z0-9][a-z0-9_-]*$");
    expect(DELEGATION_LINK_ID_PATTERN.test("dlg:abc-123")).toBe(true);
    expect(DELEGATION_LINK_ID_PATTERN.test("dlg:")).toBe(false);
    expect(DELEGATION_LINK_ID_PATTERN.test("hnd:abc")).toBe(false);
    expect(HANDOFF_ID_PATTERN.test("hnd:abc-123")).toBe(true);
    expect(HANDOFF_ID_PATTERN.test("dlg:abc")).toBe(false);
    expect(DELEGATION_ENDPOINT_PATTERN.test("adp:alpha")).toBe(true);
    expect(DELEGATION_ENDPOINT_PATTERN.test("ses:abc-123")).toBe(true);
    expect(DELEGATION_ENDPOINT_PATTERN.test("el:abc")).toBe(false);
    expect(DELEGATION_ENDPOINT_PATTERN.test("adp:")).toBe(false);
  });

  it("the org chart command kinds follow the frozen T1 cmd: grammar", () => {
    expect(COMMAND_KIND_PATTERN.test("cmd:delegation-added")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:delegation-removed")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:handoff-proposed")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:handoff-accepted")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:handoff-rejected")).toBe(true);
  });

  it("HANDOFF_STATES is the frozen pending/accepted/rejected set", () => {
    expect([...HANDOFF_STATES]).toEqual(["pending", "accepted", "rejected"]);
  });
});

describe("S3: additive optional board fields — stored boards stay valid", () => {
  it("a board without the new fields validates (stored 0.3.0 shape)", () => {
    const board = createBoard();
    expect(board.delegation_links).toBeUndefined();
    expect(board.handoffs).toBeUndefined();
    expect(validateBoard(board).valid).toBe(true);
  });

  it("a board carrying well-formed delegation_links and handoffs validates", () => {
    const { board } = orgBoard();
    const withLinks = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });
    const withHandoff = proposeHandoff(withLinks, {
      from: "adp:alpha",
      to: "adp:beta",
      scope: "the research scope",
      goal: "collect the evidence",
    });
    expect(validateBoard(withHandoff).valid).toBe(true);
    // Round-trip through the store: the fields survive save/get.
    saveBoard(scenesDir, withHandoff);
    const stored = getBoard(scenesDir);
    expect(stored.delegation_links).toHaveLength(1);
    expect(stored.handoffs).toHaveLength(1);
    expect(stored.handoffs![0].state).toBe("pending");
  });

  it("the schema rejects malformed link/handoff records and unknown fields", () => {
    const { board } = orgBoard();
    const base = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });

    // Bad link_id grammar.
    const badLinkId = structuredClone(base);
    badLinkId.delegation_links![0].link_id = "link:abc";
    expect(validateBoard(badLinkId).valid).toBe(false);

    // Bad endpoint grammar on a link.
    const badEndpoint = structuredClone(base);
    badEndpoint.delegation_links![0].from = "el:ghost";
    expect(validateBoard(badEndpoint).valid).toBe(false);

    // Unknown field on a link record (additionalProperties: false).
    const extraField = structuredClone(base);
    (extraField.delegation_links![0] as Record<string, unknown>).weight = 3;
    expect(validateBoard(extraField).valid).toBe(false);

    // Bad handoff state enum.
    const withHandoff = proposeHandoff(base, { from: "adp:alpha", to: "adp:beta", scope: "s", goal: "g" });
    const badState = structuredClone(withHandoff);
    badState.handoffs![0].state = "decided";
    expect(validateBoard(badState).valid).toBe(false);

    // Bad handoff_id grammar.
    const badHandoffId = structuredClone(withHandoff);
    badHandoffId.handoffs![0].handoff_id = "hnd:";
    expect(validateBoard(badHandoffId).valid).toBe(false);
  });
});

describe("addDelegationLink: the human-actor topology operation (pure)", () => {
  it("appends a link with the exact frozen shape and stays pure", () => {
    const { board } = orgBoard();
    const before = structuredClone(board);

    const next = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta", kind: "mentors" });
    expect(next.delegation_links).toHaveLength(1);
    const link = next.delegation_links![0];
    expect(Object.keys(link).sort()).toEqual(["created_at", "from", "kind", "link_id", "to"]);
    expect(link.link_id).toMatch(DELEGATION_LINK_ID_PATTERN);
    expect(link.from).toBe("adp:alpha");
    expect(link.to).toBe("adp:beta");
    expect(link.kind).toBe("mentors");
    expect(Number.isNaN(Date.parse(link.created_at))).toBe(false);
    // Purity: the input board is never mutated; the result is a new board.
    expect(board).toEqual(before);
    expect(next).not.toBe(board);
    expect(validateBoard(next).valid).toBe(true);
  });

  it("omits the optional kind when not provided and trims it when present", () => {
    const { board } = orgBoard();
    const bare = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });
    expect(bare.delegation_links![0].kind).toBeUndefined();
    expect(Object.keys(bare.delegation_links![0]).sort()).toEqual([
      "created_at",
      "from",
      "link_id",
      "to",
    ]);
    const trimmed = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta", kind: "  reviews  " });
    expect(trimmed.delegation_links![0].kind).toBe("reviews");
  });

  it("accepts session endpoints on either side", () => {
    const { board, s1, s2 } = orgBoard();
    const next = addDelegationLink(board, { from: s1, to: s2 });
    expect(next.delegation_links![0].from).toBe(s1);
    expect(next.delegation_links![0].to).toBe(s2);
  });

  it("rejects endpoints outside the grammar with invalid_input, writing nothing", () => {
    const { board } = orgBoard();
    for (const bad of ["el:ghost", "adp:", "ses:", "ADP:x", "operator", "", 42, null]) {
      let caught: unknown;
      try {
        addDelegationLink(board, { from: bad as string, to: "adp:beta" });
      } catch (error) {
        caught = error;
      }
      expect(caught, `from ${String(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_input", `from ${String(bad)}`);
    }
    expect(board.delegation_links).toBeUndefined();
  });

  it("rejects unknown adapter/session endpoints with the existing typed codes", () => {
    const { board } = orgBoard();
    let unknownAdapter: unknown;
    try {
      addDelegationLink(board, { from: "adp:ghost", to: "adp:beta" });
    } catch (error) {
      unknownAdapter = error;
    }
    expect(unknownAdapter).toBeInstanceOf(FathomIntegrityError);
    expectCode(unknownAdapter, "unknown_adapter", "unknown adapter endpoint");

    let unknownSession: unknown;
    try {
      addDelegationLink(board, { from: "ses:ghost", to: "adp:beta" });
    } catch (error) {
      unknownSession = error;
    }
    expect(unknownSession).toBeInstanceOf(FathomIntegrityError);
    expectCode(unknownSession, "unknown_session", "unknown session endpoint");
  });

  it("rejects a self-link and a duplicate (from, to) pair", () => {
    const { board } = orgBoard();
    let self: unknown;
    try {
      addDelegationLink(board, { from: "adp:alpha", to: "adp:alpha" });
    } catch (error) {
      self = error;
    }
    expect(self).toBeInstanceOf(FathomValidationError);
    expectCode(self, "invalid_input", "self-link");

    const linked = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });
    let duplicate: unknown;
    try {
      addDelegationLink(linked, { from: "adp:alpha", to: "adp:beta" });
    } catch (error) {
      duplicate = error;
    }
    expect(duplicate).toBeInstanceOf(FathomValidationError);
    expectCode(duplicate, "duplicate_link", "duplicate (from, to) pair");
    // The reverse direction is different topology: allowed.
    const reverse = addDelegationLink(linked, { from: "adp:beta", to: "adp:alpha" });
    expect(reverse.delegation_links).toHaveLength(2);
  });

  it("rejects a blank kind with invalid_input", () => {
    const { board } = orgBoard();
    let caught: unknown;
    try {
      addDelegationLink(board, { from: "adp:alpha", to: "adp:beta", kind: "   " });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FathomValidationError);
    expectCode(caught, "invalid_input", "blank kind");
  });

  it("never mutates a deep-frozen input board (purity by construction)", () => {
    const { board } = orgBoard();
    const frozen = deepFreeze(board);
    expect(() => addDelegationLink(frozen, { from: "adp:alpha", to: "adp:beta" })).not.toThrow();
  });
});

describe("removeDelegationLink: the human-actor topology operation (pure)", () => {
  it("removes the link by id, refuses unknown ids with unknown_link and stays pure", () => {
    const { board } = orgBoard();
    const linked = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });
    const linkId = linked.delegation_links![0].link_id;
    const before = structuredClone(linked);

    const next = removeDelegationLink(linked, linkId);
    expect(next.delegation_links).toEqual([]);
    expect(linked).toEqual(before);
    expect(next).not.toBe(linked);

    let caught: unknown;
    try {
      removeDelegationLink(next, linkId);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FathomIntegrityError);
    expectCode(caught, "unknown_link", "removing an already-removed link");
    for (const bad of ["", "  ", 42, null]) {
      let badCaught: unknown;
      try {
        removeDelegationLink(next, bad as never);
      } catch (error) {
        badCaught = error;
      }
      expect(badCaught, `link_id ${String(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(badCaught, "invalid_input", `link_id ${String(bad)}`);
    }
  });
});

describe("proposeHandoff: handoffs travel as proposals (never a silent write)", () => {
  it("appends a pending handoff with the exact frozen shape and stays pure", () => {
    const { board } = orgBoard();
    const before = structuredClone(board);

    const next = proposeHandoff(board, {
      from: "adp:alpha",
      to: "adp:beta",
      scope: "the research scope",
      goal: "collect the evidence",
    });
    expect(next.handoffs).toHaveLength(1);
    const handoff = next.handoffs![0];
    expect(Object.keys(handoff).sort()).toEqual([
      "from",
      "goal",
      "handoff_id",
      "proposed_at",
      "scope",
      "state",
      "to",
    ]);
    expect(handoff.handoff_id).toMatch(HANDOFF_ID_PATTERN);
    expect(handoff.from).toBe("adp:alpha");
    expect(handoff.to).toBe("adp:beta");
    expect(handoff.scope).toBe("the research scope");
    expect(handoff.goal).toBe("collect the evidence");
    // Pending is the draft side: only a human decision reaches a terminal state.
    expect(handoff.state).toBe("pending");
    expect(handoff.decided_at).toBeUndefined();
    expect(handoff.decision).toBeUndefined();
    expect(Number.isNaN(Date.parse(handoff.proposed_at))).toBe(false);
    expect(board).toEqual(before);
    expect(next).not.toBe(board);
    expect(validateBoard(next).valid).toBe(true);
  });

  it("accepts session endpoints on either side and trims scope/goal", () => {
    const { board, s1 } = orgBoard();
    const next = proposeHandoff(board, { from: s1, to: "adp:beta", scope: "  s  ", goal: "  g  " });
    expect(next.handoffs![0].from).toBe(s1);
    expect(next.handoffs![0].scope).toBe("s");
    expect(next.handoffs![0].goal).toBe("g");
  });

  it("rejects endpoints outside the grammar or unknown with the typed codes", () => {
    const { board } = orgBoard();
    let badGrammar: unknown;
    try {
      proposeHandoff(board, { from: "el:ghost", to: "adp:beta", scope: "s", goal: "g" });
    } catch (error) {
      badGrammar = error;
    }
    expect(badGrammar).toBeInstanceOf(FathomValidationError);
    expectCode(badGrammar, "invalid_input", "endpoint grammar");

    let unknown: unknown;
    try {
      proposeHandoff(board, { from: "adp:ghost", to: "adp:beta", scope: "s", goal: "g" });
    } catch (error) {
      unknown = error;
    }
    expect(unknown).toBeInstanceOf(FathomIntegrityError);
    expectCode(unknown, "unknown_adapter", "unknown from endpoint");

    let unknownTo: unknown;
    try {
      proposeHandoff(board, { from: "adp:alpha", to: "ses:ghost", scope: "s", goal: "g" });
    } catch (error) {
      unknownTo = error;
    }
    expect(unknownTo).toBeInstanceOf(FathomIntegrityError);
    expectCode(unknownTo, "unknown_session", "unknown to endpoint");
  });

  it("rejects a self-handoff with invalid_input", () => {
    const { board } = orgBoard();
    let caught: unknown;
    try {
      proposeHandoff(board, { from: "adp:alpha", to: "adp:alpha", scope: "s", goal: "g" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FathomValidationError);
    expectCode(caught, "invalid_input", "self-handoff");
  });

  it("bounds scope and goal at 2000 code points (the steering-instruction convention)", () => {
    const { board } = orgBoard();
    // 2000 code points pass; 2001 fail (invalid_input, board untouched).
    const ok = proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: "s".repeat(2000), goal: "g".repeat(2000) });
    expect(ok.handoffs).toHaveLength(1);
    for (const bad of ["x".repeat(2001), "   ", ""]) {
      let caught: unknown;
      try {
        proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: bad, goal: "g" });
      } catch (error) {
        caught = error;
      }
      expect(caught, `scope ${String(bad).slice(0, 10)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_input", `scope ${String(bad).slice(0, 10)}`);
    }
    let goalCaught: unknown;
    try {
      proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: "s", goal: "y".repeat(2001) });
    } catch (error) {
      goalCaught = error;
    }
    expect(goalCaught).toBeInstanceOf(FathomValidationError);
    expectCode(goalCaught, "invalid_input", "over-bound goal");
    expect(board.handoffs).toBeUndefined();
  });

  it("allows several pending handoffs between the same pair (events, not topology)", () => {
    const { board } = orgBoard();
    const first = proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: "s1", goal: "g1" });
    const second = proposeHandoff(first, { from: "adp:alpha", to: "adp:beta", scope: "s2", goal: "g2" });
    expect(second.handoffs).toHaveLength(2);
  });
});

describe("decideHandoff: the human decision is the only terminal path", () => {
  /** Propose a handoff and return the board CARRYING it plus its record. */
  function pendingHandoff(board: Board): { board: Board; handoff: Handoff } {
    const next = proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: "s", goal: "g" });
    return { board: next, handoff: next.handoffs![0] };
  }

  it("an accepted decision records the handoff with the human decision", () => {
    const { board } = orgBoard();
    const pending = pendingHandoff(board);
    const next = decideHandoff(pending.board, {
      handoff_id: pending.handoff.handoff_id,
      outcome: "accepted",
      actor: "operator",
      rationale: "beta owns this",
    });
    const decided = next.handoffs![0];
    expect(decided.state).toBe("accepted");
    expect(decided.decision).toBeDefined();
    expect(decided.decision!.actor).toBe("operator");
    expect(decided.decision!.rationale).toBe("beta owns this");
    expect(Number.isNaN(Date.parse(decided.decided_at!))).toBe(false);
    expect(validateBoard(next).valid).toBe(true);
  });

  it("a rejected decision records the decision and leaves the design untouched", () => {
    const { board } = orgBoard();
    const pending = pendingHandoff(board);
    const next = decideHandoff(pending.board, {
      handoff_id: pending.handoff.handoff_id,
      outcome: "rejected",
      actor: "operator",
    });
    const decided = next.handoffs![0];
    expect(decided.state).toBe("rejected");
    expect(decided.decision!.actor).toBe("operator");
    expect(decided.decision!.rationale).toBeUndefined();
    // No board topology changed: the handoff record is the only effect.
    expect(next.delegation_links).toBeUndefined();
  });

  it("refuses an already-decided handoff with already_decided and unknown ids with unknown_handoff", () => {
    const { board } = orgBoard();
    const pending = pendingHandoff(board);
    const decided = decideHandoff(pending.board, {
      handoff_id: pending.handoff.handoff_id,
      outcome: "accepted",
      actor: "operator",
    });

    let again: unknown;
    try {
      decideHandoff(decided, { handoff_id: pending.handoff.handoff_id, outcome: "rejected", actor: "operator" });
    } catch (error) {
      again = error;
    }
    expect(again).toBeInstanceOf(FathomProposalError);
    expectCode(again, "already_decided", "re-deciding a decided handoff");

    let unknown: unknown;
    try {
      decideHandoff(board, { handoff_id: "hnd:ghost", outcome: "accepted", actor: "operator" });
    } catch (error) {
      unknown = error;
    }
    // The decideResult convention: unknown ids carry the proposal-class error.
    expect(unknown).toBeInstanceOf(FathomProposalError);
    expectCode(unknown, "unknown_handoff", "unknown handoff id");
  });

  it("rejects an invalid outcome with invalid_outcome and a blank actor with invalid_actor", () => {
    const { board } = orgBoard();
    const pending = pendingHandoff(board);
    // The decideResult precedence: outcome/actor are validated BEFORE the
    // lookup, and both carry the proposal-class error codes.
    let badOutcome: unknown;
    try {
      decideHandoff(pending.board, { handoff_id: pending.handoff.handoff_id, outcome: "modified" as never, actor: "operator" });
    } catch (error) {
      badOutcome = error;
    }
    expect(badOutcome).toBeInstanceOf(FathomProposalError);
    expectCode(badOutcome, "invalid_outcome", "invalid outcome");

    let badActor: unknown;
    try {
      decideHandoff(pending.board, { handoff_id: pending.handoff.handoff_id, outcome: "accepted", actor: "  " });
    } catch (error) {
      badActor = error;
    }
    expect(badActor).toBeInstanceOf(FathomProposalError);
    expectCode(badActor, "invalid_actor", "blank actor");
  });
});

describe("removeAdapter cascade: org chart traces never dangle (INV-09 spirit)", () => {
  it("removes the adapter's delegation links and pending handoffs, keeps decided handoffs and sessions", () => {
    const { board } = orgBoard();
    let next = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });
    next = addDelegationLink(next, { from: "adp:beta", to: "adp:alpha" });
    const pending = proposeHandoff(next, { from: "adp:alpha", to: "adp:beta", scope: "s", goal: "g" });
    const decided = decideHandoff(pending, {
      handoff_id: pending.handoffs![0].handoff_id,
      outcome: "accepted",
      actor: "operator",
    });

    const stripped = removeAdapter(decided, "adp:alpha");
    // Topology touching the removed adapter is gone (both directions).
    expect(stripped.delegation_links).toEqual([]);
    // The pending handoff (a live directive) is gone; the decided record stays.
    expect(stripped.handoffs).toHaveLength(1);
    expect(stripped.handoffs![0].state).toBe("accepted");
    // Past sessions are never orphaned (INV-09): they keep their snapshot.
    expect(stripped.work_sessions).toHaveLength(2);
    expect(stripped.harness_adapters.map((a) => a.adapter_id)).toEqual(["adp:beta"]);
    expect(validateBoard(stripped).valid).toBe(true);
  });

  it("removing an adapter without org chart traces leaves the board content intact", () => {
    const { board } = orgBoard();
    const stripped = removeAdapter(board, "adp:beta");
    expect(stripped.delegation_links).toBeUndefined();
    expect(stripped.handoffs).toBeUndefined();
    expect(stripped.harness_adapters).toHaveLength(1);
  });
});

describe("buildOrgChart: the team view (pure read, cheap telemetry)", () => {
  it("renders one member per adapter and session with links, handoffs and states", () => {
    const { board, alpha, beta, s1, s2 } = orgBoard();
    let next = addDelegationLink(board, { from: alpha, to: beta });
    next = addDelegationLink(next, { from: s1, to: beta });
    const withHandoff = proposeHandoff(next, { from: alpha, to: beta, scope: "s", goal: "g" });
    const decided = decideHandoff(withHandoff, {
      handoff_id: withHandoff.handoffs![0].handoff_id,
      outcome: "accepted",
      actor: "operator",
    });

    const chart = buildOrgChart(decided);
    expect(chart.members.map((m) => m.member_id)).toEqual([alpha, beta, s1, s2]);
    const alphaMember = chart.members.find((m) => m.member_id === alpha)!;
    const betaMember = chart.members.find((m) => m.member_id === beta)!;
    const s1Member = chart.members.find((m) => m.member_id === s1)!;
    const s2Member = chart.members.find((m) => m.member_id === s2)!;

    // Adapters: active session count, links in/out, handoffs in/out.
    expect(alphaMember.member_kind).toBe("adapter");
    expect(alphaMember.active_sessions).toBe(2); // s1 + s2 are both over adp:alpha
    expect(alphaMember.delegation_links_out).toBe(1); // alpha -> beta
    expect(alphaMember.delegation_links_in).toBe(0);
    expect(alphaMember.pending_handoffs_out).toBe(0);
    expect(alphaMember.decided_handoffs_out).toBe(1); // the accepted alpha -> beta handoff
    expect(alphaMember.state).toBeUndefined();

    expect(betaMember.delegation_links_in).toBe(2); // alpha -> beta and s1 -> beta
    expect(betaMember.delegation_links_out).toBe(0);
    expect(betaMember.decided_handoffs_in).toBe(1);
    expect(betaMember.pending_handoffs_in).toBe(0);

    // Sessions: their state, not an active-session count.
    expect(s1Member.member_kind).toBe("session");
    expect(s1Member.state).toBe("requested");
    expect(s1Member.active_sessions).toBeUndefined();
    expect(s1Member.delegation_links_out).toBe(1); // s1 -> beta
    expect(s2Member.state).toBe("requested");
    expect(s2Member.delegation_links_in).toBe(0);

    // Board-level totals.
    expect(chart.totals).toEqual({
      members: 4,
      adapters: 2,
      sessions: 2,
      delegation_links: 2,
      pending_handoffs: 0,
      decided_handoffs: 1,
    });
  });

  it("counts pending handoffs on the draft side and terminal sessions out of active_sessions", () => {
    const { board, alpha, beta, s1 } = orgBoard();
    // s1 -> completed (terminal): not an active session of adp:alpha.
    const running = transitionSession(board, s1, "running");
    const completed = transitionSession(running, s1, "completed");
    const withPending = proposeHandoff(completed, { from: alpha, to: beta, scope: "s", goal: "g" });

    const chart = buildOrgChart(withPending);
    const alphaMember = chart.members.find((m) => m.member_id === alpha)!;
    expect(alphaMember.active_sessions).toBe(1); // only s2 (requested) is active
    expect(alphaMember.pending_handoffs_out).toBe(1);
    expect(chart.totals.pending_handoffs).toBe(1);
    expect(chart.totals.decided_handoffs).toBe(0);
    const s1Member = chart.members.find((m) => m.member_id === s1)!;
    expect(s1Member.state).toBe("completed");
  });

  it("renders an empty chart for a board without org chart state", () => {
    const chart = buildOrgChart(createBoard());
    expect(chart.members).toEqual([]);
    expect(chart.totals).toEqual({
      members: 0,
      adapters: 0,
      sessions: 0,
      delegation_links: 0,
      pending_handoffs: 0,
      decided_handoffs: 0,
    });
  });

  it("is a pure read: the board is never mutated", () => {
    const { board } = orgBoard();
    const before = structuredClone(board);
    buildOrgChart(board);
    expect(board).toEqual(before);
  });
});