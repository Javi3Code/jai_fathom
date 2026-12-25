/**
 * Contract: `_scene_propose` best-effort variant_request delivery linkage
 * (lluvia delivery Gap 1 — odd/tasks/fathom-lluvia-delivery.md T2).
 *
 * Pinned through the public MCP surface only:
 * - a `_scene_propose` whose `origin` matches a board session that carries a
 *   `variant_request` stamps the committed `proposal_id` onto the request's
 *   additive `proposal_ids` ledger (the documented origin-matching convention:
 *   the session id `ses:<slug>`, the session-prefixed form `session:ses:<slug>`
 *   and the bare slug `<slug>` — exact match, no substring heuristic);
 * - a non-matching origin leaves the request unlinked and the propose still
 *   succeeds;
 * - a propose with no variant_request session is unaffected and still
 *   succeeds (no board write when no session matches at all);
 * - the frozen tool surface is untouched: exactly the frozen 41-tool set and
 *   the frozen `_scene_propose` input property set (no new tool, no input
 *   schema change — the linkage is a best-effort side effect, the
 *   routine-observation precedent).
 *
 * The linkage is BEST-EFFORT (the v0.9 T4 routine-ledger precedent): the
 * proposal commit is never failed or undone by the linkage, so a miss or a
 * failure leaves the propose output intact.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createFathomMcpServer } from "../../mcp/server.js";
import {
  addElement,
  createBoard,
  getScene,
  saveBoard,
  saveScene,
  type Board,
  type WorkSession,
} from "../../src/index.js";
import { boardFilePath } from "../../src/board.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

/**
 * The frozen tool set (the core/mcp/server.test.ts FROZEN_TOOLS map) — this
 * contract pins that the Gap 1 linkage adds NO tool and NO input property.
 */
const FROZEN_TOOLS = [
  "_adapter_add",
  "_adapter_remove",
  "_batch_list",
  "_board_get",
  "_board_pulse",
  "_branch_create",
  "_branch_verdict",
  "_command_log",
  "_command_log_compact",
  "_comment_propose",
  "_context_build",
  "_delegation_add",
  "_delegation_remove",
  "_event_action",
  "_event_publish",
  "_handoff_decide",
  "_handoff_propose",
  "_inbox_list",
  "_key_resolve",
  "_priority_set",
  "_proposal_decide",
  "_relation_crystallize",
  "_relation_list",
  "_result_decide",
  "_result_record",
  "_routine_list",
  "_routine_set",
  "_scene_get",
  "_scene_history",
  "_scene_propose",
  "_scene_search",
  "_scene_validate",
  "_session_answer",
  "_session_open",
  "_session_question",
  "_session_steer",
  "_session_update",
  "_session_variants",
  "_space_create",
  "_space_derive",
  "_version_restore",
] as const;

/** The frozen `_scene_propose` input property set (the FROZEN_INPUT_PROPERTIES map). */
const FROZEN_SCENE_PROPOSE_INPUT = [
  "space_id",
  "change_kind",
  "target",
  "preview",
  "origin",
  "payload",
  "batch_id",
  "variants",
  "source_comment_id",
];

let scenesDir: string;
let server: McpServer;
let client: Client;

function textOf(result: CallToolResult): string {
  const block = result.content.find(
    (c): c is { type: "text"; text: string } => c.type === "text",
  );
  if (!block) {
    throw new Error("expected a text content block");
  }
  return block.text;
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  // callTool's declared return is a union with the task-based shape; this
  // contract never uses task calls, so narrow to the plain CallToolResult.
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

/**
 * Seed a space through the public surface: `_space_create` registers the
 * space and its empty scene, then the keyed node A1 is added directly (the
 * v026-batch-review seed precedent) so the session scope and the variant
 * request resolve.
 */
async function seedSpace(spaceId: string): Promise<void> {
  const created = await call("_space_create", { space_id: spaceId, title: spaceId });
  expect(created.isError).toBeFalsy();
  const scene = addElement(getScene(scenesDir, spaceId), "nodes", {
    semantic_type: "concept",
    title: "anchor node",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
}

let adapterSeq = 0;

/**
 * Open a running session over A1 through the public surface and register a
 * candidate-variant set request on it. Returns the session id.
 */
async function sessionWithVariantRequest(spaceId: string): Promise<string> {
  adapterSeq += 1;
  const adapterId = `adp:v027-adapter-${adapterSeq}`;
  const added = await call("_adapter_add", {
    adapter_id: adapterId,
    kind: "mcp",
    endpoint: "http://127.0.0.1:9",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  expect(added.isError).toBeFalsy();
  const opened = await call("_session_open", {
    adapter_id: adapterId,
    originating_space_id: spaceId,
    scope_keys: ["A1"],
    goal: "variant linkage fixture",
  });
  expect(opened.isError).toBeFalsy();
  const sessionId = jsonOf<{ session: WorkSession }>(opened).session.session_id;
  const running = await call("_session_update", { session_id: sessionId, state: "running" });
  expect(running.isError).toBeFalsy();
  const requested = await call("_session_variants", { session_id: sessionId, scope_keys: ["A1"] });
  expect(requested.isError).toBeFalsy();
  return sessionId;
}

/** Propose a create through the public surface; returns the proposal id. */
async function propose(spaceId: string, origin: string, key: string): Promise<string> {
  const result = await call("_scene_propose", {
    space_id: spaceId,
    change_kind: "create",
    target: key,
    preview: "deliver a variant",
    origin,
    payload: {
      category: "nodes",
      input: { semantic_type: "concept", title: "delivered node", provenance: HUMAN, key },
    },
  });
  expect(result.isError).toBeFalsy();
  return jsonOf<{ proposal_id: string }>(result).proposal_id;
}

async function board(): Promise<Board> {
  return jsonOf<Board>(await call("_board_get", {}));
}

function sessionOf(b: Board, sessionId: string): WorkSession {
  const session = b.work_sessions.find((s) => s.session_id === sessionId);
  if (!session) throw new Error(`session '${sessionId}' missing from the board`);
  return session;
}

beforeAll(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v027-variant-linkage-"));
  // Bootstrap the board document (the v03-sessions/v06-steering precedent):
  // _space_create and the board mutators need board.json to exist.
  saveBoard(scenesDir, createBoard());
  server = createFathomMcpServer({ scenesDir });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "fathom-v027-variant-linkage", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
});

afterAll(async () => {
  await client.close();
  await server.close();
  rmSync(scenesDir, { recursive: true, force: true });
});

describe("_scene_propose best-effort variant_request linkage (lluvia Gap 1)", () => {
  it("stamps the proposal id onto the request for all three documented origin forms", async () => {
    const spaceId = "page:v027-link";
    await seedSpace(spaceId);
    const sessionId = await sessionWithVariantRequest(spaceId);

    // The three documented origin-matching forms (core/mcp/server.ts):
    // 1. the session id itself (ses:<slug>);
    // 2. the session-prefixed form (session:ses:<slug>);
    // 3. the bare slug body (<slug>).
    const pid1 = await propose(spaceId, sessionId, "A2");
    const pid2 = await propose(spaceId, `session:${sessionId}`, "A3");
    const pid3 = await propose(spaceId, sessionId.slice("ses:".length), "A4");

    const session = sessionOf(await board(), sessionId);
    expect(session.variant_request).toBeDefined();
    // Every matching propose appended its proposal id, in delivery order.
    expect(session.variant_request!.proposal_ids).toEqual([pid1, pid2, pid3]);
    // PRESERVE: the request record itself is untouched by the linkage.
    expect(session.variant_request!.scope_keys).toEqual(["A1"]);
    expect(session.variant_request!.count).toBe(4);
    expect(Number.isNaN(Date.parse(session.variant_request!.requested_at))).toBe(false);
    // The propose output shape is unchanged (the linkage is invisible to it).
    expect(pid1).toMatch(/^prp:/);
  });

  it("a non-matching origin leaves the request unlinked and the propose succeeds", async () => {
    const spaceId = "page:v027-nomatch";
    await seedSpace(spaceId);
    const sessionId = await sessionWithVariantRequest(spaceId);

    // An origin that matches none of the three forms (not the session id,
    // not session-prefixed, not the bare slug).
    await propose(spaceId, "agent:stranger", "A2");
    await propose(spaceId, `${sessionId}-suffix`, "A3");

    const session = sessionOf(await board(), sessionId);
    expect(session.variant_request).toBeDefined();
    // The request stays unlinked: no proposal_ids ledger was created.
    expect(session.variant_request!.proposal_ids).toBeUndefined();
  });

  it("a propose with no variant_request session is unaffected and still succeeds", async () => {
    // Case A: a session exists but carries no variant_request — a matching
    // origin proposes fine and creates no ledger (the mutator no-op).
    const spaceId = "page:v027-norequest";
    await seedSpace(spaceId);
    const adapterId = "adp:v027-norequest";
    const added = await call("_adapter_add", {
      adapter_id: adapterId,
      kind: "mcp",
      endpoint: "http://127.0.0.1:9",
      capabilities: [],
      owner: "operator",
      permissions: [],
    });
    expect(added.isError).toBeFalsy();
    const opened = await call("_session_open", {
      adapter_id: adapterId,
      originating_space_id: spaceId,
      scope_keys: ["A1"],
      goal: "no variant request",
    });
    expect(opened.isError).toBeFalsy();
    const sessionId = jsonOf<{ session: WorkSession }>(opened).session.session_id;
    const running = await call("_session_update", { session_id: sessionId, state: "running" });
    expect(running.isError).toBeFalsy();

    const pid = await propose(spaceId, sessionId, "A2");
    expect(pid).toMatch(/^prp:/);
    const session = sessionOf(await board(), sessionId);
    expect(session.variant_request).toBeUndefined();

    // Case B: no session on the board matches the origin — the propose still
    // succeeds and the board document is untouched (no board write when
    // nothing matches; the linkage short-circuits on the cheap board read).
    const quietSpace = "page:v027-quiet";
    await seedSpace(quietSpace);
    const boardFile = boardFilePath(scenesDir);
    const before = readFileSync(boardFile);
    const quietPid = await propose(quietSpace, "agent:nobody", "A2");
    expect(quietPid).toMatch(/^prp:/);
    expect(readFileSync(boardFile)).toEqual(before);
  });

  it("the frozen tool surface is untouched (41 tools, frozen _scene_propose input shape)", async () => {
    const { tools } = await client.listTools();
    // No new tool: the surface is exactly the frozen 41-tool set.
    expect(tools.map((t) => t.name).sort()).toEqual([...FROZEN_TOOLS].sort());
    expect(tools).toHaveLength(FROZEN_TOOLS.length);
    // No input schema change: _scene_propose keeps its frozen property set.
    const propose = tools.find((t) => t.name === "_scene_propose")!;
    const schema = propose.inputSchema as { properties?: Record<string, unknown> };
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      [...FROZEN_SCENE_PROPOSE_INPUT].sort(),
    );
  });
});