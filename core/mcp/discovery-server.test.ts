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
 *   calling the tool directly on a separately created real server. Each
 *   parity test seeds its own fresh temp scenes dirs (advisory R3-4), so the
 *   proof is order-independent. Generated ids (`prp:`/`dec:`/...) and
 *   wall-clock timestamps are the only legitimate differences between two
 *   server instances and are normalized before comparison; the stored scene
 *   state after each mutator pair is compared too, proving the forwarded call
 *   produced the identical domain effect.
 * - `fathom_invoke` with `args` omitted forwards a no-arg tool unchanged —
 *   the documented "omit or pass {} for tools that take none" path
 *   (advisory R3-2).
 * - unknown tool name and malformed args surface exactly as the real server's
 *   SDK validation does (the invoke error result equals the direct call's).
 *
 * - cleanup resilience (advisory R3): `closeParityPair` settles all four
 *   handle closes together and always removes both temp scenes dirs, so a
 *   cleanup rejection never leaks handles/dirs and never replaces the real
 *   failure of the parity test that invoked it from its `finally`.
 *
 * The frozen-surface tests in `server.test.ts` are untouched; the full suite
 * run confirms they still pass (the discovery surface is additive).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
import {
  MemoryProviderError,
  parseFathomRecordId,
  type MemoryProvider,
  type MemoryRecordInput,
  type MemorySearchHit,
} from "../src/integrations/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

// R2-space-constants: both servers intentionally use the SAME space id. The
// parity proof compares the same logical space served from two separate temp
// scenes dirs; isolation comes from the separate directories, NOT from
// distinct space ids. Do not "fix" these into different ids — the mirrored
// stores (copyStore + byte-identical reads) require both to carry the same
// space.
const DISCOVERY_SPACE = "page:discovery-parity";
const DIRECT_SPACE = "page:discovery-parity";

/**
 * A parity pair: a discovery server (hosting the real server internally) and
 * a separately created real server, each on its own fresh temp scenes dir,
 * seeded from identical fixture content (advisory R3-4: one pair per test,
 * so mutator effects never leak across tests).
 */
interface ParityPair {
  scenesDirDiscovery: string;
  scenesDirDirect: string;
  discovery: DiscoveryServerHandle;
  discoveryClient: Client;
  directServer: ReturnType<typeof createFathomMcpServer>;
  directClient: Client;
}

/**
 * The shared pair for the read-only discover/element/annotation tests, and
 * their single canonical access path: those suites reach the clients and the
 * scenes dir through `globalPair.*`, the same pair-based style the parity
 * tests use through their own `pair` (advisory R2 — no second module-level
 * alias set pointing at the same objects).
 */
let globalPair: ParityPair;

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

/**
 * Invoke a real-surface tool through the pair's discovery server. `args`
 * omitted exercises the documented "omit or pass {} for tools that take
 * none" path of fathom_invoke (advisory R3-2).
 */
async function invokeVia(
  pair: ParityPair,
  tool: string,
  args?: Record<string, unknown>,
): Promise<CallToolResult> {
  return (await pair.discoveryClient.callTool({
    name: "fathom_invoke",
    arguments: args === undefined ? { tool } : { tool, args },
  })) as CallToolResult;
}

/** Call a real-surface tool directly on the pair's separately created real server. */
async function directCallVia(
  pair: ParityPair,
  tool: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  return (await pair.directClient.callTool({ name: tool, arguments: args })) as CallToolResult;
}

/**
 * Recursively mirror one scenes dir into another (byte-identical stores):
 * every file at every depth, preserving the directory layout (advisory
 * R3-5). The old top-level-`*.json`-only mirror would silently diverge the
 * two stores if the layout ever nested documents.
 */
function copyStore(from: string, to: string): void {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dest = join(to, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(dest, { recursive: true });
      copyStore(src, dest);
    } else if (entry.isFile()) {
      copyFileSync(src, dest);
    }
  }
}

/** Seed the fixture scene + board into a scenes dir. */
function seedFixture(scenesDir: string): void {
  let scene = createScene(DISCOVERY_SPACE);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Captura de contexto",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
  const board = createBoard();
  board.spaces.push({
    space_id: DISCOVERY_SPACE,
    kind: "primary",
    title: "Discovery parity workspace",
    status: "open",
  });
  saveBoard(scenesDir, board);
}

/**
 * Create a fresh parity pair: two isolated temp scenes dirs, the discovery
 * server + the direct real server connected over SDK in-memory transports,
 * the fixture seeded in the discovery store and mirrored byte-for-byte into
 * the direct store (identical starting content).
 */
async function createParityPair(): Promise<ParityPair> {
  const scenesDirDiscovery = mkdtempSync(join(tmpdir(), "fathom-mcp-discovery-"));
  const scenesDirDirect = mkdtempSync(join(tmpdir(), "fathom-mcp-discovery-direct-"));

  // The discovery server hosts the real server internally over the SDK
  // in-memory transport; the direct server is a separate instance on a
  // separate temp scenes dir (isolated fixtures, identical content).
  const discovery = await createDiscoveryMcpServer({ scenesDir: scenesDirDiscovery });
  const [discoveryTransport, discoveryServerTransport] = InMemoryTransport.createLinkedPair();
  const discoveryClient = new Client({ name: "fathom-mcp-discovery-test", version: "0.0.0" });
  await Promise.all([
    discoveryClient.connect(discoveryTransport),
    discovery.server.connect(discoveryServerTransport),
  ]);

  const directServer = createFathomMcpServer({ scenesDir: scenesDirDirect });
  const [directTransport, directServerTransport] = InMemoryTransport.createLinkedPair();
  const directClient = new Client({ name: "fathom-mcp-discovery-direct-test", version: "0.0.0" });
  await Promise.all([
    directClient.connect(directTransport),
    directServer.connect(directServerTransport),
  ]);

  // Seed the fixture scene + board in the discovery store, then mirror every
  // document byte-for-byte into the direct store: both servers start from
  // identical content, so reads must match exactly and mutator effects must
  // match modulo generated ids and timestamps.
  seedFixture(scenesDirDiscovery);
  copyStore(scenesDirDiscovery, scenesDirDirect);

  return {
    scenesDirDiscovery,
    scenesDirDirect,
    discovery,
    discoveryClient,
    directServer,
    directClient,
  };
}

/**
 * Close a parity pair and remove its temp scenes dirs.
 *
 * Every parity test calls this from a `finally`, so cleanup must never mask
 * the test's real failure (advisory R3): the four handle closes are started
 * together and all settled (`Promise.allSettled`), so one rejecting close no
 * longer short-circuits the others, and both temp-dir removals are always
 * attempted. Cleanup problems are reported on stderr instead of thrown —
 * throwing here would replace the assertion error under investigation and
 * leak the remaining handles and dirs.
 */
async function closeParityPair(pair: ParityPair): Promise<void> {
  const closeLabels = ["discoveryClient", "discovery", "directClient", "directServer"] as const;
  const results = await Promise.allSettled([
    pair.discoveryClient.close(),
    pair.discovery.close(),
    pair.directClient.close(),
    pair.directServer.close(),
  ]);
  const problems = results.flatMap((result, index) =>
    result.status === "rejected" ? [`${closeLabels[index]}: ${String(result.reason)}`] : [],
  );
  for (const scenesDir of [pair.scenesDirDiscovery, pair.scenesDirDirect]) {
    try {
      rmSync(scenesDir, { recursive: true, force: true });
    } catch (error) {
      problems.push(`rmSync(${scenesDir}): ${String(error)}`);
    }
  }
  if (problems.length > 0) {
    console.error(`closeParityPair: cleanup incomplete (non-fatal) — ${problems.join("; ")}`);
  }
}

beforeAll(async () => {
  // The shared pair serves the read-only discover/element/annotation tests;
  // it is never mutated — the parity mutator tests create and close their
  // own fresh pairs (R3-4).
  globalPair = await createParityPair();
});

afterAll(async () => {
  await closeParityPair(globalPair);
});

describe("fathom_discover", () => {
  it("with no query lists all 41 tools with valid inputSchema objects (the live real surface)", async () => {
    const result = (await globalPair.discoveryClient.callTool({
      name: "fathom_discover",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: Array<{ name: string; description?: string; inputSchema?: unknown }> }>(result);
    expect(tools).toHaveLength(41);
    // Structural parity: the discovered surface is exactly the real server's
    // live tool set (same names, same order-independent set).
    const { tools: liveTools } = await globalPair.directClient.listTools();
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
    const result = (await globalPair.discoveryClient.callTool({
      name: "fathom_discover",
      arguments: { query: "" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: unknown[] }>(result);
    expect(tools).toHaveLength(41);
  });

  it("with a query filters correctly: 'proposal' matches _scene_propose and _proposal_decide", async () => {
    const result = (await globalPair.discoveryClient.callTool({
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
    const { tools: liveTools } = await globalPair.directClient.listTools();
    const liveNames = new Set(liveTools.map((t) => t.name));
    for (const name of names) {
      expect(liveNames.has(name), `${name} must be a real-surface tool`).toBe(true);
    }
  });

  it("a title-only match returns a payload where the query is visible (R3-3: the summary carries title)", async () => {
    // "get scene" appears ONLY in _scene_get's title ("Get scene") — not in
    // its name ("_scene_get") nor its description. The filter matches on
    // title, so the returned entry must expose it; otherwise the query would
    // appear nowhere in the payload (reads as a broken filter).
    const result = (await globalPair.discoveryClient.callTool({
      name: "fathom_discover",
      arguments: { query: "get scene" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: Array<{ name: string; title?: string }> }>(result);
    expect(tools.map((t) => t.name)).toEqual(["_scene_get"]);
    expect(tools[0].title).toBe("Get scene");
    // The matched query is visible in the returned payload.
    expect(textOf(result).toLowerCase()).toContain("get scene");
  });

  it("with a query that matches nothing returns an empty list", async () => {
    const result = (await globalPair.discoveryClient.callTool({
      name: "fathom_discover",
      arguments: { query: "zzz-no-such-tool-zzz" },
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: unknown[] }>(result);
    expect(tools).toHaveLength(0);
  });

  it("fathom_tools lists the full surface cheaply (same set as discover with no query)", async () => {
    const result = (await globalPair.discoveryClient.callTool({
      name: "fathom_tools",
      arguments: {},
    })) as CallToolResult;
    expect(result.isError).toBeFalsy();
    const { tools } = jsonOf<{ tools: Array<{ name: string }> }>(result);
    expect(tools).toHaveLength(41);
    const { tools: liveTools } = await globalPair.directClient.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(liveTools.map((t) => t.name).sort());
  });
});

describe("fathom_element (additive discovery read — the context dimension)", () => {
  it("is listed among the discovery tools (the 7th tool, alongside the discovery reads)", async () => {
    const { tools } = await globalPair.discoveryClient.listTools();
    const names = tools.map((t) => t.name);
    // 4 discovery tools + the 3 memory-provider discovery tools
    // (fathom-rhizoma-adapter T2/T9: fathom_index_scene, fathom_semantic_search,
    // fathom_suggest_relations).
    expect(names).toHaveLength(7);
    expect(names).toContain("fathom_discover");
    expect(names).toContain("fathom_tools");
    expect(names).toContain("fathom_invoke");
    expect(names).toContain("fathom_element");
    expect(names).toContain("fathom_index_scene");
    expect(names).toContain("fathom_semantic_search");
    expect(names).toContain("fathom_suggest_relations");
    // The frozen real surface stays at 41: the discovery tools are never
    // real-surface tools.
    const { tools: liveTools } = await globalPair.directClient.listTools();
    expect(liveTools).toHaveLength(41);
    expect(liveTools.map((t) => t.name)).not.toContain("fathom_element");
    expect(liveTools.map((t) => t.name)).not.toContain("fathom_index_scene");
    expect(liveTools.map((t) => t.name)).not.toContain("fathom_semantic_search");
    expect(liveTools.map((t) => t.name)).not.toContain("fathom_suggest_relations");
  });

  it("returns the content of a seeded element (id, category, key — no whole-scene dump)", async () => {
    const before = getScene(globalPair.scenesDirDiscovery, DISCOVERY_SPACE);
    const nodeId = before.semantic_layer.nodes[0].id;
    const result = (await globalPair.discoveryClient.callTool({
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
    const result = (await globalPair.discoveryClient.callTool({
      name: "fathom_element",
      arguments: { space_id: DISCOVERY_SPACE, element_id: "el:no-such-element" },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("unknown_element");
  });

  it("maps a missing space to a typed scene_not_found error", async () => {
    const result = (await globalPair.discoveryClient.callTool({
      name: "fathom_element",
      arguments: { space_id: "page:no-such-space", element_id: "el:whatever" },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("scene_not_found");
  });

  it("maps an invalid element id grammar to a typed invalid_input error", async () => {
    const result = (await globalPair.discoveryClient.callTool({
      name: "fathom_element",
      arguments: { space_id: DISCOVERY_SPACE, element_id: "el:Bad" },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid_input");
  });
});

describe("memory provider discovery tools (fathom-rhizoma-adapter T2 — S1 + S4)", () => {
  /**
   * A minimal in-memory provider injected through the discovery server's
   * `memoryProvider` option: the happy-path proof runs without any Rhizoma
   * installation (the adapters themselves are proven in
   * test/contract/v032-memory-provider.test.ts).
   */
  class FakeProvider implements MemoryProvider {
    readonly name = "fake-memory";
    readonly records = new Map<string, MemoryRecordInput>();

    async index(record: MemoryRecordInput): Promise<{ id: string; created: boolean }> {
      const id = record.id ?? `fake-${this.records.size + 1}`;
      const created = !this.records.has(id);
      this.records.set(id, { ...record, id });
      return { id, created };
    }

    async search(
      query: string,
      options?: { topK?: number },
    ): Promise<MemorySearchHit[]> {
      const q = query.toLowerCase();
      return [...this.records.values()]
        .filter((record) => record.content.toLowerCase().includes(q))
        .slice(0, options?.topK ?? 10)
        .map((record) => {
          // R2-FAKE-PROVIDER: the shipped adapters synthesize the hit
          // provenance from the deterministic record id and emit ONLY
          // space_id + element_id — the fake must not prove a wider contract
          // than the adapters implement. The record's full provenance is an
          // INDEX-side input (what `index` receives), never a search-side
          // output.
          const coordinates = parseFathomRecordId(record.id as string);
          return {
            id: record.id as string,
            title: record.title,
            content: record.content,
            ...(coordinates !== null
              ? {
                  provenance: {
                    space_id: coordinates.spaceId,
                    element_id: coordinates.elementId,
                  },
                }
              : {}),
          };
        });
    }

    async related(): Promise<MemorySearchHit[]> {
      return [];
    }
  }

  /** A discovery server + connected client on a fresh temp scenes dir. */
  async function createTestDiscovery(
    memoryProvider: MemoryProvider | null,
  ): Promise<{ scenesDir: string; client: Client; close: () => Promise<void> }> {
    const scenesDir = mkdtempSync(join(tmpdir(), "fathom-mcp-memory-"));
    seedFixture(scenesDir);
    const discovery = await createDiscoveryMcpServer({ scenesDir, memoryProvider });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "fathom-mcp-memory-test", version: "0.0.0" });
    await Promise.all([
      client.connect(clientTransport),
      discovery.server.connect(serverTransport),
    ]);
    return {
      scenesDir,
      client,
      close: async () => {
        await client.close();
        await discovery.close();
        rmSync(scenesDir, { recursive: true, force: true });
      },
    };
  }

  it("fathom_index_scene indexes the scene's living elements as provider records with provenance", async () => {
    const provider = new FakeProvider();
    const { client, close } = await createTestDiscovery(provider);
    try {
      const result = (await client.callTool({
        name: "fathom_index_scene",
        arguments: { space_id: DISCOVERY_SPACE },
      })) as CallToolResult;
      expect(result.isError).toBeFalsy();
      const body = jsonOf<{
        space_id: string;
        indexed: number;
        records: Array<{
          element_id: string;
          key?: string;
          title: string;
          semantic_type: string;
          record_id: string;
          created: boolean;
        }>;
      }>(result);
      expect(body.space_id).toBe(DISCOVERY_SPACE);
      expect(body.indexed).toBe(1);
      expect(body.records).toHaveLength(1);
      expect(body.records[0]).toMatchObject({
        key: "A1",
        title: "Captura de contexto",
        semantic_type: "concept",
        created: true,
      });
      // The record id is the deterministic FATHOM carrier of the provenance.
      expect(body.records[0].record_id).toBe(
        `fathom:${DISCOVERY_SPACE}:${body.records[0].element_id}`,
      );
      // The provider received the record with the full FATHOM provenance.
      const stored = [...provider.records.values()][0];
      expect(stored.provenance).toMatchObject({
        space_id: DISCOVERY_SPACE,
        element_id: body.records[0].element_id,
        key: "A1",
        title: "Captura de contexto",
        semantic_type: "concept",
      });
      expect(typeof stored.provenance?.text).toBe("string");
      expect(stored.content).toContain("Captura de contexto");
    } finally {
      await close();
    }
  });

  it("fathom_index_scene maps a missing space to the typed scene_not_found error", async () => {
    const { client, close } = await createTestDiscovery(new FakeProvider());
    try {
      const result = (await client.callTool({
        name: "fathom_index_scene",
        arguments: { space_id: "page:no-such-space" },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("scene_not_found");
    } finally {
      await close();
    }
  });

  it("fathom_semantic_search delegates to the provider and carries the FATHOM provenance the adapters emit (space_id + element_id only — R2-FAKE-PROVIDER)", async () => {
    const provider = new FakeProvider();
    const { client, close } = await createTestDiscovery(provider);
    try {
      await provider.index({
        id: `fathom:${DISCOVERY_SPACE}:el:seeded`,
        content: "Captura de contexto semantic search fixture",
        title: "Captura de contexto",
        semanticType: "concept",
        provenance: {
          space_id: DISCOVERY_SPACE,
          element_id: "el:seeded",
          key: "A1",
          title: "Captura de contexto",
          semantic_type: "concept",
          text: "Captura de contexto",
        },
      });
      const result = (await client.callTool({
        name: "fathom_semantic_search",
        arguments: { query: "semantic search fixture", top_k: 5 },
      })) as CallToolResult;
      expect(result.isError).toBeFalsy();
      const body = jsonOf<{ query: string; results: MemorySearchHit[] }>(result);
      expect(body.query).toBe("semantic search fixture");
      expect(body.results).toHaveLength(1);
      // Results carry the FATHOM provenance so they trace back to elements —
      // EXACTLY the coordinates the shipped adapters synthesize from the
      // deterministic record id (space_id + element_id). The record was
      // indexed with the full provenance (key/title/semantic_type), but the
      // search-side contract is the narrower one: the fake must not return
      // fields no adapter can emit (R2-FAKE-PROVIDER).
      expect(body.results[0].provenance).toEqual({
        space_id: DISCOVERY_SPACE,
        element_id: "el:seeded",
      });
    } finally {
      await close();
    }
  });

  it("fathom_semantic_search filters by space_id when given", async () => {
    const provider = new FakeProvider();
    const { client, close } = await createTestDiscovery(provider);
    try {
      await provider.index({
        id: `fathom:${DISCOVERY_SPACE}:el:here`,
        content: "shared fixture text",
        provenance: { space_id: DISCOVERY_SPACE, element_id: "el:here" },
      });
      await provider.index({
        id: "fathom:page:other:el:there",
        content: "shared fixture text",
        provenance: { space_id: "page:other", element_id: "el:there" },
      });
      const result = (await client.callTool({
        name: "fathom_semantic_search",
        arguments: { query: "shared fixture", space_id: DISCOVERY_SPACE },
      })) as CallToolResult;
      expect(result.isError).toBeFalsy();
      const body = jsonOf<{ results: MemorySearchHit[] }>(result);
      expect(body.results).toHaveLength(1);
      expect(body.results[0].provenance).toMatchObject({ space_id: DISCOVERY_SPACE });
    } finally {
      await close();
    }
  });

  /**
   * A provider that commits the FIRST record and refuses the second: the
   * partial-write observability proof (S7 — elements 1..N-1 are already
   * committed to the external provider when element N fails).
   */
  class PartialFailProvider implements MemoryProvider {
    readonly name = "partial-fail-memory";
    readonly records = new Map<string, MemoryRecordInput>();

    async index(record: MemoryRecordInput): Promise<{ id: string; created: boolean }> {
      if (this.records.size >= 1) {
        throw new MemoryProviderError("store exploded mid-write", "provider_error");
      }
      const id = record.id ?? `pf-${this.records.size + 1}`;
      this.records.set(id, record);
      return { id, created: true };
    }

    async search(): Promise<MemorySearchHit[]> {
      return [];
    }

    async related(): Promise<MemorySearchHit[]> {
      return [];
    }
  }

  it("fathom_index_scene reports the indexed count and the failing element when a partial write occurs (S7)", async () => {
    // A scene with TWO living elements: the provider commits the first and
    // refuses the second — the partial state must be observable (indexed
    // count + per-element failure info), not a bare `code: message`.
    const scenesDir = mkdtempSync(join(tmpdir(), "fathom-mcp-partial-"));
    try {
      let scene = createScene(DISCOVERY_SPACE);
      scene = addElement(scene, "nodes", {
        semantic_type: "concept",
        title: "First element",
        provenance: HUMAN,
        key: "A1",
      });
      scene = addElement(scene, "nodes", {
        semantic_type: "task",
        title: "Second element",
        provenance: HUMAN,
        key: "A2",
      });
      const firstId = scene.semantic_layer.nodes[0].id;
      const secondId = scene.semantic_layer.nodes[1].id;
      saveScene(scenesDir, scene);

      const provider = new PartialFailProvider();
      const discovery = await createDiscoveryMcpServer({ scenesDir, memoryProvider: provider });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "fathom-mcp-partial-test", version: "0.0.0" });
      await Promise.all([
        client.connect(clientTransport),
        discovery.server.connect(serverTransport),
      ]);
      try {
        const result = (await client.callTool({
          name: "fathom_index_scene",
          arguments: { space_id: DISCOVERY_SPACE },
        })) as CallToolResult;
        expect(result.isError).toBe(true);
        const body = jsonOf<{
          space_id: string;
          indexed: number;
          records: Array<{ element_id: string }>;
          failure: { element_id: string; code: string; message: string };
        }>(result);
        expect(body.space_id).toBe(DISCOVERY_SPACE);
        // What succeeded is reported: one element committed before the failure.
        expect(body.indexed).toBe(1);
        expect(body.records).toHaveLength(1);
        expect(body.records[0].element_id).toBe(firstId);
        // What failed is reported: the failing element, the typed code and
        // the provider message.
        expect(body.failure.element_id).toBe(secondId);
        expect(body.failure.code).toBe("provider_error");
        expect(body.failure.message).toContain("store exploded");
        // The partial state is real: the first record reached the provider.
        expect(provider.records.size).toBe(1);
      } finally {
        await client.close();
        await discovery.close();
      }
    } finally {
      rmSync(scenesDir, { recursive: true, force: true });
    }
  });

  /**
   * A provider that refuses the VERY FIRST record: the first-element failure
   * case of the partial-write observability proof (R3-partial-write-first-
   * element-failure-uncovered) — indexed: 0, empty records, still isError.
   */
  class FirstElementFailProvider implements MemoryProvider {
    readonly name = "first-fail-memory";

    async index(): Promise<{ id: string; created: boolean }> {
      throw new MemoryProviderError("store refused the very first write", "provider_error");
    }

    async search(): Promise<MemorySearchHit[]> {
      return [];
    }

    async related(): Promise<MemorySearchHit[]> {
      return [];
    }
  }

  it("fathom_index_scene reports indexed: 0 and the failing FIRST element when the very first write fails", async () => {
    // A scene with TWO living elements: the provider refuses the FIRST index
    // call — the partial state must be observable (indexed: 0, empty records,
    // the failing element), not a bare `code: message`.
    const scenesDir = mkdtempSync(join(tmpdir(), "fathom-mcp-firstfail-"));
    try {
      let scene = createScene(DISCOVERY_SPACE);
      scene = addElement(scene, "nodes", {
        semantic_type: "concept",
        title: "First element",
        provenance: HUMAN,
        key: "A1",
      });
      scene = addElement(scene, "nodes", {
        semantic_type: "task",
        title: "Second element",
        provenance: HUMAN,
        key: "A2",
      });
      const firstId = scene.semantic_layer.nodes[0].id;
      saveScene(scenesDir, scene);

      const discovery = await createDiscoveryMcpServer({
        scenesDir,
        memoryProvider: new FirstElementFailProvider(),
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "fathom-mcp-firstfail-test", version: "0.0.0" });
      await Promise.all([
        client.connect(clientTransport),
        discovery.server.connect(serverTransport),
      ]);
      try {
        const result = (await client.callTool({
          name: "fathom_index_scene",
          arguments: { space_id: DISCOVERY_SPACE },
        })) as CallToolResult;
        expect(result.isError).toBe(true);
        const body = jsonOf<{
          space_id: string;
          indexed: number;
          records: Array<{ element_id: string }>;
          failure: { element_id: string; code: string; message: string };
        }>(result);
        expect(body.space_id).toBe(DISCOVERY_SPACE);
        // Nothing was committed: the FIRST element already failed.
        expect(body.indexed).toBe(0);
        expect(body.records).toEqual([]);
        // The failing element, the typed code and the provider message.
        expect(body.failure.element_id).toBe(firstId);
        expect(body.failure.code).toBe("provider_error");
        expect(body.failure.message).toContain("very first write");
      } finally {
        await client.close();
        await discovery.close();
      }
    } finally {
      rmSync(scenesDir, { recursive: true, force: true });
    }
  });

  it("the fathom_semantic_search description advertises exactly the provenance the adapters emit (S6)", async () => {
    const { tools } = await globalPair.discoveryClient.listTools();
    const description =
      tools.find((t) => t.name === "fathom_semantic_search")?.description ?? "";
    expect(description.length, "the tool declares a description").toBeGreaterThan(0);
    // The REAL provenance: space_id + element_id only — both shipped adapters
    // synthesize it from the deterministic record id.
    expect(description).toContain("space_id, element_id");
    // No overclaim: the description must not advertise key/title/semantic_type
    // as provenance the results carry (S6 — the description is the only
    // contract a host reads).
    expect(description).not.toContain("semantic_type");
    expect(description).not.toContain("title");
    expect(description).not.toContain("key");
  });

  it("the integration_unavailable guidance names the provider kind: indexing requires FATHOM_RHIZOMA_PROVIDER=cli (S8)", async () => {
    const { client, close } = await createTestDiscovery(null);
    try {
      const indexResult = (await client.callTool({
        name: "fathom_index_scene",
        arguments: { space_id: DISCOVERY_SPACE },
      })) as CallToolResult;
      expect(indexResult.isError).toBe(true);
      const indexText = textOf(indexResult);
      expect(indexText).toContain("integration_unavailable");
      // S8: the misconfiguration is discoverable from the tool's own message —
      // indexing requires the CLI provider kind (Rhizoma MCP has no write tool).
      expect(indexText).toContain("FATHOM_RHIZOMA_PROVIDER=cli");
      expect(indexText).toContain("no write tool");

      const searchResult = (await client.callTool({
        name: "fathom_semantic_search",
        arguments: { query: "anything" },
      })) as CallToolResult;
      expect(searchResult.isError).toBe(true);
      const searchText = textOf(searchResult);
      expect(searchText).toContain("integration_unavailable");
      // The search guidance names both provider kinds (mcp for search/related,
      // cli for indexing).
      expect(searchText).toContain("FATHOM_RHIZOMA_PROVIDER");
      expect(searchText).toContain("mcp");
      expect(searchText).toContain("cli");
    } finally {
      await close();
    }
  });

  it("all three memory tools answer the typed integration_unavailable when no provider is configured (deny-by-default, S1)", async () => {
    const { client, close } = await createTestDiscovery(null);
    try {
      const indexResult = (await client.callTool({
        name: "fathom_index_scene",
        arguments: { space_id: DISCOVERY_SPACE },
      })) as CallToolResult;
      expect(indexResult.isError).toBe(true);
      expect(textOf(indexResult)).toContain("integration_unavailable");

      const searchResult = (await client.callTool({
        name: "fathom_semantic_search",
        arguments: { query: "anything" },
      })) as CallToolResult;
      expect(searchResult.isError).toBe(true);
      expect(textOf(searchResult)).toContain("integration_unavailable");

      // R2-STALE-TEST-TITLE: the title said «both tools» — the memory surface
      // grew to THREE tools in increment 3 (fathom_suggest_relations); the
      // deny-by-default answer covers all of them.
      const suggestResult = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: DISCOVERY_SPACE, element_id: "el:whatever" },
      })) as CallToolResult;
      expect(suggestResult.isError).toBe(true);
      expect(textOf(suggestResult)).toContain("integration_unavailable");
    } finally {
      await close();
    }
  });
});

describe("fathom_invoke contract annotations (advisory R2-invoke-destructive-hint)", () => {
  it("advertises destructiveHint: true — it can forward arbitrary real-surface mutators", async () => {
    // The hint is what a host uses to gate auto-execution/confirmation.
    // fathom_invoke forwards ANY real-surface tool, including mutators and
    // scene/board writers, so a destructive-capable pass-through must not be
    // advertised as non-destructive (R2-invoke-destructive-hint / R3-1).
    const { tools } = await globalPair.discoveryClient.listTools();
    const invokeTool = tools.find((t) => t.name === "fathom_invoke");
    expect(invokeTool, "fathom_invoke is listed").toBeDefined();
    expect(invokeTool?.annotations).toMatchObject({ destructiveHint: true });
  });
});

describe("fathom_invoke parity (structural: the hosted real server)", () => {
  // Each test creates and closes its own fresh parity pair (fresh temp
  // scenes dirs, fixture re-seeded per test — advisory R3-4), so the parity
  // proof is order-independent: mutator effects land only in that test's
  // dirs, and a single-test retry or shuffled/isolated run starts from
  // identical content.
  it("_scene_get through invoke equals the direct call on the real server (byte-identical stores)", async () => {
    const pair = await createParityPair();
    try {
      const invoked = await invokeVia(pair, "_scene_get", { space_id: DISCOVERY_SPACE });
      const direct = await directCallVia(pair, "_scene_get", { space_id: DIRECT_SPACE });
      expect(invoked).toEqual(direct);
      expect(invoked.isError).toBeFalsy();
      // Sanity: the payload is the fixture scene.
      const body = jsonOf<Scene>(invoked);
      expect(body.semantic_layer.nodes[0].key).toBe("A1");
    } finally {
      await closeParityPair(pair);
    }
  });

  it("_board_get through invoke equals the direct call on the real server", async () => {
    const pair = await createParityPair();
    try {
      const invoked = await invokeVia(pair, "_board_get", {});
      const direct = await directCallVia(pair, "_board_get", {});
      expect(invoked).toEqual(direct);
      expect(invoked.isError).toBeFalsy();
    } finally {
      await closeParityPair(pair);
    }
  });

  it("forwards a no-arg tool with args omitted — the documented omit-or-{} path (R3-2)", async () => {
    // fathom_invoke's schema documents "omit or pass {} for tools that take
    // none": the args.args ?? {} default must forward the call unchanged.
    // _board_get takes no arguments (inputSchema: z.object({})).
    const pair = await createParityPair();
    try {
      const invoked = await invokeVia(pair, "_board_get");
      const direct = await directCallVia(pair, "_board_get", {});
      expect(invoked).toEqual(direct);
      expect(invoked.isError).toBeFalsy();
      const body = jsonOf<{ spaces: unknown[] }>(invoked);
      expect(body.spaces).toHaveLength(1);
    } finally {
      await closeParityPair(pair);
    }
  });

  it("_scene_propose through invoke equals the direct call (generated ids normalized), and the stored scenes stay identical", async () => {
    const pair = await createParityPair();
    try {
      const before = getScene(pair.scenesDirDiscovery, DISCOVERY_SPACE);
      const nodeId = before.semantic_layer.nodes[0].id;
      const args = {
        space_id: DISCOVERY_SPACE,
        change_kind: "modify" as const,
        target: "A1",
        preview: "Retitle A1 through the discovery surface",
        origin: "agent:architect",
        payload: { element_id: nodeId, patch: { title: "Retitled A1" } },
      };
      const invoked = await invokeVia(pair, "_scene_propose", args);
      const direct = await directCallVia(pair, "_scene_propose", args);
      expect(comparable(invoked)).toEqual(comparable(direct));
      expect(invoked.isError).toBeFalsy();
      const invokedBody = jsonOf<{ proposal_id: string; state: string }>(invoked);
      expect(invokedBody.state).toBe("pending");
      expect(invokedBody.proposal_id).toMatch(/^prp:/);

      // The forwarded mutator produced the identical domain effect: both
      // stored scenes carry exactly one new pending proposal (modulo generated
      // ids and timestamps).
      const sceneA = getScene(pair.scenesDirDiscovery, DISCOVERY_SPACE);
      const sceneB = getScene(pair.scenesDirDirect, DIRECT_SPACE);
      expect(normalize(sceneA)).toEqual(normalize(sceneB));
      expect(sceneA.semantic_layer.agent_actions).toHaveLength(1);
      expect(sceneB.semantic_layer.agent_actions).toHaveLength(1);
    } finally {
      await closeParityPair(pair);
    }
  });

  it("_proposal_decide through invoke equals the direct call (generated ids normalized), and the stored scenes stay identical", async () => {
    const pair = await createParityPair();
    try {
      // Each path decides its own proposal (the ids are per-instance random);
      // the logical operation is identical.
      const before = getScene(pair.scenesDirDiscovery, DISCOVERY_SPACE);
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
        await invokeVia(pair, "_scene_propose", proposeArgs),
      );
      const directPropose = jsonOf<{ proposal_id: string }>(
        await directCallVia(pair, "_scene_propose", proposeArgs),
      );

      const invokedDecide = await invokeVia(pair, "_proposal_decide", {
        space_id: DISCOVERY_SPACE,
        proposal_id: invokedPropose.proposal_id,
        outcome: "accepted",
        actor: "operator",
        rationale: "parity check",
      });
      const directDecide = await directCallVia(pair, "_proposal_decide", {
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
      const sceneA = getScene(pair.scenesDirDiscovery, DISCOVERY_SPACE);
      const sceneB = getScene(pair.scenesDirDirect, DIRECT_SPACE);
      expect(normalize(sceneA)).toEqual(normalize(sceneB));
      const actionA = sceneA.semantic_layer.agent_actions.find(
        (a) => a.proposal_id === invokedPropose.proposal_id,
      );
      expect(actionA?.state).toBe("accepted");
      expect(sceneA.semantic_layer.nodes[0].title).toBe("Retitled A1 (decided)");
    } finally {
      await closeParityPair(pair);
    }
  });

  it("an unknown tool name returns the same typed error as the real server", async () => {
    const pair = await createParityPair();
    try {
      const invoked = await invokeVia(pair, "_nonexistent_tool", {});
      const direct = await directCallVia(pair, "_nonexistent_tool", {});
      expect(invoked).toEqual(direct);
      expect(invoked.isError).toBe(true);
      const text = textOf(invoked);
      expect(text).toContain("-32602");
      expect(text).toContain("not found");
    } finally {
      await closeParityPair(pair);
    }
  });

  it("malformed args surface exactly as the real server's SDK validation", async () => {
    const pair = await createParityPair();
    try {
      // `_scene_search` limit must be an integer: the real server's zod
      // boundary rejects "10" with the -32602 Input validation error envelope.
      const args = { space_id: DISCOVERY_SPACE, query: "a", limit: "10" };
      const invoked = await invokeVia(pair, "_scene_search", args);
      const direct = await directCallVia(pair, "_scene_search", args);
      expect(invoked).toEqual(direct);
      expect(invoked.isError).toBe(true);
      const text = textOf(invoked);
      expect(text).toContain("-32602");
      expect(text).toContain("Input validation error");
    } finally {
      await closeParityPair(pair);
    }
  });
});

describe("closeParityPair (cleanup resilience — advisory R3)", () => {
  /**
   * A pair-shaped stub whose handles record the close calls; `failing` names
   * the handle whose close rejects. Cleanup runs from `finally` in every
   * parity test, so a rejection there must not short-circuit the remaining
   * closes nor the temp-dir removals (advisory R3).
   */
  function stubPair(
    scenesDirDiscovery: string,
    scenesDirDirect: string,
    closed: string[],
    failing: string,
  ): ParityPair {
    const handle = (label: string) => ({
      close: async () => {
        closed.push(label);
        if (label === failing) throw new Error(`boom:${label}`);
      },
    });
    return {
      scenesDirDiscovery,
      scenesDirDirect,
      discovery: handle("discovery"),
      discoveryClient: handle("discoveryClient"),
      directServer: handle("directServer"),
      directClient: handle("directClient"),
    } as unknown as ParityPair;
  }

  it("a rejecting close still lets the other closes run and both temp dirs get removed", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "fathom-cleanup-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "fathom-cleanup-b-"));
    const closed: string[] = [];
    const pair = stubPair(dirA, dirB, closed, "discoveryClient");

    // Cleanup itself must not reject: it runs inside `finally`, where a
    // rejection would replace the assertion error under investigation.
    await expect(closeParityPair(pair)).resolves.toBeUndefined();

    expect(closed.sort()).toEqual([
      "directClient",
      "directServer",
      "discovery",
      "discoveryClient",
    ]);
    expect(existsSync(dirA), "discovery scenes dir removed").toBe(false);
    expect(existsSync(dirB), "direct scenes dir removed").toBe(false);
  });

  it("a cleanup failure never replaces the test's real failure", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "fathom-cleanup-c-"));
    const dirB = mkdtempSync(join(tmpdir(), "fathom-cleanup-d-"));
    const pair = stubPair(dirA, dirB, [], "directServer");

    let caught: unknown;
    try {
      try {
        throw new Error("the real regression under investigation");
      } finally {
        await closeParityPair(pair);
      }
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).toBe("the real regression under investigation");
    expect(existsSync(dirA)).toBe(false);
    expect(existsSync(dirB)).toBe(false);
  });
});

describe("copyStore (parity fixture mirroring — R3-5)", () => {
  it("mirrors the full directory layout recursively, not just top-level JSON entries", () => {
    // The "byte-identical stores" contract must hold even if the store layout
    // ever nests documents: copyStore mirrors every file at every depth.
    const from = mkdtempSync(join(tmpdir(), "fathom-copy-store-from-"));
    const to = mkdtempSync(join(tmpdir(), "fathom-copy-store-to-"));
    try {
      mkdirSync(join(from, "nested", "deeper"), { recursive: true });
      writeFileSync(join(from, "board.json"), '{"board":true}');
      writeFileSync(join(from, "nested", "scene.json"), '{"scene":"nested"}');
      writeFileSync(join(from, "nested", "deeper", "deep.json"), '"deep"');
      copyStore(from, to);
      expect(readFileSync(join(to, "board.json"), "utf8")).toBe('{"board":true}');
      expect(readFileSync(join(to, "nested", "scene.json"), "utf8")).toBe('{"scene":"nested"}');
      expect(readFileSync(join(to, "nested", "deeper", "deep.json"), "utf8")).toBe('"deep"');
    } finally {
      rmSync(from, { recursive: true, force: true });
      rmSync(to, { recursive: true, force: true });
    }
  });
});