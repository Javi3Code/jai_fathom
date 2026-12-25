/**
 * Contract tests for the FATHOM MCP discovery server
 * (odd/tasks/fathom-discovery-surface.md, T2 — S1 + S2).
 *
 * The discovery server is a thin proxy over the frozen 41-tool surface: it
 * hosts the real fathom MCP server internally (SDK in-memory transport) and
 * forwards `fathom_invoke` to it, so parity is structural (S2). These tests
 * prove it through the MCP protocol surface only — never internal functions:
 *
 * - `fathom_discover` with no/empty query lists all 41 tools with valid
 *   inputSchema objects; a query filters correctly ("proposal" matches
 *   `_scene_propose` / `_proposal_decide`); a no-match query lists none.
 * - `fathom_tools` lists the full surface cheaply.
 * - `fathom_invoke` parity: for representative calls across domains (reads
 *   `_scene_get` / `_board_get`, the mutator `_scene_propose`, the human
 *   decision `_proposal_decide`) the invoke result equals the result of
 *   calling the tool directly on a separately created real server (same
 *   fixtures, isolated temp scenes dirs). Generated ids (`prp:`/`dec:`/...)
 *   and wall-clock timestamps are the only legitimate differences between two
 *   server instances and are normalized before comparison; the stored scene
 *   state after each mutator pair is compared too, proving the forwarded call
 *   produced the identical domain effect.
 * - unknown tool name and malformed args surface exactly as the real server's
 *   SDK validation does (the invoke error result equals the direct call's).
 *
 * The frozen-surface tests in `server.test.ts` are untouched; the full suite
 * run confirms they still pass (the discovery surface is additive).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createDiscoveryMcpServer, type DiscoveryServerHandle } from "./discovery-server.js";
import { createFathomMcpServer } from "./server.js";
import {
  addElement,
  createBoard,
  createScene,
  getScene,
  saveBoard,
  saveScene,
  type Scene,
} from "../src/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

const DISCOVERY_SPACE = "page:discovery-parity";
const DIRECT_SPACE = "page:discovery-parity";

let scenesDirDiscovery: string;
let scenesDirDirect: string;
let discovery: DiscoveryServerHandle;
let discoveryClient: Client;
let directServer: ReturnType<typeof createFathomMcpServer>;
let directClient: Client;

function textOf(result: CallToolResult): string {
  return result.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

/**
 * Generated ids are `randomUUID()`-based (`el:`, `prp:`, `dec:`, `clog:`,
 * `ver:`, ...) and wall-clock timestamps differ between two server instances
 * by construction. Parity comparison normalizes exactly those; everything
 * else (shape, state, codes, messages, structure) must match verbatim.
 */
const UUID_ID = /^[a-z]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function normalize(value: unknown): unknown {
  if (typeof value === "string") {
    if (UUID_ID.test(value)) return "<uuid-id>";
    if (ISO_TIMESTAMP.test(value)) return "<timestamp>";
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, normalize(v)]),
    );
  }
  return value;
}

/** Comparable view of a tool result: error flag + normalized body. */
function comparable(result: CallToolResult): { isError: boolean; body: unknown } {
  const text = textOf(result);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { isError: result.isError === true, body: normalize(body) };
}

/** Invoke a real-surface tool through the discovery server. */
async function invoke(
  tool: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  return (await discoveryClient.callTool({
    name: "fathom_invoke",
    arguments: { tool, args },
  })) as CallToolResult;
}

/** Call a real-surface tool directly on the separately created real server. */
async function directCall(
  tool: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  return (await directClient.callTool({ name: tool, arguments: args })) as CallToolResult;
}

/** Copy every JSON document from one scenes dir into another (byte-identical stores). */
function copyStore(from: string, to: string): void {
  for (const entry of readdirSync(from)) {
    if (entry.endsWith(".json")) {
      copyFileSync(join(from, entry), join(to, entry));
    }
  }
}

beforeAll(async () => {
  scenesDirDiscovery = mkdtempSync(join(tmpdir(), "fathom-mcp-discovery-"));
  scenesDirDirect = mkdtempSync(join(tmpdir(), "fathom-mcp-discovery-direct-"));

  // The discovery server hosts the real server internally over the SDK
  // in-memory transport; the direct server is a separate instance on a
  // separate temp scenes dir (isolated fixtures, identical content).
  discovery = await createDiscoveryMcpServer({ scenesDir: scenesDirDiscovery });
  const [discoveryTransport, discoveryServerTransport] = InMemoryTransport.createLinkedPair();
  discoveryClient = new Client({ name: "fathom-mcp-discovery-test", version: "0.0.0" });
  await Promise.all([
    discoveryClient.connect(discoveryTransport),
    discovery.server.connect(discoveryServerTransport),
  ]);

  directServer = createFathomMcpServer({ scenesDir: scenesDirDirect });
  const [directTransport, directServerTransport] = InMemoryTransport.createLinkedPair();
  directClient = new Client({ name: "fathom-mcp-discovery-direct-test", version: "0.0.0" });
  await Promise.all([
    directClient.connect(directTransport),
    directServer.connect(directServerTransport),
  ]);

  // Seed the fixture scene + board in the discovery store, then mirror every
  // document byte-for-byte into the direct store: both servers start from
  // identical content, so reads must match exactly and mutator effects must
  // match modulo generated ids and timestamps.
  let scene = createScene(DISCOVERY_SPACE);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Captura de contexto",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDirDiscovery, scene);
  const board = createBoard();
  board.spaces.push({
    space_id: DISCOVERY_SPACE,
    kind: "primary",
    title: "Discovery parity workspace",
    status: "open",
  });
  saveBoard(scenesDirDiscovery, board);
  copyStore(scenesDirDiscovery, scenesDirDirect);
});

afterAll(async () => {
  await discoveryClient.close();
  await discovery.close();
  await directClient.close();
  await directServer.close();
  rmSync(scenesDirDiscovery, { recursive: true, force: true });
  rmSync(scenesDirDirect, { recursive: true, force: true });
});

describe("fathom_discover", () => {
  it("with no query lists all 41 tools with valid inputSchema objects (the live real surface)", async () => {
    const result = (await discoveryClient.callTool({
      name: "fathom_discover",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: Array<{ name: string; description?: string; inputSchema?: unknown }> }>(result);
    expect(tools).toHaveLength(41);
    // Structural parity: the discovered surface is exactly the real server's
    // live tool set (same names, same order-independent set).
    const { tools: liveTools } = await directClient.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(liveTools.map((t) => t.name).sort());
    for (const tool of tools) {
      expect(tool.name, "every tool carries a name").toBeTruthy();
      expect(typeof tool.inputSchema, `tool ${tool.name} inputSchema must be an object`).toBe("object");
      const schema = tool.inputSchema as { type?: string; properties?: Record<string, unknown> };
      expect(schema.type, `tool ${tool.name} inputSchema type`).toBe("object");
      expect(schema.properties, `tool ${tool.name} must declare input properties`).toBeTruthy();
      expect(typeof schema.properties).toBe("object");
    }
  });

  it("with an empty query lists all 41 tools (absent/empty query lists all)", async () => {
    const result = (await discoveryClient.callTool({
      name: "fathom_discover",
      arguments: { query: "" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: unknown[] }>(result);
    expect(tools).toHaveLength(41);
  });

  it("with a query filters correctly: 'proposal' matches _scene_propose and _proposal_decide", async () => {
    const result = (await discoveryClient.callTool({
      name: "fathom_discover",
      arguments: { query: "proposal" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: Array<{ name: string }> }>(result);
    const names = tools.map((t) => t.name);
    expect(names).toContain("_scene_propose");
    expect(names).toContain("_proposal_decide");
    // Filtering actually filters: strictly fewer than the full surface, and
    // every returned tool is part of the real surface.
    expect(tools.length).toBeLessThan(41);
    const { tools: liveTools } = await directClient.listTools();
    const liveNames = new Set(liveTools.map((t) => t.name));
    for (const name of names) {
      expect(liveNames.has(name), `${name} must be a real-surface tool`).toBe(true);
    }
  });

  it("with a query that matches nothing returns an empty list", async () => {
    const result = (await discoveryClient.callTool({
      name: "fathom_discover",
      arguments: { query: "zzz-no-such-tool-zzz" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: unknown[] }>(result);
    expect(tools).toHaveLength(0);
  });

  it("fathom_tools lists the full surface cheaply (same set as discover with no query)", async () => {
    const result = (await discoveryClient.callTool({
      name: "fathom_tools",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: Array<{ name: string }> }>(result);
    expect(tools).toHaveLength(41);
    const { tools: liveTools } = await directClient.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(liveTools.map((t) => t.name).sort());
  });
});

describe("fathom_element (additive discovery read — the context dimension)", () => {
  it("is listed among the discovery tools (the 4th tool, alongside the three discovery tools)", async () => {
    const { tools } = await discoveryClient.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toHaveLength(4);
    expect(names).toContain("fathom_discover");
    expect(names).toContain("fathom_tools");
    expect(names).toContain("fathom_invoke");
    expect(names).toContain("fathom_element");
    // The frozen real surface stays at 41: fathom_element is a discovery-level
    // read, never a real-surface tool.
    const { tools: liveTools } = await directClient.listTools();
    expect(liveTools).toHaveLength(41);
    expect(liveTools.map((t) => t.name)).not.toContain("fathom_element");
  });

  it("returns the content of a seeded element (id, category, key — no whole-scene dump)", async () => {
    const before = getScene(scenesDirDiscovery, DISCOVERY_SPACE);
    const nodeId = before.semantic_layer.nodes[0].id;
    const result = (await discoveryClient.callTool({
      name: "fathom_element",
      arguments: { space_id: DISCOVERY_SPACE, element_id: nodeId },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const body = jsonOf<{ id: string; category: string; key?: string }>(result);
    expect(body.id).toBe(nodeId);
    expect(body.category).toBe("nodes");
    expect(body.key).toBe("A1");
  });

  it("maps a missing element to a typed unknown_element error", async () => {
    const result = (await discoveryClient.callTool({
      name: "fathom_element",
      arguments: { space_id: DISCOVERY_SPACE, element_id: "el:no-such-element" },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_element");
  });

  it("maps a missing space to a typed scene_not_found error", async () => {
    const result = (await discoveryClient.callTool({
      name: "fathom_element",
      arguments: { space_id: "page:no-such-space", element_id: "el:whatever" },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
  });

  it("maps an invalid element id grammar to a typed invalid_input error", async () => {
    const result = (await discoveryClient.callTool({
      name: "fathom_element",
      arguments: { space_id: DISCOVERY_SPACE, element_id: "el:Bad" },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });
});

describe("fathom_invoke contract annotations (advisory R2-invoke-destructive-hint)", () => {
  it("advertises destructiveHint: true — it can forward arbitrary real-surface mutators", async () => {
    // The hint is what a host uses to gate auto-execution/confirmation.
    // fathom_invoke forwards ANY real-surface tool, including mutators and
    // scene/board writers, so a destructive-capable pass-through must not be
    // advertised as non-destructive (R2-invoke-destructive-hint / R3-1).
    const { tools } = await discoveryClient.listTools();
    const invokeTool = tools.find((t) => t.name === "fathom_invoke");
    expect(invokeTool, "fathom_invoke is listed").toBeDefined();
    expect(invokeTool?.annotations).toMatchObject({ destructiveHint: true });
  });
});

describe("fathom_invoke parity (structural: the hosted real server)", () => {
  it("_scene_get through invoke equals the direct call on the real server (byte-identical stores)", async () => {
    const invoked = await invoke("_scene_get", { space_id: DISCOVERY_SPACE });
    const direct = await directCall("_scene_get", { space_id: DIRECT_SPACE });
    expect(invoked).toEqual(direct);
    expect(invoked.isError).toBeFalsy();
    // Sanity: the payload is the fixture scene.
    const body = jsonOf<Scene>(invoked);
    expect(body.semantic_layer.nodes[0].key).toBe("A1");
  });

  it("_board_get through invoke equals the direct call on the real server", async () => {
    const invoked = await invoke("_board_get", {});
    const direct = await directCall("_board_get", {});
    expect(invoked).toEqual(direct);
    expect(invoked.isError).toBeFalsy();
  });

  it("_scene_propose through invoke equals the direct call (generated ids normalized), and the stored scenes stay identical", async () => {
    const before = getScene(scenesDirDiscovery, DISCOVERY_SPACE);
    const nodeId = before.semantic_layer.nodes[0].id;
    const args = {
      space_id: DISCOVERY_SPACE,
      change_kind: "modify" as const,
      target: "A1",
      preview: "Retitle A1 through the discovery surface",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Retitled A1" } },
    };
    const invoked = await invoke("_scene_propose", args);
    const direct = await directCall("_scene_propose", args);
    expect(comparable(invoked)).toEqual(comparable(direct));
    expect(invoked.isError).toBeFalsy();
    const invokedBody = jsonOf<{ proposal_id: string; state: string }>(invoked);
    expect(invokedBody.state).toBe("pending");
    expect(invokedBody.proposal_id).toMatch(/^prp:/);

    // The forwarded mutator produced the identical domain effect: both
    // stored scenes carry exactly one new pending proposal (modulo generated
    // ids and timestamps).
    const sceneA = getScene(scenesDirDiscovery, DISCOVERY_SPACE);
    const sceneB = getScene(scenesDirDirect, DIRECT_SPACE);
    expect(normalize(sceneA)).toEqual(normalize(sceneB));
    expect(sceneA.semantic_layer.agent_actions).toHaveLength(1);
    expect(sceneB.semantic_layer.agent_actions).toHaveLength(1);
  });

  it("_proposal_decide through invoke equals the direct call (generated ids normalized), and the stored scenes stay identical", async () => {
    // Each path decides its own proposal (the ids are per-instance random);
    // the logical operation is identical.
    const before = getScene(scenesDirDiscovery, DISCOVERY_SPACE);
    const nodeId = before.semantic_layer.nodes[0].id;
    const proposeArgs = {
      space_id: DISCOVERY_SPACE,
      change_kind: "modify" as const,
      target: "A1",
      preview: "Retitle A1 for the decision parity check",
      origin: "agent:architect",
      payload: { element_id: nodeId, patch: { title: "Retitled A1 (decided)" } },
    };
    const invokedPropose = jsonOf<{ proposal_id: string }>(
      await invoke("_scene_propose", proposeArgs),
    );
    const directPropose = jsonOf<{ proposal_id: string }>(
      await directCall("_scene_propose", proposeArgs),
    );

    const invokedDecide = await invoke("_proposal_decide", {
      space_id: DISCOVERY_SPACE,
      proposal_id: invokedPropose.proposal_id,
      outcome: "accepted",
      actor: "operator",
      rationale: "parity check",
    });
    const directDecide = await directCall("_proposal_decide", {
      space_id: DIRECT_SPACE,
      proposal_id: directPropose.proposal_id,
      outcome: "accepted",
      actor: "operator",
      rationale: "parity check",
    });
    expect(comparable(invokedDecide)).toEqual(comparable(directDecide));
    expect(invokedDecide.isError).toBeFalsy();
    const invokedBody = jsonOf<{ state: string }>(invokedDecide);
    expect(invokedBody.state).toBe("accepted");

    // Both stored scenes carry the applied decision (modulo generated ids and
    // timestamps): the forwarded decision produced the identical domain effect.
    const sceneA = getScene(scenesDirDiscovery, DISCOVERY_SPACE);
    const sceneB = getScene(scenesDirDirect, DIRECT_SPACE);
    expect(normalize(sceneA)).toEqual(normalize(sceneB));
    const actionA = sceneA.semantic_layer.agent_actions.find(
      (a) => a.proposal_id === invokedPropose.proposal_id,
    );
    expect(actionA?.state).toBe("accepted");
    expect(sceneA.semantic_layer.nodes[0].title).toBe("Retitled A1 (decided)");
  });

  it("an unknown tool name returns the same typed error as the real server", async () => {
    const invoked = await invoke("_nonexistent_tool", {});
    const direct = await directCall("_nonexistent_tool", {});
    expect(invoked).toEqual(direct);
    expect(invoked.isError).toBe(true);
    const text = textOf(invoked);
    expect(text).toContain("-32602");
    expect(text).toContain("not found");
  });

  it("malformed args surface exactly as the real server's SDK validation", async () => {
    // `_scene_search` limit must be an integer: the real server's zod
    // boundary rejects "10" with the -32602 Input validation error envelope.
    const args = { space_id: DISCOVERY_SPACE, query: "a", limit: "10" };
    const invoked = await invoke("_scene_search", args);
    const direct = await directCall("_scene_search", args);
    expect(invoked).toEqual(direct);
    expect(invoked.isError).toBe(true);
    const text = textOf(invoked);
    expect(text).toContain("-32602");
    expect(text).toContain("Input validation error");
  });
});