/**
 * Crystallization with evidence (v0.9 T3, odd/tasks/fathom-core-v0.9.md).
 *
 * The absorbed Nowledge-Mem progressive-disclosure pattern (Trace -> Unit ->
 * Crystal): observed scene patterns get promoted into typed relations WITH
 * evidence, so the semantic layer accumulates audited knowledge instead of
 * raw edges. A relation starts as a draft observation — the ABSENCE of the
 * additive optional `crystallization` record IS the draft state (the
 * documented choice, the T1 no-backfill discipline) — and becomes a crystal
 * when a human actor promotes it with its evidence list: command-log entry
 * ids (the T1 spine) that observed the pattern.
 *
 * The record shape (additive optional field on Relation, S2):
 * `{ crystallized_at, evidence: [{ command_id, observed_at? }], state }`
 * where state is `draft|crystal` (CRYSTALLIZATION_STATES, types.ts). The only
 * writer is the promotion path (`crystallizeRelation` below, behind the
 * `_relation_crystallize` MCP tool): it stamps `state: "crystal"`; "draft" is
 * the absence of the record (the enum keeps both values because the lifecycle
 * is draft -> crystal and the shape is the frozen contract). v0.10 T5 (E5): a
 * hand-stored `draft` record (the only way a draft record exists — no tool
 * writes one) is NOT audited metadata: the one-way guard protects `crystal`
 * records only, and promotion REPLACES a hand-stored draft record with the
 * stamped crystal record.
 *
 * Purity and integrity follow the relation builders (relations.ts):
 * `crystallizeRelation` returns a NEW scene and never mutates its input; the
 * relation must exist (`unknown_relation`, the removeRelation convention),
 * keep its `rel:<slug>` grammar (`invalid_relation_type` — a stored-state
 * guard) and promotion is one-way (`already_crystallized` — re-promotion
 * would rewrite audited metadata). Evidence entries are validated
 * (`invalid_crystallization_evidence`) and normalized (extra properties never
 * reach stored history — the validateProvenanceTrace convention).
 *
 * The command-log existence check is IO and lives at the MCP boundary (the
 * pure builder cannot read the log): the `_relation_crystallize` handler
 * validates every evidence command_id against the log (`unknown_command_id`)
 * BEFORE the write. Crystallization is metadata promotion, never a silent
 * scene write (ADR 0005 discipline, S4): the lifecycle is recorded in the
 * append-only command log (`cmd:relation-crystallized`, best-effort) by the
 * MCP layer, and the relation's `provenance_trace` is untouched (the record's
 * production anchor stays; the crystallization record carries its own audit
 * trail via crystallized_at + evidence). No model calls, cheap state (S4).
 */
import { FathomIntegrityError, FathomValidationError } from "./errors.js";
import { finalize } from "./scene.js";
import { isIsoDateTime } from "./schema.js";
import { CRYSTALLIZATION_STATES, RELATION_TYPE_PATTERN } from "./types.js";
import type {
  CrystallizationEvidenceEntry,
  CrystallizationRecord,
  CrystallizationState,
  Scene,
} from "./types.js";

/** Input of `crystallizeRelation` (the pure promotion builder). */
export interface CrystallizeRelationInput {
  /** The relation record id (`relrec:<slug>`) to promote. */
  relation_id: string;
  /** Non-empty evidence list: the command-log entries that observed the pattern. */
  evidence: CrystallizationEvidenceEntry[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate one crystallization evidence entry (the domain guard shared by the
 * record validator and the promotion builder): a plain object with a non-empty
 * `command_id` string and an optional `observed_at` that is an ISO date-time
 * (the v0.10 T3 C7 mirror of the schema `date_time` binding — a non-date
 * value is rejected HERE with the typed code, never passed to the schema to
 * fail later with the different invalid_scene code). The command_id carries
 * NO prefix grammar (`recordCommand` accepts any non-empty caller-provided
 * id); the EXISTENCE check against the command log is the real gate and lives
 * at the MCP boundary. Every violation is the typed
 * `invalid_crystallization_evidence` code. Returns a normalized clone (only
 * the contract fields), so a caller's extra properties never reach stored
 * history.
 */
export function validateCrystallizationEvidenceEntry(
  entry: unknown,
): CrystallizationEvidenceEntry {
  if (!isPlainObject(entry)) {
    throw new FathomValidationError(
      "crystallization evidence entry must be an object { command_id, observed_at? }",
      "invalid_crystallization_evidence",
    );
  }
  if (typeof entry.command_id !== "string" || entry.command_id.trim() === "") {
    throw new FathomValidationError(
      "crystallization evidence command_id must be a non-empty string",
      "invalid_crystallization_evidence",
    );
  }
  if (entry.observed_at !== undefined) {
    if (typeof entry.observed_at !== "string" || entry.observed_at.trim() === "") {
      throw new FathomValidationError(
        "crystallization evidence observed_at must be a non-empty string when present",
        "invalid_crystallization_evidence",
      );
    }
    // v0.10 T3 (C7): the domain guard mirrors the schema `date_time` binding
    // for observed_at — a non-date value is rejected HERE with the typed
    // code, never passed to the schema to fail later with the different
    // invalid_scene code (one verdict, at the domain layer, before the write).
    if (!isIsoDateTime(entry.observed_at)) {
      throw new FathomValidationError(
        `crystallization evidence observed_at must be an ISO date-time (the schema date_time binding), got '${entry.observed_at}'`,
        "invalid_crystallization_evidence",
      );
    }
  }
  return {
    command_id: entry.command_id,
    ...(entry.observed_at !== undefined ? { observed_at: entry.observed_at } : {}),
  };
}

/**
 * Validate one stored crystallization record (the read-side guard, the
 * validateProvenanceTrace convention): the non-empty `crystallized_at`, the
 * `state` enum (CRYSTALLIZATION_STATES) and the non-empty evidence array of
 * valid entries. Record-level violations are the typed
 * `invalid_crystallization_record` code; evidence violations delegate to
 * `validateCrystallizationEvidenceEntry` (`invalid_crystallization_evidence`).
 * Returns a normalized clone (only the contract fields).
 */
export function validateCrystallizationRecord(record: unknown): CrystallizationRecord {
  if (!isPlainObject(record)) {
    throw new FathomValidationError(
      "crystallization record must be an object { crystallized_at, evidence, state }",
      "invalid_crystallization_record",
    );
  }
  if (typeof record.crystallized_at !== "string" || record.crystallized_at.trim() === "") {
    throw new FathomValidationError(
      "crystallization record crystallized_at must be a non-empty string",
      "invalid_crystallization_record",
    );
  }
  if (
    typeof record.state !== "string" ||
    !CRYSTALLIZATION_STATES.includes(record.state as CrystallizationState)
  ) {
    throw new FathomValidationError(
      `crystallization record state must be one of ${CRYSTALLIZATION_STATES.join(", ")}`,
      "invalid_crystallization_record",
    );
  }
  if (!Array.isArray(record.evidence)) {
    throw new FathomValidationError(
      "crystallization record evidence must be a non-empty array of { command_id, observed_at? } entries",
      "invalid_crystallization_evidence",
    );
  }
  if (record.evidence.length === 0) {
    throw new FathomValidationError(
      "crystallization record evidence must be a non-empty array of { command_id, observed_at? } entries",
      "invalid_crystallization_evidence",
    );
  }
  const evidence = record.evidence.map(validateCrystallizationEvidenceEntry);
  return {
    crystallized_at: record.crystallized_at,
    evidence,
    state: record.state as CrystallizationState,
  };
}

/**
 * Deduplicate evidence entries by command_id, first occurrence wins
 * (v0.10 T5 E3 — the evidence list is an observation set). Pure: returns a
 * new array in first-occurrence order (Map insertion order).
 */
function dedupeEvidenceByCommandId(
  evidence: CrystallizationEvidenceEntry[],
): CrystallizationEvidenceEntry[] {
  const seen = new Map<string, CrystallizationEvidenceEntry>();
  for (const entry of evidence) {
    if (!seen.has(entry.command_id)) {
      seen.set(entry.command_id, entry);
    }
  }
  return [...seen.values()];
}

/**
 * Promote a draft typed relation to a crystal with its evidence. Pure:
 * returns a NEW scene; the input is never mutated.
 *
 * Validation precedence (the documented order, mirrored by the MCP boundary):
 * input shape (`invalid_input`) -> the relation must exist (`unknown_relation`,
 * the removeRelation convention) -> the stored rel_type keeps its grammar
 * (`invalid_relation_type`, a stored-state guard) -> promotion is one-way for
 * AUDITED metadata (`already_crystallized` on a stored `crystal` record —
 * re-promotion would rewrite audited metadata; a hand-stored `draft` record
 * is promotable, v0.10 T5 E5) -> the evidence list is a non-empty array of
 * valid entries (`invalid_crystallization_evidence`). The command-log
 * EXISTENCE check is IO and lives at the MCP boundary (`unknown_command_id`),
 * before the write.
 *
 * The stamped record is `{ crystallized_at: now, evidence: normalized entries,
 * state: "crystal" }` — the only state the promotion path writes. The
 * relation's topology (rel_type/source/target) and its `provenance_trace` are
 * untouched: crystallization is metadata promotion, never a scene rewrite
 * (ADR 0005 discipline, S4).
 */
export function crystallizeRelation(scene: Scene, input: CrystallizeRelationInput): Scene {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("crystallizeRelation input must be an object", "invalid_input");
  }
  if (typeof input.relation_id !== "string" || input.relation_id.trim() === "") {
    throw new FathomValidationError("relation_id must be a non-empty string", "invalid_input");
  }

  const clone = structuredClone(scene);
  const relation = clone.semantic_layer.relations.find(
    (candidate) => candidate.relation_id === input.relation_id,
  );
  if (!relation) {
    throw new FathomIntegrityError(`unknown relation: '${input.relation_id}'`, "unknown_relation");
  }
  if (!RELATION_TYPE_PATTERN.test(relation.rel_type)) {
    throw new FathomValidationError(
      `invalid rel_type '${relation.rel_type}' on relation '${relation.relation_id}' (expected the relation type grammar ${RELATION_TYPE_PATTERN.source})`,
      "invalid_relation_type",
    );
  }
  // v0.10 T5 (E5): the one-way guard protects AUDITED metadata — a stored
  // `crystal` record. A hand-stored `draft` record (the schema accepts state
  // draft|crystal; the promotion path only ever stamps crystal, so a draft
  // record can only enter the system by hand-stored scene files — no MCP tool
  // writes one) is NOT audited metadata: the draft state IS the
  // absence-of-the-record convention, and a draft record carries no audit
  // trail. Promotion REPLACES a hand-stored draft record with the stamped
  // crystal record (the draft's evidence is superseded by the promotion's
  // evidence list — it was never audit).
  if (relation.crystallization?.state === "crystal") {
    throw new FathomValidationError(
      `relation '${relation.relation_id}' is already crystallized (promotion is one-way; re-promotion would rewrite audited metadata)`,
      "already_crystallized",
    );
  }
  if (!Array.isArray(input.evidence) || input.evidence.length === 0) {
    throw new FathomValidationError(
      "evidence must be a non-empty array of { command_id, observed_at? } entries",
      "invalid_crystallization_evidence",
    );
  }
  // v0.10 T5 (E3): deduplicate by command_id, first occurrence wins — the
  // evidence list is an observation SET; a repeated command_id adds no signal
  // and the stored record must not carry duplicates (the compaction anchor
  // scan and the read surface both treat evidence as distinct observations).
  const evidence = dedupeEvidenceByCommandId(
    input.evidence.map(validateCrystallizationEvidenceEntry),
  );

  // v0.10 T3 (C8): the stamped record passes through the CANONICAL record
  // guard (validateCrystallizationRecord — the read-side validator) before it
  // is stored: the write path validates with the SAME guard the reads use
  // (one source). A stamp that ever drifts from the contract fails HERE with
  // the typed invalid_crystallization_record code, never as a stored record
  // the read guard would reject.
  relation.crystallization = validateCrystallizationRecord({
    crystallized_at: new Date().toISOString(),
    evidence,
    state: "crystal",
  });
  return finalize(clone);
}