/**
 * Contract test for the end-to-end semantic search configuration
 * (odd/tasks/fathom-rhizoma-adapter.md, increment 2 — T5/S5).
 *
 * S5 (review R3-default-provider-cannot-index): «no test or doc in this
 * candidate proves the enabled-and-indexable configuration end to end». This
 * suite proves it — the ENABLED-AND-INDEXABLE configuration, end to end:
 *
 * 1. the env-resolution seam (R3-env-resolution-path-untested): the
 *    `FATHOM_RHIZOMA_*` environment is set and the discovery server resolves
 *    the provider from it (no `memoryProvider` option) — the seam increment 1
 *    left untested;
 * 2. a REAL FATHOM scene (built through the library into a temp scenes dir)
 *    is indexed through the env-resolved CLI provider against the REAL `rhiz`
 *    binary (gated/skipped when absent, like the v032 live suite);
 * 3. a meaning-phrased query searches the store and every hit traces back to
 *    a LIVING scene element via the provenance (space_id + element_id resolve
 *    through getElementContent — the public element read).
 *
 * Plus the provider close/ownership rule the env seam introduces: an
 * env-resolved provider is closed with the server; an injected one stays
 * caller-owned (proven with a stub provider — no Rhizoma installation needed,
 * so these run even when the live suite is skipped).
 *
 * Retrieval-floor note: `rhiz search` is keyword-anchored offline (the
 * semantic stage ranks candidates the keyword floor produces; a query with
 * zero shared tokens abstains — verified against the live binary). The
 * meaning-phrased query therefore shares the element's distinctive tokens
 * while being phrased differently from the indexed text.
 */
import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { createDiscoveryMcpServer } from "../../mcp/discovery-server.js";
import {
  addElement,
  createScene,
  getElementContent,
  saveScene,
} from "../../src/index.js";
import type { MemoryProvider } from "../../src/integrations/index.js";

const HUMAN = { kind: "human", origin: "operator" } as const;

/** The space the e2e scene lives in (fresh temp store — no collisions). */
const E2E_SPACE = "page:e2e-semantic";

/** The real `rhiz` availability gates the live suite (tolerant in CI). */
const RHIZ_HOME = join(homedir(), ".local", "bin", "rhiz");
const HAS_RHIZ = (() => {
  try {
    const probe = spawnSync("rhiz", ["--help"], { encoding: "utf8", timeout: 10_000 });
    return probe.status === 0;
  } catch {
    return existsSync(RHIZ_HOME);
  }
})();
/** The binary path handed to the env seam (absolute when the home install exists). */
const RHIZ_BIN = existsSync(RHIZ_HOME) ? RHIZ_HOME : "rhiz";

/** The `FATHOM_RHIZOMA_*` family the env seam reads. */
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
 * creation time — the env-resolution seam under test).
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

/** A stub provider that records its close calls (the ownership proofs). */
function stubProvider(closeCalls: string[]): MemoryProvider {
  return {
    name: "stub-env-provider",
    async index() {
      return { id: "stub-record", created: true };
    },
    async search() {
      return [];
    },
    async related() {
      return [];
    },
    async close() {
      closeCalls.push("closed");
    },
  };
}

describe.skipIf(!HAS_RHIZ)("v033 e2e — the enabled-and-indexable configuration end to end (S5)", () => {
  it(
    "indexes a real scene through the env-resolved CLI provider, searches by meaning, and every hit resolves to a living element",
    async () => {
      const scratch = mkdtempSync(join(tmpdir(), "fathom-v033-e2e-"));
      const scenesDir = join(scratch, "scenes");
      mkdirSync(scenesDir);
      const storePath = join(scratch, "store.sqlite3");
      try {
        // A REAL FATHOM scene built through the library: two living elements
        // on distinct topics, so the ranking proof is meaningful.
        let scene = createScene(E2E_SPACE);
        scene = addElement(scene, "nodes", {
          semantic_type: "concept",
          title: "Captura de contexto semántico",
          provenance: HUMAN,
          key: "E1",
        });
        scene = addElement(scene, "nodes", {
          semantic_type: "task",
          title: "Preparar el release",
          provenance: HUMAN,
          key: "E2",
        });
        const contextElementId = scene.semantic_layer.nodes[0].id;
        const releaseElementId = scene.semantic_layer.nodes[1].id;
        saveScene(scenesDir, scene);

        // The env-resolution seam (R3-env-resolution-path-untested): the
        // discovery server gets NO memoryProvider option — it resolves the
        // CLI provider from the FATHOM_RHIZOMA_* environment.
        await withRhizomaEnv(
          {
            FATHOM_RHIZOMA_ENABLED: "true",
            FATHOM_RHIZOMA_PROVIDER: "cli",
            FATHOM_RHIZOMA_CLI_BIN: RHIZ_BIN,
            FATHOM_RHIZOMA_STORE: storePath,
          },
          async () => {
            const handle = await createDiscoveryMcpServer({ scenesDir });
            const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
            const client = new Client({ name: "fathom-v033-e2e-test", version: "0.0.0" });
            await Promise.all([
              client.connect(clientTransport),
              handle.server.connect(serverTransport),
            ]);
            try {
              // 1. INDEX: the real scene's living elements land in the real
              // store through the env-resolved CLI provider.
              const indexResult = (await client.callTool({
                name: "fathom_index_scene",
                arguments: { space_id: E2E_SPACE },
              })) as CallToolResult;
              expect(indexResult.isError, textOf(indexResult)).toBeFalsy();
              const indexBody = jsonOf<{
                space_id: string;
                indexed: number;
                records: Array<{ element_id: string; record_id: string; created: boolean }>;
              }>(indexResult);
              expect(indexBody.space_id).toBe(E2E_SPACE);
              expect(indexBody.indexed).toBe(2);
              expect(indexBody.records).toHaveLength(2);
              const indexedIds = indexBody.records.map((record) => record.element_id).sort();
              expect(indexedIds).toEqual([contextElementId, releaseElementId].sort());
              for (const record of indexBody.records) {
                expect(record.created).toBe(true);
                expect(record.record_id).toBe(`fathom:${E2E_SPACE}:${record.element_id}`);
              }

              // 2. SEARCH BY MEANING: a query phrased around the context
              // element's topic (sharing its distinctive tokens — the offline
              // retrieval floor is keyword-anchored) must rank that element.
              const searchResult = (await client.callTool({
                name: "fathom_semantic_search",
                arguments: { query: "contexto semántico", top_k: 5 },
              })) as CallToolResult;
              expect(searchResult.isError, textOf(searchResult)).toBeFalsy();
              const searchBody = jsonOf<{
                query: string;
                results: Array<{
                  id: string;
                  provenance?: Record<string, unknown>;
                }>;
              }>(searchResult);
              expect(searchBody.query).toBe("contexto semántico");
              expect(searchBody.results.length).toBeGreaterThan(0);

              // 3. RESOLVE: every hit traces back to a LIVING scene element
              // via the provenance (space_id + element_id — the real
              // provenance the adapters emit), and the record id is the
              // deterministic FATHOM carrier of those coordinates.
              for (const hit of searchBody.results) {
                const spaceId = hit.provenance?.["space_id"];
                const elementId = hit.provenance?.["element_id"];
                expect(typeof spaceId, "the hit carries the provenance space_id").toBe("string");
                expect(typeof elementId, "the hit carries the provenance element_id").toBe("string");
                expect(spaceId).toBe(E2E_SPACE);
                // The provenance resolves to a living element through the
                // public element read (unknown_element when it does not).
                const living = getElementContent(scenesDir, spaceId as string, elementId as string);
                expect(living.id).toBe(elementId);
                expect(hit.id).toBe(`fathom:${spaceId}:${elementId}`);
              }
              // The meaning-phrased query ranks the context element first —
              // not the unrelated release element.
              expect(searchBody.results[0].provenance?.["element_id"]).toBe(contextElementId);
            } finally {
              await client.close();
              await handle.close();
            }
          },
        );
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

describe("provider close/ownership rule (the env-resolution seam)", () => {
  it("the env-resolution seam closes the provider the resolver returned with the server (resolver stubbed — the unmocked env seam is proven below)", async () => {
    // The env seam builds the provider internally, so the ownership proof
    // stubs the resolver: the server must close the provider it resolved.
    vi.resetModules();
    const closeCalls: string[] = [];
    vi.doMock("../../src/integrations/index.js", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../../src/integrations/index.js")>();
      return {
        ...actual,
        resolveRhizomaProviderFromEnv: () => ({ provider: stubProvider(closeCalls) }),
      };
    });
    const scenesDir = mkdtempSync(join(tmpdir(), "fathom-v033-own-env-"));
    try {
      const { createDiscoveryMcpServer: createFresh } = await import(
        "../../mcp/discovery-server.js"
      );
      // No memoryProvider option -> the env seam (stubbed above).
      const handle = await createFresh({ scenesDir });
      await handle.close();
      expect(closeCalls, "the env-resolved provider is closed with the server").toEqual([
        "closed",
      ]);
    } finally {
      rmSync(scenesDir, { recursive: true, force: true });
      vi.doUnmock("../../src/integrations/index.js");
      vi.resetModules();
    }
  });

  it("an injected provider stays caller-owned: closing the server does not close it", async () => {
    const closeCalls: string[] = [];
    const scenesDir = mkdtempSync(join(tmpdir(), "fathom-v033-own-inj-"));
    try {
      const handle = await createDiscoveryMcpServer({
        scenesDir,
        memoryProvider: stubProvider(closeCalls),
      });
      await handle.close();
      expect(closeCalls, "an injected provider is NOT closed with the server").toEqual([]);
    } finally {
      rmSync(scenesDir, { recursive: true, force: true });
    }
  });
});

describe("env-resolution seam (unmocked — the FATHOM_RHIZOMA_* family for real)", () => {
  // Windows gate: the fake `rhiz` fixture is a POSIX /bin/sh script and the
  // adapter spawns it with shell:false, so win32 cannot execute it; the rest
  // of the suite (lock/store and friends) is platform-neutral and keeps running.
  it.skipIf(process.platform === "win32")("resolves the provider from FATHOM_RHIZOMA_* env against a fake rhiz binary (no mocks; runs even without Rhizoma installed)", async () => {
    // R2-e2e-env-seam-unproven: the ownership tests above stub the resolver,
    // and the gated e2e above is the only test that sets the env family for
    // real — but it needs the real `rhiz`. This test closes the gap WITHOUT
    // mocks and WITHOUT Rhizoma: a fake executable `rhiz` binary (the CLI
    // output contract is one JSON document on stdout, exit code 0) makes the
    // env seam resolve a REAL provider (the CLI adapter), and the search call
    // succeeds instead of answering the typed integration_unavailable.
    const scratch = mkdtempSync(join(tmpdir(), "fathom-v033-envseam-"));
    try {
      const fakeRhiz = join(scratch, "fake-rhiz");
      writeFileSync(fakeRhiz, '#!/bin/sh\nprintf \'{"results":[]}\'\n');
      chmodSync(fakeRhiz, 0o755);
      const scenesDir = join(scratch, "scenes");
      mkdirSync(scenesDir);
      await withRhizomaEnv(
        {
          FATHOM_RHIZOMA_ENABLED: "true",
          FATHOM_RHIZOMA_PROVIDER: "cli",
          FATHOM_RHIZOMA_CLI_BIN: fakeRhiz,
          FATHOM_RHIZOMA_STORE: join(scratch, "store.sqlite3"),
        },
        async () => {
          // NO memoryProvider option: the server resolves the provider from
          // the env family — the seam, unmocked.
          const handle = await createDiscoveryMcpServer({ scenesDir });
          const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: "fathom-v033-envseam-test", version: "0.0.0" });
          await Promise.all([
            client.connect(clientTransport),
            handle.server.connect(serverTransport),
          ]);
          try {
            const result = (await client.callTool({
              name: "fathom_semantic_search",
              arguments: { query: "anything" },
            })) as CallToolResult;
            // The env seam resolved a real provider (the CLI adapter over the
            // fake binary): the call succeeds with the fake's empty result
            // list instead of answering the typed integration_unavailable.
            expect(result.isError, textOf(result)).toBeFalsy();
            const body = jsonOf<{ results: unknown[] }>(result);
            expect(body.results).toEqual([]);
          } finally {
            await client.close();
            await handle.close();
          }
        },
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
