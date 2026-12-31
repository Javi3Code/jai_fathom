/**
 * Contract tests for the optional memory-provider adapter layer
 * (odd/tasks/fathom-rhizoma-adapter.md, T1 + T3 + T4 — S1 + S2 + S3).
 *
 * The layer is a GENERIC `MemoryProvider` abstraction (index / search /
 * related — other memory systems pluggable, S3) with two Rhizoma adapters:
 *
 * - `RhizomaMcpAdapter`: MCP stdio to the `rhizoma-mcp` binary — search
 *   (`smart_search`) and related (`find_related`), the product-facing primary
 *   path. Tested here with a STUB tool client (no live Rhizoma MCP required):
 *   tool delegation and error mapping.
 * - `RhizomaCliAdapter`: the `rhiz` CLI — index via `remember` (the real
 *   input shapes of `rhizoma-cli/src/verbs.rs`) and search fallback via
 *   `rhiz search`. Tested against the REAL `rhiz` when available (gated like
 *   the tsx-gated suites: skipped when absent), against a fresh temp store.
 *
 * Plus:
 * - the provider contract suite against a fake in-memory provider (index /
 *   search / related round-trip, provenance preserved);
 * - the `FATHOM_RHIZOMA_*` config resolution (T3, S2): deny-by-default —
 *   nothing configured means no provider, and `createMemoryProvider` yields
 *   null (the discovery tools then answer the typed `integration_unavailable`,
 *   proven in the discovery-server tests);
 * - provider detection: binary presence checked WITHOUT crashing;
 * - the FATHOM record-id mapping (the provenance carrier: `fathom:<space_id>:
 *   <element_id>` — deterministic, idempotent re-index, traceable search hits).
 */
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_RHIZOMA_MCP_BINARY,
  MemoryProviderError,
  RhizomaCliAdapter,
  RhizomaMcpAdapter,
  createMemoryProvider,
  detectRhizomaProvider,
  elementText,
  fathomProvenance,
  fathomRecordId,
  parseFathomRecordId,
  resolveRhizomaConfig,
  type McpToolCallResult,
  type McpToolClient,
  type MemoryProvider,
  type MemoryRecordInput,
} from "../../src/integrations/index.js";
import { addElement, createScene, type SemanticElement } from "../../src/index.js";

// --- the fake in-memory provider (the contract-suite reference) ----------------

/**
 * A minimal in-memory `MemoryProvider`: the contract reference the generic
 * abstraction must satisfy — index / search / related round-trip with the
 * provenance preserved verbatim.
 */
class FakeMemoryProvider implements MemoryProvider {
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
  ): Promise<Array<{ id: string; title?: string; content?: string; score?: number; provenance?: Record<string, unknown> }>> {
    const q = query.toLowerCase();
    return [...this.records.entries()]
      .filter(([, record]) => record.content.toLowerCase().includes(q))
      .slice(0, options?.topK ?? 10)
      .map(([id, record]) => ({
        id,
        title: record.title,
        content: record.content,
        provenance: record.provenance,
      }));
  }

  async related(
    target: { obsId?: string | number; content?: string; corpus?: Record<string, unknown>[] },
    options?: { topK?: number },
  ): Promise<Array<{ id: string; title?: string; content?: string; score?: number; provenance?: Record<string, unknown> }>> {
    // The fake's neighbourhood: every stored record except the target itself.
    const targetId = target.obsId !== undefined ? String(target.obsId) : undefined;
    return [...this.records.entries()]
      .filter(([id]) => id !== targetId)
      .slice(0, options?.topK ?? 5)
      .map(([id, record]) => ({
        id,
        title: record.title,
        content: record.content,
        provenance: record.provenance,
      }));
  }
}

describe("MemoryProvider contract (fake in-memory provider)", () => {
  it("index + search round-trip preserves the record and its provenance", async () => {
    const provider = new FakeMemoryProvider();
    const provenance = {
      space_id: "page:contract",
      element_id: "el:contract-1",
      key: "C1",
      title: "Contract element",
      semantic_type: "concept",
      text: "semantic search across scenes",
    };
    const result = await provider.index({
      id: "fathom:page:contract:el:contract-1",
      content: "semantic search across scenes",
      title: "Contract element",
      semanticType: "concept",
      provenance,
    });
    expect(result.id).toBe("fathom:page:contract:el:contract-1");
    expect(result.created).toBe(true);

    const hits = await provider.search("semantic search");
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe("fathom:page:contract:el:contract-1");
    expect(hits[0].content).toBe("semantic search across scenes");
    // Provenance preserved verbatim through the round-trip.
    expect(hits[0].provenance).toEqual(provenance);
  });

  it("re-indexing the same id updates the record (created: false)", async () => {
    const provider = new FakeMemoryProvider();
    await provider.index({ id: "dup", content: "first" });
    const second = await provider.index({ id: "dup", content: "second" });
    expect(second.created).toBe(false);
    const hits = await provider.search("second");
    expect(hits).toHaveLength(1);
    expect(hits[0].content).toBe("second");
  });

  it("related returns the neighbourhood with provenance preserved", async () => {
    const provider = new FakeMemoryProvider();
    await provider.index({
      id: "el:a",
      content: "alpha",
      provenance: { space_id: "page:contract", element_id: "el:a" },
    });
    await provider.index({
      id: "el:b",
      content: "beta",
      provenance: { space_id: "page:contract", element_id: "el:b" },
    });
    const related = await provider.related({ obsId: "el:a" });
    expect(related.map((hit) => hit.id)).toEqual(["el:b"]);
    expect(related[0].provenance).toEqual({ space_id: "page:contract", element_id: "el:b" });
  });
});

// --- T3: FATHOM_RHIZOMA_* config resolution (deny-by-default) ---------------------

describe("resolveRhizomaConfig (FATHOM_RHIZOMA_* env resolution, deny-by-default)", () => {
  it("nothing configured -> disabled (deny-by-default, S1)", () => {
    const config = resolveRhizomaConfig({});
    expect(config.enabled).toBe(false);
    expect(config.reason).toBeTruthy();
  });

  it("enabled with the cli provider resolves the binary defaults", () => {
    const config = resolveRhizomaConfig({
      FATHOM_RHIZOMA_ENABLED: "true",
      FATHOM_RHIZOMA_PROVIDER: "cli",
      FATHOM_RHIZOMA_STORE: "/tmp/fathom-store.sqlite3",
    });
    expect(config.enabled).toBe(true);
    expect(config.provider).toBe("cli");
    expect(config.cliBinaryPath).toBe("rhiz");
    expect(config.mcpBinaryPath).toBe("rhizoma-mcp");
    expect(config.storePath).toBe("/tmp/fathom-store.sqlite3");
  });

  it("enabled with the mcp provider (the default kind) resolves the binary path", () => {
    const config = resolveRhizomaConfig({
      FATHOM_RHIZOMA_ENABLED: "1",
      FATHOM_RHIZOMA_MCP_BIN: "/opt/rhizoma/rhizoma-mcp",
    });
    expect(config.enabled).toBe(true);
    expect(config.provider).toBe("mcp");
    expect(config.mcpBinaryPath).toBe("/opt/rhizoma/rhizoma-mcp");
  });

  it("an unknown provider kind disables the integration with a reason (never crashes)", () => {
    const config = resolveRhizomaConfig({
      FATHOM_RHIZOMA_ENABLED: "yes",
      FATHOM_RHIZOMA_PROVIDER: "oracle",
    });
    expect(config.enabled).toBe(false);
    expect(config.reason).toContain("oracle");
  });

  it("createMemoryProvider yields null when disabled (the typed integration_unavailable path)", () => {
    expect(createMemoryProvider(resolveRhizomaConfig({}), { available: true })).toBeNull();
    const disabled = resolveRhizomaConfig({});
    expect(createMemoryProvider(disabled, { available: false })).toBeNull();
  });

  it("createMemoryProvider builds the configured adapter when enabled and detected", () => {
    const config = resolveRhizomaConfig({
      FATHOM_RHIZOMA_ENABLED: "on",
      FATHOM_RHIZOMA_PROVIDER: "cli",
    });
    const provider = createMemoryProvider(config, { available: true });
    expect(provider).not.toBeNull();
    expect(provider?.name).toBe("rhizoma-cli");
  });
});

describe("detectRhizomaProvider (binary presence, never crashes)", () => {
  const base = resolveRhizomaConfig({
    FATHOM_RHIZOMA_ENABLED: "true",
    FATHOM_RHIZOMA_PROVIDER: "cli",
  });

  it("a missing binary path reports unavailable without throwing", () => {
    const detection = detectRhizomaProvider(
      { ...base, cliBinaryPath: "/nonexistent/rhiz-xyz" },
      { PATH: "" },
    );
    expect(detection.available).toBe(false);
    expect(detection.reason).toBeTruthy();
  });

  // Windows gate: the fake CLI fixtures in this file are POSIX /bin/sh
  // scripts and the adapter spawns them with shell:false, so win32 cannot
  // execute them (detection also assumes POSIX path separators). The rest of
  // the suite (lock/store and friends) is platform-neutral and keeps running.
  it.skipIf(process.platform === "win32")("an existing binary path reports available", () => {
    const detection = detectRhizomaProvider(
      { ...base, cliBinaryPath: process.execPath },
      { PATH: "" },
    );
    expect(detection.available).toBe(true);
  });

  it("a bare name resolves through the PATH of the given environment", () => {
    const rhizDir = join(homedir(), ".local", "bin");
    if (!existsSync(join(rhizDir, "rhiz"))) {
      // Tolerant in CI: the bare-name lookup is covered by the real-rhiz suite.
      return;
    }
    const detection = detectRhizomaProvider(base, { PATH: rhizDir });
    expect(detection.available).toBe(true);
  });
});

// --- FATHOM record-id mapping (the provenance carrier) -----------------------------

describe("FATHOM record-id mapping", () => {
  it("fathomRecordId encodes space_id + element_id deterministically", () => {
    expect(fathomRecordId("page:abc", "el:xyz-1")).toBe("fathom:page:abc:el:xyz-1");
    expect(fathomRecordId("page:abc", "el:xyz-1")).toBe(
      fathomRecordId("page:abc", "el:xyz-1"),
    );
  });

  it("parseFathomRecordId round-trips the encoding", () => {
    expect(parseFathomRecordId("fathom:page:abc:el:xyz-1")).toEqual({
      spaceId: "page:abc",
      elementId: "el:xyz-1",
    });
  });

  it("parseFathomRecordId returns null for foreign ids (provider-generated)", () => {
    expect(parseFathomRecordId("mem-00ffcc")).toBeNull();
    expect(parseFathomRecordId("el:orphan")).toBeNull();
  });

  it("fathomProvenance carries the full FATHOM provenance of an element", () => {
    const scene = addElement(createScene("page:prov"), "nodes", {
      semantic_type: "concept",
      title: "Prov element",
      provenance: { kind: "human", origin: "operator" },
      key: "P1",
    });
    const element = scene.semantic_layer.nodes[0];
    const provenance = fathomProvenance("page:prov", element);
    expect(provenance).toMatchObject({
      space_id: "page:prov",
      element_id: element.id,
      key: "P1",
      title: "Prov element",
      semantic_type: "concept",
    });
    expect(typeof provenance.text).toBe("string");
    expect((provenance.text as string)).toContain("Prov element");
  });

  it("elementText carries the element's searchable text (title, key, semantic_type)", () => {
    const scene = addElement(createScene("page:text"), "nodes", {
      semantic_type: "task",
      title: "Text element",
      provenance: { kind: "human", origin: "operator" },
      key: "T1",
    });
    const element: SemanticElement = scene.semantic_layer.nodes[0];
    const text = elementText(element);
    expect(text).toContain("Text element");
    expect(text).toContain("T1");
    expect(text).toContain("task");
  });
});

// --- T1: RhizomaMcpAdapter with a stub tool client (no live Rhizoma MCP) ------------

/** A stub MCP tool client: records every call, replays canned results. */
class StubMcpClient implements McpToolClient {
  readonly calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  private readonly responses: McpToolCallResult[];
  closed = false;

  constructor(responses: McpToolCallResult[]) {
    this.responses = responses;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    this.calls.push({ name, args });
    const response = this.responses.shift();
    if (response === undefined) {
      throw new Error(`StubMcpClient: unexpected call ${name}`);
    }
    return response;
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

function textResult(payload: unknown): McpToolCallResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

describe("RhizomaMcpAdapter (stub tool client — delegation and error mapping)", () => {
  it("search delegates to smart_search with the frozen argument shape", async () => {
    const client = new StubMcpClient([
      textResult([
        {
          id: "fathom:page:mcp:el:hit-1",
          title: "MCP hit",
          content: "mcp hit content",
          keyword_score: 1.0,
          semantic_score: 0.5,
          rerank_score: 0.7,
          fusion_score: 0.9,
          hybrid_score: 0.8,
          provider: "semantic",
          tier: "weak",
        },
      ]),
    ]);
    const adapter = new RhizomaMcpAdapter({ client });
    const hits = await adapter.search("mcp query", { topK: 3 });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0].name).toBe("smart_search");
    expect(client.calls[0].args).toMatchObject({ query: "mcp query", top_k: 3 });
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe("fathom:page:mcp:el:hit-1");
    // The score is the fusion score; the provenance traces back via the record id.
    expect(hits[0].score).toBe(0.9);
    expect(hits[0].provenance).toEqual({ space_id: "page:mcp", element_id: "el:hit-1" });
  });

  it("related delegates to find_related with the frozen argument shape", async () => {
    const client = new StubMcpClient([
      textResult([
        { id: "fathom:page:mcp:el:rel-1", title: "Related", content: "rel", similarity: 0.8 },
      ]),
    ]);
    const adapter = new RhizomaMcpAdapter({ client });
    const hits = await adapter.related({ obsId: "obs-1" }, { topK: 5 });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0].name).toBe("find_related");
    expect(client.calls[0].args).toMatchObject({ obs_id: "obs-1", top_k: 5 });
    expect(hits).toHaveLength(1);
    expect(hits[0].score).toBe(0.8);
    expect(hits[0].provenance).toEqual({ space_id: "page:mcp", element_id: "el:rel-1" });
  });

  it("index refuses: Rhizoma MCP exposes no write tool (indexing is CLI-only)", async () => {
    const adapter = new RhizomaMcpAdapter({ client: new StubMcpClient([]) });
    await expect(adapter.index({ content: "x" })).rejects.toMatchObject({
      name: "MemoryProviderError",
      code: "provider_unsupported",
    });
  });

  it("maps an isError tool result to a MemoryProviderError", async () => {
    // Two identical error responses: the test asserts the same rejection twice.
    const errorResult: McpToolCallResult = {
      isError: true,
      content: [{ type: "text", text: "tool exploded" }],
    };
    const client = new StubMcpClient([errorResult, errorResult]);
    const adapter = new RhizomaMcpAdapter({ client });
    await expect(adapter.search("boom")).rejects.toMatchObject({
      name: "MemoryProviderError",
      code: "provider_error",
    });
    await expect(adapter.search("boom")).rejects.toThrowError(/tool exploded/);
  });

  it("close forwards to the tool client", async () => {
    const client = new StubMcpClient([]);
    const adapter = new RhizomaMcpAdapter({ client });
    await adapter.close?.();
    expect(client.closed).toBe(true);
  });
});

// --- Increment 5 (T11b): CLI adapter child-process hardening -------------------------

/**
 * The hardening findings over the CLI adapter's child process:
 * R3-unbounded-child-output (bounded stdout/stderr -> typed error),
 * R1-full-env-forwarded-to-child (bounded inherited env, no credential
 * leakage to the third-party binary), R2-RESOLVED-BINARY-PATH-IGNORED (the
 * provider built from a detection spawns the RESOLVED path), and
 * R2-DUPLICATED-BINARY-DEFAULT (one config-owned default constant).
 * All deterministic: fake child scripts in a temp dir, no live rhiz needed.
 */
describe("RhizomaCliAdapter child-process hardening (increment 5)", () => {
  it.skipIf(process.platform === "win32")("kills the child and raises a typed error when its output exceeds the cap (R3-unbounded-child-output)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-v032-cap-"));
    try {
      const script = join(dir, "chatty.sh");
      // ~200 KiB of stdout — far above the 1 KiB cap under test.
      writeFileSync(script, "#!/bin/sh\nhead -c 200000 /dev/zero | tr '\\0' 'x'\n", {
        mode: 0o755,
      });
      const adapter = new RhizomaCliAdapter({ binaryPath: script, maxOutputBytes: 1024 });
      await expect(adapter.search("q")).rejects.toMatchObject({
        name: "MemoryProviderError",
        code: "provider_error",
      });
      await expect(adapter.search("q")).rejects.toThrowError(/output limit/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("parses a well-formed child document under the cap (the normal path is preserved)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-v032-ok-"));
    try {
      const script = join(dir, "quiet.sh");
      writeFileSync(script, `#!/bin/sh\nprintf '{"id":"rec-1","created":true}'\n`, {
        mode: 0o755,
      });
      const adapter = new RhizomaCliAdapter({
        binaryPath: script,
        maxOutputBytes: 1024 * 1024,
      });
      const result = await adapter.index({ content: "hello" });
      expect(result).toEqual({ id: "rec-1", created: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("forwards only a bounded env to the child — credential-shaped vars stay out (R1-full-env-forwarded-to-child)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-v032-env-"));
    const envFile = join(dir, "child-env.json");
    try {
      const script = join(dir, "envdump.sh");
      writeFileSync(
        script,
        `#!/bin/sh\nnode -e 'require("fs").writeFileSync("${envFile}", JSON.stringify(process.env))'\nprintf '{"results":[]}'\n`,
        { mode: 0o755 },
      );
      // Sentinel parent vars: the credential-shaped one must NEVER reach the
      // third-party child; the RHIZOMA_* config family must (the CLI reads it).
      process.env.FATHOM_TEST_CREDENTIAL = "sentinel-credential";
      process.env.RHIZOMA_TEST_CONFIG = "sentinel-rhizoma";
      try {
        const adapter = new RhizomaCliAdapter({
          binaryPath: script,
          env: { FATHOM_TEST_EXPLICIT: "kept" },
        });
        const hits = await adapter.search("q");
        expect(hits).toEqual([]);
        const childEnv = JSON.parse(readFileSync(envFile, "utf8")) as Record<string, string>;
        // The credential-shaped parent var never reaches the child.
        expect(childEnv.FATHOM_TEST_CREDENTIAL).toBeUndefined();
        // The Rhizoma config family passes through (rhiz reads RHIZOMA_*).
        expect(childEnv.RHIZOMA_TEST_CONFIG).toBe("sentinel-rhizoma");
        // The explicit env option still merges over the bounded base.
        expect(childEnv.FATHOM_TEST_EXPLICIT).toBe("kept");
        // The system basics the CLI needs are present.
        expect(typeof childEnv.PATH).toBe("string");
        expect(typeof childEnv.HOME).toBe("string");
      } finally {
        delete process.env.FATHOM_TEST_CREDENTIAL;
        delete process.env.RHIZOMA_TEST_CONFIG;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")("the provider built from a detection spawns the RESOLVED binary path (R2-RESOLVED-BINARY-PATH-IGNORED)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fathom-v032-resolved-"));
    try {
      const binName = "rhiz-fake-resolved-test";
      const script = join(dir, binName);
      writeFileSync(script, `#!/bin/sh\nprintf '{"results":[]}'\n`, { mode: 0o755 });
      const config = resolveRhizomaConfig({
        FATHOM_RHIZOMA_ENABLED: "true",
        FATHOM_RHIZOMA_PROVIDER: "cli",
        FATHOM_RHIZOMA_CLI_BIN: binName,
      });
      const detection = detectRhizomaProvider(config, { PATH: dir });
      expect(detection.available).toBe(true);
      expect(detection.resolvedBinaryPath).toBe(script);
      const provider = createMemoryProvider(config, detection);
      expect(provider?.name).toBe("rhizoma-cli");
      // The bare name is NOT on the test process's PATH: only the resolved
      // absolute path can spawn successfully (the raw path would ENOENT).
      const hits = await provider?.search("q");
      expect(hits).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("DEFAULT_RHIZOMA_MCP_BINARY has a single config-owned source (R2-DUPLICATED-BINARY-DEFAULT)", () => {
    expect(DEFAULT_RHIZOMA_MCP_BINARY).toBe("rhizoma-mcp");
    const config = resolveRhizomaConfig({ FATHOM_RHIZOMA_ENABLED: "1" });
    expect(config.mcpBinaryPath).toBe(DEFAULT_RHIZOMA_MCP_BINARY);
  });
});

// --- T1: RhizomaCliAdapter against the REAL rhiz (gated like the tsx-gated suites) ---

/** The real `rhiz` availability gates the live suite (tolerant in CI). */
const HAS_RHIZ = (() => {
  try {
    const probe = spawnSync("rhiz", ["--help"], { encoding: "utf8", timeout: 10_000 });
    return probe.status === 0;
  } catch {
    return existsSync(join(homedir(), ".local", "bin", "rhiz"));
  }
})();

describe.skipIf(!HAS_RHIZ)("RhizomaCliAdapter (real rhiz — gated)", () => {
  const scratchDir = mkdtempSync(join(tmpdir(), "fathom-v032-rhiz-"));
  const storePath = join(scratchDir, "store.sqlite3");

  afterAll(() => {
    rmSync(scratchDir, { recursive: true, force: true });
  });

  it("indexes a fixture via `rhiz remember` and searches it back via `rhiz search`", async () => {
    const adapter = new RhizomaCliAdapter({ storePath });
    const recordId = fathomRecordId("page:fixture", "el:fixture-1");
    const provenance = {
      space_id: "page:fixture",
      element_id: "el:fixture-1",
      key: "F1",
      title: "Fixture element",
      semantic_type: "concept",
      text: "FATHOM fixture element about semantic search across scenes",
    };
    const result = await adapter.index({
      id: recordId,
      content: "FATHOM fixture element about semantic search across scenes",
      title: "Fixture element",
      semanticType: "concept",
      provenance,
    });
    expect(result.id).toBe(recordId);
    expect(result.created).toBe(true);

    const hits = await adapter.search("semantic search across scenes", { topK: 5 });
    const hit = hits.find((entry) => entry.id === recordId);
    expect(hit, "the indexed record is found by search").toBeDefined();
    expect(hit?.content).toContain("semantic search across scenes");
    // The provenance traces back to the FATHOM element via the record id.
    expect(hit?.provenance).toMatchObject({
      space_id: "page:fixture",
      element_id: "el:fixture-1",
    });
  });

  it("re-indexing the same record id updates it (created: false)", async () => {
    const adapter = new RhizomaCliAdapter({ storePath });
    const result = await adapter.index({
      id: fathomRecordId("page:fixture", "el:fixture-1"),
      content: "FATHOM fixture element about semantic search across scenes (updated)",
      title: "Fixture element",
      semanticType: "concept",
      provenance: { space_id: "page:fixture", element_id: "el:fixture-1" },
    });
    expect(result.created).toBe(false);
  });

  it("a CLI runtime refusal (exit 1) maps to a MemoryProviderError", async () => {
    const adapter = new RhizomaCliAdapter({ storePath: join(scratchDir, "missing.sqlite3") });
    await expect(adapter.search("anything")).rejects.toMatchObject({
      name: "MemoryProviderError",
      code: "provider_error",
    });
  });

  it("related refuses: the rhiz CLI has no find_related verb (MCP-only capability)", async () => {
    const adapter = new RhizomaCliAdapter({ storePath });
    await expect(adapter.related({ obsId: "obs-1" })).rejects.toMatchObject({
      name: "MemoryProviderError",
      code: "provider_unsupported",
    });
  });
});