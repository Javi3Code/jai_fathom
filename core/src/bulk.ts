/**
 * Bulk scene assembly (v0.14 — the additive bulk path for the v0.12 scale
 * audit item C).
 *
 * The v0.12 suite documented that the pure builders (addElement/addRelation/
 * ...) are O(scene) per operation BY the frozen contract — every builder
 * returns a NEW scene (structuredClone purity) and finalize() validates the
 * WHOLE scene before returning (the INV-13 validate-before-write discipline) —
 * so bulk construction through them is O(N^2) total and the audit's 10k/100k
 * target is unreachable through that path.
 *
 * `buildSceneBulk` closes that gap ADDITIVELY: it assembles a valid Scene from
 * descriptor arrays in a single O(N) pass — no per-element structuredClone of
 * the whole scene, no per-element whole-scene validation — while
 * validate-before-write still holds at the write boundary: the assembled scene
 * is validated ONCE (`finalize`: assertSceneIntegrity + validateScene) before
 * it is returned. The per-item guards are the builders' own, kept O(1) each:
 * the same category/grammar/provenance checks and the same typed error codes
 * (unknown_category, immutable_category, key_required, invalid_key,
 * invalid_relation_type, invalid_provenance, dangling_reference, ...), and the
 * same key-allocation semantics as allocateKey (ADR 0010) via a bulk mirror
 * whose per-prefix maximum is seeded ONCE from the registry, so every
 * allocation is O(1) instead of allocateKey's O(scene) scan.
 *
 * Scope notes:
 * - The frozen 40-tool MCP surface and the pure-builder signatures/behavior
 *   are untouched; this is a new additive export.
 * - `agent_actions` are NOT bulk-appendable: the same `immutable_category`
 *   error as the builders applies (proposals are appended only through
 *   proposeAction, ADR 0005).
 * - References (edge source/target, comment anchor, container contains,
 *   derives_from, relation endpoints) resolve against the elements assembled
 *   SO FAR in the single pass — a reference to an element defined later in the
 *   batch is the typed `dangling_reference` error, the builder convention.
 *   Elements may carry an explicit `id` (`el:<slug>` grammar) so callers can
 *   reference batch elements before their generated ids are known; relations
 *   are assembled after every element, so they may reference any batch
 *   element.
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomKeyError, FathomValidationError } from "./errors.js";
import { COLLECTION_OF, allElements } from "./elements.js";
import { KEY_PATTERN, normalizeKey } from "./keys.js";
import { manualProvenanceTrace } from "./provenance.js";
import { QUALIFIED_KEY_REF_PATTERN, createScene, finalize, validateProvenance } from "./scene.js";
import type {
  CommentElement,
  ContainerElement,
  EdgeElement,
  Provenance,
  ProvenanceTrace,
  Relation,
  Scene,
  SemanticCategory,
  SemanticElement,
} from "./types.js";
import { RELATION_ID_PATTERN, RELATION_TYPE_PATTERN, SEMANTIC_CATEGORIES } from "./types.js";

/** One element descriptor of `buildSceneBulk` (the AddElementInput shape + an explicit id). */
export interface BulkElementInput {
  /**
   * Optional caller-chosen element id (`el:<slug>` grammar, the scene schema
   * `element_id` def); generated (`el:<uuid>`) when absent. An explicit id
   * lets later descriptors reference this element in the same batch.
   */
  id?: string;
  category: SemanticCategory;
  semantic_type: string;
  title: string;
  provenance: Provenance;
  /** Required for category "nodes"; optional (allocated on request) elsewhere. */
  key?: string;
  derives_from?: string[];
  /** edges */
  source?: string;
  target?: string;
  relation?: string;
  /** containers */
  contains?: string[];
  /** comments */
  anchor?: string;
  body?: string;
}

/** One typed-relation descriptor of `buildSceneBulk` (the AddRelationInput shape). */
export interface BulkRelationInput {
  /** Typed relation type: `rel:<slug>` (RELATION_TYPE_PATTERN). */
  rel_type: string;
  /** Source element id — must be an element of the assembled batch. */
  source: string;
  /** Target element id — must be an element of the assembled batch. */
  target: string;
  provenance: Provenance;
  /** Optional human-readable label (non-empty when present). */
  label?: string;
}

/** Input of `buildSceneBulk`. */
export interface BuildSceneBulkInput {
  /** `page:<slug>` or `xspace:<slug>` (the createScene grammar). */
  space_id: string;
  /** Element descriptors, assembled in array order (references resolve against the elements assembled so far). */
  elements?: readonly BulkElementInput[];
  /** Typed-relation descriptors, assembled after every element. */
  relations?: readonly BulkRelationInput[];
}

function now(): string {
  return new Date().toISOString();
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new FathomValidationError(`${field} must be a non-empty string`, "invalid_input");
  }
  return value;
}

/**
 * Element id grammar — mirrors the scene schema `element_id` def
 * (`^el:[a-z0-9][a-z0-9_-]*$`) and the provenance.ts convention.
 */
const ELEMENT_ID_PATTERN = /^el:[a-z0-9][a-z0-9_-]*$/;

/**
 * Generate a relation record id — mirrors the internal guard of relations.ts
 * (`generateRelationId` is module-private there and relations.ts is outside
 * this change's edit surface): the generator and the grammar
 * (RELATION_ID_PATTERN, types.ts — the single source) are ONE source, and the
 * generated id is validated against the pattern BEFORE it is stored (a grammar
 * change can never drift silently into a schema-invalid id).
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
 * Bulk key allocator — the O(1)-per-allocation mirror of `allocateKey`
 * (keys.ts, ADR 0010): same grammar guard, same collision order (living ->
 * tombstone -> alias history), same `collision_id` convention, same monotonic
 * per-prefix counter (never reused, INV-03). The per-prefix maximum is seeded
 * ONCE from the registry counters + the scene's living/retired keys (O(scene)
 * once at construction), so every allocation is O(1) instead of allocateKey's
 * O(scene) scan — the difference between O(N^2) and O(N) for a bulk build.
 *
 * Mutates the registry of the caller-owned scene copy (the same contract as
 * allocateKey/nextFreeKey).
 */
class BulkKeyAllocator {
  /** normalized living key -> element id (INV-02: unique while alive). */
  private readonly living = new Map<string, string>();
  /** normalized retired key -> first owner (tombstone first, then alias history). */
  private readonly retired = new Map<string, string>();
  /** prefix -> maximum key number seen (counter, living keys, retired keys). */
  private readonly prefixMax = new Map<string, number>();

  constructor(private readonly scene: Scene) {
    const registry = scene.semantic_layer.keys;
    for (const el of allElements(scene)) {
      if (el.key !== undefined) this.living.set(el.key, el.id);
    }
    for (const [key, elementId] of Object.entries(registry.tombstones)) {
      if (!this.retired.has(key)) this.retired.set(key, elementId);
    }
    for (const alias of registry.aliases) {
      if (!this.retired.has(alias.key)) this.retired.set(alias.key, alias.element_id);
    }
    const consider = (key: string): void => {
      const match = key.match(/^([A-Z]{1,2})/);
      if (!match) return;
      const num = Number.parseInt(key.slice(match[1].length), 10);
      if (Number.isFinite(num)) {
        this.prefixMax.set(match[1], Math.max(this.prefixMax.get(match[1]) ?? 0, num));
      }
    };
    for (const [prefix, counter] of Object.entries(registry.counters)) {
      this.prefixMax.set(prefix, Math.max(this.prefixMax.get(prefix) ?? 0, counter));
    }
    for (const key of this.living.keys()) consider(key);
    for (const key of this.retired.keys()) consider(key);
  }

  /**
   * Allocate the key for a new element (the allocateKey contract):
   * `requested` undefined -> no key; a free requested key is accepted and the
   * prefix counter advances past it; a collision (living, tombstoned or
   * retired key) allocates the next free key and `collision_id` names the
   * origin element (the caller records it in `derives_from`).
   */
  allocate(
    requested: string | undefined,
    elementId: string,
  ): { key?: string; collision_id?: string } {
    if (requested === undefined || requested === null) return {};
    if (typeof requested !== "string" || requested.trim() === "") {
      throw new FathomKeyError("requested key must be a non-empty string", "invalid_key");
    }
    const normalized = normalizeKey(requested);
    if (!KEY_PATTERN.test(normalized)) {
      throw new FathomKeyError(
        `invalid key grammar: '${normalized}' (expected ^[A-Z]{1,2}[0-9]{1,4}$)`,
        "invalid_key",
      );
    }
    const prefix = normalized.match(/^([A-Z]{1,2})/)?.[1] as string;
    const collisionOwner = this.living.get(normalized) ?? this.retired.get(normalized);
    if (collisionOwner !== undefined) {
      const key = this.nextFree(prefix);
      this.living.set(key, elementId);
      return { key, collision_id: collisionOwner };
    }
    const num = Number.parseInt(normalized.slice(prefix.length), 10);
    const max = Math.max(this.prefixMax.get(prefix) ?? 0, num);
    this.prefixMax.set(prefix, max);
    this.scene.semantic_layer.keys.counters[prefix] = max;
    this.living.set(normalized, elementId);
    return { key: normalized };
  }

  /** Next free key for a prefix: one past the seeded maximum (monotonic, never reused). */
  private nextFree(prefix: string): string {
    const next = (this.prefixMax.get(prefix) ?? 0) + 1;
    if (next > 9999) {
      throw new FathomKeyError(`key prefix '${prefix}' exhausted (max 4 digits)`, "counter_exhausted");
    }
    this.prefixMax.set(prefix, next);
    this.scene.semantic_layer.keys.counters[prefix] = next;
    return `${prefix}${next}`;
  }
}

/**
 * Build one element from its descriptor — the buildElement (scene.ts) checks
 * and field shape, kept per item and O(1) each (the reference existence check
 * is a Set lookup against the ids assembled so far). Throws the SAME typed
 * error codes as the pure-builder path.
 */
function buildBulkElement(
  scene: Scene,
  allocator: BulkKeyAllocator,
  knownIds: Set<string>,
  descriptor: BulkElementInput,
): SemanticElement {
  if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
    throw new FathomValidationError("buildSceneBulk element must be an object", "invalid_input");
  }
  const category = descriptor.category;
  if (!SEMANTIC_CATEGORIES.includes(category)) {
    throw new FathomValidationError(`unknown semantic category: '${category}'`, "unknown_category");
  }
  if (category === "agent_actions") {
    // The same gate as buildElement: proposals are appended only through
    // proposeAction (ADR 0005) — never through a bulk write.
    throw new FathomValidationError(
      "agent_actions are appended only through proposeAction (ADR 0005)",
      "immutable_category",
    );
  }

  const id = descriptor.id !== undefined ? descriptor.id : `el:${randomUUID()}`;
  if (typeof id !== "string" || !ELEMENT_ID_PATTERN.test(id)) {
    throw new FathomValidationError(
      `invalid element id '${String(descriptor.id)}' (expected the element id grammar ${ELEMENT_ID_PATTERN.source})`,
      "invalid_input",
    );
  }
  if (knownIds.has(id)) {
    throw new FathomIntegrityError(`duplicate element id '${id}' in batch`, "duplicate_id");
  }

  const semanticType = requireNonEmptyString(descriptor.semantic_type, "semantic_type");
  const title = requireNonEmptyString(descriptor.title, "title");
  const provenance = validateProvenance(descriptor.provenance);
  // Direct writes stamp the manual trace (the addElement default).
  const provenanceTrace: ProvenanceTrace = manualProvenanceTrace();
  const createdAt = now();

  // derives_from: qualified cross-space refs are accepted without a
  // same-scene check (the assertSceneIntegrity convention); every other entry
  // must resolve to an element assembled so far.
  if (descriptor.derives_from !== undefined) {
    for (const parent of descriptor.derives_from) {
      if (QUALIFIED_KEY_REF_PATTERN.test(parent)) continue;
      if (!knownIds.has(parent)) {
        throw new FathomIntegrityError(
          `element '${id}' derives_from '${parent}', which does not exist`,
          "dangling_reference",
        );
      }
    }
  }

  const base = {
    id,
    semantic_type: semanticType,
    title,
    provenance,
    provenance_trace: provenanceTrace,
    created_at: createdAt,
    ...(descriptor.derives_from !== undefined ? { derives_from: [...descriptor.derives_from] } : {}),
  };

  switch (category) {
    case "nodes": {
      if (descriptor.key === undefined) {
        throw new FathomKeyError("key is required for category 'nodes'", "key_required");
      }
      const allocated = allocator.allocate(descriptor.key, id);
      const derives = [...(base.derives_from ?? [])];
      if (allocated.collision_id !== undefined && !derives.includes(allocated.collision_id)) {
        derives.push(allocated.collision_id);
      }
      return {
        ...base,
        category: "nodes",
        key: allocated.key as string,
        ...(derives.length > 0 ? { derives_from: derives } : {}),
      };
    }
    case "edges": {
      const source = requireNonEmptyString(descriptor.source, "source (edges)");
      const target = requireNonEmptyString(descriptor.target, "target (edges)");
      if (!knownIds.has(source)) {
        throw new FathomIntegrityError(
          `edge '${id}' source '${source}' does not exist`,
          "dangling_reference",
        );
      }
      if (!knownIds.has(target)) {
        throw new FathomIntegrityError(
          `edge '${id}' target '${target}' does not exist`,
          "dangling_reference",
        );
      }
      return {
        ...base,
        category: "edges",
        ...(descriptor.key !== undefined ? { key: allocator.allocate(descriptor.key, id).key } : {}),
        source,
        target,
        ...(descriptor.relation !== undefined
          ? { relation: requireNonEmptyString(descriptor.relation, "relation") }
          : {}),
      };
    }
    case "containers": {
      const contains = descriptor.contains !== undefined ? [...descriptor.contains] : [];
      for (const contained of contains) {
        if (!knownIds.has(contained)) {
          throw new FathomIntegrityError(
            `container '${id}' contains '${contained}', which does not exist`,
            "dangling_reference",
          );
        }
      }
      return {
        ...base,
        category: "containers",
        ...(descriptor.key !== undefined ? { key: allocator.allocate(descriptor.key, id).key } : {}),
        contains,
      };
    }
    case "documents":
      return {
        ...base,
        category: "documents",
        ...(descriptor.key !== undefined ? { key: allocator.allocate(descriptor.key, id).key } : {}),
      };
    case "media":
      return {
        ...base,
        category: "media",
        ...(descriptor.key !== undefined ? { key: allocator.allocate(descriptor.key, id).key } : {}),
      };
    case "comments": {
      const anchor = requireNonEmptyString(descriptor.anchor, "anchor (comments)");
      if (!knownIds.has(anchor)) {
        throw new FathomIntegrityError(
          `comment '${id}' anchor '${anchor}' does not exist`,
          "dangling_reference",
        );
      }
      return {
        ...base,
        category: "comments",
        ...(descriptor.key !== undefined ? { key: allocator.allocate(descriptor.key, id).key } : {}),
        anchor,
        ...(descriptor.body !== undefined ? { body: descriptor.body } : {}),
      };
    }
    // "agent_actions" is excluded by the immutable_category gate above (the
    // TS narrowing makes the case unreachable here).
  }
}

/**
 * Build one typed relation from its descriptor — the addRelation (relations.ts)
 * guards, kept per item and O(1) each (endpoint existence is a Set lookup
 * against the assembled element ids). Throws the SAME typed error codes as
 * the pure-builder path.
 */
function buildBulkRelation(descriptor: BulkRelationInput, knownIds: Set<string>): Relation {
  if (!descriptor || typeof descriptor !== "object") {
    throw new FathomValidationError("buildSceneBulk relation must be an object", "invalid_input");
  }
  if (typeof descriptor.rel_type !== "string" || !RELATION_TYPE_PATTERN.test(descriptor.rel_type)) {
    throw new FathomValidationError(
      `invalid rel_type '${String(descriptor.rel_type)}' (expected the relation type grammar ${RELATION_TYPE_PATTERN.source})`,
      "invalid_relation_type",
    );
  }
  const source = requireNonEmptyString(descriptor.source, "source");
  const target = requireNonEmptyString(descriptor.target, "target");
  const provenance = validateProvenance(descriptor.provenance);
  if (descriptor.label !== undefined) {
    requireNonEmptyString(descriptor.label, "label");
  }
  if (!knownIds.has(source)) {
    throw new FathomIntegrityError(`relation source '${source}' does not exist`, "dangling_reference");
  }
  if (!knownIds.has(target)) {
    throw new FathomIntegrityError(`relation target '${target}' does not exist`, "dangling_reference");
  }
  return {
    relation_id: generateRelationId(),
    rel_type: descriptor.rel_type,
    source,
    target,
    provenance,
    created_at: now(),
    ...(descriptor.label !== undefined ? { label: descriptor.label } : {}),
  };
}

/**
 * Assemble a valid Scene from descriptor arrays in a single O(N) pass.
 *
 * The bulk counterpart of the pure builders (addElement/addRelation): the
 * assembled scene carries the same records the builders would have produced
 * (same per-item guards and typed error codes, same key-allocation semantics,
 * the manual provenance trace on every element), but WITHOUT the builders'
 * O(scene)-per-operation cost — no per-element structuredClone of the whole
 * scene, no per-element whole-scene validation.
 *
 * Validate-before-write still holds at the write boundary: the assembled scene
 * is validated ONCE (`finalize`: assertSceneIntegrity + validateScene) before
 * it is returned, so an invalid assembly never reaches a caller's store.
 *
 * Purity: the input descriptors are never mutated (arrays are copied per
 * item); the returned scene is a new object.
 */
export function buildSceneBulk(input: BuildSceneBulkInput): Scene {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new FathomValidationError("buildSceneBulk input must be an object", "invalid_input");
  }
  const elements = input.elements ?? [];
  const relations = input.relations ?? [];
  if (!Array.isArray(elements)) {
    throw new FathomValidationError("buildSceneBulk elements must be an array", "invalid_input");
  }
  if (!Array.isArray(relations)) {
    throw new FathomValidationError("buildSceneBulk relations must be an array", "invalid_input");
  }

  // The empty scene for the space (the createScene grammar gate:
  // invalid_space_id).
  const scene = createScene(input.space_id);
  const allocator = new BulkKeyAllocator(scene);
  const knownIds = new Set<string>();

  // Single pass over the element descriptors: each item is built and pushed
  // into its collection (O(1) per item — Set/Map lookups, no scene clone).
  for (const descriptor of elements) {
    const element = buildBulkElement(scene, allocator, knownIds, descriptor);
    knownIds.add(element.id);
    (scene.semantic_layer[COLLECTION_OF[element.category]] as SemanticElement[]).push(element);
  }

  // Relations are assembled after every element, so they may reference any
  // element of the batch (the addRelation endpoint convention).
  for (const descriptor of relations) {
    scene.semantic_layer.relations.push(buildBulkRelation(descriptor, knownIds));
  }

  // The ONE boundary validation of the whole assembly (validate-before-write,
  // INV-13): referential integrity + the frozen scene schema, exactly the
  // finalize gate every pure builder applies.
  return finalize(scene);
}