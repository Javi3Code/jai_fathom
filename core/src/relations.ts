/**
 * Typed relation layer (v0.8 T2, odd/tasks/fathom-core-v0.8.md): first-class
 * typed semantic edges between scene elements (claim→evidence,
 * question→decision, ...), guided by the FATHOM ontology
 * (docs/ai/ontologia-fathom.md).
 *
 * The relation MODEL (parent-approved, L3): a relation is a first-class typed
 * record in the scene's additive `semantic_layer.relations[]` collection —
 * NOT a typed field on edge elements and NOT an eighth semantic category (the
 * seven categories of ADR 0002 stay intact; relations live beside `keys` as
 * scene-level structure, which is where the ontology places the Knowledge
 * Engine's `relations`). Edge elements keep their free-form `relation` label
 * untouched; a relation adds the governed `rel:<slug>` type vocabulary
 * (RELATION_TYPE_PATTERN, the batch_id/command grammar convention) on top.
 *
 * Purity and integrity follow the scene builders (scene.ts): every function
 * returns a NEW scene and never mutates its input; endpoints must be LIVING
 * elements of the scene — a dangling relation is the typed `dangling_reference`
 * integrity error (the existing convention), and unlike derives_from a
 * relation never points at a retired (tombstoned) element.
 *
 * Relation edits reach scene content ONLY through the proposal→human-decision
 * flow (ADR 0005): the `relate`/`unrelate` change_kinds carry these edits as
 * proposals (proposals.ts applies them here on an accepted/modified decision),
 * and the MCP layer records the mutation in the append-only command log
 * (`cmd:relation-added`/`cmd:relation-removed`). These pure builders are the
 * domain appliers; the proposal discipline is the gate, not this module.
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomValidationError } from "./errors.js";
import { findElement } from "./elements.js";
import { finalize, validateProvenance } from "./scene.js";
import type { Provenance, Relation, Scene } from "./types.js";
import { RELATION_ID_PATTERN, RELATION_TYPE_PATTERN } from "./types.js";

/** Input of `addRelation`. */
export interface AddRelationInput {
  /** Typed relation type: `rel:<slug>` (RELATION_TYPE_PATTERN). */
  rel_type: string;
  /** Source element id — must be a living element of the scene. */
  source: string;
  /** Target element id — must be a living element of the scene. */
  target: string;
  /** Optional human-readable label (non-empty when present). */
  label?: string;
  provenance: Provenance;
}

/** Filter of `listRelations` (the read-only query). */
export interface ListRelationsFilter {
  /** Exact rel_type filter (RELATION_TYPE_PATTERN grammar). */
  rel_type?: string;
  /** Relations touching this element id on either endpoint. */
  element_id?: string;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new FathomValidationError(`${field} must be a non-empty string`, "invalid_input");
  }
  return value;
}

/**
 * Generate a relation record id (v0.10 T3 C1 — single grammar source): the
 * generator and the grammar (RELATION_ID_PATTERN, types.ts) are ONE source —
 * the generated id is validated against the pattern BEFORE it is stored, so
 * a grammar change can never drift silently into a schema-invalid id (the
 * finalize gate would surface the drift as a confusing invalid_scene at
 * write time; this guard fails it HERE, at generation, with a typed internal
 * error — the internal-guard discipline: an internal guard is an integrity
 * error).
 */
function generateRelationId(): string {
  const relationId = `relrec:${randomUUID()}`;
  if (!RELATION_ID_PATTERN.test(relationId)) {
    throw new FathomIntegrityError(
      `generated relation id '${relationId}' violates the relation id grammar ${RELATION_ID_PATTERN.source} (generator/grammar drift)`,
      "internal",
    );
  }
  return relationId;
}

/**
 * Add a typed relation. Pure: returns a new scene; the input is never mutated.
 *
 * Validation runs before anything is appended: the rel_type grammar
 * (`invalid_relation_type`), non-empty endpoints, the provenance shape
 * (`invalid_provenance`, the scene builders' validator) and an optional
 * non-empty label. Both endpoints must be LIVING elements of the scene —
 * otherwise the typed `dangling_reference` integrity error (the existing
 * convention; `finalize` re-checks it for any caller-owned mutation path).
 */
export function addRelation(scene: Scene, input: AddRelationInput): Scene {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("addRelation input must be an object", "invalid_input");
  }
  if (typeof input.rel_type !== "string" || !RELATION_TYPE_PATTERN.test(input.rel_type)) {
    throw new FathomValidationError(
      `invalid rel_type '${String(input.rel_type)}' (expected the relation type grammar ${RELATION_TYPE_PATTERN.source})`,
      "invalid_relation_type",
    );
  }
  const source = requireNonEmptyString(input.source, "source");
  const target = requireNonEmptyString(input.target, "target");
  const provenance = validateProvenance(input.provenance);
  if (input.label !== undefined) {
    requireNonEmptyString(input.label, "label");
  }

  const clone = structuredClone(scene);
  if (!findElement(clone, source)) {
    throw new FathomIntegrityError(`relation source '${source}' does not exist`, "dangling_reference");
  }
  if (!findElement(clone, target)) {
    throw new FathomIntegrityError(`relation target '${target}' does not exist`, "dangling_reference");
  }

  const relation: Relation = {
    relation_id: generateRelationId(),
    rel_type: input.rel_type,
    source,
    target,
    provenance,
    created_at: new Date().toISOString(),
    ...(input.label !== undefined ? { label: input.label } : {}),
  };
  clone.semantic_layer.relations.push(relation);
  return finalize(clone);
}

/**
 * Remove a typed relation by id. Pure: returns a new scene; the input is never
 * mutated. Throws FathomIntegrityError code `unknown_relation` for an unknown
 * id and FathomValidationError code `invalid_input` for a non-string/blank id.
 */
export function removeRelation(scene: Scene, relationId: string): Scene {
  if (typeof relationId !== "string" || relationId.trim() === "") {
    throw new FathomValidationError("relation_id must be a non-empty string", "invalid_input");
  }
  const clone = structuredClone(scene);
  const index = clone.semantic_layer.relations.findIndex((r) => r.relation_id === relationId);
  if (index === -1) {
    throw new FathomIntegrityError(`unknown relation: '${relationId}'`, "unknown_relation");
  }
  clone.semantic_layer.relations.splice(index, 1);
  return finalize(clone);
}

/**
 * List the scene's typed relations (the read-only query): an exact `rel_type`
 * filter (grammar-validated, `invalid_relation_type` otherwise) and/or an
 * `element_id` filter matching either endpoint (an unknown element matches
 * nothing, never an error). Returns CLONES — mutating a result cannot rewrite
 * the scene. Pure: the scene is never mutated.
 */
export function listRelations(scene: Scene, filter: ListRelationsFilter = {}): Relation[] {
  if (filter === null || typeof filter !== "object" || Array.isArray(filter)) {
    throw new FathomValidationError("listRelations filter must be an object", "invalid_input");
  }
  if (
    filter.rel_type !== undefined &&
    (typeof filter.rel_type !== "string" || !RELATION_TYPE_PATTERN.test(filter.rel_type))
  ) {
    throw new FathomValidationError(
      `invalid rel_type filter '${String(filter.rel_type)}' (expected the relation type grammar ${RELATION_TYPE_PATTERN.source})`,
      "invalid_relation_type",
    );
  }
  let relations = scene.semantic_layer.relations ?? [];
  if (filter.rel_type !== undefined) {
    relations = relations.filter((r) => r.rel_type === filter.rel_type);
  }
  if (filter.element_id !== undefined) {
    const elementId = filter.element_id;
    relations = relations.filter((r) => r.source === elementId || r.target === elementId);
  }
  return relations.map((r) => structuredClone(r));
}