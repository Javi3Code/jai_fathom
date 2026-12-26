#!/usr/bin/env node
/**
 * FATHOM MCP discovery server — a thin discovery proxy over the frozen
 * 41-tool surface (odd/tasks/fathom-discovery-surface.md, S1 + S2).
 *
 * Instead of mounting all 41 fathom tools in the agent context, mount this
 * tiny discovery surface — at most 7 tools:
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
 * - `fathom_index_scene` { space_id } — index a scene's living elements into
 *   the OPTIONAL memory provider (odd/tasks/fathom-rhizoma-adapter.md, T2 —
 *   S1 + S4): one provider record per element with the deterministic
 *   provenance carrier `fathom:<space_id>:<element_id>` and the full
 *   provenance { space_id, element_id, key, title, semantic_type, text }.
 *   A partial write is observable (S7): the error payload reports the
 *   indexed count, the records committed so far and the failing element.
 * - `fathom_semantic_search` { query, top_k?, space_id? } — delegate to the
 *   configured provider's search; results carry the FATHOM provenance
 *   (space_id, element_id — the coordinates the shipped adapters synthesize
 *   from the deterministic record id, S6) so a hit traces back to its
 *   element.
 * - `fathom_suggest_relations` { space_id, element_id, query?, rel_type?,
 *   top_k? } — on-demand relation suggestions (odd/tasks/fathom-rhizoma-
 *   adapter.md, increment 3 — T9/S9, «Tool bajo demanda → propuesta»): the
 *   provider's related surface (Rhizoma `find_related`) over the scene's
 *   living elements, and for each related element not already related and not
 *   already carrying a pending proposal, a PENDING `relate` proposal through
 *   the library proposal flow — ADR 0005: nothing is applied, a human decides
 *   via `_proposal_decide`.
 *
 * The memory tools are DENY-BY-DEFAULT (S1): with no provider configured
 * (`memoryProvider` option absent and no `FATHOM_RHIZOMA_*` environment),
 * all three answer the typed `integration_unavailable` and everything else
 * works unchanged. The frozen 41-tool surface is untouched by all of it.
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

import { allElements, findElement, getElementContent } from "../src/elements.js";
import { FathomError, FathomProposalError } from "../src/errors.js";
import { proposeAction } from "../src/proposals.js";
import { getScene, updateScene } from "../src/store.js";
import { RELATION_TYPE_PATTERN, SPACE_ID_PATTERN, type Scene, type SemanticElement } from "../src/types.js";
import {
  MemoryProviderError,
  elementText,
  fathomProvenance,
  fathomRecordId,
  parseFathomRecordId,
  resolveRhizomaProviderFromEnv,
  type MemoryProvider,
  type MemoryRelatedTarget,
  type MemorySearchHit,
} from "../src/integrations/index.js";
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
 * The memory-provider tools: `fathom_index_scene` is an idempotent upsert
 * into the external memory provider (the deterministic record id makes
 * re-indexing update the same record, never duplicate); `fathom_suggest_relations`
 * appends PENDING proposals to the scene (ADR 0005: nothing is applied — a
 * human decides). Both are mutating, but not destructive. They call an
 * EXTERNAL memory provider (the Rhizoma process/store), so they carry
 * `openWorldHint: true` (R3-open-world-hint-false): a host that gates
 * auto-execution on the hint must see them as open-world.
 */
const MEMORY_WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
} as const;
/**
 * The memory-provider READ (`fathom_semantic_search`): read-only over the
 * FATHOM store, but it queries the EXTERNAL memory provider — open world
 * (R3-open-world-hint-false), same discipline as the write annotations.
 */
const MEMORY_READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: true,
} as const;

/**
 * The bounded top_k range of the provider-facing tools (R3-top-k-unbounded):
 * outside it the tool answers the typed `invalid_input` BEFORE the provider
 * call — an unbounded top_k is never forwarded to the external provider.
 */
const TOP_K_MIN = 1;
const TOP_K_MAX = 100;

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
  /** Close the internal client, the hosted real server and an owned provider. */
  close(): Promise<void>;
}

export interface DiscoveryMcpServerOptions extends CreateFathomMcpServerOptions {
  /**
   * The memory provider the two memory discovery tools delegate to
   * (odd/tasks/fathom-rhizoma-adapter.md, T2). When OMITTED, the provider is
   * resolved from the `FATHOM_RHIZOMA_*` environment (T3, deny-by-default:
   * nothing configured -> no provider). Pass `null` to force the unavailable
   * path explicitly (tests). An injected provider stays owned by the caller —
   * only an env-resolved one is closed with the server.
   */
  memoryProvider?: MemoryProvider | null;
}

/**
 * The typed deny-by-default answer of the memory tools when no provider is
 * configured (S1): isError content carrying the `integration_unavailable`
 * code — the same fail() discipline as the typed domain errors, and nothing
 * else changes. The guidance names the provider kind (S8): indexing requires
 * the CLI provider (Rhizoma MCP exposes no write tool), so the
 * misconfiguration is discoverable from the tool's own error message. The
 * env-resolution diagnostic `reason` is surfaced when present
 * (R2-ENV-REASON-DROPPED): a misconfigured binary ("... was not found") is
 * distinguishable from an unconfigured integration ("... not set to a truthy
 * value").
 */
function integrationUnavailable(tool: string, resolutionReason?: string): CallToolResult {
  const guidance =
    tool === "fathom_index_scene"
      ? "indexing requires the CLI provider kind: set FATHOM_RHIZOMA_ENABLED to a truthy " +
        "value, FATHOM_RHIZOMA_PROVIDER=cli and FATHOM_RHIZOMA_CLI_BIN to the rhiz binary — " +
        "the MCP provider kind cannot index because Rhizoma MCP exposes no write tool"
      : "set FATHOM_RHIZOMA_ENABLED to a truthy value and FATHOM_RHIZOMA_PROVIDER to the " +
        "provider kind (mcp for search/related — the product-facing path; cli for indexing, " +
        "since Rhizoma MCP exposes no write tool), with FATHOM_RHIZOMA_MCP_BIN / " +
        "FATHOM_RHIZOMA_CLI_BIN";
  const diagnostic =
    resolutionReason !== undefined ? `; resolution diagnostic: ${resolutionReason}` : "";
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text:
          `integration_unavailable: no memory provider is configured — ${tool} requires the ` +
          `optional memory integration (${guidance})${diagnostic}`,
      },
    ],
  };
}

/**
 * Map a tool-handler failure to the typed-error discipline: a FathomError
 * carries its own code, a MemoryProviderError carries its provider code,
 * anything else is `internal`.
 */
function typedErrorCode(error: unknown): string {
  if (error instanceof FathomError) {
    return error.code;
  }
  if (error instanceof MemoryProviderError) {
    return error.code;
  }
  return "internal";
}

/** The typed fail() discipline as a value: isError content `code: message`. */
function typedFailure(code: string, message: string): CallToolResult {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `${code}: ${message}` }],
  };
}

/**
 * The default suggested relation type (the domain grammar `rel:<slug>` —
 * RELATION_TYPE_PATTERN, the single source shared with the relate payload
 * validation in core/src/proposals.ts).
 */
const DEFAULT_REL_TYPE = "rel:suggested";

/** The proposal origin every relation suggestion carries (provenance label). */
const SUGGEST_RELATIONS_ORIGIN = "agent:fathom-suggest-relations";

/**
 * True when the scene already carries a typed relation between the two
 * elements. A relation PAIR is unordered for dedup: suggesting the reverse
 * of an existing relation adds nothing a human would decide differently.
 */
function hasTypedRelationBetween(scene: Scene, first: string, second: string): boolean {
  return (scene.semantic_layer.relations ?? []).some(
    (relation) =>
      (relation.source === first && relation.target === second) ||
      (relation.source === second && relation.target === first),
  );
}

/**
 * True when the scene already carries a PENDING `relate` proposal between the
 * two elements (either direction): the suggestion would duplicate a proposal
 * still waiting for the human decision (ADR 0005).
 */
function hasPendingRelateProposalBetween(scene: Scene, first: string, second: string): boolean {
  return scene.semantic_layer.agent_actions.some((action) => {
    if (action.state !== "pending" || action.change_kind !== "relate") {
      return false;
    }
    const payload = action.payload;
    // The `rel_type` key narrows the payload union to ProposalPayloadRelate
    // (the only member carrying it).
    if (payload === undefined || !("rel_type" in payload)) {
      return false;
    }
    return (
      (payload.source === first && payload.target === second) ||
      (payload.source === second && payload.target === first)
    );
  });
}

/**
 * The FATHOM coordinates of a related hit: the provenance metadata when the
 * provider carries it back, otherwise the deterministic record id (the same
 * fallback the fathom_semantic_search space filter uses). `null` for foreign
 * records that carry neither.
 */
function hitCoordinates(hit: MemorySearchHit): { spaceId: string; elementId: string } | null {
  const provenanceSpace = hit.provenance?.["space_id"];
  const provenanceElement = hit.provenance?.["element_id"];
  if (typeof provenanceSpace === "string" && typeof provenanceElement === "string") {
    return { spaceId: provenanceSpace, elementId: provenanceElement };
  }
  return parseFathomRecordId(hit.id);
}

/**
 * Create the discovery server, hosting the real fathom MCP server internally.
 *
 * `options` are forwarded verbatim to `createFathomMcpServer` (the same
 * scenesDir resolution: option → `FATHOM_SCENES_DIR` → `./scenes`), so the
 * hosted server reads exactly the store the real server would read. The
 * additive `memoryProvider` option (or the `FATHOM_RHIZOMA_*` environment
 * when omitted) feeds the two memory discovery tools; deny-by-default.
 */
export async function createDiscoveryMcpServer(
  options: DiscoveryMcpServerOptions = {},
): Promise<DiscoveryServerHandle> {
  // The scenes dir the `fathom_element` read resolves through — the SAME
  // resolution order as the hosted real server (option -> FATHOM_SCENES_DIR ->
  // ./scenes; the server.ts resolveScenesDir convention), so the discovery
  // read and the hosted server read exactly the same store.
  const scenesDir = options.scenesDir ?? process.env.FATHOM_SCENES_DIR ?? "./scenes";

  // The memory provider (T2/T3): an explicit option wins; otherwise resolve
  // from the FATHOM_RHIZOMA_* environment (deny-by-default: nothing
  // configured -> null -> the typed integration_unavailable). Detection
  // never crashes — a missing binary resolves to null with a reason, and the
  // reason is surfaced in the integration_unavailable message
  // (R2-ENV-REASON-DROPPED): a misconfigured binary is distinguishable from
  // an unconfigured integration.
  const resolution =
    options.memoryProvider !== undefined
      ? { provider: options.memoryProvider, reason: undefined as string | undefined }
      : resolveRhizomaProviderFromEnv();
  const memoryProvider = resolution.provider;
  const providerResolutionReason = resolution.reason;
  // Only an env-resolved provider is owned by this server (closed with it);
  // an injected provider stays owned by the caller.
  const ownsMemoryProvider = options.memoryProvider === undefined && memoryProvider !== null;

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

  // Tool: fathom_index_scene — index a scene's living elements into the
  // memory provider (T2 — S4 «Por elemento con procedencia»): ONE provider
  // record per element, id `fathom:<space_id>:<element_id>` (the deterministic
  // provenance carrier: re-indexing updates the same record, search hits trace
  // back to elements), provenance { space_id, element_id, key, title,
  // semantic_type, text }. Deny-by-default: no provider -> the typed
  // integration_unavailable; a missing space -> the typed scene_not_found
  // (the getScene store convention).
  server.registerTool(
    "fathom_index_scene",
    {
      title: "Index a scene into the memory provider",
      description:
        "Index every living element of a scene into the OPTIONAL memory provider (the Rhizoma memory integration) — one provider record per element with the deterministic id fathom:<space_id>:<element_id> and the full FATHOM provenance (space_id, element_id, key, title, semantic_type, text). Re-indexing is idempotent: the same element updates the same record, never duplicates. Write boundary: indexing copies each element's text — including comment bodies and embedded prompts — into the external memory provider (opt-in, operator-initiated; there is no allow-list). Errors come in two shapes: a pre-index failure (no provider, unknown space, malformed scene) answers a bare `code: message` text; a per-element partial-write failure answers a JSON payload with the space_id, the indexed count, the records committed so far and the failing element, so a partial write is observable (a retry re-indexes idempotently). Requires the memory integration; with no provider configured the tool answers the typed integration_unavailable and nothing else changes. Read of the scene, write to the provider; the frozen 41-tool surface is untouched.",
      inputSchema: {
        space_id: z
          .string()
          .describe("The space id whose scene elements are indexed (e.g. page:<slug>)."),
      },
      annotations: MEMORY_WRITE_ANNOTATIONS,
    },
    async (args) => {
      if (memoryProvider === null) {
        return integrationUnavailable("fathom_index_scene", providerResolutionReason);
      }
      // R1-unvalidated-space-id-to-store: the space-id grammar is checked
      // BEFORE any scene/store access — a malformed space id never reaches
      // the store (typed invalid_input, never a path-traversal attempt).
      if (!SPACE_ID_PATTERN.test(args.space_id)) {
        return typedFailure(
          "invalid_input",
          `invalid space_id '${args.space_id}' (expected the space id grammar ${SPACE_ID_PATTERN.source})`,
        );
      }
      let scene: Scene;
      try {
        scene = getScene(scenesDir, args.space_id);
      } catch (error) {
        // Pre-index failure (e.g. scene_not_found): nothing was written, so
        // the typed fail() discipline — a bare `code: message`.
        const message = error instanceof Error ? error.message : String(error);
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: `${typedErrorCode(error)}: ${message}` }],
        };
      }
      // R3-index-scene-loop-prelude-uncaught: the scene materialization sits
      // INSIDE the typed fail() discipline — a malformed scene answers a
      // typed `code: message`, never a raw exception.
      let elements: SemanticElement[];
      try {
        elements = allElements(scene);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return typedFailure(typedErrorCode(error), message);
      }
      const records: Array<{
        element_id: string;
        key?: string;
        title: string;
        semantic_type: string;
        record_id: string;
        created: boolean;
      }> = [];
      for (const element of elements) {
        try {
          const result = await memoryProvider.index({
            id: fathomRecordId(args.space_id, element.id),
            content: elementText(element),
            title: element.title,
            semanticType: element.semantic_type,
            provenance: fathomProvenance(args.space_id, element),
          });
          records.push({
            element_id: element.id,
            ...(element.key !== undefined ? { key: element.key } : {}),
            title: element.title,
            semantic_type: element.semantic_type,
            record_id: result.id,
            created: result.created,
          });
        } catch (error) {
          // Partial write (S7): the elements before this one are ALREADY
          // committed to the external provider. Report what succeeded and
          // why the write stopped — an observable partial state instead of
          // a bare error (re-indexing is idempotent, so a retry is safe).
          const message = error instanceof Error ? error.message : String(error);
          return {
            isError: true as const,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    space_id: args.space_id,
                    indexed: records.length,
                    records,
                    failure: {
                      element_id: element.id,
                      code: typedErrorCode(error),
                      message,
                    },
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        }
      }
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              { space_id: args.space_id, indexed: records.length, records },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  // Tool: fathom_semantic_search — delegate to the configured provider's
  // search (T2): results carry the FATHOM provenance so a hit traces back to
  // its element. Optional space_id filter over the hits' provenance. Read-
  // only; deny-by-default: no provider -> the typed integration_unavailable.
  server.registerTool(
    "fathom_semantic_search",
    {
      title: "Semantic search over indexed FATHOM elements",
      description:
        "Search the OPTIONAL memory provider (the Rhizoma memory integration) over the elements indexed by fathom_index_scene — each hit carries the FATHOM provenance (space_id, element_id), the coordinates the shipped adapters synthesize from the deterministic record id, so every hit traces back to its scene element. With no space_id the search spans the whole provider store — every indexed space; pass space_id to scope the results to one space. Requires the memory integration; with no provider configured the tool answers the typed integration_unavailable and nothing else changes. Read-only; the frozen 41-tool surface is untouched.",
      inputSchema: {
        query: z.string().describe("The semantic query to search for."),
        top_k: z
          .number()
          .int()
          .optional()
          .describe(
            `Maximum number of hits, ${TOP_K_MIN}..${TOP_K_MAX} (provider default when omitted; outside the range -> typed invalid_input).`,
          ),
        space_id: z
          .string()
          .optional()
          .describe("When given, keep only the hits whose provenance belongs to this space."),
      },
      annotations: MEMORY_READ_ANNOTATIONS,
    },
    async (args) => {
      if (memoryProvider === null) {
        return integrationUnavailable("fathom_semantic_search", providerResolutionReason);
      }
      // R1-unvalidated-space-id-to-store: the filter's space id is validated
      // against the grammar BEFORE the provider call.
      if (args.space_id !== undefined && !SPACE_ID_PATTERN.test(args.space_id)) {
        return typedFailure(
          "invalid_input",
          `invalid space_id '${args.space_id}' (expected the space id grammar ${SPACE_ID_PATTERN.source})`,
        );
      }
      // R3-top-k-unbounded: the bound is checked BEFORE the provider call.
      if (args.top_k !== undefined && (args.top_k < TOP_K_MIN || args.top_k > TOP_K_MAX)) {
        return typedFailure(
          "invalid_input",
          `top_k must be an integer between ${TOP_K_MIN} and ${TOP_K_MAX} (got ${args.top_k})`,
        );
      }
      try {
        const hits = await memoryProvider.search(args.query, { topK: args.top_k });
        const results =
          args.space_id === undefined
            ? hits
            : hits.filter((hit) => {
                const provenanceSpace = hit.provenance?.["space_id"];
                if (typeof provenanceSpace === "string") {
                  return provenanceSpace === args.space_id;
                }
                // R2-DEAD-RECORD-ID-FALLBACK (documented, kept): the shipped
                // adapters ALWAYS synthesize the provenance from the
                // deterministic record id, so with them this fallback is
                // unreachable — it is the path for a custom provider that
                // carries no provenance metadata: the deterministic record
                // id `fathom:<space_id>:<element_id>` is the only coordinate
                // left to filter on. Pinned by v035
                // (R3-space-filter-fallback-unproved).
                return parseFathomRecordId(hit.id)?.spaceId === args.space_id;
              });
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ query: args.query, results }, null, 2),
            },
          ],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: `${typedErrorCode(error)}: ${message}` }],
        };
      }
    },
  );

  // Tool: fathom_suggest_relations — on-demand relation suggestions (T9 — S9,
  // «Tool bajo demanda → propuesta»): the provider's related surface (Rhizoma
  // `find_related`) over the scene's living elements, and for each related
  // element not already related and not already carrying a pending proposal,
  // a PENDING `relate` proposal — ADR 0005: nothing is applied, a human
  // decides via `_proposal_decide`. The library proposal flow is the SAME one
  // `_scene_propose` uses internally: proposeAction (core/src/proposals.ts)
  // appended through updateScene (core/src/store.ts, lease + validate +
  // atomic write) — never a hand-rolled scene write.
  server.registerTool(
    "fathom_suggest_relations",
    {
      title: "Suggest relations as pending proposals",
      description:
        "Suggest typed relations for ONE seed element from the OPTIONAL memory provider (the Rhizoma memory integration): queries the provider's related surface (Rhizoma find_related) over the scene's living elements and creates a PENDING relate proposal for each related element that is not already related and does not already carry a pending proposal — nothing is applied; a human decides via _proposal_decide (ADR 0005). element_id is REQUIRED (the suggestion anchors on one seed element; a free-text query alone cannot name the proposal's source endpoint): the related surface is queried over the scene's living elements with the seed's text, optionally refined by query. rel_type defaults to " +
        DEFAULT_REL_TYPE +
        " (the domain grammar " +
        RELATION_TYPE_PATTERN.source +
        " is validated at propose time). Providers that cannot answer related (e.g. the CLI adapter) answer the typed provider_unsupported; with no provider configured the tool answers the typed integration_unavailable and nothing else changes. Appends pending proposals only — the frozen 41-tool surface is untouched.",
      inputSchema: {
        space_id: z
          .string()
          .describe("The space id whose scene carries the seed element (e.g. page:<slug>)."),
        element_id: z
          .string()
          .optional()
          .describe(
            "REQUIRED seed element id (el:<uuid> or el:<slug>): every suggestion is a relate proposal FROM this element to a related living element of the scene. Optional at the schema boundary so a missing seed answers the typed invalid_input (the fail() discipline), not the SDK validation envelope.",
          ),
        query: z
          .string()
          .optional()
          .describe(
            "Optional free-text refinement appended to the seed element's text when querying the related surface.",
          ),
        rel_type: z
          .string()
          .optional()
          .describe(
            `Typed relation type for the suggestions (grammar ${RELATION_TYPE_PATTERN.source}); defaults to ${DEFAULT_REL_TYPE}.`,
          ),
        top_k: z
          .number()
          .int()
          .optional()
          .describe(
            `Maximum number of related hits, ${TOP_K_MIN}..${TOP_K_MAX} (provider default when omitted; outside the range -> typed invalid_input).`,
          ),
      },
      annotations: MEMORY_WRITE_ANNOTATIONS,
    },
    async (args) => {
      // Deny-by-default (S1): no provider -> the typed integration_unavailable.
      if (memoryProvider === null) {
        return integrationUnavailable("fathom_suggest_relations", providerResolutionReason);
      }
      // The suggestion anchors on one seed element: element_id is required —
      // an ADR 0005 relate proposal carries concrete living endpoints, and a
      // free-text query alone cannot name the source endpoint.
      if (args.element_id === undefined || args.element_id.trim() === "") {
        return typedFailure(
          "invalid_input",
          "element_id is required: fathom_suggest_relations anchors the suggestion on one seed element (el:<uuid> or el:<slug>) of the scene",
        );
      }
      // The rel_type grammar is the domain's (RELATION_TYPE_PATTERN — the
      // single source shared with the relate payload validation), checked
      // BEFORE the provider call: an invalid grammar fails fast, nothing written.
      const relType = args.rel_type ?? DEFAULT_REL_TYPE;
      if (!RELATION_TYPE_PATTERN.test(relType)) {
        return typedFailure(
          "invalid_relation_type",
          `invalid rel_type '${relType}' (expected the relation type grammar ${RELATION_TYPE_PATTERN.source})`,
        );
      }
      // R1-unvalidated-space-id-to-store: the space-id grammar is checked
      // BEFORE any scene/store access — a malformed space id never reaches
      // the store (typed invalid_input, never a path-traversal attempt).
      if (!SPACE_ID_PATTERN.test(args.space_id)) {
        return typedFailure(
          "invalid_input",
          `invalid space_id '${args.space_id}' (expected the space id grammar ${SPACE_ID_PATTERN.source})`,
        );
      }
      // R3-top-k-unbounded: the bound is checked BEFORE the provider call.
      if (args.top_k !== undefined && (args.top_k < TOP_K_MIN || args.top_k > TOP_K_MAX)) {
        return typedFailure(
          "invalid_input",
          `top_k must be an integer between ${TOP_K_MIN} and ${TOP_K_MAX} (got ${args.top_k})`,
        );
      }
      let scene: Scene;
      try {
        scene = getScene(scenesDir, args.space_id);
      } catch (error) {
        // Pre-flight failure (e.g. scene_not_found): nothing was written, so
        // the typed fail() discipline — a bare `code: message`.
        const message = error instanceof Error ? error.message : String(error);
        return typedFailure(typedErrorCode(error), message);
      }
      const seed = findElement(scene, args.element_id);
      if (!seed) {
        return typedFailure("unknown_element", `unknown element '${args.element_id}'`);
      }

      // Query the provider's related surface over the scene's living elements:
      // the corpus IS the scene's elements (the neighbourhood ranks within
      // them), the seed's text anchors the query, optionally refined.
      // The corpus materialization follows the SAME typed fail() discipline
      // as the index tool's loop prelude (R3-index-scene-loop-prelude-
      // uncaught, applied consistently): a malformed scene answers a typed
      // `code: message`, never a raw exception.
      let corpus: Array<{ id: string; title: string; content: string }>;
      try {
        corpus = allElements(scene).map((element) => ({
          id: fathomRecordId(args.space_id, element.id),
          title: element.title,
          content: elementText(element),
        }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return typedFailure(typedErrorCode(error), message);
      }
      const seedText = elementText(seed);
      const relatedTarget: MemoryRelatedTarget = {
        content:
          args.query !== undefined && args.query.trim() !== ""
            ? `${seedText} ${args.query}`
            : seedText,
        corpus,
      };
      let hits: MemorySearchHit[];
      try {
        hits = await memoryProvider.related(
          relatedTarget,
          args.top_k !== undefined ? { topK: args.top_k } : undefined,
        );
      } catch (error) {
        // The typed provider vocabulary (provider_unsupported for the CLI
        // adapter, provider_error, ...): the fail() discipline.
        const message = error instanceof Error ? error.message : String(error);
        return typedFailure(typedErrorCode(error), message);
      }

      // Map the hits back to FATHOM elements via the provenance (space_id +
      // element_id, the deterministic record id as fallback) and keep only
      // the LIVING elements of the target scene that are not the seed; skip
      // pairs that already have a typed relation or a pending relate proposal.
      const skipped: Array<{ element_id: string; reason: string }> = [];
      const candidates: Array<{ elementId: string; title: string }> = [];
      for (const hit of hits) {
        const coordinates = hitCoordinates(hit);
        if (coordinates === null || coordinates.spaceId !== args.space_id) {
          // Foreign record (other space or no FATHOM coordinates at all).
          skipped.push({ element_id: coordinates?.elementId ?? hit.id, reason: "not_in_scene" });
          continue;
        }
        if (coordinates.elementId === seed.id) {
          skipped.push({ element_id: seed.id, reason: "seed" });
          continue;
        }
        const element = findElement(scene, coordinates.elementId);
        if (!element) {
          // Dead (tombstoned) or unknown provenance: never suggested.
          skipped.push({ element_id: coordinates.elementId, reason: "not_in_scene" });
          continue;
        }
        if (hasTypedRelationBetween(scene, seed.id, element.id)) {
          skipped.push({ element_id: element.id, reason: "already_related" });
          continue;
        }
        if (hasPendingRelateProposalBetween(scene, seed.id, element.id)) {
          skipped.push({ element_id: element.id, reason: "pending_proposal" });
          continue;
        }
        candidates.push({ elementId: element.id, title: element.title });
      }

      // Create the PENDING proposals through the library proposal flow —
      // proposeAction appended via updateScene (the same flow `_scene_propose`
      // uses: lease + validate + atomic write). ONE updateScene: the batch is
      // atomic, and the dedup is re-checked against the CURRENT scene inside
      // the mutate (the pre-filter above is only a report pre-pass).
      const created: Array<{
        proposal_id: string;
        source: string;
        target: string;
        source_title: string;
        target_title: string;
        rel_type: string;
        state: string;
      }> = [];
      if (candidates.length > 0) {
        try {
          await updateScene(scenesDir, args.space_id, (current) => {
            let working = current;
            for (const candidate of candidates) {
              if (hasTypedRelationBetween(working, seed.id, candidate.elementId)) {
                skipped.push({ element_id: candidate.elementId, reason: "already_related" });
                continue;
              }
              if (hasPendingRelateProposalBetween(working, seed.id, candidate.elementId)) {
                skipped.push({ element_id: candidate.elementId, reason: "pending_proposal" });
                continue;
              }
              const before = new Set(
                working.semantic_layer.agent_actions.map((action) => action.proposal_id),
              );
              const next = proposeAction(working, {
                change_kind: "relate",
                target: seed.key ?? seed.id,
                preview: `Suggested relation ${relType}: "${seed.title}" -> "${candidate.title}" (memory-provider suggestion; a human decides via _proposal_decide)`,
                origin: SUGGEST_RELATIONS_ORIGIN,
                payload: { rel_type: relType, source: seed.id, target: candidate.elementId },
              });
              // Invariant (the _scene_propose discipline): proposeAction appends
              // exactly one NEW pending agent_action and never touches existing
              // elements.
              const added = next.semantic_layer.agent_actions.filter(
                (action) => !before.has(action.proposal_id),
              );
              if (added.length !== 1 || added[0].state !== "pending") {
                throw new FathomProposalError(
                  `expected exactly one new pending proposal after suggest, found ${added.length}`,
                  "internal",
                );
              }
              working = next;
              created.push({
                proposal_id: added[0].proposal_id,
                source: seed.id,
                target: candidate.elementId,
                source_title: seed.title,
                target_title: candidate.title,
                rel_type: relType,
                state: "pending",
              });
            }
            return working;
          });
        } catch (error) {
          // R3-001: the write path follows the typed fail() discipline — a
          // lease conflict, a validation rejection or an IO failure answers a
          // typed `code: message` isError, never a raw exception. The stored
          // scene is unchanged (updateScene writes only after validation).
          const message = error instanceof Error ? error.message : String(error);
          return typedFailure(typedErrorCode(error), message);
        }
      }
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                space_id: args.space_id,
                seed: { element_id: seed.id, title: seed.title },
                rel_type: relType,
                created,
                skipped,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  return {
    server,
    close: async () => {
      await internalClient.close();
      await internalServer.close();
      if (ownsMemoryProvider && memoryProvider !== null) {
        await memoryProvider.close?.();
      }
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