/**
 * v0.10 T4 contract: telemetry correctness & determinism
 * (odd/tasks/fathom-core-v0.10.md T4, S4) — E6, E7, D7.
 *
 * Every fix is pinned here test-first (RED observed before the fix landed):
 *
 * - E6 (org chart totals vs member rows after the `removeAdapter` cascade):
 *   `buildOrgChart` computed the board totals from the RAW collections while
 *   the member rows count only records touching living members — after a
 *   cascade the totals kept counting decided handoffs whose endpoints were
 *   removed (the cascade keeps decided handoffs as historical records), so
 *   `totals.decided_handoffs` exceeded the sum of the member rows. The fix
 *   is attribution: a delegation link or handoff is counted in the team view
 *   (member rows AND totals) only when BOTH endpoints are living members, so
 *   the totals equal the sum of the member rows by construction. Links and
 *   pending handoffs are always fully attributable after a cascade (the
 *   cascade removes them; sessions are never removed), so the effective
 *   change is confined to decided handoffs with a removed endpoint — the
 *   records stay on the board (history) and in the command log (audit), the
 *   team view just stops counting them. Pinned: after a cascade that removes
 *   links and pending handoffs, every total equals the sum of the member
 *   rows (in AND out side), and the pre-cascade reconciliation is pinned as
 *   the preserved behavior.
 * - E7 (`buildEventBatch` `batched`+`high`): the `batched_summaries` filter
 *   (`state === "batched" && severity !== "high"`) and the `batched_low` /
 *   `batched_medium` counters exclude a `batched` event with `high` severity
 *   — a state UNREACHABLE through any MCP path: high events are born `open`
 *   (the birth routing in `publishEvent`), no tool transitions an event to
 *   `batched` or changes a stored severity (the only transitions are
 *   `batched` -> `expired` via the lazy sweep and `open`/`batched` ->
 *   `actioned` via `_event_action`), and no MCP tool writes `board.events`
 *   directly — only a manual board.json edit could produce the combination.
 *   Per the v0.10 T4 evaluation this is a DOCUMENTED DROP (a code comment at
 *   the counter site), not a counter fix for a state users cannot produce.
 *   Pinned: the reachable-state invariant — the counters partition the board
 *   (`total` == the five state/severity counters) and high events are born
 *   `open`, never batched.
 * - D7 (`_proposal_decide` provenance diff carve-out): the decision stamps
 *   the proposal trace on every element it created or modified (new ids and
 *   changed `updated_at`); the decided proposal's OWN record must not appear
 *   as a changed element of its own decision diff — it keeps the trace
 *   `_scene_propose` stamped at proposal time (a session origin stamps the
 *   session; any other origin the self-anchored proposal). The behavior was
 *   ALREADY correct in the current code (`decideProposal` never touches the
 *   proposal record's `updated_at`, so the diff guard excludes the record —
 *   the pin passes against the pre-fix code; no RED is observable), but the
 *   exclusion was implicit. The fix makes it explicit: the diff skips the
 *   decided proposal's own record (the carve-out), hardening the documented
 *   invariant. Pinned through the MCP path: a session-origin proposal keeps
 *   its session trace through an accepted decision while the created element
 *   carries the proposal trace; a non-session origin keeps its self-anchored
 *   trace byte-identical (the `created_at` never changes).
 *
 * S4 discipline: the ADR 0005 proposal→decision gate is untouched; the frozen
 * 40-tool surface keeps exact input properties and annotations (no tool
 * input/output shape changes here — the org_chart dimension keeps its exact
 * keys; only the counting rule inside it is reconciled).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
// sweepExpired is exported from events.ts (the v0.10 T3 B5 single-sourcing)
// but not re-exported from the barrel; the test imports the canonical sweep
// directly (the internal-module import convention of the v0.10 suites).
import { sweepExpired } from "../../src/events.js";
import {
  EVENT_TTL_BATCHED_MS,
  addAdapter,
  addDelegationLink,
  addElement,
  actionEvent,
  buildEventBatch,
  buildOrgChart,
  createBoard,
  createPrimarySpace,
  createScene,
  decideHandoff,
  getScene,
  openSession,
  proposeHandoff,
  publishEvent,
  removeAdapter,
  saveBoard,
  saveScene,
  type Board,
  type Handoff,
  type Scene,
} from "../../src/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

/** A valid `create` proposal payload (the _scene_propose shape). */
const CREATE_PAYLOAD = {
  category: "nodes",
  input: {
    semantic_type: "concept",
    title: "Proposed node",
    provenance: HUMAN,
    key: "B1",
  },
} as const;

// ---------------------------------------------------------------------------
// MCP harness (the v010-guards.test.ts pattern: in-memory transport, one
// server+client per test over a fresh temp scenesDir) — used by the D7 pins.
// ---------------------------------------------------------------------------
let scenesDir: string;
let server: McpServer;
let client: Client;

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function textOf(result: CallToolResult): string {
  return (result.content as Array<{ type: string; text?: string }>)
    .map((part) => part.text ?? "")
    .join("\n");
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

beforeEach(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v010-telemetry-"));
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v010-telemetry", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Seed a board with one primary space and one adapter. */
function seedBoard(spaceId = "page:telemetry"): Board {
  let board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Telemetry", status: "open" });
  board = addAdapter(board, {
    adapter_id: "adp:alpha",
    kind: "mcp",
    endpoint: "http://127.0.0.1:1",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  saveBoard(scenesDir, board);
  return board;
}

/** Seed a scene with one keyed node. */
function seedScene(spaceId = "page:telemetry"): Scene {
  const scene = addElement(createScene(spaceId), "nodes", {
    semantic_type: "concept",
    title: "Captura A1",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
  return scene;
}

// ---------------------------------------------------------------------------
// E6: the org chart totals reconcile with the member rows after the cascade.
// ---------------------------------------------------------------------------

/** The last handoff of a board (the mutation helpers append). */
function lastHandoff(board: Board): Handoff {
  return board.handoffs![board.handoffs!.length - 1];
}

function sumBy<T>(rows: T[], pick: (row: T) => number): number {
  return rows.reduce((acc, row) => acc + pick(row), 0);
}

/**
 * A board with two adapters, one session over `adp:alpha`, links and handoffs
 * in every state — built so the `removeAdapter(adp:alpha)` cascade removes
 * links and a pending handoff while decided handoffs (attributable and
 * non-attributable) survive.
 */
function orgBoardWithTraces(): Board {
  let board = createBoard();
  board = createPrimarySpace(board, { space_id: "page:telemetry", title: "Telemetry" });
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
    kind: "mcp",
    endpoint: "http://127.0.0.1:2",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  const seed = addElement(createScene("page:telemetry"), "nodes", {
    semantic_type: "concept",
    title: "Seed",
    provenance: HUMAN,
    key: "A1",
  });
  const opened = openSession(board, {
    adapter_id: "adp:alpha",
    originating_space_id: "page:telemetry",
    scope_keys: ["A1"],
    goal: "g",
    scene: seed,
  });
  board = opened.board;
  const s1 = opened.session.session_id;

  // Links: three touch the removed adapter (the cascade removes them), one
  // survives between living members.
  board = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });
  board = addDelegationLink(board, { from: "adp:beta", to: "adp:alpha" });
  board = addDelegationLink(board, { from: s1, to: "adp:alpha" });
  board = addDelegationLink(board, { from: s1, to: "adp:beta" });

  // Handoffs: a pending one the cascade removes, a pending one that survives,
  // and three decided records the cascade keeps — one fully attributable
  // (s1 -> beta), one with a removed `from` (alpha -> beta), one with a
  // removed `to` (beta -> alpha).
  board = proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: "s", goal: "g" });
  board = proposeHandoff(board, { from: "adp:beta", to: s1, scope: "s", goal: "g" });
  board = proposeHandoff(board, { from: "adp:alpha", to: "adp:beta", scope: "s", goal: "g" });
  board = decideHandoff(board, {
    handoff_id: lastHandoff(board).handoff_id,
    outcome: "accepted",
    actor: "operator",
  });
  board = proposeHandoff(board, { from: "adp:beta", to: "adp:alpha", scope: "s", goal: "g" });
  board = decideHandoff(board, {
    handoff_id: lastHandoff(board).handoff_id,
    outcome: "rejected",
    actor: "operator",
  });
  board = proposeHandoff(board, { from: s1, to: "adp:beta", scope: "s", goal: "g" });
  board = decideHandoff(board, {
    handoff_id: lastHandoff(board).handoff_id,
    outcome: "accepted",
    actor: "operator",
  });
  return board;
}

describe("v0.10 T4 E6: org chart totals reconcile with the member rows after the cascade", () => {
  it("after a cascade that removes links and pending handoffs, every total equals the sum of the member rows", () => {
    const board = orgBoardWithTraces();
    const stripped = removeAdapter(board, "adp:alpha");

    // The cascade removed the links touching the adapter and the pending
    // handoff proposing from it; the decided records stay as history.
    expect(stripped.delegation_links).toHaveLength(1); // s1 -> beta survives
    expect(stripped.handoffs).toHaveLength(4); // the surviving pending + the three decided

    const chart = buildOrgChart(stripped);
    const members = chart.members;
    const totals = chart.totals;

    // Delegation links: the totals equal the sum of the member rows (both
    // sides — every surviving link has two living endpoints).
    const linksIn = sumBy(members, (m) => m.delegation_links_in);
    const linksOut = sumBy(members, (m) => m.delegation_links_out);
    expect(totals.delegation_links).toBe(linksIn);
    expect(totals.delegation_links).toBe(linksOut);

    // Pending handoffs: the totals equal the sum of the member rows.
    const pendingIn = sumBy(members, (m) => m.pending_handoffs_in);
    const pendingOut = sumBy(members, (m) => m.pending_handoffs_out);
    expect(totals.pending_handoffs).toBe(pendingIn);
    expect(totals.pending_handoffs).toBe(pendingOut);

    // Decided handoffs: the totals equal the sum of the member rows. The
    // decided records with a removed endpoint (alpha -> beta, beta -> alpha)
    // stay on the board as history but are NOT counted by the team view —
    // only the fully attributable s1 -> beta is.
    const decidedIn = sumBy(members, (m) => m.decided_handoffs_in);
    const decidedOut = sumBy(members, (m) => m.decided_handoffs_out);
    expect(totals.decided_handoffs).toBe(decidedIn);
    expect(totals.decided_handoffs).toBe(decidedOut);
    expect(totals.decided_handoffs).toBe(1); // only the attributable s1 -> beta

    // Sessions: the total equals the number of session member rows.
    expect(totals.sessions).toBe(members.filter((m) => m.member_kind === "session").length);
  });

  it("reconciles before any cascade (all endpoints living) — the preserved behavior", () => {
    const chart = buildOrgChart(orgBoardWithTraces());
    const members = chart.members;
    const totals = chart.totals;

    expect(totals.delegation_links).toBe(sumBy(members, (m) => m.delegation_links_in));
    expect(totals.delegation_links).toBe(sumBy(members, (m) => m.delegation_links_out));
    expect(totals.pending_handoffs).toBe(sumBy(members, (m) => m.pending_handoffs_in));
    expect(totals.pending_handoffs).toBe(sumBy(members, (m) => m.pending_handoffs_out));
    expect(totals.decided_handoffs).toBe(sumBy(members, (m) => m.decided_handoffs_in));
    expect(totals.decided_handoffs).toBe(sumBy(members, (m) => m.decided_handoffs_out));
    // The raw counts before the cascade: 4 links, 2 pending, 3 decided.
    expect(totals.delegation_links).toBe(4);
    expect(totals.pending_handoffs).toBe(2);
    expect(totals.decided_handoffs).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// E7: the events counters partition the board for every state the MCP paths
// can produce (the `batched`+`high` combination is unreachable — documented
// drop, pinned here as the reachable-state invariant).
// ---------------------------------------------------------------------------
describe("v0.10 T4 E7: the events counters partition every reachable state", () => {
  it("high events are born open (never batched) and the counters sum to the total", () => {
    let board = createBoard();
    board = addAdapter(board, {
      adapter_id: "adp:alpha",
      kind: "mcp",
      endpoint: "http://127.0.0.1:1",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    const now = Date.now();

    // The birth routing: high -> open, low/medium -> batched.
    board = publishEvent(
      board,
      { adapter_id: "adp:alpha", severity: "high", kind: "evk:alert", summary: "high one" },
      now,
    );
    const highOne = board.events![board.events!.length - 1];
    expect(highOne.state).toBe("open"); // never batched at birth
    board = publishEvent(
      board,
      { adapter_id: "adp:alpha", severity: "high", kind: "evk:alert", summary: "high two" },
      now,
    );
    const highTwo = board.events![board.events!.length - 1];
    board = publishEvent(
      board,
      { adapter_id: "adp:alpha", severity: "low", kind: "evk:task", summary: "low one" },
      now,
    );

    // The lazy sweep expires the batched low event past its bounded lifetime;
    // the medium/low-two events are published at the later time (they stay
    // batched).
    const later = now + EVENT_TTL_BATCHED_MS + 60_000;
    board = publishEvent(
      board,
      { adapter_id: "adp:alpha", severity: "medium", kind: "evk:task", summary: "medium one" },
      later,
    );
    board = publishEvent(
      board,
      { adapter_id: "adp:alpha", severity: "low", kind: "evk:task", summary: "low two" },
      later,
    );
    board = sweepExpired(board, later).board;
    // The high event becomes a proposal (actioned).
    board = actionEvent(board, { event_id: highTwo.event_id, proposal_id: "prp:x" }, later);

    const batch = buildEventBatch(board);
    // The counters partition the board: every event lands in exactly one.
    expect(batch.total).toBe(5);
    expect(batch.open_high + batch.batched_low + batch.batched_medium + batch.expired + batch.actioned).toBe(
      batch.total,
    );
    expect(batch.open_high).toBe(1); // high one stays open
    expect(batch.batched_low).toBe(1); // low two still batched (low one expired)
    expect(batch.batched_medium).toBe(1);
    expect(batch.expired).toBe(1);
    expect(batch.actioned).toBe(1);
    // The batched summaries carry only batched low/medium events. The
    // assertion is ORDER-INSENSITIVE (the v0.10 T6 R3-E7 fix): the list is
    // the most-recent-first bounded window over the append order, and this
    // test's subject is the counter partition above — comparing the SET of
    // summaries removes the fragility of pinning the window's exact order
    // here (the newest-first ordering is buildEventBatch's own contract).
    expect([...batch.batched_summaries].sort()).toEqual(["low two", "medium one"].sort());
  });
});

// ---------------------------------------------------------------------------
// D7: the decided proposal's own record is excluded from its own decision
// diff (pinned through the MCP path — the behavior was already correct; the
// carve-out makes the documented invariant explicit).
// ---------------------------------------------------------------------------
describe("v0.10 T4 D7: the decided proposal's own record is excluded from its decision diff", () => {
  it("a session-origin proposal keeps its session trace through the decision; the created element carries the proposal trace", async () => {
    seedBoard();
    seedScene();
    const proposed = await call("_scene_propose", {
      space_id: "page:telemetry",
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "ses:worker-1",
      payload: CREATE_PAYLOAD,
    });
    expect(proposed.isError).toBeFalsy();
    const proposalId = jsonOf<{ proposal_id: string }>(proposed).proposal_id;

    // The propose-time stamp: the session origin stamps the session trace.
    const before = getScene(scenesDir, "page:telemetry");
    const recordBefore = before.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposalId,
    )!;
    expect(recordBefore.provenance_trace?.source_kind).toBe("session");
    expect(recordBefore.provenance_trace?.source_id).toBe("ses:worker-1");

    const decided = await call("_proposal_decide", {
      space_id: "page:telemetry",
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBeFalsy();

    // The decision diff: the proposal record keeps its session trace. The
    // exclusion is the diff's changed-element guard — decideProposal never
    // touches the record's updated_at, so the record is not a changed element
    // of its own decision (the D7 carve-out is an explicit backstop for the
    // same invariant). The created element carries the proposal trace.
    const after = getScene(scenesDir, "page:telemetry");
    const recordAfter = after.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposalId,
    )!;
    expect(recordAfter.state).toBe("accepted");
    expect(recordAfter.provenance_trace).toEqual(recordBefore.provenance_trace);
    const created = after.semantic_layer.nodes.find((node) => node.key === "B1")!;
    expect(created.provenance_trace?.source_kind).toBe("proposal");
    expect(created.provenance_trace?.source_id).toBe(proposalId);

    // v0.10 T6 R2-A (diff contents): the decision diff stamped EXACTLY the
    // created element — the only record in the scene carrying a `proposal`-
    // kind trace anchored to this proposal. The proposal's own record keeps
    // its SESSION trace (excluded from the diff), so a carve-out masking or a
    // guard regression that let the record into the diff would add a second
    // `proposal`-kind record and fail this assertion.
    const proposalTraced = [...after.semantic_layer.nodes, ...after.semantic_layer.agent_actions].filter(
      (el) =>
        el.provenance_trace?.source_kind === "proposal" &&
        el.provenance_trace?.source_id === proposalId,
    );
    expect(proposalTraced).toHaveLength(1);
    expect(proposalTraced[0].id).toBe(created.id);
  });

  it("a non-session origin keeps its self-anchored proposal trace byte-identical through the decision", async () => {
    seedBoard();
    seedScene();
    const proposed = await call("_scene_propose", {
      space_id: "page:telemetry",
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
    expect(proposed.isError).toBeFalsy();
    const proposalId = jsonOf<{ proposal_id: string }>(proposed).proposal_id;

    const before = getScene(scenesDir, "page:telemetry");
    const traceBefore = before.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposalId,
    )!.provenance_trace;
    // The propose-time stamp: the proposal act itself is the anchor.
    expect(traceBefore?.source_kind).toBe("proposal");
    expect(traceBefore?.source_id).toBe(proposalId);

    const decided = await call("_proposal_decide", {
      space_id: "page:telemetry",
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBeFalsy();

    // The record's trace is byte-identical (the decision never re-stamps it —
    // not even the created_at).
    const after = getScene(scenesDir, "page:telemetry");
    const traceAfter = after.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposalId,
    )!.provenance_trace;
    expect(traceAfter).toEqual(traceBefore);
    // The created element carries the proposal trace.
    const created = after.semantic_layer.nodes.find((node) => node.key === "B1")!;
    expect(created.provenance_trace?.source_kind).toBe("proposal");
    expect(created.provenance_trace?.source_id).toBe(proposalId);
  });

  it("R3-D7 carve-out breadth: a duplicate agent_actions record carrying the decided proposal_id is excluded from the decision diff too", async () => {
    seedBoard();
    seedScene();
    const proposed = await call("_scene_propose", {
      space_id: "page:telemetry",
      change_kind: "create",
      target: "B1",
      preview: "add a node",
      origin: "agent:architect",
      payload: CREATE_PAYLOAD,
    });
    expect(proposed.isError).toBeFalsy();
    const proposalId = jsonOf<{ proposal_id: string }>(proposed).proposal_id;

    // Hand-add a duplicate agent_actions record carrying the SAME proposal_id
    // (a malformed scene the MCP surface never produces — the carve-out's
    // breadth is defensive). The carve-out matches by proposal_id, so BOTH
    // records are excluded from the decision diff and keep their propose-time
    // trace; only the created element is stamped.
    const scene = getScene(scenesDir, "page:telemetry");
    const record = scene.semantic_layer.agent_actions.find(
      (action) => action.proposal_id === proposalId,
    )!;
    const traceBefore = record.provenance_trace;
    const duplicate = structuredClone(record);
    duplicate.id = "el:dupaction";
    scene.semantic_layer.agent_actions.push(duplicate);
    saveScene(scenesDir, scene);

    const decided = await call("_proposal_decide", {
      space_id: "page:telemetry",
      proposal_id: proposalId,
      outcome: "accepted",
      actor: "operator",
    });
    expect(decided.isError).toBeFalsy();

    const after = getScene(scenesDir, "page:telemetry");
    // Every agent_actions record carrying the decided proposal_id keeps its
    // propose-time trace (the carve-out excludes all of them from the diff).
    const withProposalId = after.semantic_layer.agent_actions.filter(
      (action) => action.proposal_id === proposalId,
    );
    expect(withProposalId).toHaveLength(2);
    for (const action of withProposalId) {
      expect(action.provenance_trace).toEqual(traceBefore);
    }
    // The created element carries the proposal trace (the diff stamps it).
    const created = after.semantic_layer.nodes.find((node) => node.key === "B1")!;
    expect(created.provenance_trace?.source_kind).toBe("proposal");
    expect(created.provenance_trace?.source_id).toBe(proposalId);
  });
});