/**
 * Contract tests for the increment-5 hardening pass over the discovery
 * memory tools (odd/tasks/fathom-rhizoma-adapter.md, T11a/S11): the typed
 * write path (R3-001), the top_k bound (R3-top-k-unbounded), the space-id
 * grammar check before any store/provider access
 * (R1-unvalidated-space-id-to-store), the env-resolution diagnostic surfaced
 * in `integration_unavailable` (R2-ENV-REASON-DROPPED), the open-world
 * annotations (R3-open-world-hint-false), the documented error shapes and
 * write boundaries (R2-index-error-shape-undocumented,
 * R1-index-exposure-retention, R1-cross-space-search-default), the provider
 * error mapping (R3-provider-error-mapping-unproved) and the space-filter
 * record-id fallback (R3-space-filter-fallback-unproved).
 *
 * Everything is proven through the MCP protocol surface only — never internal
 * functions. The one deliberate seam: the R3-001 proof mocks the library
 * `updateScene` to throw the realistic lease-conflict outcome (a typed
 * FathomStoreError), because the real lease/IO failures need a 10s lock
 * timeout to reproduce; the discipline under test is the tool's mapping of
 * ANY updateScene failure to the typed fail() shape.
 */
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createDiscoveryMcpServer } from "../../mcp/discovery-server.js";
import { addElement, createScene, getScene, saveScene } from "../../src/index.js";
import {
  MemoryProviderError,
  type MemoryProvider,
  type MemoryRecordInput,
  type MemoryRelatedTarget,
  type MemorySearchHit,
} from "../../src/integrations/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

/** The space the hardening fixtures live in (fresh temp store per test). */
const HARDENING_SPACE = "page:hardening";

/** The `FATHOM_RHIZOMA_*` family the env-seam tests read. */
const RHIZOMA_ENV_KEYS = [
  "FATHOM_RHIZOMA_ENABLED",
  "FATHOM_RHIZOMA_PROVIDER",
  "FATHOM_RHIZOMA_MCP_BIN",
  "FATHOM_RHIZOMA_CLI_BIN",
  "FATHOM_RHIZOMA_STORE",
] as const;

/**
 * Set the `FATHOM_RHIZOMA_*` environment for `run` and restore it verbatim
 * afterwards (the discovery server resolves the provider from process.env at
 * creation time). An empty-string value clears the key for the run.
 */
async function withRhizomaEnv(
  env: Record<string, string>,
  run: () => Promise<void>,
): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const key of RHIZOMA_ENV_KEYS) {
    saved.set(key, process.env[key]);
  }
  try {
    for (const [key, value] of Object.entries(env)) {
      process.env[key] = value;
    }
    await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function textOf(result: CallToolResult): string {
  return result.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

/** Seed the fixture scene: two living concept/task nodes. */
function seedTwoElementScene(scenesDir: string): { firstId: string; secondId: string } {
  let scene = createScene(HARDENING_SPACE);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Captura de contexto",
    provenance: HUMAN,
    key: "A1",
  });
  scene = addElement(scene, "nodes", {
    semantic_type: "task",
    title: "Preparar el release",
    provenance: HUMAN,
    key: "A2",
  });
  saveScene(scenesDir, scene);
  return {
    firstId: scene.semantic_layer.nodes[0].id,
    secondId: scene.semantic_layer.nodes[1].id,
  };
}

/** A hit for one element of the hardening space (deterministic record id). */
function hitFor(elementId: string, spaceId = HARDENING_SPACE): MemorySearchHit {
  return {
    id: `fathom:${spaceId}:${elementId}`,
    provenance: { space_id: spaceId, element_id: elementId },
  };
}

/** A discovery server + connected client on a fresh temp scenes dir. */
async function createTestDiscovery(
  memoryProvider: MemoryProvider | null,
): Promise<{ scenesDir: string; client: Client; close: () => Promise<void> }> {
  const scenesDir = mkdtempSync(join(tmpdir(), "fathom-v035-hardening-"));
  const discovery = await createDiscoveryMcpServer({ scenesDir, memoryProvider });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "fathom-v035-hardening-test", version: "0.0.0" });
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

/** A provider that records every call (the never-queried proofs). */
class RecordingProvider implements MemoryProvider {
  readonly name = "recording-memory";
  readonly indexCalls: MemoryRecordInput[] = [];
  readonly searchCalls: Array<{ query: string; topK?: number }> = [];
  readonly relatedTargets: MemoryRelatedTarget[] = [];

  async index(record: MemoryRecordInput): Promise<{ id: string; created: boolean }> {
    this.indexCalls.push(record);
    return { id: record.id ?? "rec", created: true };
  }

  async search(query: string, options?: { topK?: number }): Promise<MemorySearchHit[]> {
    this.searchCalls.push({ query, topK: options?.topK });
    return [];
  }

  async related(target: MemoryRelatedTarget): Promise<MemorySearchHit[]> {
    this.relatedTargets.push(target);
    return [];
  }
}

/** A provider whose search/related refuse with a typed provider_error. */
class ThrowingProvider implements MemoryProvider {
  readonly name = "throwing-memory";

  async index(record: MemoryRecordInput): Promise<{ id: string; created: boolean }> {
    return { id: record.id ?? "throw-rec", created: true };
  }

  async search(): Promise<MemorySearchHit[]> {
    throw new MemoryProviderError("search backend exploded", "provider_error");
  }

  async related(): Promise<MemorySearchHit[]> {
    throw new MemoryProviderError("related backend exploded", "provider_error");
  }
}

/** A provider whose search hits carry NO provenance (the record-id fallback). */
class NoProvenanceProvider implements MemoryProvider {
  readonly name = "no-provenance-memory";

  async index(record: MemoryRecordInput): Promise<{ id: string; created: boolean }> {
    return { id: record.id ?? "np-rec", created: true };
  }

  async search(): Promise<MemorySearchHit[]> {
    return [
      { id: `fathom:${HARDENING_SPACE}:el:here` },
      { id: "fathom:page:other:el:there" },
      { id: "foreign-record-id" },
    ];
  }

  async related(): Promise<MemorySearchHit[]> {
    return [];
  }
}

describe("v035 hardening — the discovery memory tools (T11a/S11)", () => {
  it("R3-001: maps an updateScene failure to the typed fail() discipline — a lease conflict answers typed lock_timeout, never a raw exception", async () => {
    // The realistic lease-conflict outcome of updateScene (store.ts
    // acquireLock): a typed FathomStoreError. The tool must map it to the
    // typed fail() discipline — a bare `code: message` isError — instead of
    // letting the exception escape the handler.
    vi.resetModules();
    vi.doMock("../../src/store.js", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../../src/store.js")>();
      // The error class must come from the SAME fresh module graph the
      // re-imported discovery server uses — a statically imported
      // FathomStoreError would be a different class instance and the
      // typedErrorCode instanceof check would map it to `internal`.
      const { FathomStoreError: FreshFathomStoreError } = await import("../../src/errors.js");
      return {
        ...actual,
        updateScene: async () => {
          throw new FreshFathomStoreError("timed out acquiring lock", "lock_timeout");
        },
      };
    });
    const { createDiscoveryMcpServer: createFresh } = await import(
      "../../mcp/discovery-server.js"
    );
    const scenesDir = mkdtempSync(join(tmpdir(), "fathom-v035-write-"));
    try {
      const { firstId, secondId } = seedTwoElementScene(scenesDir);
      const sceneFile = join(scenesDir, `${encodeURIComponent(HARDENING_SPACE)}.json`);
      const before = readFileSync(sceneFile, "utf8");

      // A scripted provider: one related hit -> one candidate -> the write
      // path runs (and fails at updateScene).
      const scripted: MemoryProvider = {
        name: "scripted-write-memory",
        async index(record) {
          return { id: record.id ?? "sw", created: true };
        },
        async search() {
          return [];
        },
        async related() {
          return [hitFor(secondId)];
        },
      };
      const discovery = await createFresh({ scenesDir, memoryProvider: scripted });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "fathom-v035-write-test", version: "0.0.0" });
      await Promise.all([
        client.connect(clientTransport),
        discovery.server.connect(serverTransport),
      ]);
      try {
        const result = (await client.callTool({
          name: "fathom_suggest_relations",
          arguments: { space_id: HARDENING_SPACE, element_id: firstId },
        })) as CallToolResult;
        // The typed fail() discipline: isError content `code: message`.
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain("lock_timeout:");
        expect(textOf(result)).toContain("timed out acquiring lock");
        // The failed write changed nothing: the stored scene is byte-identical.
        expect(readFileSync(sceneFile, "utf8")).toBe(before);
      } finally {
        await client.close();
        await discovery.close();
      }
    } finally {
      rmSync(scenesDir, { recursive: true, force: true });
      vi.doUnmock("../../src/store.js");
      vi.resetModules();
    }
  });

  it("R3-top-k-unbounded: bounds top_k to 1..100 in fathom_semantic_search (typed invalid_input outside, provider never queried)", async () => {
    const provider = new RecordingProvider();
    const { client, close } = await createTestDiscovery(provider);
    try {
      for (const top_k of [0, -1, 101, 1000]) {
        const result = (await client.callTool({
          name: "fathom_semantic_search",
          arguments: { query: "q", top_k },
        })) as CallToolResult;
        expect(result.isError, `top_k=${top_k} must be rejected`).toBe(true);
        expect(textOf(result)).toContain("invalid_input");
        expect(textOf(result)).toContain("100");
      }
      // The bound is checked BEFORE the provider call: nothing was queried.
      expect(provider.searchCalls).toHaveLength(0);
      // In range: forwarded to the provider.
      const ok = (await client.callTool({
        name: "fathom_semantic_search",
        arguments: { query: "q", top_k: 1 },
      })) as CallToolResult;
      expect(ok.isError, textOf(ok)).toBeFalsy();
      expect(provider.searchCalls).toEqual([{ query: "q", topK: 1 }]);
    } finally {
      await close();
    }
  });

  it("R3-top-k-unbounded: bounds top_k to 1..100 in fathom_suggest_relations (typed invalid_input, provider never queried)", async () => {
    const provider = new RecordingProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      const { firstId } = seedTwoElementScene(scenesDir);
      for (const top_k of [0, 101]) {
        const result = (await client.callTool({
          name: "fathom_suggest_relations",
          arguments: { space_id: HARDENING_SPACE, element_id: firstId, top_k },
        })) as CallToolResult;
        expect(result.isError, `top_k=${top_k} must be rejected`).toBe(true);
        expect(textOf(result)).toContain("invalid_input");
        expect(textOf(result)).toContain("100");
      }
      // The bound is checked BEFORE the provider call: related never ran.
      expect(provider.relatedTargets).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("R1-unvalidated-space-id-to-store: rejects a space_id outside the grammar before any store or provider access", async () => {
    const provider = new RecordingProvider();
    const { client, close } = await createTestDiscovery(provider);
    try {
      const badIds = [
        "not-a-space",
        "page:../evil",
        "xspace:../../etc",
        "PAGE:upper",
        "page:",
        "page:a b",
      ];
      for (const space_id of badIds) {
        const indexResult = (await client.callTool({
          name: "fathom_index_scene",
          arguments: { space_id },
        })) as CallToolResult;
        expect(indexResult.isError, `index space_id='${space_id}'`).toBe(true);
        expect(textOf(indexResult)).toContain("invalid_input");

        const suggestResult = (await client.callTool({
          name: "fathom_suggest_relations",
          arguments: { space_id, element_id: "el:whatever" },
        })) as CallToolResult;
        expect(suggestResult.isError, `suggest space_id='${space_id}'`).toBe(true);
        expect(textOf(suggestResult)).toContain("invalid_input");

        const searchResult = (await client.callTool({
          name: "fathom_semantic_search",
          arguments: { query: "q", space_id },
        })) as CallToolResult;
        expect(searchResult.isError, `search space_id='${space_id}'`).toBe(true);
        expect(textOf(searchResult)).toContain("invalid_input");
      }
      // No provider access at all: the grammar check is the FIRST gate.
      expect(provider.indexCalls).toHaveLength(0);
      expect(provider.searchCalls).toHaveLength(0);
      expect(provider.relatedTargets).toHaveLength(0);

      // A grammar-valid but unknown space still reaches the store
      // (scene_not_found): the grammar check is the ONLY pre-store rejection.
      const validUnknown = (await client.callTool({
        name: "fathom_index_scene",
        arguments: { space_id: "page:unknown-valid" },
      })) as CallToolResult;
      expect(validUnknown.isError).toBe(true);
      expect(textOf(validUnknown)).toContain("scene_not_found");
    } finally {
      await close();
    }
  });

  it("R2-ENV-REASON-DROPPED: surfaces the env-resolution diagnostic in integration_unavailable (misconfigured binary vs unconfigured)", async () => {
    const scenesDir = mkdtempSync(join(tmpdir(), "fathom-v035-env-"));
    try {
      // Case 1: enabled but the configured binary is missing — the resolution
      // reason names the binary, so a misconfigured installation is
      // distinguishable from an unconfigured one.
      await withRhizomaEnv(
        {
          FATHOM_RHIZOMA_ENABLED: "true",
          FATHOM_RHIZOMA_PROVIDER: "cli",
          FATHOM_RHIZOMA_CLI_BIN: join(scenesDir, "no-such-rhiz-binary"),
          FATHOM_RHIZOMA_MCP_BIN: "",
          FATHOM_RHIZOMA_STORE: "",
        },
        async () => {
          const handle = await createDiscoveryMcpServer({ scenesDir });
          const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: "fathom-v035-env-test", version: "0.0.0" });
          await Promise.all([
            client.connect(clientTransport),
            handle.server.connect(serverTransport),
          ]);
          try {
            const result = (await client.callTool({
              name: "fathom_index_scene",
              arguments: { space_id: HARDENING_SPACE },
            })) as CallToolResult;
            expect(result.isError).toBe(true);
            const text = textOf(result);
            expect(text).toContain("integration_unavailable");
            // The diagnostic reason is surfaced, not dropped.
            expect(text).toContain("no-such-rhiz-binary");
            expect(text).toContain("was not found");
          } finally {
            await client.close();
            await handle.close();
          }
        },
      );

      // Case 2: disabled — the reason names the enable flag.
      await withRhizomaEnv(
        {
          FATHOM_RHIZOMA_ENABLED: "",
          FATHOM_RHIZOMA_PROVIDER: "",
          FATHOM_RHIZOMA_CLI_BIN: "",
          FATHOM_RHIZOMA_MCP_BIN: "",
          FATHOM_RHIZOMA_STORE: "",
        },
        async () => {
          const handle = await createDiscoveryMcpServer({ scenesDir });
          const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: "fathom-v035-env-disabled-test", version: "0.0.0" });
          await Promise.all([
            client.connect(clientTransport),
            handle.server.connect(serverTransport),
          ]);
          try {
            const result = (await client.callTool({
              name: "fathom_semantic_search",
              arguments: { query: "q" },
            })) as CallToolResult;
            expect(result.isError).toBe(true);
            const text = textOf(result);
            expect(text).toContain("integration_unavailable");
            expect(text).toContain("FATHOM_RHIZOMA_ENABLED");
            expect(text).toContain("not set to a truthy value");
          } finally {
            await client.close();
            await handle.close();
          }
        },
      );
    } finally {
      rmSync(scenesDir, { recursive: true, force: true });
    }
  });

  it("R3-open-world-hint-false: the memory tools carry openWorldHint: true (external provider); the rest stay closed-world", async () => {
    const { client, close } = await createTestDiscovery(new RecordingProvider());
    try {
      const { tools } = await client.listTools();
      const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
      // The three memory tools call an EXTERNAL memory provider — open world.
      expect(byName["fathom_index_scene"].annotations).toMatchObject({ openWorldHint: true });
      expect(byName["fathom_semantic_search"].annotations).toMatchObject({
        openWorldHint: true,
        readOnlyHint: true,
      });
      expect(byName["fathom_suggest_relations"].annotations).toMatchObject({
        openWorldHint: true,
      });
      // The discovery reads and the invoke pass-through keep the existing
      // annotation discipline (closed world).
      expect(byName["fathom_discover"].annotations).toMatchObject({ openWorldHint: false });
      expect(byName["fathom_tools"].annotations).toMatchObject({ openWorldHint: false });
      expect(byName["fathom_element"].annotations).toMatchObject({ openWorldHint: false });
      expect(byName["fathom_invoke"].annotations).toMatchObject({
        openWorldHint: false,
        destructiveHint: true,
      });
    } finally {
      await close();
    }
  });

  it("R2-index-error-shape-undocumented: the fathom_index_scene description documents both error shapes", async () => {
    const { client, close } = await createTestDiscovery(new RecordingProvider());
    try {
      const { tools } = await client.listTools();
      const description =
        tools.find((tool) => tool.name === "fathom_index_scene")?.description ?? "";
      // Shape 1: pre-index failures — a bare `code: message`.
      expect(description).toContain("code: message");
      // Shape 2: per-element partial write — a JSON payload with the
      // observable state (indexed count, committed records, failing element).
      expect(description).toContain("indexed count");
      expect(description).toContain("failing element");
    } finally {
      await close();
    }
  });

  it("R1-index-exposure-retention: the fathom_index_scene description documents the external write boundary", async () => {
    const { client, close } = await createTestDiscovery(new RecordingProvider());
    try {
      const { tools } = await client.listTools();
      const description =
        tools.find((tool) => tool.name === "fathom_index_scene")?.description ?? "";
      // The write boundary: element text (incl. comment bodies / embedded
      // prompts) is copied to the external provider — opt-in, operator-
      // initiated, no allow-list.
      expect(description).toContain("comment bodies");
      expect(description).toContain("embedded prompts");
      expect(description).toContain("opt-in");
      expect(description).toContain("allow-list");
    } finally {
      await close();
    }
  });

  it("R1-cross-space-search-default: the fathom_semantic_search description documents the whole-store default", async () => {
    const { client, close } = await createTestDiscovery(new RecordingProvider());
    try {
      const { tools } = await client.listTools();
      const description =
        tools.find((tool) => tool.name === "fathom_semantic_search")?.description ?? "";
      // The whole-store posture is explicit: no space_id -> every indexed
      // space; space_id scopes the results.
      expect(description).toContain("whole provider store");
      expect(description).toContain("space_id");
    } finally {
      await close();
    }
  });

  it("R3-provider-error-mapping-unproved: a provider_error from search and related maps to the typed fail() discipline", async () => {
    const { scenesDir, client, close } = await createTestDiscovery(new ThrowingProvider());
    try {
      const { firstId } = seedTwoElementScene(scenesDir);
      const searchResult = (await client.callTool({
        name: "fathom_semantic_search",
        arguments: { query: "q" },
      })) as CallToolResult;
      expect(searchResult.isError).toBe(true);
      expect(textOf(searchResult)).toBe("provider_error: search backend exploded");

      const suggestResult = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: HARDENING_SPACE, element_id: firstId },
      })) as CallToolResult;
      expect(suggestResult.isError).toBe(true);
      expect(textOf(suggestResult)).toBe("provider_error: related backend exploded");

      // Nothing was written by the failed suggestion.
      const after = getScene(scenesDir, HARDENING_SPACE);
      expect(after.semantic_layer.agent_actions).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("R3-space-filter-fallback-unproved: the space filter falls back to the deterministic record id when a hit carries no provenance", async () => {
    const { client, close } = await createTestDiscovery(new NoProvenanceProvider());
    try {
      const result = (await client.callTool({
        name: "fathom_semantic_search",
        arguments: { query: "q", space_id: HARDENING_SPACE },
      })) as CallToolResult;
      expect(result.isError, textOf(result)).toBeFalsy();
      const body = jsonOf<{ results: MemorySearchHit[] }>(result);
      // Only the hit whose deterministic record id carries the requested
      // space survives; the foreign-space and non-FATHOM records are dropped.
      expect(body.results).toHaveLength(1);
      expect(body.results[0].id).toBe(`fathom:${HARDENING_SPACE}:el:here`);
      expect(body.results[0].provenance).toBeUndefined();
    } finally {
      await close();
    }
  });
});