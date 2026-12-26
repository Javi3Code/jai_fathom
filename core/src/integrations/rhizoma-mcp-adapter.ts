/**
 * The Rhizoma MCP adapter (odd/tasks/fathom-rhizoma-adapter.md, T1 — S3, the
 * product-facing primary path): speaks MCP stdio to the `rhizoma-mcp`
 * binary (configurable path) and delegates the two read tools of the frozen
 * schema (`rhizoma-mcp/src/tools.rs`):
 *
 * - `search`   -> `smart_search`  { query, top_k? }
 * - `related`  -> `find_related`  { obs_id | content | corpus, top_k? }
 *
 * Rhizoma MCP exposes NO write tool, so `index` refuses with
 * `provider_unsupported` — indexing goes through the CLI adapter
 * (`rhiz remember`). The tool client is injectable (`McpToolClient`) so the
 * delegation and the error mapping are testable without a live Rhizoma MCP;
 * the default client spawns the binary over stdio with the SDK transport.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { parseFathomRecordId } from "./fathom.js";
import {
  type MemoryProvider,
  MemoryProviderError,
  type MemoryIndexResult,
  type MemoryRecordInput,
  type MemoryRelatedOptions,
  type MemoryRelatedTarget,
  type MemorySearchHit,
  type MemorySearchOptions,
} from "./provider.js";
// The single source of truth for the default binary name (R2-DUPLICATED-
// BINARY-DEFAULT): config.ts owns it; this adapter imports it. The import
// cycle (config.ts imports this adapter) is safe: both sides use the
// imported bindings only at call time, never at module evaluation.
import { DEFAULT_RHIZOMA_MCP_BINARY } from "./config.js";

/** One MCP tool result, the shape the adapter consumes (SDK CallToolResult subset). */
export interface McpToolCallResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
}

/**
 * The minimal tool-client seam: `callTool` by name with JSON arguments.
 * The default implementation wraps the SDK stdio client; tests inject a stub.
 */
export interface McpToolClient {
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult>;
  close(): Promise<void>;
}

export interface RhizomaMcpAdapterOptions {
  /** Path (or bare name resolved via PATH) of the `rhizoma-mcp` binary. */
  binaryPath?: string;
  /** Extra argv forwarded to the binary. */
  args?: string[];
  /** Environment for the spawned MCP server. */
  env?: Record<string, string>;
  /** Injected tool client (tests); default: a lazy SDK stdio client. */
  client?: McpToolClient;
}

/** The default client: a lazy SDK stdio connection to the rhizoma-mcp binary. */
class StdioMcpToolClient implements McpToolClient {
  private client: Client | null = null;
  private readonly options: RhizomaMcpAdapterOptions;

  constructor(options: RhizomaMcpAdapterOptions) {
    this.options = options;
  }

  private async ensureClient(): Promise<Client> {
    if (this.client !== null) {
      return this.client;
    }
    const transport = new StdioClientTransport({
      command: this.options.binaryPath ?? DEFAULT_RHIZOMA_MCP_BINARY,
      args: this.options.args ?? [],
      env: this.options.env,
    });
    const client = new Client({
      name: "fathom-rhizoma-mcp-adapter",
      version: "0.0.0",
    });
    await client.connect(transport);
    this.client = client;
    return client;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    const client = await this.ensureClient();
    const result = (await client.callTool({ name, arguments: args })) as McpToolCallResult;
    return result;
  }

  async close(): Promise<void> {
    if (this.client !== null) {
      await this.client.close();
      this.client = null;
    }
  }
}

/** One frozen-contract hit (smart_search rows / find_related rows) as a provider hit. */
function mapMcpHit(hit: Record<string, unknown>): MemorySearchHit {
  const id = typeof hit.id === "string" ? hit.id : "";
  const coordinates = parseFathomRecordId(id);
  const score =
    typeof hit.similarity === "number"
      ? hit.similarity
      : typeof hit.fusion_score === "number"
        ? hit.fusion_score
        : undefined;
  return {
    id,
    ...(typeof hit.title === "string" ? { title: hit.title } : {}),
    ...(typeof hit.content === "string" ? { content: hit.content } : {}),
    ...(score !== undefined ? { score } : {}),
    ...(coordinates !== null
      ? { provenance: { space_id: coordinates.spaceId, element_id: coordinates.elementId } }
      : {}),
  };
}

export class RhizomaMcpAdapter implements MemoryProvider {
  readonly name = "rhizoma-mcp";

  private readonly client: McpToolClient;

  constructor(options: RhizomaMcpAdapterOptions = {}) {
    this.client = options.client ?? new StdioMcpToolClient(options);
  }

  /**
   * Refuses: Rhizoma MCP exposes no write tool (verified against
   * `rhizoma-mcp/src/tools.rs`); indexing goes through the CLI adapter.
   */
  async index(_record: MemoryRecordInput): Promise<MemoryIndexResult> {
    throw new MemoryProviderError(
      "Rhizoma MCP exposes no write tool; indexing goes through the rhiz CLI (`rhiz remember`)",
      "provider_unsupported",
    );
  }

  /** Delegate to the frozen `smart_search` tool. */
  async search(query: string, options?: MemorySearchOptions): Promise<MemorySearchHit[]> {
    const args: Record<string, unknown> = { query };
    if (options?.topK !== undefined) {
      args.top_k = options.topK;
    }
    const payload = await this.callTool("smart_search", args);
    return Array.isArray(payload) ? payload.map(mapMcpHit) : [];
  }

  /**
   * Delegate to the frozen `find_related` tool.
   *
   * The frozen schema REQUIRES an integer `obs_id`. When the caller supplies
   * `content`/`corpus` they win over every resolution and `obs_id` only
   * excludes the observation itself from the neighbourhood — so without an
   * explicit `obsId` the adapter sends the documented placeholder `0` (it
   * matches no record; FATHOM records carry string record ids, never Engram
   * observation ids). An explicit `obsId` is forwarded verbatim.
   */
  async related(
    target: MemoryRelatedTarget,
    options?: MemoryRelatedOptions,
  ): Promise<MemorySearchHit[]> {
    const args: Record<string, unknown> = {};
    if (target.obsId !== undefined) {
      args.obs_id = target.obsId;
    } else if (target.content !== undefined || target.corpus !== undefined) {
      args.obs_id = 0;
    }
    if (target.content !== undefined) {
      args.content = target.content;
    }
    if (target.corpus !== undefined) {
      args.corpus = target.corpus;
    }
    if (options?.topK !== undefined) {
      args.top_k = options.topK;
    }
    const payload = await this.callTool("find_related", args);
    return Array.isArray(payload) ? payload.map(mapMcpHit) : [];
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  /** One tool call: isError results map to typed provider errors; the payload is the first text block as JSON. */
  private async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = await this.client.callTool(name, args);
    const text = (result.content ?? [])
      .map((block) => block.text ?? "")
      .join("");
    if (result.isError === true) {
      throw new MemoryProviderError(
        `rhizoma-mcp tool '${name}' failed: ${text}`,
        "provider_error",
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
}