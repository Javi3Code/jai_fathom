/**
 * Contract tests for `fathom_suggest_relations`
 * (odd/tasks/fathom-rhizoma-adapter.md, increment 3 — T9/S9).
 *
 * S9 (user design decision S4, verbatim): «Tool bajo demanda → propuesta
 * (recomendado)» — a discovery tool that queries the provider's related
 * surface (Rhizoma `find_related`) and creates PENDING `relate` proposals
 * for human decision (ADR 0005 — never a silent write).
 *
 * The fake-provider contract proves the whole flow through the MCP protocol
 * surface only (never internal functions):
 *
 * - suggestions create PENDING `relate` proposals and the scene content stays
 *   UNCHANGED (ADR 0005: nothing is applied without a human decision via
 *   `_proposal_decide`);
 * - dedup: a pair that already has a typed relation OR already carries a
 *   pending `relate` proposal is skipped;
 * - the living-element filter: dead (tombstoned), unknown and foreign-space
 *   provenance hits are skipped;
 * - rel_type: default `rel:suggested`, caller override, and the domain
 *   grammar validation (invalid -> typed `invalid_relation_type`, nothing
 *   written);
 * - `element_id` is required (the suggestion anchors on one seed element):
 *   a missing one is the typed `invalid_input`;
 * - a related-less provider (the shipped CLI adapter) degrades to the typed
 *   `provider_unsupported`; no provider configured -> the typed
 *   `integration_unavailable` (deny-by-default, S1);
 * - the MCP adapter seam: `find_related` REQUIRES an integer `obs_id` in the
 *   frozen schema; when the target carries content/corpus (caller-supplied
 *   resolution wins) the adapter sends the documented `obs_id: 0`
 *   placeholder — the explicit-obsId argument shape stays untouched.
 *
 * Plus the gated live-rhiz e2e (skipped when the binaries are absent): index
 * a real scene with two related elements through the CLI provider, suggest
 * through the MCP provider against the SAME store, and assert a pending
 * proposal — the enabled-and-related configuration end to end.
 */
import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createDiscoveryMcpServer } from "../../mcp/discovery-server.js";
import {
  addElement,
  addRelation,
  createScene,
  getScene,
  removeElement,
  saveScene,
} from "../../src/index.js";
import {
  RhizomaCliAdapter,
  RhizomaMcpAdapter,
  type MemoryProvider,
  type MemoryRecordInput,
  type MemoryRelatedOptions,
  type MemoryRelatedTarget,
  type MemorySearchHit,
} from "../../src/integrations/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

/** The space the contract fixtures live in (fresh temp store per test). */
const SUGGEST_SPACE = "page:suggest-relations";

/** The real `rhiz` / `rhizoma-mcp` availability gates the live suite. */
const RHIZ_HOME = join(homedir(), ".local", "bin", "rhiz");
const RHIZOMA_MCP_HOME = join(homedir(), ".local", "bin", "rhizoma-mcp");
function binaryAvailable(name: string, homePath: string): boolean {
  try {
    const probe = spawnSync(name, ["--help"], { encoding: "utf8", timeout: 10_000 });
    if (probe.status === 0) return true;
  } catch {
    // fall through to the home-path check
  }
  return existsSync(homePath);
}
const HAS_RHIZ = binaryAvailable("rhiz", RHIZ_HOME);
const HAS_RHIZOMA_MCP = binaryAvailable("rhizoma-mcp", RHIZOMA_MCP_HOME);
const RHIZ_BIN = existsSync(RHIZ_HOME) ? RHIZ_HOME : "rhiz";
const RHIZOMA_MCP_BIN = existsSync(RHIZOMA_MCP_HOME) ? RHIZOMA_MCP_HOME : "rhizoma-mcp";

function textOf(result: CallToolResult): string {
  return result.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}

function jsonOf<T>(result: CallToolResult): T {
  return JSON.parse(textOf(result)) as T;
}

/** The `fathom_suggest_relations` success payload shape (R2-001: aligned with
 * the real response — the created entries carry the endpoint titles). */
interface SuggestRelationsBody {
  space_id: string;
  seed: { element_id: string; title: string };
  rel_type: string;
  created: Array<{
    proposal_id: string;
    source: string;
    target: string;
    source_title: string;
    target_title: string;
    rel_type: string;
    state: string;
  }>;
  skipped: Array<{ element_id: string; reason: string }>;
}

/**
 * A fake provider whose `related` answers with a scripted hit list — the
 * contract proof runs without any Rhizoma installation (the adapters
 * themselves are proven in test/contract/v032-memory-provider.test.ts).
 */
class ScriptedRelatedProvider implements MemoryProvider {
  readonly name = "scripted-related-memory";
  relatedHits: MemorySearchHit[] = [];
  readonly relatedTargets: MemoryRelatedTarget[] = [];
  /** The options of every related call (R3-003: top_k forwarding proof). */
  readonly relatedOptions: Array<MemoryRelatedOptions | undefined> = [];

  async index(record: MemoryRecordInput): Promise<{ id: string; created: boolean }> {
    return { id: record.id ?? "fake-record", created: true };
  }

  async search(): Promise<MemorySearchHit[]> {
    return [];
  }

  async related(
    target: MemoryRelatedTarget,
    options?: MemoryRelatedOptions,
  ): Promise<MemorySearchHit[]> {
    this.relatedTargets.push(target);
    this.relatedOptions.push(options);
    return this.relatedHits;
  }
}

/** A discovery server + connected client on a fresh temp scenes dir. */
async function createTestDiscovery(
  memoryProvider: MemoryProvider | null,
): Promise<{ scenesDir: string; client: Client; close: () => Promise<void> }> {
  const scenesDir = mkdtempSync(join(tmpdir(), "fathom-v034-suggest-"));
  const discovery = await createDiscoveryMcpServer({ scenesDir, memoryProvider });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "fathom-v034-suggest-test", version: "0.0.0" });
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

/** Seed the contract fixture scene: two living concept/task nodes. */
function seedTwoElementScene(scenesDir: string): { firstId: string; secondId: string } {
  let scene = createScene(SUGGEST_SPACE);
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

/** A hit for one element of the contract space (deterministic record id). */
function hitFor(elementId: string, spaceId = SUGGEST_SPACE): MemorySearchHit {
  return {
    id: `fathom:${spaceId}:${elementId}`,
    provenance: { space_id: spaceId, element_id: elementId },
  };
}

describe("fathom_suggest_relations (increment 3 — T9/S9: on-demand -> pending proposals)", () => {
  it("creates PENDING relate proposals for related living elements and leaves the scene content UNCHANGED (ADR 0005)", async () => {
    const provider = new ScriptedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      const { firstId, secondId } = seedTwoElementScene(scenesDir);
      provider.relatedHits = [
        hitFor(secondId), // a related living element -> a pending proposal
        hitFor(firstId), // the seed itself -> skipped
        hitFor("el:ghost"), // unknown provenance -> skipped
        hitFor("el:foreign", "page:other"), // foreign space -> skipped
      ];
      const before = getScene(scenesDir, SUGGEST_SPACE);
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE, element_id: firstId },
      })) as CallToolResult;
      expect(result.isError, textOf(result)).toBeFalsy();
      const body = jsonOf<SuggestRelationsBody>(result);
      expect(body.space_id).toBe(SUGGEST_SPACE);
      expect(body.seed).toEqual({ element_id: firstId, title: "Captura de contexto" });
      expect(body.rel_type).toBe("rel:suggested");
      // Exactly one suggestion: the related living element.
      expect(body.created).toHaveLength(1);
      expect(body.created[0].proposal_id).toMatch(/^prp:/);
      expect(body.created[0].source).toBe(firstId);
      expect(body.created[0].target).toBe(secondId);
      // R2-001: the created entries carry the endpoint titles (the type
      // matches the real response).
      expect(body.created[0].source_title).toBe("Captura de contexto");
      expect(body.created[0].target_title).toBe("Preparar el release");
      expect(body.created[0].rel_type).toBe("rel:suggested");
      expect(body.created[0].state).toBe("pending");
      // The skipped pairs are reported with their reason.
      const skippedReasons = body.skipped.map((entry) => entry.reason);
      expect(skippedReasons).toContain("seed");
      expect(skippedReasons.filter((reason) => reason === "not_in_scene")).toHaveLength(2);

      // ADR 0005: the proposal is PENDING and the scene content is UNCHANGED —
      // nothing was applied; only a human decision via _proposal_decide moves it.
      const after = getScene(scenesDir, SUGGEST_SPACE);
      expect(after.semantic_layer.relations).toHaveLength(0);
      expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
      expect(after.semantic_layer.agent_actions).toHaveLength(1);
      const proposal = after.semantic_layer.agent_actions[0];
      expect(proposal.state).toBe("pending");
      expect(proposal.change_kind).toBe("relate");
      expect(proposal.payload).toEqual({
        rel_type: "rel:suggested",
        source: firstId,
        target: secondId,
      });
      // The provider was queried over the scene's living elements.
      expect(provider.relatedTargets).toHaveLength(1);
      expect(provider.relatedTargets[0].corpus).toBeDefined();
    } finally {
      await close();
    }
  });

  it("forwards the query refinement and top_k to the provider's related surface (R3-003)", async () => {
    const provider = new ScriptedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      const { firstId, secondId } = seedTwoElementScene(scenesDir);
      provider.relatedHits = [hitFor(secondId)];
      const refined = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: {
          space_id: SUGGEST_SPACE,
          element_id: firstId,
          query: "release notes",
          top_k: 3,
        },
      })) as CallToolResult;
      expect(refined.isError, textOf(refined)).toBeFalsy();
      // The seed's text anchors the query; the refinement is appended.
      expect(provider.relatedTargets).toHaveLength(1);
      const content = provider.relatedTargets[0].content ?? "";
      expect(content).toContain("Captura de contexto");
      expect(content.endsWith(" release notes")).toBe(true);
      // top_k is forwarded to the provider options.
      expect(provider.relatedOptions).toEqual([{ topK: 3 }]);

      // Without a query the seed text alone anchors the query (no refinement,
      // no options object).
      const plain = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE, element_id: secondId },
      })) as CallToolResult;
      expect(plain.isError, textOf(plain)).toBeFalsy();
      expect(provider.relatedTargets).toHaveLength(2);
      expect(provider.relatedOptions[1]).toBeUndefined();
      const plainContent = provider.relatedTargets[1].content ?? "";
      expect(plainContent).not.toContain("release notes");
    } finally {
      await close();
    }
  });

  it("dedup: skips a pair that already has a typed relation", async () => {
    const provider = new ScriptedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      const { firstId, secondId } = seedTwoElementScene(scenesDir);
      // The pair already carries a typed relation (either direction counts).
      let scene = getScene(scenesDir, SUGGEST_SPACE);
      scene = addRelation(scene, {
        rel_type: "rel:supports",
        source: secondId,
        target: firstId,
        provenance: HUMAN,
      });
      saveScene(scenesDir, scene);
      provider.relatedHits = [hitFor(secondId)];
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE, element_id: firstId },
      })) as CallToolResult;
      expect(result.isError, textOf(result)).toBeFalsy();
      const body = jsonOf<SuggestRelationsBody>(result);
      expect(body.created).toHaveLength(0);
      expect(body.skipped).toEqual([{ element_id: secondId, reason: "already_related" }]);
      // Nothing new was proposed.
      const after = getScene(scenesDir, SUGGEST_SPACE);
      expect(after.semantic_layer.agent_actions).toHaveLength(0);
      expect(after.semantic_layer.relations).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("dedup: skips a pair that already carries a pending relate proposal", async () => {
    const provider = new ScriptedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      const { firstId, secondId } = seedTwoElementScene(scenesDir);
      provider.relatedHits = [hitFor(secondId)];
      const args = { space_id: SUGGEST_SPACE, element_id: firstId };
      const first = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: args,
      })) as CallToolResult;
      expect(first.isError, textOf(first)).toBeFalsy();
      expect(jsonOf<SuggestRelationsBody>(first).created).toHaveLength(1);
      // The same call again: the pending proposal from the first run dedups it.
      const second = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: args,
      })) as CallToolResult;
      expect(second.isError, textOf(second)).toBeFalsy();
      const body = jsonOf<SuggestRelationsBody>(second);
      expect(body.created).toHaveLength(0);
      expect(body.skipped).toEqual([{ element_id: secondId, reason: "pending_proposal" }]);
      // Still exactly one pending proposal — no duplicate.
      const after = getScene(scenesDir, SUGGEST_SPACE);
      expect(after.semantic_layer.agent_actions).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("living-element filter: skips dead (tombstoned) and unknown provenance hits", async () => {
    const provider = new ScriptedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      // A third element is created, then retired (tombstoned) — a DEAD
      // provenance the provider may still surface.
      let scene = createScene(SUGGEST_SPACE);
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
      scene = addElement(scene, "nodes", {
        semantic_type: "note",
        title: "Elemento retirado",
        provenance: HUMAN,
        key: "A3",
      });
      const firstId = scene.semantic_layer.nodes[0].id;
      const doomedId = scene.semantic_layer.nodes[2].id;
      scene = removeElement(scene, doomedId);
      saveScene(scenesDir, scene);
      provider.relatedHits = [hitFor(doomedId), hitFor("el:no-such-element")];
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE, element_id: firstId },
      })) as CallToolResult;
      expect(result.isError, textOf(result)).toBeFalsy();
      const body = jsonOf<SuggestRelationsBody>(result);
      expect(body.created).toHaveLength(0);
      expect(body.skipped).toHaveLength(2);
      for (const entry of body.skipped) {
        expect(entry.reason).toBe("not_in_scene");
      }
      const after = getScene(scenesDir, SUGGEST_SPACE);
      expect(after.semantic_layer.agent_actions).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("rel_type: the caller override lands on the proposal payload", async () => {
    const provider = new ScriptedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      const { firstId, secondId } = seedTwoElementScene(scenesDir);
      provider.relatedHits = [hitFor(secondId)];
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: {
          space_id: SUGGEST_SPACE,
          element_id: firstId,
          rel_type: "rel:supports",
        },
      })) as CallToolResult;
      expect(result.isError, textOf(result)).toBeFalsy();
      const body = jsonOf<SuggestRelationsBody>(result);
      expect(body.rel_type).toBe("rel:supports");
      expect(body.created).toHaveLength(1);
      expect(body.created[0].rel_type).toBe("rel:supports");
      const after = getScene(scenesDir, SUGGEST_SPACE);
      expect(after.semantic_layer.agent_actions[0].payload).toEqual({
        rel_type: "rel:supports",
        source: firstId,
        target: secondId,
      });
    } finally {
      await close();
    }
  });

  it("rel_type: an invalid grammar is the typed invalid_relation_type and writes nothing", async () => {
    const provider = new ScriptedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      const { firstId, secondId } = seedTwoElementScene(scenesDir);
      provider.relatedHits = [hitFor(secondId)];
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: {
          space_id: SUGGEST_SPACE,
          element_id: firstId,
          rel_type: "Bad Type",
        },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("invalid_relation_type");
      // Nothing was written: no proposal, no relation.
      const after = getScene(scenesDir, SUGGEST_SPACE);
      expect(after.semantic_layer.agent_actions).toHaveLength(0);
      expect(after.semantic_layer.relations).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("requires element_id: a missing seed is the typed invalid_input", async () => {
    const provider = new ScriptedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      seedTwoElementScene(scenesDir);
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("invalid_input");
      expect(textOf(result)).toContain("element_id");
      // The provider was never queried.
      expect(provider.relatedTargets).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("maps a missing space to the typed scene_not_found error", async () => {
    const { client, close } = await createTestDiscovery(new ScriptedRelatedProvider());
    try {
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: "page:no-such-space", element_id: "el:whatever" },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("scene_not_found");
    } finally {
      await close();
    }
  });

  it("degrades to the typed provider_unsupported for a related-less provider (the shipped CLI adapter)", async () => {
    // The REAL CLI adapter: `related` refuses before any spawn (the rhiz CLI
    // has no find_related verb) — the typed provider_unsupported surfaces.
    const { scenesDir, client, close } = await createTestDiscovery(new RhizomaCliAdapter());
    try {
      const { firstId } = seedTwoElementScene(scenesDir);
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE, element_id: firstId },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("provider_unsupported");
      // Nothing was proposed.
      const after = getScene(scenesDir, SUGGEST_SPACE);
      expect(after.semantic_layer.agent_actions).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("answers the typed integration_unavailable when no provider is configured (deny-by-default, S1)", async () => {
    const { scenesDir, client, close } = await createTestDiscovery(null);
    try {
      const { firstId } = seedTwoElementScene(scenesDir);
      const result = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE, element_id: firstId },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("integration_unavailable");
    } finally {
      await close();
    }
  });

  it("the MCP adapter sends the frozen obs_id placeholder when the target carries content/corpus (no Engram observation id)", async () => {
    // The frozen find_related schema REQUIRES an integer obs_id; when the
    // caller supplies content/corpus they win over every resolution and
    // obs_id only excludes the observation itself — 0 matches no record.
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const stubClient = {
      async callTool(name: string, args: Record<string, unknown>) {
        calls.push({ name, args });
        return { content: [{ type: "text" as string, text: "[]" }] };
      },
      async close() {},
    };
    const adapter = new RhizomaMcpAdapter({ client: stubClient });
    const corpus = [{ id: "fathom:page:x:el:b", title: "B", content: "b text" }];
    await adapter.related({ content: "a text", corpus }, { topK: 3 });
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe("find_related");
    expect(calls[0].args).toEqual({
      obs_id: 0,
      content: "a text",
      corpus,
      top_k: 3,
    });
    // The explicit-obsId shape stays untouched (the v032 frozen contract).
    await adapter.related({ obsId: 7 });
    expect(calls[1].args).toEqual({ obs_id: 7 });
  });
});

describe("fathom_suggest_relations batch write path (R3-002: multi-candidate batch)", () => {
  /**
   * Seed THREE living elements: the seed + TWO related candidates — the
   * multi-candidate batch the single-candidate tests never exercised.
   */
  function seedThreeElementScene(scenesDir: string): {
    seedId: string;
    candidateA: string;
    candidateB: string;
  } {
    let scene = createScene(SUGGEST_SPACE);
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
    scene = addElement(scene, "nodes", {
      semantic_type: "note",
      title: "Tercer elemento",
      provenance: HUMAN,
      key: "A3",
    });
    saveScene(scenesDir, scene);
    return {
      seedId: scene.semantic_layer.nodes[0].id,
      candidateA: scene.semantic_layer.nodes[1].id,
      candidateB: scene.semantic_layer.nodes[2].id,
    };
  }

  it("applies TWO related hits as TWO pending proposals through ONE updateScene, scene content UNCHANGED", async () => {
    // The batch path: count the library writes through a counting wrapper of
    // the REAL updateScene (the batch must be ONE atomic write, never one
    // write per candidate).
    vi.resetModules();
    const updateSceneCalls: string[] = [];
    vi.doMock("../../src/store.js", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../../src/store.js")>();
      return {
        ...actual,
        updateScene: (...args: Parameters<typeof actual.updateScene>) => {
          updateSceneCalls.push(args[1]);
          return actual.updateScene(...args);
        },
      };
    });
    const { createDiscoveryMcpServer: createFresh } = await import(
      "../../mcp/discovery-server.js"
    );
    const scenesDir = mkdtempSync(join(tmpdir(), "fathom-v034-batch-"));
    try {
      const { seedId, candidateA, candidateB } = seedThreeElementScene(scenesDir);
      const before = getScene(scenesDir, SUGGEST_SPACE);

      const provider = new ScriptedRelatedProvider();
      provider.relatedHits = [hitFor(candidateA), hitFor(candidateB)];
      const discovery = await createFresh({ scenesDir, memoryProvider: provider });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "fathom-v034-batch-test", version: "0.0.0" });
      await Promise.all([
        client.connect(clientTransport),
        discovery.server.connect(serverTransport),
      ]);
      try {
        const result = (await client.callTool({
          name: "fathom_suggest_relations",
          arguments: { space_id: SUGGEST_SPACE, element_id: seedId },
        })) as CallToolResult;
        expect(result.isError, textOf(result)).toBeFalsy();
        const body = jsonOf<SuggestRelationsBody>(result);
        // TWO pending proposals — one per related candidate.
        expect(body.created).toHaveLength(2);
        expect(body.created.map((entry) => entry.target).sort()).toEqual(
          [candidateA, candidateB].sort(),
        );
        for (const entry of body.created) {
          expect(entry.state).toBe("pending");
          expect(entry.source).toBe(seedId);
          expect(entry.source_title).toBe("Captura de contexto");
        }
        // ONE updateScene: the batch is a single atomic write.
        expect(updateSceneCalls).toEqual([SUGGEST_SPACE]);
        // ADR 0005: the scene content is UNCHANGED — only pending proposals.
        const after = getScene(scenesDir, SUGGEST_SPACE);
        expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
        expect(after.semantic_layer.relations).toHaveLength(0);
        expect(after.semantic_layer.agent_actions).toHaveLength(2);
        for (const action of after.semantic_layer.agent_actions) {
          expect(action.state).toBe("pending");
          expect(action.change_kind).toBe("relate");
        }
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

  /**
   * A provider whose FIRST related call GATES (until `release()`): the gated
   * call's pre-pass getScene has already run (it saw the empty scene) but its
   * updateScene has NOT — the window the in-mutate dedup re-check exists for.
   */
  class GatedRelatedProvider implements MemoryProvider {
    readonly name = "gated-related-memory";
    relatedHits: MemorySearchHit[] = [];
    private relatedCalls = 0;
    private enteredResolve!: () => void;
    /** Resolves when the FIRST related call enters the gate. */
    readonly entered = new Promise<void>((resolve) => {
      this.enteredResolve = resolve;
    });
    private releaseResolve!: () => void;
    private readonly released = new Promise<void>((resolve) => {
      this.releaseResolve = resolve;
    });
    release(): void {
      this.releaseResolve();
    }

    async index(record: MemoryRecordInput): Promise<{ id: string; created: boolean }> {
      return { id: record.id ?? "fake-record", created: true };
    }

    async search(): Promise<MemorySearchHit[]> {
      return [];
    }

    async related(): Promise<MemorySearchHit[]> {
      this.relatedCalls += 1;
      if (this.relatedCalls === 1) {
        this.enteredResolve();
        await this.released;
      }
      return this.relatedHits;
    }
  }

  it("re-checks the dedup INSIDE the mutate: a batch that commits while a call is gated makes the gated call skip both candidates", async () => {
    const provider = new GatedRelatedProvider();
    const { scenesDir, client, close } = await createTestDiscovery(provider);
    try {
      const { seedId, candidateA, candidateB } = seedThreeElementScene(scenesDir);
      const before = getScene(scenesDir, SUGGEST_SPACE);
      provider.relatedHits = [hitFor(candidateA), hitFor(candidateB)];

      // Call A enters the related surface and GATES there: its pre-pass
      // getScene has already run (it saw the empty scene — both candidates
      // pass the pre-filter), but its updateScene has NOT.
      const callA = client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE, element_id: seedId },
      });
      await provider.entered;

      // Call B runs to completion while A is gated: B's pre-pass sees the
      // same empty scene, so B creates BOTH proposals in one write.
      const resultB = (await client.callTool({
        name: "fathom_suggest_relations",
        arguments: { space_id: SUGGEST_SPACE, element_id: seedId },
      })) as CallToolResult;
      expect(resultB.isError, textOf(resultB)).toBeFalsy();
      const bodyB = jsonOf<SuggestRelationsBody>(resultB);
      expect(bodyB.created).toHaveLength(2);

      // Release A: its pre-pass saw NOTHING (it ran before B's write), but
      // the dedup re-check INSIDE the mutate sees B's two pending proposals
      // and skips both candidates.
      provider.release();
      const resultA = (await callA) as CallToolResult;
      expect(resultA.isError, textOf(resultA)).toBeFalsy();
      const bodyA = jsonOf<SuggestRelationsBody>(resultA);
      expect(bodyA.created).toHaveLength(0);
      expect(bodyA.skipped.filter((entry) => entry.reason === "pending_proposal")).toHaveLength(2);

      // The store carries exactly TWO pending proposals — no duplicates.
      const after = getScene(scenesDir, SUGGEST_SPACE);
      expect(after.semantic_layer.agent_actions).toHaveLength(2);
      for (const action of after.semantic_layer.agent_actions) {
        expect(action.state).toBe("pending");
        expect(action.change_kind).toBe("relate");
      }
      expect(after.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    } finally {
      await close();
    }
  });
});

describe.skipIf(!HAS_RHIZ || !HAS_RHIZOMA_MCP)(
  "v034 live e2e — the enabled-and-related configuration end to end (gated)",
  () => {
    it(
      "indexes a real scene through the CLI provider, suggests through the MCP provider against the same store, and a pending proposal lands",
      async () => {
        const scratch = mkdtempSync(join(tmpdir(), "fathom-v034-e2e-"));
        const scenesDir = join(scratch, "scenes");
        mkdirSync(scenesDir);
        const storePath = join(scratch, "store.sqlite3");
        try {
          // A REAL FATHOM scene: two living elements sharing distinctive
          // tokens (the offline retrieval floor is keyword/hash-anchored).
          let scene = createScene(SUGGEST_SPACE);
          scene = addElement(scene, "nodes", {
            semantic_type: "concept",
            title: "Captura de contexto semántico",
            provenance: HUMAN,
            key: "A1",
          });
          scene = addElement(scene, "nodes", {
            semantic_type: "task",
            title: "Preparar el release usando la captura de contexto semántico",
            provenance: HUMAN,
            key: "A2",
          });
          const firstId = scene.semantic_layer.nodes[0].id;
          const secondId = scene.semantic_layer.nodes[1].id;
          saveScene(scenesDir, scene);

          // INDEX through the real CLI provider (rhiz remember) into the
          // temp store — the deterministic FATHOM record ids.
          const cli = new RhizomaCliAdapter({ storePath, binaryPath: RHIZ_BIN });
          for (const element of scene.semantic_layer.nodes) {
            await cli.index({
              id: `fathom:${SUGGEST_SPACE}:${element.id}`,
              content: `${element.title} ${element.semantic_type} [${element.category}]`,
              title: element.title,
              semanticType: element.semantic_type,
              provenance: { space_id: SUGGEST_SPACE, element_id: element.id },
            });
          }

          // SUGGEST through the real MCP provider (find_related) against the
          // SAME store (RHIZOMA_LOCAL_STORE_PATH).
          const mcp = new RhizomaMcpAdapter({
            binaryPath: RHIZOMA_MCP_BIN,
            env: { RHIZOMA_LOCAL_STORE_PATH: storePath },
          });
          const discovery = await createDiscoveryMcpServer({
            scenesDir,
            memoryProvider: mcp,
          });
          const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: "fathom-v034-e2e-test", version: "0.0.0" });
          await Promise.all([
            client.connect(clientTransport),
            discovery.server.connect(serverTransport),
          ]);
          try {
            const result = (await client.callTool({
              name: "fathom_suggest_relations",
              arguments: { space_id: SUGGEST_SPACE, element_id: firstId, top_k: 5 },
            })) as CallToolResult;
            expect(result.isError, textOf(result)).toBeFalsy();
            const body = jsonOf<SuggestRelationsBody>(result);
            // The related element lands as a PENDING proposal — nothing is
            // applied (ADR 0005): the human decides via _proposal_decide.
            expect(body.created.length).toBeGreaterThan(0);
            const targetIds = body.created.map((entry) => entry.target);
            expect(targetIds).toContain(secondId);
            const after = getScene(scenesDir, SUGGEST_SPACE);
            expect(after.semantic_layer.relations).toHaveLength(0);
            for (const entry of body.created) {
              const proposal = after.semantic_layer.agent_actions.find(
                (action) => action.proposal_id === entry.proposal_id,
              );
              expect(proposal?.state, `proposal ${entry.proposal_id} is pending`).toBe("pending");
              expect(proposal?.change_kind).toBe("relate");
            }
          } finally {
            await client.close();
            await discovery.close();
          }
        } finally {
          rmSync(scratch, { recursive: true, force: true });
        }
      },
      120_000,
    );
  },
);
