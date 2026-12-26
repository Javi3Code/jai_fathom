/**
 * The `rhiz` CLI adapter (odd/tasks/fathom-rhizoma-adapter.md, T1 — S1, the
 * alternative plug): shells out to the `rhiz` binary (configurable path).
 *
 * Capability split (verified against `rhizoma-cli/src/verbs.rs` and the
 * frozen `rhizoma-mcp/src/tools.rs`): Rhizoma MCP exposes NO write tool, so
 * indexing goes through the CLI — `rhiz remember` with the real input shapes
 * (`--content`, `--type`, `--id`, `--provenance`, `--store`) — and search is
 * the fallback path via `rhiz search --query --top-k --store`. `related` is
 * an MCP-only capability (`find_related`) and refuses here.
 *
 * Output contract (rhizoma-cli/src/lib.rs): one JSON document on stdout, exit
 * code 0 on success, 1 on a runtime/validation refusal (`rhiz: ...` on
 * stderr, empty stdout), 2 on a usage refusal. Parsed accordingly.
 */
import { spawn } from "node:child_process";

import { parseFathomRecordId } from "./fathom.js";
import {
  MemoryProvider,
  MemoryProviderError,
  type MemoryIndexResult,
  type MemoryRecordInput,
  type MemoryRelatedOptions,
  type MemoryRelatedTarget,
  type MemorySearchHit,
  type MemorySearchOptions,
} from "./provider.js";

export interface RhizomaCliAdapterOptions {
  /** Path (or bare name resolved via PATH) of the `rhiz` binary. Default: `rhiz`. */
  binaryPath?: string;
  /** The canonical store path passed as `--store` (remember/search require it). */
  storePath?: string;
  /** Extra environment for the child process (merged over process.env). */
  env?: Record<string, string>;
  /** Child-process kill timeout in milliseconds. Default: 60000. */
  timeoutMs?: number;
}

/** The rhiz CLI exit codes (rhizoma-cli/src/lib.rs: 0 ok, 1 runtime, 2 usage). */
const EXIT_OK = 0;
const EXIT_USAGE = 2;
const DEFAULT_TIMEOUT_MS = 60_000;
/** The memory type every FATHOM record indexes as (verbs.rs MEMORY_TYPE_NAMES). */
const MEMORY_TYPE = "semantic";

interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function runCli(
  binaryPath: string,
  args: string[],
  env: Record<string, string> | undefined,
  timeoutMs: number,
): Promise<CliRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, args, {
      env: env === undefined ? process.env : { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? -1, stdout, stderr });
    });
  });
}

/** One CLI search hit as the frozen ten-key projection (verbs.rs search_document). */
interface CliSearchHit {
  id?: unknown;
  title?: unknown;
  content?: unknown;
  fusion_score?: unknown;
}

function mapCliHit(hit: CliSearchHit): MemorySearchHit {
  const id = typeof hit.id === "string" ? hit.id : "";
  const coordinates = parseFathomRecordId(id);
  return {
    id,
    ...(typeof hit.title === "string" ? { title: hit.title } : {}),
    ...(typeof hit.content === "string" ? { content: hit.content } : {}),
    ...(typeof hit.fusion_score === "number" ? { score: hit.fusion_score } : {}),
    ...(coordinates !== null
      ? { provenance: { space_id: coordinates.spaceId, element_id: coordinates.elementId } }
      : {}),
  };
}

export class RhizomaCliAdapter implements MemoryProvider {
  readonly name = "rhizoma-cli";

  private readonly binaryPath: string;
  private readonly storePath: string | undefined;
  private readonly env: Record<string, string> | undefined;
  private readonly timeoutMs: number;

  constructor(options: RhizomaCliAdapterOptions = {}) {
    this.binaryPath = options.binaryPath ?? "rhiz";
    this.storePath = options.storePath;
    this.env = options.env;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * Index one record: `rhiz remember --content <text> --type semantic
   * [--id <id>] [--provenance <json>] [--store <path>]`. The deterministic
   * FATHOM record id makes re-indexing update the same record.
   */
  async index(record: MemoryRecordInput): Promise<MemoryIndexResult> {
    const args = ["remember", "--content", record.content, "--type", MEMORY_TYPE];
    if (record.id !== undefined) {
      args.push("--id", record.id);
    }
    if (record.provenance !== undefined) {
      args.push("--provenance", JSON.stringify(record.provenance));
    }
    if (this.storePath !== undefined) {
      args.push("--store", this.storePath);
    }
    const result = await this.run(args);
    let document: { id?: unknown; created?: unknown };
    try {
      document = JSON.parse(result.stdout) as { id?: unknown; created?: unknown };
    } catch {
      throw new MemoryProviderError(
        `rhiz remember returned no parsable JSON document on stdout`,
        "provider_error",
      );
    }
    if (typeof document.id !== "string") {
      throw new MemoryProviderError(
        "rhiz remember returned a document without a record id",
        "provider_error",
      );
    }
    return { id: document.id, created: document.created === true };
  }

  /**
   * Search fallback: `rhiz search --query <q> --top-k <n> [--store <path>]`.
   * Hits carry the FATHOM provenance parsed from the deterministic record id.
   */
  async search(query: string, options?: MemorySearchOptions): Promise<MemorySearchHit[]> {
    const args = [
      "search",
      "--query",
      query,
      "--top-k",
      String(options?.topK ?? 10),
    ];
    if (this.storePath !== undefined) {
      args.push("--store", this.storePath);
    }
    const result = await this.run(args);
    let document: { results?: unknown };
    try {
      document = JSON.parse(result.stdout) as { results?: unknown };
    } catch {
      throw new MemoryProviderError(
        "rhiz search returned no parsable JSON document on stdout",
        "provider_error",
      );
    }
    const hits = Array.isArray(document.results) ? (document.results as CliSearchHit[]) : [];
    return hits.map(mapCliHit);
  }

  /**
   * Refuses: the `rhiz` CLI has no find_related verb — related discovery is
   * the MCP provider's capability (`rhizoma-mcp` `find_related`).
   */
  async related(
    _target: MemoryRelatedTarget,
    _options?: MemoryRelatedOptions,
  ): Promise<MemorySearchHit[]> {
    throw new MemoryProviderError(
      "the rhiz CLI has no find_related verb; related discovery is an MCP-provider capability (rhizoma-mcp)",
      "provider_unsupported",
    );
  }

  /** Run one CLI verb, translating the 0/1/2 exit-code contract into results or typed errors. */
  private async run(args: string[]): Promise<CliRunResult> {
    let result: CliRunResult;
    try {
      result = await runCli(this.binaryPath, args, this.env, this.timeoutMs);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new MemoryProviderError(
        `could not run the rhiz CLI binary '${this.binaryPath}': ${message}`,
        "provider_unavailable",
      );
    }
    if (result.exitCode === EXIT_OK) {
      return result;
    }
    const message = result.stderr.trim() || `rhiz exited with code ${result.exitCode}`;
    if (result.exitCode === EXIT_USAGE) {
      throw new MemoryProviderError(`rhiz CLI usage error: ${message}`, "provider_usage");
    }
    throw new MemoryProviderError(`rhiz CLI refused: ${message}`, "provider_error");
  }
}