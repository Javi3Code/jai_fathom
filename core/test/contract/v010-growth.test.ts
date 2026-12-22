/**
 * v0.10 T5 contract: growth bounds & performance
 * (odd/tasks/fathom-core-v0.10.md T5, S4) — the growth/performance/retention
 * advisories of the evaluated RDD backlog (theme E), verified against the
 * current code and pinned here.
 *
 * Items (content-labeled per the parent's decision; the E-label ORDER is not
 * recoverable from the repo — the evaluation record lives in Engram — but the
 * SET is determined: exactly these advisories remain in the theme):
 *
 * - E1 (buildOrgChart rescan — v0.8 Log L8 advisory #1: «buildOrgChart
 *   rescan O(miembros × (links+handoffs)) (un pase con contadores indexados
 *   sería lineal)»): VERIFIED PRESENT — the per-member filter rescan survived
 *   the v0.10 T4 (E6) attribution fix (org-chart.ts). Fix: single pass with
 *   indexed counters, OUTPUT-IDENTICAL. Structural pin only: the rewrite is
 *   behavior-preserving, so the output pin passes pre-fix and post-fix (no
 *   behavioral RED exists for a perf refactor — noted per item).
 * - E2 (proposal_priorities[] unbounded growth — v0.9 Log L5 advisory #3:
 *   «append-only sin cap ni sweep (crecimiento monótono)»): VERIFIED PRESENT
 *   (scheduler.ts — the prp: upsert pushes without bound; entries for decided
 *   proposals are kept forever). Fix: bounded retention — cap
 *   PROPOSAL_PRIORITY_REGISTRY_MAX (500, the COMMAND_LOG_LIMIT_MAX precedent);
 *   on a NEW-entry upsert at the cap, evict the oldest by set_at (ties:
 *   insertion order). RED observed: the fill-to-cap eviction test fails
 *   pre-fix (no eviction).
 * - E3 (evidence existence loop — v0.9 Log L7 advisory #3: «el loop de
 *   evidencia hace N lecturas completas del log sin maxItems ni dedup»):
 *   VERIFIED PRESENT (server.ts — per-entry getCommand, each a FULL log read;
 *   no dedup). Fix: (a) dedup evidence by command_id, first occurrence wins
 *   (crystallization.ts + server.ts) — RED observed: the duplicate-evidence
 *   test fails pre-fix (duplicates stored); (b) ONE whole-log id-set read
 *   (listCommandIds, command-log.ts — additive getter) replaces the N-read
 *   loop (server.ts) — behavior-identical verdicts, structural pin (the
 *   unknown_command_id pins pass pre-fix). maxItems on the frozen zod
 *   evidence array: DROPPED per the parent (capping a frozen tool input is a
 *   contract tightening the advisory does not require).
 * - E5 (hand-stored draft deadend — v0.9 Log L7 advisory #2: «un record
 *   draft almacenado a mano queda permanentemente sin promover (deadend
 *   already_crystallized)»): VERIFIED PRESENT. Reachability: reachable ONLY
 *   via hand-stored scene files — the schema accepts state draft|crystal
 *   (CRYSTALLIZATION_STATES) but the only writer (the promotion path) stamps
 *   crystal; no MCP tool writes a draft record, so the MCP surface alone
 *   cannot produce one. Once hand-stored, already_crystallized fired on ANY
 *   stored record (domain guard + MCP pre-check) — a permanent deadend.
 *   Fix (parent-approved): narrow the one-way guard to state === "crystal"
 *   in the domain (crystallization.ts) AND the MCP pre-check (server.ts); a
 *   hand-stored draft record is NOT audited metadata and promotion REPLACES
 *   it with the stamped crystal record. RED observed: the draft-record
 *   promotion tests (domain + MCP) fail pre-fix (already_crystallized).
 *   PRESERVE: a crystal record still errors already_crystallized.
 * - E8 (PRIORITY_DUE_MS mutable Record — v0.9 Log L5 advisory #7:
 *   «exportado como Record mutable (reescribible en tiempo de ejecución)»):
 *   VERIFIED PRESENT (scheduler.ts — a mutable Record, exported through the
 *   barrel; all consumers read-only). Fix: Object.freeze + Readonly type.
 *   RED observed: the mutation-throws test fails pre-fix (assignment
 *   succeeds silently).
 *
 * Not E items (verified, no action): the setPriority evt: lazy sweep is B5
 * (fixed in v0.10 T2/T3 — scheduler.ts reuses the canonical sweepExpired);
 * the compaction TOCTOU is A3 (fixed in T1); the observation isolation is A4
 * (fixed in T1); the anchor-scan board.json skip is E4 (pinned in T1 — the
 * defect is not present under board contract 0.3.0).
 *
 * S4 discipline: the ADR 0005 proposal→decision gate is untouched; the
 * frozen 40-tool surface keeps exact input properties and annotations
 * (additive output only); scene schema stays 0.6.0; board contract 0.3.0
 * (additive optional fields only).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  FathomStoreError,
  FathomValidationError,
  PRIORITY_DUE_MS,
  addAdapter,
  addDelegationLink,
  addRelation,
  buildOrgChart,
  buildSchedulingState,
  commandLogFilePath,
  createBoard,
  crystallizeRelation,
  decideHandoff,
  getScene,
  openSession,
  proposeHandoff,
  recordCommand,
  saveBoard,
  saveScene,
  setPriority,
  transitionSession,
  type Board,
  type CrystallizationRecord,
  type Scene,
} from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";
// v0.10 T5: the additive whole-log id-set getter and the registry cap are
// imported straight from their modules (the barrel is untouched — the same
// direct-import pattern the v0.10 suites use for store/events internals).
import { listCommandIds } from "../../src/command-log.js";
import { PROPOSAL_PRIORITY_REGISTRY_MAX } from "../../src/scheduler.js";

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
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v010-growth-"));
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v010-growth", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterEach(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Assert the typed error code of an already-caught error (callers pin the class). */
function expectCode(error: unknown, code: string, label: string): void {
  expect((error as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

/** A scene with two keyed nodes A1, A2 and one typed relation A1 -> A2. */
function sceneWithRelation(): { scene: Scene; relationId: string } {
  let scene = makeScene("page:growth");
  scene = addNode(scene, "A1", "claim");
  scene = addNode(scene, "A2", "evidence");
  scene = addRelation(scene, {
    rel_type: "rel:evidence-for",
    source: nodeIdByKey(scene, "A1"),
    target: nodeIdByKey(scene, "A2"),
    provenance: HUMAN,
  });
  return { scene, relationId: scene.semantic_layer.relations[0].relation_id };
}

/** A well-formed crystal record (the only state the promotion path stamps). */
function crystalRecord(): CrystallizationRecord {
  return {
    crystallized_at: "2026-01-01T00:00:00.000Z",
    evidence: [{ command_id: "clog:aaaa-bbbb" }],
    state: "crystal",
  };
}

/** A hand-stored draft record (the schema accepts it; no tool ever writes one). */
function handStoredDraftRecord(): CrystallizationRecord {
  return {
    crystallized_at: "2026-01-01T00:00:00.000Z",
    evidence: [{ command_id: "clog:old" }],
    state: "draft",
  };
}

/** Seed a board with one primary space and one adapter. */
function seedBoard(spaceId = "page:growth"): Board {
  let board = createBoard();
  board.spaces.push({ space_id: spaceId, kind: "primary", title: "Growth", status: "open" });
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

/** Seed a scene with two nodes and one typed relation; returns the relation id. */
function seedRelationScene(spaceId = "page:growth"): string {
  const { scene, relationId } = sceneWithRelation();
  saveScene(scenesDir, scene);
  return relationId;
}

// ---------------------------------------------------------------------------
// E1: buildOrgChart — single-pass indexed build (output-identical rewrite).
// ---------------------------------------------------------------------------
describe("v0.10 T5 E1: buildOrgChart is a single-pass indexed build (output-identical)", () => {
  it("PIN (structural — passes pre-fix and post-fix): the team view on a rich board", () => {
    // Board: adapters alpha+beta; sessions s1 (alpha, requested), s2 (alpha,
    // completed), s3 (beta, running); links alpha->beta, beta->s1 (living)
    // and alpha->ghost, ghost->beta (orphaned — excluded by the v0.10 T4 E6
    // attribution); handoffs s1->alpha pending, beta->s2 decided (living)
    // and alpha->ghost decided, ghost->beta pending (orphaned — excluded).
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
    const s1r = openSession(board, {
      adapter_id: "adp:alpha",
      originating_space_id: "page:org",
      scope_keys: ["A1"],
      goal: "first",
    });
    board = s1r.board;
    const s2r = openSession(board, {
      adapter_id: "adp:alpha",
      originating_space_id: "page:org",
      scope_keys: ["A1"],
      goal: "second",
    });
    board = s2r.board;
    const s3r = openSession(board, {
      adapter_id: "adp:beta",
      originating_space_id: "page:org",
      scope_keys: ["A1"],
      goal: "third",
    });
    board = s3r.board;
    const s1 = s1r.session.session_id;
    const s2 = s2r.session.session_id;
    const s3 = s3r.session.session_id;
    board = transitionSession(board, s3, "running");
    board = transitionSession(transitionSession(board, s2, "running"), s2, "completed");
    // Living links.
    board = addDelegationLink(board, { from: "adp:alpha", to: "adp:beta" });
    board = addDelegationLink(board, { from: "adp:beta", to: s1 });
    // Orphaned links (hand-stored: a removed endpoint — the cascade removes
    // them on removeAdapter; here they stand in for pre-cascade history).
    board.delegation_links!.push(
      {
        link_id: "dlg:ghost-1",
        from: "adp:alpha",
        to: "adp:ghost",
        created_at: "2026-01-01T00:00:00.000Z",
      },
      {
        link_id: "dlg:ghost-2",
        from: "adp:ghost",
        to: "adp:beta",
        created_at: "2026-01-01T00:00:00.000Z",
      },
    );
    // Living handoffs.
    board = proposeHandoff(board, { from: s1, to: "adp:alpha", scope: "scope", goal: "goal" });
    board = proposeHandoff(board, { from: "adp:beta", to: s2, scope: "scope", goal: "goal" });
    const decidedId = board.handoffs![1].handoff_id;
    board = decideHandoff(board, { handoff_id: decidedId, outcome: "accepted", actor: "operator" });
    // Orphaned handoffs (hand-stored).
    board.handoffs!.push(
      {
        handoff_id: "hnd:ghost-1",
        from: "adp:alpha",
        to: "adp:ghost",
        scope: "s",
        goal: "g",
        state: "rejected",
        proposed_at: "2026-01-01T00:00:00.000Z",
        decided_at: "2026-01-02T00:00:00.000Z",
        decision: { actor: "operator", timestamp: "2026-01-02T00:00:00.000Z" },
      },
      {
        handoff_id: "hnd:ghost-2",
        from: "adp:ghost",
        to: "adp:beta",
        scope: "s",
        goal: "g",
        state: "pending",
        proposed_at: "2026-01-01T00:00:00.000Z",
      },
    );

    const chart = buildOrgChart(board);
    expect(chart.members).toEqual([
      {
        member_id: "adp:alpha",
        member_kind: "adapter",
        active_sessions: 1,
        delegation_links_in: 0,
        delegation_links_out: 1,
        pending_handoffs_in: 1,
        pending_handoffs_out: 0,
        decided_handoffs_in: 0,
        decided_handoffs_out: 0,
      },
      {
        member_id: "adp:beta",
        member_kind: "adapter",
        active_sessions: 1,
        delegation_links_in: 1,
        delegation_links_out: 1,
        pending_handoffs_in: 0,
        pending_handoffs_out: 0,
        decided_handoffs_in: 0,
        decided_handoffs_out: 1,
      },
      {
        member_id: s1,
        member_kind: "session",
        state: "requested",
        delegation_links_in: 1,
        delegation_links_out: 0,
        pending_handoffs_in: 0,
        pending_handoffs_out: 1,
        decided_handoffs_in: 0,
        decided_handoffs_out: 0,
      },
      {
        member_id: s2,
        member_kind: "session",
        state: "completed",
        delegation_links_in: 0,
        delegation_links_out: 0,
        pending_handoffs_in: 0,
        pending_handoffs_out: 0,
        decided_handoffs_in: 1,
        decided_handoffs_out: 0,
      },
      {
        member_id: s3,
        member_kind: "session",
        state: "running",
        delegation_links_in: 0,
        delegation_links_out: 0,
        pending_handoffs_in: 0,
        pending_handoffs_out: 0,
        decided_handoffs_in: 0,
        decided_handoffs_out: 0,
      },
    ]);
    expect(chart.totals).toEqual({
      members: 5,
      adapters: 2,
      sessions: 3,
      delegation_links: 2,
      pending_handoffs: 1,
      decided_handoffs: 1,
    });
  });

  // L9 follow-up (recorded at the T5 close): the E1 edge cases the single-pass
  // indexed build must keep handling. The EMPTY graph is already pinned in
  // v08-org-chart.test.ts («renders an empty chart for a board without org
  // chart state» — members [] + all-zero totals); the SELF-LOOP guard is
  // pinned there at the mutator level («rejects a self-link ...» —
  // addDelegationLink errors invalid_input). What was NOT pinned against the
  // single-pass build: the DISCONNECTED member (no links/handoffs at all —
  // the indexed counters must still render it with zero counts) and the
  // hand-stored SELF-LOOP (unreachable through the mutator; the single pass
  // must count it consistently — in AND out on the same member, attribution
  // intact, no crash).
  it("PIN (L9): disconnected members render with zero counts; a hand-stored self-loop counts in+out on the same member", () => {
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
    const s1r = openSession(board, {
      adapter_id: "adp:alpha",
      originating_space_id: "page:org",
      scope_keys: ["A1"],
      goal: "first",
    });
    board = s1r.board;
    // Hand-store a self-loop (the mutator rejects it; a stored 0.3.0 document
    // could carry one — the single-pass build must handle it consistently).
    board.delegation_links = [
      {
        link_id: "dlg:self",
        from: "adp:alpha",
        to: "adp:alpha",
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ];

    const chart = buildOrgChart(board);
    // The disconnected session: rendered (board order) with zero counts.
    const s1 = chart.members.find((m) => m.member_id === s1r.session.session_id)!;
    expect(s1).toBeDefined();
    expect(s1.delegation_links_in).toBe(0);
    expect(s1.delegation_links_out).toBe(0);
    expect(s1.pending_handoffs_in).toBe(0);
    expect(s1.pending_handoffs_out).toBe(0);
    expect(s1.decided_handoffs_in).toBe(0);
    expect(s1.decided_handoffs_out).toBe(0);
    // The self-loop: counted in AND out on the same member, one living link.
    const alpha = chart.members.find((m) => m.member_id === "adp:alpha")!;
    expect(alpha.delegation_links_in).toBe(1);
    expect(alpha.delegation_links_out).toBe(1);
    expect(chart.totals.delegation_links).toBe(1);
    expect(chart.totals.pending_handoffs).toBe(0);
    expect(chart.totals.decided_handoffs).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// E2: the proposal-priority registry is bounded (oldest evicted at the cap).
// ---------------------------------------------------------------------------
const REGISTRY_BASE = Date.parse("2026-06-01T00:00:00.000Z");

describe("v0.10 T5 E2: the proposal-priority registry is bounded (oldest evicted at the cap)", () => {
  it("PIN: the registry cap is the COMMAND_LOG_LIMIT_MAX precedent (500)", () => {
    expect(PROPOSAL_PRIORITY_REGISTRY_MAX).toBe(500);
  });

  it("RED: a new-entry upsert at the cap evicts the oldest entry (set_at order)", () => {
    let board = createBoard();
    // Fill the registry to the cap (500 — the COMMAND_LOG_LIMIT_MAX precedent;
    // the exported PROPOSAL_PRIORITY_REGISTRY_MAX is pinned to this value in
    // the GREEN phase). Each entry gets a strictly increasing set_at.
    for (let i = 0; i < 500; i += 1) {
      board = setPriority(
        board,
        { entity_id: `prp:fill-${String(i).padStart(3, "0")}`, priority: "realtime" },
        REGISTRY_BASE + i,
      );
    }
    expect(board.proposal_priorities?.length).toBe(500);
    // The 501st new entry: the oldest (fill-000) must be evicted, the new
    // entry present, the cap held.
    const next = setPriority(
      board,
      { entity_id: "prp:newest", priority: "realtime" },
      REGISTRY_BASE + 500,
    );
    const registry = next.proposal_priorities ?? [];
    expect(registry.length).toBe(500);
    expect(registry.some((entry) => entry.proposal_id === "prp:fill-000")).toBe(false);
    expect(registry.some((entry) => entry.proposal_id === "prp:newest")).toBe(true);
    expect(registry.some((entry) => entry.proposal_id === "prp:fill-499")).toBe(true);
  });

  it("PRESERVE: re-setting an existing entry replaces it (latest wins) and never evicts", () => {
    let board = createBoard();
    board = setPriority(board, { entity_id: "prp:aaa", priority: "realtime" }, REGISTRY_BASE);
    board = setPriority(board, { entity_id: "prp:bbb", priority: "deferred" }, REGISTRY_BASE + 1);
    const next = setPriority(board, { entity_id: "prp:aaa", priority: "deferred" }, REGISTRY_BASE + 2);
    const registry = next.proposal_priorities ?? [];
    expect(registry.length).toBe(2);
    expect(registry.find((entry) => entry.proposal_id === "prp:aaa")?.priority).toBe("deferred");
    expect(registry.find((entry) => entry.proposal_id === "prp:bbb")?.priority).toBe("deferred");
  });

  it("RED: an evicted proposal falls back to the documented default class (soft)", () => {
    // fill-000 was classed realtime; after eviction the scheduling state
    // counts it as soft (the registry join finds no entry — the documented
    // default, never a stored guess).
    let board = createBoard();
    for (let i = 0; i < 500; i += 1) {
      board = setPriority(
        board,
        { entity_id: `prp:fill-${String(i).padStart(3, "0")}`, priority: "realtime" },
        REGISTRY_BASE + i,
      );
    }
    board = setPriority(board, { entity_id: "prp:newest", priority: "realtime" }, REGISTRY_BASE + 500);
    const state = buildSchedulingState(board, {
      pending_proposals: [
        { proposal_id: "prp:fill-000", created_at: new Date(REGISTRY_BASE).toISOString() },
        { proposal_id: "prp:newest", created_at: new Date(REGISTRY_BASE + 500).toISOString() },
      ],
      nowMs: REGISTRY_BASE + 500,
    });
    expect(state.classes.soft.pending_proposals).toBe(1); // fill-000 (evicted → default)
    expect(state.classes.realtime.pending_proposals).toBe(1); // newest
  });

  it("PIN (L9): the eviction tie-break is deterministic — equal set_at evicts the earliest-inserted; a re-set reorders the victim by set_at", () => {
    // Fill the registry to the cap with IDENTICAL set_at timestamps: the
    // documented tie-break (insertion order — the earliest-inserted among
    // equal timestamps goes first, the strict `<` scan keeps the first
    // minimum) picks a stable, deterministic victim.
    let board = createBoard();
    for (let i = 0; i < 500; i += 1) {
      board = setPriority(
        board,
        { entity_id: `prp:fill-${String(i).padStart(3, "0")}`, priority: "realtime" },
        REGISTRY_BASE,
      );
    }
    const next = setPriority(board, { entity_id: "prp:newest", priority: "realtime" }, REGISTRY_BASE + 1);
    const registry = next.proposal_priorities ?? [];
    expect(registry.length).toBe(500);
    // The documented victim: fill-000 (earliest-inserted among the tie).
    expect(registry.some((entry) => entry.proposal_id === "prp:fill-000")).toBe(false);
    // Stable order: the splice keeps the remaining insertion order.
    expect(registry[0].proposal_id).toBe("prp:fill-001");
    expect(registry.some((entry) => entry.proposal_id === "prp:fill-499")).toBe(true);
    expect(registry.some((entry) => entry.proposal_id === "prp:newest")).toBe(true);

    // The tie-break keys on the set_at VALUE, not position: re-setting an
    // entry refreshes its set_at, so the NEXT eviction moves to the next
    // earliest among the remaining tie (fill-002 — fill-001 was re-set).
    const reSet = setPriority(next, { entity_id: "prp:fill-001", priority: "deferred" }, REGISTRY_BASE + 2);
    const next2 = setPriority(reSet, { entity_id: "prp:newest2", priority: "realtime" }, REGISTRY_BASE + 3);
    const registry2 = next2.proposal_priorities ?? [];
    expect(registry2.length).toBe(500);
    expect(registry2.some((entry) => entry.proposal_id === "prp:fill-002")).toBe(false);
    expect(registry2.some((entry) => entry.proposal_id === "prp:fill-001")).toBe(true);
    expect(registry2.find((entry) => entry.proposal_id === "prp:fill-001")?.priority).toBe("deferred");
  });
});

// ---------------------------------------------------------------------------
// E3: the evidence list is deduplicated (first occurrence wins).
// ---------------------------------------------------------------------------
describe("v0.10 T5 E3: the evidence list is deduplicated (first occurrence wins)", () => {
  it("RED: duplicate command_ids are stored once", () => {
    const { scene, relationId } = sceneWithRelation();
    const next = crystallizeRelation(scene, {
      relation_id: relationId,
      evidence: [
        { command_id: "clog:first" },
        { command_id: "clog:second", observed_at: "2026-01-01T00:00:00.000Z" },
        { command_id: "clog:first", observed_at: "2026-02-02T00:00:00.000Z" },
      ],
    });
    const relation = next.semantic_layer.relations.find((r) => r.relation_id === relationId)!;
    expect(relation.crystallization?.evidence).toEqual([
      { command_id: "clog:first" },
      { command_id: "clog:second", observed_at: "2026-01-01T00:00:00.000Z" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// E3: listCommandIds — the single-read whole-log id-set getter (additive;
// the function did not exist pre-fix, so its RED is structural — the
// behavioral RED for E3 is the dedup test above, observed pre-fix).
// ---------------------------------------------------------------------------
describe("v0.10 T5 E3: listCommandIds — the single-read whole-log id-set getter", () => {
  it("reads an empty set for a missing log (never an error, never creates the file)", () => {
    expect(listCommandIds(scenesDir).size).toBe(0);
  });

  it("returns every command_id of the log in one read", () => {
    recordCommand(scenesDir, { kind: "cmd:a", actor: "operator", payload: {}, command_id: "clog:aaa" });
    recordCommand(scenesDir, { kind: "cmd:b", actor: "operator", payload: {}, command_id: "clog:bbb" });
    const ids = listCommandIds(scenesDir);
    expect(ids.has("clog:aaa")).toBe(true);
    expect(ids.has("clog:bbb")).toBe(true);
    expect(ids.size).toBe(2);
  });

  it("surfaces a corrupt log as the typed invalid_json error (never a silent skip)", () => {
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    let thrown: unknown;
    try {
      listCommandIds(scenesDir);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomStoreError);
    expectCode(thrown, "invalid_json", "corrupt log id-set read");
  });
});

// ---------------------------------------------------------------------------
// E3 (MCP pins): the evidence existence check keeps its verdicts under the
// single-read membership lookup (behavior-identical — pass pre-fix).
// ---------------------------------------------------------------------------
describe("v0.10 T5 E3: the evidence existence check keeps its verdicts (single-read membership)", () => {
  it("PIN: an unknown evidence command_id still errors unknown_command_id", async () => {
    seedBoard();
    const relationId = seedRelationScene();
    const result = await call("_relation_crystallize", {
      space_id: "page:growth",
      relation_id: relationId,
      evidence: [{ command_id: "clog:missing" }],
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_command_id");
  });

  it("PIN: valid evidence promotes a plain draft relation (no stored record)", async () => {
    seedBoard();
    const relationId = seedRelationScene();
    const cmd = recordCommand(scenesDir, { kind: "cmd:observed", actor: "operator", payload: {} });
    const result = await call("_relation_crystallize", {
      space_id: "page:growth",
      relation_id: relationId,
      evidence: [{ command_id: cmd.command_id }],
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ relation: { crystallization?: { state: string } } }>(result);
    expect(body.relation.crystallization?.state).toBe("crystal");
  });
});

// ---------------------------------------------------------------------------
// E5: the one-way promotion guard protects crystals only (hand-stored drafts
// promote — the deadend is gone).
// ---------------------------------------------------------------------------
describe("v0.10 T5 E5: the one-way promotion guard protects crystals only (hand-stored drafts promote)", () => {
  it("RED: the domain promotes a relation with a hand-stored draft record", () => {
    const { scene, relationId } = sceneWithRelation();
    const handStored = structuredClone(scene);
    handStored.semantic_layer.relations[0].crystallization = handStoredDraftRecord();
    const next = crystallizeRelation(handStored, {
      relation_id: relationId,
      evidence: [{ command_id: "clog:new" }],
    });
    const relation = next.semantic_layer.relations.find((r) => r.relation_id === relationId)!;
    expect(relation.crystallization?.state).toBe("crystal");
    expect(relation.crystallization?.evidence).toEqual([{ command_id: "clog:new" }]);
  });

  it("PRESERVE: the domain still rejects re-promotion of a crystal record", () => {
    const { scene, relationId } = sceneWithRelation();
    const handStored = structuredClone(scene);
    handStored.semantic_layer.relations[0].crystallization = crystalRecord();
    let thrown: unknown;
    try {
      crystallizeRelation(handStored, { relation_id: relationId, evidence: [{ command_id: "clog:new" }] });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomValidationError);
    expectCode(thrown, "already_crystallized", "crystal re-promotion");
  });

  it("RED: _relation_crystallize promotes a stored relation carrying a hand-stored draft record", async () => {
    seedBoard();
    const relationId = seedRelationScene();
    // Hand-store a draft record into the stored scene (the schema accepts it;
    // no tool ever writes one — the hand-stored path is the only reachability).
    const scene = getScene(scenesDir, "page:growth");
    scene.semantic_layer.relations[0].crystallization = handStoredDraftRecord();
    saveScene(scenesDir, scene);
    const cmd = recordCommand(scenesDir, { kind: "cmd:observed", actor: "operator", payload: {} });
    const result = await call("_relation_crystallize", {
      space_id: "page:growth",
      relation_id: relationId,
      evidence: [{ command_id: cmd.command_id }],
      actor: "operator",
    });
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{
      relation: { crystallization?: { state: string; evidence: Array<{ command_id: string }> } };
    }>(result);
    expect(body.relation.crystallization?.state).toBe("crystal");
    expect(body.relation.crystallization?.evidence).toEqual([{ command_id: cmd.command_id }]);
  });

  it("PRESERVE: _relation_crystallize still rejects a stored crystal record (already_crystallized)", async () => {
    seedBoard();
    const relationId = seedRelationScene();
    const scene = getScene(scenesDir, "page:growth");
    scene.semantic_layer.relations[0].crystallization = crystalRecord();
    saveScene(scenesDir, scene);
    const cmd = recordCommand(scenesDir, { kind: "cmd:observed", actor: "operator", payload: {} });
    const result = await call("_relation_crystallize", {
      space_id: "page:growth",
      relation_id: relationId,
      evidence: [{ command_id: cmd.command_id }],
      actor: "operator",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("already_crystallized");
  });
});

// ---------------------------------------------------------------------------
// E8: PRIORITY_DUE_MS is frozen (runtime mutation throws).
// ---------------------------------------------------------------------------
describe("v0.10 T5 E8: PRIORITY_DUE_MS is frozen (runtime mutation throws)", () => {
  it("RED: assigning to a class budget throws TypeError", () => {
    // The constant is a shared module singleton: restore the value after the
    // mutation attempt (pre-fix the assignment succeeds and would otherwise
    // pollute the PRESERVE test; post-fix it throws and nothing changes).
    const original = PRIORITY_DUE_MS.realtime;
    let threw = false;
    try {
      (PRIORITY_DUE_MS as { realtime: number }).realtime = 1;
    } catch (error) {
      threw = error instanceof TypeError;
    } finally {
      try {
        (PRIORITY_DUE_MS as { realtime: number }).realtime = original;
      } catch {
        // Frozen (post-fix): the assignment threw; nothing changed.
      }
    }
    expect(threw, "runtime mutation of the budget record must throw TypeError").toBe(true);
  });

  it("PRESERVE: the budget values are unchanged (15min / 24h / 7d, ordered)", () => {
    expect(PRIORITY_DUE_MS.realtime).toBe(15 * 60 * 1000);
    expect(PRIORITY_DUE_MS.soft).toBe(24 * 60 * 60 * 1000);
    expect(PRIORITY_DUE_MS.deferred).toBe(7 * 24 * 60 * 60 * 1000);
    expect(PRIORITY_DUE_MS.realtime).toBeLessThan(PRIORITY_DUE_MS.soft);
    expect(PRIORITY_DUE_MS.soft).toBeLessThan(PRIORITY_DUE_MS.deferred);
  });
});