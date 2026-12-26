/**
 * The integrations module (odd/tasks/fathom-rhizoma-adapter.md, T1): the
 * generic `MemoryProvider` abstraction plus the two Rhizoma adapters
 * (`RhizomaMcpAdapter` — the product-facing primary path, `RhizomaCliAdapter`
 * — the alternative plug / search fallback) and the `FATHOM_RHIZOMA_*`
 * config wiring (T3, deny-by-default).
 */
export {
  MemoryProviderError,
  type MemoryIndexResult,
  type MemoryProvider,
  type MemoryRecordInput,
  type MemoryRelatedOptions,
  type MemoryRelatedTarget,
  type MemorySearchHit,
  type MemorySearchOptions,
} from "./provider.js";

export {
  FATHOM_RECORD_PREFIX,
  elementText,
  fathomProvenance,
  fathomRecordId,
  parseFathomRecordId,
} from "./fathom.js";

export {
  RhizomaCliAdapter,
  type RhizomaCliAdapterOptions,
} from "./rhizoma-cli-adapter.js";

export {
  RhizomaMcpAdapter,
  DEFAULT_RHIZOMA_MCP_BINARY,
  type McpToolCallResult,
  type McpToolClient,
  type RhizomaMcpAdapterOptions,
} from "./rhizoma-mcp-adapter.js";

export {
  DEFAULT_RHIZOMA_CLI_BINARY,
  RHIZOMA_CLI_BIN_ENV,
  RHIZOMA_ENABLED_ENV,
  RHIZOMA_MCP_BIN_ENV,
  RHIZOMA_PROVIDER_ENV,
  RHIZOMA_STORE_ENV,
  createMemoryProvider,
  detectRhizomaProvider,
  resolveRhizomaConfig,
  resolveRhizomaProviderFromEnv,
  type RhizomaConfig,
  type RhizomaProviderDetection,
  type RhizomaProviderKind,
  type RhizomaProviderResolution,
} from "./config.js";