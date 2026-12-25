#!/usr/bin/env node
/**
 * FATHOM MCP discovery server — a thin discovery proxy over the frozen
 * 41-tool surface (odd/tasks/fathom-discovery-surface.md, S1 + S2).
 *
 * Instead of mounting all 41 fathom tools in the agent context, mount this
 * tiny discovery surface — at most 4 tools:
 *
 * - `fathom_discover` { query? } — matching tools (name, title, description,
 *   inputSchema); an absent or empty query lists all;
 * - `fathom_invoke` { tool, args } — forwards the call to the real fathom
 *   server and returns its result verbatim;
 * - `fathom_tools` — the full list, cheap;
 * - `fathom_element` { space_id, element_id } — the additive context-dimension
 *   read: ONE element's content by id (`el:<uuid>` or `el:<slug>`) via the
 *   library-level `getElementContent` (core/src/elements.ts), without a
 *   whole-scene `_scene_get` dump. Read-only; typed errors (`invalid_input`,
 *   `scene_not_found`, `unknown_element`) surface as isError content carrying
 *   the FathomError code (the real server's fail() discipline). The frozen
 *   41-tool surface is untouched — this is a discovery-level tool, never a
 *   real-surface tool.
 *
 * PARITY IS STRUCTURAL (S2, non-negotiable): this server hosts the real fathom
 * MCP server internally — created with `createFathomMcpServer` and connected
 * to an SDK in-memory client (`InMemoryTransport.createLinkedPair`) — and
 * `fathom_invoke` is exactly `client.callTool(name, args)`. No tool routing,
 * zod schema or validation is duplicated here: the frozen surface
 * (`core/mcp/server.ts`, `agent-card.json`) is untouched, and every result,
 * typed domain error and SDK validation envelope the real server produces is
 * forwarded exactly as the real server produces it.
 *
 * stdout carries the MCP protocol exclusively; diagnostics go to stderr.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { getElementContent } from "../src/elements.js";
import { FathomError } from "../src/errors.js";
import { createFathomMcpServer, type CreateFathomMcpServerOptions } from "./server.js";

const DISCOVERY_SERVER_NAME = "fathom-mcp-discovery";
const DISCOVERY_SERVER_VERSION = "0.0.0";

/**
 * Contract hints (ADR 0012 annotations, the same discipline as the real
 * server): the discovery reads are read-only; `fathom_invoke` executes an
 * arbitrary real-surface tool — read or write, INCLUDING mutators and
 * scene/board writers — so it carries the mutating hints AND
 * `destructiveHint: true`: the pass-through can perform destructive updates,
 * so a host that gates auto-execution or confirmation on the hint must see
 * it as destructive-capable (advisory R2-invoke-destructive-hint / R3-1).
 * The proposal → human-decision discipline (ADR 0005) stays the real gate
 * inside the hosted server; the hints are hints.
 */
const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;
const MUTATING_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
} as const;

/**
 * The tool summary carried by `fathom_discover` / `fathom_tools`: name,
 * title (when the tool declares one), description and inputSchema — the
 * schema an agent needs to decide whether to load and invoke a tool, without
 * mounting the full surface. The summary carries every field the query
 * filter matches on (advisory R3-3), so a matched query is always visible
 * in the returned payload.
 */
interface ToolSummary {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
}

function toSummary(tool: {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
}): ToolSummary {
  return {
    name: tool.name,
    ...(tool.title !== undefined ? { title: tool.title } : {}),
    ...(tool.description !== undefined ? { description: tool.description } : {}),
    ...(tool.inputSchema !== undefined ? { inputSchema: tool.inputSchema } : {}),
  };
}

/** Case-insensitive substring match over the tool name, title and description. */
function matchesQuery(
  tool: { name: string; title?: string; description?: string },
  query: string,
): boolean {
  const q = query.toLowerCase();
  return (
    tool.name.toLowerCase().includes(q) ||
    (tool.title ?? "").toLowerCase().includes(q) ||
    (tool.description ?? "").toLowerCase().includes(q)
  );
}

export interface DiscoveryServerHandle {
  /** The discovery MCP server (connect a transport to serve it). */
  server: McpServer;
  /** Close the internal client and the hosted real server. */
  close(): Promise<void>;
}

/**
 * Create the discovery server, hosting the real fathom MCP server internally.
 *
 * `options` are forwarded verbatim to `createFathomMcpServer` (the same
 * scenesDir resolution: option → `FATHOM_SCENES_DIR` → `./scenes`), so the
 * hosted server reads exactly the store the real server would read.
 */
export async function createDiscoveryMcpServer(
  options: CreateFathomMcpServerOptions = {},
): Promise<DiscoveryServerHandle> {
  // The scenes dir the `fathom_element` read resolves through — the SAME
  // resolution order as the hosted real server (option -> FATHOM_SCENES_DIR ->
  // ./scenes; the server.ts resolveScenesDir convention), so the discovery
  // read and the hosted server read exactly the same store.
  const scenesDir = options.scenesDir ?? process.env.FATHOM_SCENES_DIR ?? "./scenes";

  // Structural parity (S2): host the real server internally over the SDK
  // in-memory transport. The internal client IS the forwarding channel.
  const internalServer = createFathomMcpServer(options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const internalClient = new Client({
    name: `${DISCOVERY_SERVER_NAME}-internal`,
    version: DISCOVERY_SERVER_VERSION,
  });
  await Promise.all([
    internalClient.connect(clientTransport),
    internalServer.connect(serverTransport),
  ]);

  const server = new McpServer({
    name: DISCOVERY_SERVER_NAME,
    version: DISCOVERY_SERVER_VERSION,
  });

  // Tool: fathom_discover — list (or filter) the real surface's tools.
  server.registerTool(
    "fathom_discover",
    {
      title: "Discover fathom tools",
      description:
        "List the fathom tools available through this discovery surface. With no query (or an empty one), returns all tools; with a query, returns only the tools whose name, title or description contains the query (case-insensitive). Each entry carries name, title (when the tool declares one), description and inputSchema — load a tool's schema on demand instead of mounting the full surface in the agent context.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe(
            "Optional case-insensitive substring filter over tool name, title and description. Absent or empty lists all tools.",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      const { tools } = await internalClient.listTools();
      const query = args.query?.trim() ?? "";
      const matched = query === "" ? tools : tools.filter((tool) => matchesQuery(tool, query));
      return {
        content: [
          { type: "text" as const, text: JSON.stringify({ tools: matched.map(toSummary) }, null, 2) },
        ],
      };
    },
  );

  // Tool: fathom_tools — the full list, cheap (no filtering).
  server.registerTool(
    "fathom_tools",
    {
      title: "List all fathom tools",
      description:
        "Cheap full listing of the fathom tools available through this discovery surface (name, title, description, inputSchema) — the same payload fathom_discover returns with no query.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      const { tools } = await internalClient.listTools();
      return {
        content: [
          { type: "text" as const, text: JSON.stringify({ tools: tools.map(toSummary) }, null, 2) },
        ],
      };
    },
  );

  // Tool: fathom_invoke — forward the call to the hosted real server.
  server.registerTool(
    "fathom_invoke",
    {
      title: "Invoke a fathom tool",
      description:
        "Execute a fathom tool by name with the given args and return the real server's result verbatim — success payloads, domain failures (isError content carrying the FathomError code) and SDK validation envelopes (-32602) are all forwarded exactly as the real server produces them. Unknown tool names error the same way the real server does. The tool must be one listed by fathom_discover / fathom_tools.",
      inputSchema: {
        tool: z.string().describe("Name of a tool listed by fathom_discover / fathom_tools."),
        args: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Arguments for the tool; omit or pass {} for tools that take none."),
      },
      annotations: MUTATING_ANNOTATIONS,
    },
    async (args) => {
      // Structural parity (S2): the forward IS the call — no routing, schema
      // or validation is re-implemented here. Whatever the real server
      // returns (result or typed error envelope) is returned verbatim.
      // callTool's declared return is a union with the task-based shape; the
      // hosted surface never uses task calls, so narrow to the plain
      // CallToolResult (the same convention as the contract tests).
      const result = (await internalClient.callTool({
        name: args.tool,
        arguments: args.args ?? {},
      })) as CallToolResult;
      return result;
    },
  );

  // Tool: fathom_element — the additive context-dimension read: ONE element's
  // content by id, without a whole-scene _scene_get dump. Library-level
  // getElementContent (core/src/elements.ts), read-only; the frozen 41-tool
  // surface is untouched (this is a discovery-level tool, never a real-surface
  // tool).
  server.registerTool(
    "fathom_element",
    {
      title: "Read an element's content",
      description:
        "Read ONE element's content by id (el:<uuid> or el:<slug>) from the scene of a space — the token-cheap alternative to a whole-scene _scene_get dump when an agent already holds the element id. Returns the element record (id, category, semantic_type, title and the content/body fields it carries — key, source/target, contains, anchor, body, ...). Read-only; typed errors: invalid element id grammar -> invalid_input (checked before any filesystem access), missing space -> scene_not_found, missing element -> unknown_element.",
      inputSchema: {
        space_id: z.string().describe("The space id whose scene carries the element (e.g. page:<slug>)."),
        element_id: z
          .string()
          .describe("The element id (el:<uuid> or el:<slug> grammar) to read."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args) => {
      try {
        const element = getElementContent(scenesDir, args.space_id, args.element_id);
        return {
          content: [
            { type: "text" as const, text: JSON.stringify(element, null, 2) },
          ],
        };
      } catch (error) {
        // The real server's fail() discipline: isError content carrying the
        // typed FathomError code and message; unknown failures -> internal.
        const code = error instanceof FathomError ? error.code : "internal";
        const message = error instanceof Error ? error.message : String(error);
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: `${code}: ${message}` }],
        };
      }
    },
  );

  return {
    server,
    close: async () => {
      await internalClient.close();
      await internalServer.close();
    },
  };
}

// --- Entrypoint --------------------------------------------------------------

export async function main(): Promise<void> {
  // The factory resolves scenesDir (option -> FATHOM_SCENES_DIR -> ./scenes)
  // and forwards it to the hosted real server.
  const handle = await createDiscoveryMcpServer({});
  const transport = new StdioServerTransport();
  await handle.server.connect(transport);
}

function invokedAsMainModule(): boolean {
  const entry = process.argv[1];
  return typeof entry === "string" && import.meta.url === pathToFileURL(entry).href;
}

if (invokedAsMainModule()) {
  main().catch((error: unknown) => {
    // Diagnostics go to stderr only; stdout carries the MCP protocol exclusively.
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`fathom-mcp-discovery: ${message}\n`);
    process.exit(1);
  });
}