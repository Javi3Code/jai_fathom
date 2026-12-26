/**
 * The generic memory-provider abstraction (odd/tasks/fathom-rhizoma-adapter.md,
 * T1 — S3): `MemoryProvider` is NOT Rhizoma-specific — index / search /
 * related over a pluggable record shape, so other memory systems can be
 * plugged in behind the same contract. The two shipped adapters
 * (`RhizomaMcpAdapter`, `RhizomaCliAdapter`) implement it for Rhizoma; the
 * discovery server consumes the abstraction, never a concrete adapter.
 *
 * Deny-by-default (S1): the abstraction itself never fails for a missing
 * configuration — the resolver (`config.ts`) yields `null` and the consumers
 * answer the typed `integration_unavailable`.
 */

/** One record to index into a memory provider. */
export interface MemoryRecordInput {
  /**
   * Stable provider-side record id. Optional: a provider may generate one.
   * FATHOM uses the deterministic carrier `fathom:<space_id>:<element_id>`
   * (see `fathom.ts`) so re-indexing updates the same record and search hits
   * trace back to elements.
   */
  id?: string;
  /** The text to index. */
  content: string;
  /** Optional human-facing title. */
  title?: string;
  /** Optional semantic role (the FATHOM `semantic_type`). */
  semanticType?: string;
  /**
   * Free-form provenance metadata. Providers persist it and search results
   * carry it back, so a hit traces to its source (FATHOM: the element).
   */
  provenance?: Record<string, unknown>;
}

/** The outcome of one index write. */
export interface MemoryIndexResult {
  /** The provider-side record id. */
  id: string;
  /** `true` when the record was created, `false` when an existing one was updated. */
  created: boolean;
}

/** One search/related hit. */
export interface MemorySearchHit {
  id: string;
  title?: string;
  content?: string;
  /** Provider-specific relevance score, when the provider reports one. */
  score?: number;
  /** The provenance the record was indexed with (when the provider carries it back). */
  provenance?: Record<string, unknown>;
}

/** Options of one search. */
export interface MemorySearchOptions {
  topK?: number;
}

/**
 * The neighbourhood target of one `related` call: an observation/record id,
 * free text, or a caller-supplied candidate corpus (the Rhizoma
 * `find_related` vocabulary).
 */
export interface MemoryRelatedTarget {
  obsId?: string | number;
  content?: string;
  corpus?: Record<string, unknown>[];
}

/** Options of one related call. */
export interface MemoryRelatedOptions {
  topK?: number;
}

/**
 * A pluggable memory provider: index, search, related. `close` is optional
 * (stateless providers — the CLI adapter — do not need it).
 */
export interface MemoryProvider {
  /** The provider's stable name (diagnostics and test assertions). */
  readonly name: string;
  index(record: MemoryRecordInput): Promise<MemoryIndexResult>;
  search(query: string, options?: MemorySearchOptions): Promise<MemorySearchHit[]>;
  related(target: MemoryRelatedTarget, options?: MemoryRelatedOptions): Promise<MemorySearchHit[]>;
  close?(): Promise<void>;
}

/**
 * A provider-side failure: the transport worked, the provider refused or
 * failed. `code` is the typed vocabulary (`provider_error`,
 * `provider_unsupported`, `provider_unavailable`, `provider_usage`); the
 * discovery layer maps a missing provider to its own typed
 * `integration_unavailable`.
 */
export class MemoryProviderError extends Error {
  public readonly code: string;

  constructor(message: string, code = "provider_error") {
    super(message);
    this.name = "MemoryProviderError";
    this.code = code;
  }
}