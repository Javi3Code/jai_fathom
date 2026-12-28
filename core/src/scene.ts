/**
 * Pure scene builders (contract v0.6; the builders themselves are unchanged
 * since v0.1 — v0.3/v0.4 add no builder-visible change beyond the scene
 * version and the additive relations collection, v0.9 T1 adds the additive
 * optional provenance_trace stamp: the applier paths pass their acting
 * context, direct writes stamp `manual`, and v0.9 T3 adds the additive
 * optional crystallization record on typed relations, stamped only by the
 * promotion path `crystallizeRelation` in crystallization.ts).
 *
 * Every builder returns a NEW scene and never mutates its input. Referential
 * integrity is enforced here (JSON Schema cannot express existence and
 * acyclicity): edges/comments/contains/derives_from/relations must point at
 * existing elements, `contains` and `derives_from` stay acyclic (INV-10,
 * INV-11), and patches are validated per category.
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomKeyError, FathomValidationError } from "./errors.js";
import { COLLECTION_OF, allElements, findElement, replaceElement } from "./elements.js";
import { allocateKey, retireKey } from "./keys.js";
import { manualProvenanceTrace, validateProvenanceTrace } from "./provenance.js";
import { formatValidationErrors, validateScene } from "./schema.js";
import type {
  AddElementInput,
  ContainerElement,
  ElementPatch,
  Provenance,
  ProvenanceTrace,
  Scene,
  SemanticCategory,
  SemanticElement,
  SemanticLayer,
  UiSurface,
  VisualInput,
} from "./types.js";
import { SEMANTIC_CATEGORIES, SPACE_ID_PATTERN, VISUAL_SHAPES } from "./types.js";

// v0.5 advisory: the space-id grammar lives in types.ts (shared prefix-pattern
// factory); scene.ts keeps re-exporting the same public name.
export { SPACE_ID_PATTERN };

/**
 * Qualified cross-space lineage reference `<space_id>/<KEY>` (ontology §3.2,
 * v0.2 consolidation): a derives_from entry pointing at a keyed element of
 * another space. Its existence lives in the source scene, so scene-level
 * integrity accepts the form without a same-scene existence check.
 */
export const QUALIFIED_KEY_REF_PATTERN =
  /^(page|xspace):[a-z0-9][a-z0-9_-]*\/[A-Z]{1,2}[0-9]{1,4}$/;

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
 * Validate an optional string input field (v0.10 embedded prompt, odd/tasks/
 * fathom-probabilistic-workflows.md T1): present -> must be a string (any
 * string, including the empty one — the schema `embedded_prompt` def is the
 * final authority); absent -> stays absent (no fabrication). The typed
 * `invalid_input` code fires here so a malformed prompt is rejected before the
 * write, the same convention as the other builder inputs.
 */
function requireOptionalString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new FathomValidationError(`${field} must be a string`, "invalid_input");
  }
  return value;
}

/**
 * Validate a provenance record (shared with the relation builders in
 * relations.ts — one implementation for every scene-content writer).
 */
export function validateProvenance(provenance: Provenance): Provenance {
  if (!provenance || typeof provenance !== "object") {
    throw new FathomValidationError("provenance must be an object { kind, origin }", "invalid_provenance");
  }
  if (provenance.kind !== "human" && provenance.kind !== "agent") {
    throw new FathomValidationError("provenance.kind must be 'human' or 'agent'", "invalid_provenance");
  }
  requireNonEmptyString(provenance.origin, "provenance.origin");
  return { kind: provenance.kind, origin: provenance.origin };
}

/** Validate schema + referential integrity of a caller-owned scene copy before returning it. */
export function finalize(clone: Scene): Scene {
  assertSceneIntegrity(clone);
  const result = validateScene(clone);
  if (!result.valid) {
    throw new FathomValidationError(`scene is invalid: ${formatValidationErrors(result.errors)}`, "invalid_scene");
  }
  return clone;
}

// ---------------------------------------------------------------------------
// Integrity checks (INV-10, INV-11, INV-02, referential integrity)
// ---------------------------------------------------------------------------

function assertAcyclic(
  scene: Scene,
  edgesOf: (el: SemanticElement) => string[],
  label: string,
  code: string,
): void {
  const graph = new Map<string, string[]>();
  for (const el of allElements(scene)) {
    graph.set(el.id, edgesOf(el));
  }
  // 0 = unvisited, 1 = in progress (gray), 2 = done (black)
  const state = new Map<string, 0 | 1 | 2>();
  for (const root of graph.keys()) {
    if (state.get(root) !== undefined) continue;
    const stack: Array<{ id: string; index: number }> = [{ id: root, index: 0 }];
    state.set(root, 1);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const out = graph.get(frame.id) ?? [];
      if (frame.index < out.length) {
        const next = out[frame.index];
        frame.index += 1;
        const nextState = state.get(next);
        if (nextState === 1) {
          throw new FathomIntegrityError(`cycle in '${label}' involving element '${next}'`, code);
        }
        if (nextState === undefined) {
          state.set(next, 1);
          stack.push({ id: next, index: 0 });
        }
      } else {
        state.set(frame.id, 2);
        stack.pop();
      }
    }
  }
}

/**
 * Referential integrity of a scene (INV-10, INV-11, INV-02 and the schema's
 * existence rules): every edge/comment/contains/derives_from/visual reference
 * resolves to an existing element (lineage may also point at a retired one),
 * living keys are unique, and contains/derives_from stay acyclic. Throws the
 * matching typed error on the first violation. Expects a structurally valid
 * (schema-validated) scene; shared by the builders and the store so both
 * enforce one implementation.
 */
export function assertSceneIntegrity(scene: Scene): void {
  const elements = allElements(scene);
  const ids = new Set(elements.map((el) => el.id));
  if (ids.size !== elements.length) {
    throw new FathomIntegrityError("duplicate element ids in scene", "duplicate_id");
  }

  // Lineage may point at a living element or at a retired (tombstoned) one:
  // the alias history keeps retired elements resolvable (INV-03).
  const retiredElementIds = new Set<string>(Object.values(scene.semantic_layer.keys.tombstones));
  for (const alias of scene.semantic_layer.keys.aliases) {
    retiredElementIds.add(alias.element_id);
  }

  for (const el of elements) {
    if (el.category === "edges") {
      const edge = el as import("./types.js").EdgeElement;
      if (!ids.has(edge.source)) {
        throw new FathomIntegrityError(
          `edge '${el.id}' source '${edge.source}' does not exist`,
          "dangling_reference",
        );
      }
      if (!ids.has(edge.target)) {
        throw new FathomIntegrityError(
          `edge '${el.id}' target '${edge.target}' does not exist`,
          "dangling_reference",
        );
      }
    }
    if (el.category === "comments") {
      const comment = el as import("./types.js").CommentElement;
      if (!ids.has(comment.anchor)) {
        throw new FathomIntegrityError(
          `comment '${el.id}' anchor '${comment.anchor}' does not exist`,
          "dangling_reference",
        );
      }
    }
    if (el.category === "containers") {
      const container = el as ContainerElement;
      for (const contained of container.contains ?? []) {
        if (!ids.has(contained)) {
          throw new FathomIntegrityError(
            `container '${el.id}' contains '${contained}', which does not exist`,
            "dangling_reference",
          );
        }
      }
    }
    for (const parent of el.derives_from ?? []) {
      // v0.2: qualified cross-space lineage refs point at another space's
      // elements; their existence is not this scene's responsibility.
      if (QUALIFIED_KEY_REF_PATTERN.test(parent)) continue;
      if (!ids.has(parent) && !retiredElementIds.has(parent)) {
        throw new FathomIntegrityError(
          `element '${el.id}' derives_from '${parent}', which does not exist`,
          "dangling_reference",
        );
      }
    }
  }

  // 0.7.0 (ADR 0016 / spec §4.1): UI surface integrity — what JSON Schema
  // cannot express: unique surface_id and unique box_id in the scene (the
  // scene-wide visual_layer.ui_boxes key space), exactly one root, parent
  // resolution inside the surface and acyclicity; plus every
  // visual_layer.ui_boxes key resolving to an existing box of some surface.
  const seenSurfaceIds = new Set<string>();
  const allBoxIds = new Set<string>();
  const surfaces = scene.semantic_layer.ui_surfaces ?? [];
  for (const surface of surfaces) {
    if (seenSurfaceIds.has(surface.surface_id)) {
      throw new FathomIntegrityError(
        `duplicate UI surface_id '${surface.surface_id}' in scene`,
        "duplicate_id",
      );
    }
    seenSurfaceIds.add(surface.surface_id);
    for (const box of surface.boxes) {
      if (allBoxIds.has(box.box_id)) {
        throw new FathomIntegrityError(
          `duplicate box_id '${box.box_id}' in scene`,
          "duplicate_id",
        );
      }
      allBoxIds.add(box.box_id);
    }
  }
  for (const surface of surfaces) assertUiSurfaceTree(surface);
  if (scene.visual_layer.ui_boxes !== undefined) {
    for (const boxId of Object.keys(scene.visual_layer.ui_boxes)) {
      if (!allBoxIds.has(boxId)) {
        throw new FathomIntegrityError(
          `visual ui_box '${boxId}' does not correspond to an existing UI box in the scene`,
          "dangling_reference",
        );
      }
    }
  }

  // v0.8 T2: typed relation endpoints must be LIVING elements of this scene
  // (the existing dangling-reference convention). Unlike derives_from, a
  // relation never points at a retired (tombstoned) element.
  for (const relation of scene.semantic_layer.relations ?? []) {
    if (!ids.has(relation.source)) {
      throw new FathomIntegrityError(
        `relation '${relation.relation_id}' source '${relation.source}' does not exist`,
        "dangling_reference",
      );
    }
    if (!ids.has(relation.target)) {
      throw new FathomIntegrityError(
        `relation '${relation.relation_id}' target '${relation.target}' does not exist`,
        "dangling_reference",
      );
    }
  }

  // Visual references must resolve to existing semantic elements: the schema
  // contract states every visual_layer key points at an existing element
  // ("enforced in code"); JSON Schema cannot express existence.
  for (const visualId of Object.keys(scene.visual_layer.elements)) {
    if (!ids.has(visualId)) {
      throw new FathomIntegrityError(
        `visual element '${visualId}' does not correspond to an existing semantic element`,
        "dangling_reference",
      );
    }
  }

  // Living keys are unique within the scene (INV-02, scope v0.1).
  const seenKey = new Map<string, string>();
  for (const el of elements) {
    if (!el.key) continue;
    const owner = seenKey.get(el.key);
    if (owner !== undefined) {
      throw new FathomKeyError(`key '${el.key}' is shared by '${owner}' and '${el.id}'`, "duplicate_key");
    }
    seenKey.set(el.key, el.id);
  }

  assertAcyclic(
    scene,
    (el) => (el.category === "containers" ? (el as ContainerElement).contains ?? [] : []),
    "contains",
    "contains_cycle",
  );
  assertAcyclic(
    scene,
    (el) => el.derives_from ?? [],
    "derives_from",
    "derives_from_cycle",
  );
}

/** Typed issue codes reported by validateUiSurfaceTree (mirror assertUiSurfaceTree). */
export type UiSurfaceTreeIssueCode =
  | "duplicate_id"
  | "ui_root_violation"
  | "ui_unknown_parent"
  | "ui_parent_cycle";

export interface UiSurfaceTreeIssue {
  code: UiSurfaceTreeIssueCode;
  message: string;
}

export interface UiSurfaceTreeValidation {
  /** At most the first issue, in assertUiSurfaceTree's precedence order. */
  issues: UiSurfaceTreeIssue[];
  /** Deterministic counted work units (box-map and parent/state lookups). */
  work: number;
}

/**
 * Additive deterministic counted validation of ONE UI surface tree: same
 * checks, order, messages and codes as assertUiSurfaceTree, reporting the
 * first issue (or none) plus a counted work unit (box-map lookups, parent
 * resolutions and chain-state lookups). Lets tests prove validation work is
 * linear in the number of boxes without a wall-clock bound; public validation
 * behaviour is unchanged because assertUiSurfaceTree delegates here and
 * throws.
 */
export function validateUiSurfaceTree(surface: UiSurface): UiSurfaceTreeValidation {
  let work = 0;
  const boxById = new Map<string, import("./types.js").UiBox>();
  for (const box of surface.boxes) {
    work += 1;
    if (boxById.has(box.box_id)) {
      return {
        issues: [
          {
            code: "duplicate_id",
            message: `duplicate box_id '${box.box_id}' in UI surface '${surface.surface_id}'`,
          },
        ],
        work,
      };
    }
    boxById.set(box.box_id, box);
  }
  let roots = 0;
  for (const box of surface.boxes) {
    if (box.parent === null) roots += 1;
  }
  if (roots !== 1) {
    return {
      issues: [
        {
          code: "ui_root_violation",
          message: `UI surface '${surface.surface_id}' must have exactly one root box (parent: null), found ${roots}`,
        },
      ],
      work,
    };
  }
  for (const box of surface.boxes) {
    if (box.parent !== null) {
      work += 1;
      if (!boxById.has(box.parent)) {
        return {
          issues: [
            {
              code: "ui_unknown_parent",
              message: `UI box '${box.box_id}' parent '${box.parent}' does not exist in surface '${surface.surface_id}'`,
            },
          ],
          work,
        };
      }
    }
  }
  // Acyclicity in ONE bounded pass (R4-002): `state` marks each box as
  // unvisited (absent), visiting (1, on the chain currently being walked) or
  // done (2, proven acyclic). Each box is walked at most once — a deep valid
  // chain validates in O(N), never the old per-box O(N^2) ancestor walk. The
  // walk order and the reported box are identical to the per-box walk: the
  // first box (in box order) whose chain reaches a node already on its own
  // chain errors on that node; a chain that reaches a done node is acyclic.
  const state = new Map<string, 1 | 2>();
  for (const box of surface.boxes) {
    let current: string | null = box.box_id;
    const path: string[] = [];
    while (current !== null) {
      work += 1; // chain-state lookup
      const mark = state.get(current);
      if (mark === 1) {
        return {
          issues: [
            {
              code: "ui_parent_cycle",
              message: `parent cycle in UI surface '${surface.surface_id}' involving box '${current}'`,
            },
          ],
          work,
        };
      }
      if (mark === 2) break;
      state.set(current, 1);
      path.push(current);
      work += 1; // parent resolution lookup
      const node = boxById.get(current);
      current = node !== undefined && node.parent !== null ? node.parent : null;
    }
    for (const visited of path) state.set(visited, 2);
  }
  return { issues: [], work };
}

/**
 * Integrity of ONE UI surface tree (0.7.0, spec §2.4 / §4.1): unique box ids
 * within the surface (`duplicate_id`; scene-wide uniqueness across surfaces is
 * enforced by assertSceneIntegrity), exactly one root with parent: null
 * (`ui_root_violation`), every non-null parent resolving to a box of the SAME
 * surface (`ui_unknown_parent`), and an acyclic parent chain
 * (`ui_parent_cycle`, including self-parent). Shared by the scene integrity
 * check and by proposeAction's tree validation (one implementation).
 */
export function assertUiSurfaceTree(surface: UiSurface): void {
  const issue = validateUiSurfaceTree(surface).issues[0];
  if (issue !== undefined) {
    throw new FathomIntegrityError(issue.message, issue.code);
  }
}

/**
 * Cascade prune of the optional visual_layer.ui_boxes map (0.7.0, spec §3 /
 * §6.1): drop every entry whose key no longer corresponds to any box in any
 * surface of the scene, and omit the field entirely when no entries remain
 * (canonical skeleton-only form). Mutates the passed scene — callers pass a
 * clone (proposals.ts applies it scene-pure on the working copy).
 */
export function pruneOrphanUiBoxes(scene: Scene): void {
  const uiBoxes = scene.visual_layer.ui_boxes;
  if (uiBoxes === undefined) return;
  const alive = new Set<string>();
  for (const surface of scene.semantic_layer.ui_surfaces ?? []) {
    for (const box of surface.boxes) alive.add(box.box_id);
  }
  for (const key of Object.keys(uiBoxes)) {
    if (!alive.has(key)) delete uiBoxes[key];
  }
  if (Object.keys(uiBoxes).length === 0) {
    delete scene.visual_layer.ui_boxes;
  }
}

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

/** Create an empty scene for a space. `spaceId` must match `page:<slug>` or `xspace:<slug>`. */
export function createScene(spaceId: string): Scene {
  if (typeof spaceId !== "string" || !SPACE_ID_PATTERN.test(spaceId)) {
    throw new FathomValidationError(
      `invalid space_id '${spaceId}' (expected page:<slug> or xspace:<slug>)`,
      "invalid_space_id",
    );
  }
  return {
    scene_id: `scn:${randomUUID()}`,
    schema_version: "0.7.0",
    space_id: spaceId,
    visual_layer: { elements: {} },
    semantic_layer: {
      nodes: [],
      edges: [],
      containers: [],
      documents: [],
      media: [],
      agent_actions: [],
      comments: [],
      keys: { counters: {}, tombstones: {}, aliases: [] },
      relations: [],
      ui_surfaces: [],
    },
  };
}

function buildElement(
  clone: Scene,
  category: SemanticCategory,
  input: AddElementInput,
  trace: ProvenanceTrace | undefined,
): SemanticElement {
  const id = `el:${randomUUID()}`;
  const createdAt = now();
  const provenance = validateProvenance(input.provenance);
  // v0.9 T1: every element carries the additive optional provenance trace —
  // the applier paths stamp their acting context (the explicit `trace`),
  // direct writes stamp `manual` (the documented default).
  const provenanceTrace =
    trace !== undefined ? validateProvenanceTrace(trace) : manualProvenanceTrace();
  const base = {
    id,
    semantic_type: requireNonEmptyString(input.semantic_type, "semantic_type"),
    title: requireNonEmptyString(input.title, "title"),
    provenance,
    provenance_trace: provenanceTrace,
    created_at: createdAt,
    ...(input.derives_from !== undefined ? { derives_from: [...input.derives_from] } : {}),
    // v0.10 (odd/tasks/fathom-probabilistic-workflows.md T1 / S3): the
    // additive optional embedded prompt carries onto the element when the
    // input provides one; absence stays absence (no fabrication, no
    // backfill — the no-prompt state).
    ...(input.prompt !== undefined ? { prompt: requireOptionalString(input.prompt, "prompt") } : {}),
  };

  switch (category) {
    case "nodes": {
      if (input.key === undefined) {
        throw new FathomKeyError("key is required for category 'nodes'", "key_required");
      }
      const allocated = allocateKey(clone, input.key);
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
      return {
        ...base,
        category: "edges",
        ...(input.key !== undefined ? { key: allocateKey(clone, input.key).key } : {}),
        source: requireNonEmptyString(input.source, "source (edges)"),
        target: requireNonEmptyString(input.target, "target (edges)"),
        ...(input.relation !== undefined ? { relation: requireNonEmptyString(input.relation, "relation") } : {}),
      };
    }
    case "containers": {
      return {
        ...base,
        category: "containers",
        ...(input.key !== undefined ? { key: allocateKey(clone, input.key).key } : {}),
        contains: input.contains !== undefined ? [...input.contains] : [],
      };
    }
    case "documents": {
      return {
        ...base,
        category: "documents",
        ...(input.key !== undefined ? { key: allocateKey(clone, input.key).key } : {}),
      };
    }
    case "media": {
      return {
        ...base,
        category: "media",
        ...(input.key !== undefined ? { key: allocateKey(clone, input.key).key } : {}),
      };
    }
    case "comments": {
      return {
        ...base,
        category: "comments",
        ...(input.key !== undefined ? { key: allocateKey(clone, input.key).key } : {}),
        anchor: requireNonEmptyString(input.anchor, "anchor (comments)"),
        ...(input.body !== undefined ? { body: input.body } : {}),
      };
    }
    case "agent_actions": {
      throw new FathomValidationError(
        "agent_actions are appended only through proposeAction (ADR 0005)",
        "immutable_category",
      );
    }
  }
}

/**
 * Add a semantic element. Pure: returns a new scene.
 *
 * Key allocation (ADR 0010): required for `nodes`; for the other categories a
 * key is allocated only when requested. A requested key that collides with a
 * living or retired key allocates a new key and records the origin in
 * `derives_from`.
 *
 * v0.9 T1: the optional `trace` stamps the element's provenance trace from
 * the acting context (the applier paths pass the proposal/session/command
 * anchor); a direct write without a trace stamps `manual`.
 */
export function addElement(
  scene: Scene,
  category: SemanticCategory,
  input: AddElementInput,
  trace?: ProvenanceTrace,
): Scene {
  if (!SEMANTIC_CATEGORIES.includes(category)) {
    throw new FathomValidationError(`unknown semantic category: '${category}'`, "unknown_category");
  }
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("addElement input must be an object", "invalid_input");
  }
  const clone = structuredClone(scene);
  const element = buildElement(clone, category, input, trace);
  (clone.semantic_layer[COLLECTION_OF[category]] as SemanticElement[]).push(element);
  return finalize(clone);
}

const PATCHABLE_BY_CATEGORY: Record<SemanticCategory, readonly string[]> = {
  nodes: ["title", "semantic_type", "provenance", "derives_from"],
  edges: ["title", "semantic_type", "provenance", "derives_from", "source", "target", "relation"],
  containers: ["title", "semantic_type", "provenance", "derives_from", "contains"],
  documents: ["title", "semantic_type", "provenance", "derives_from"],
  media: ["title", "semantic_type", "provenance", "derives_from"],
  agent_actions: [],
  comments: ["title", "semantic_type", "provenance", "derives_from", "anchor", "body"],
};

/**
 * Patch a semantic element. Pure: returns a new scene.
 *
 * Throws FathomKeyError when patching `key` (immutable while alive, INV-01),
 * FathomIntegrityError for unknown elements, invalid patch fields or a patch
 * on a proposal record (proposals are resolved only through decideProposal).
 *
 * v0.9 T1: the patch re-stamps the element's provenance trace (the latest
 * production wins — prior anchors stay in the command log and the decision
 * records): the optional `trace` carries the acting context, a direct write
 * without a trace stamps `manual`.
 */
export function updateElement(
  scene: Scene,
  elementId: string,
  patch: ElementPatch,
  trace?: ProvenanceTrace,
): Scene {
  const clone = structuredClone(scene);
  const element = findElement(clone, elementId);
  if (!element) {
    throw new FathomIntegrityError(`unknown element: '${elementId}'`, "unknown_element");
  }
  if (element.category === "agent_actions") {
    throw new FathomIntegrityError(
      `element '${elementId}' is a proposal record; use decideProposal (ADR 0005)`,
      "immutable_record",
    );
  }
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    throw new FathomIntegrityError("patch must be an object", "invalid_patch");
  }
  if (Object.prototype.hasOwnProperty.call(patch, "key")) {
    throw new FathomKeyError(
      `key is immutable while the element lives (element '${elementId}')`,
      "key_immutable",
    );
  }
  const allowed = PATCHABLE_BY_CATEGORY[element.category];
  for (const field of Object.keys(patch)) {
    if (!allowed.includes(field)) {
      throw new FathomIntegrityError(
        `invalid patch field '${field}' for category '${element.category}'`,
        "invalid_patch",
      );
    }
  }
  const mutated = {
    ...element,
    ...patch,
    provenance_trace:
      trace !== undefined ? validateProvenanceTrace(trace) : manualProvenanceTrace(),
    updated_at: now(),
  } as SemanticElement;
  replaceElement(clone, mutated);
  return finalize(clone);
}

/**
 * Remove a semantic element. Pure: returns a new scene.
 *
 * Leaves a key tombstone (and an alias history entry) when the element had a
 * key, and retires its visual element. Refuses to remove an element other
 * elements still reference (edges source/target, comment anchor, container
 * contains, derives_from) so no dangling reference is ever written.
 */
export function removeElement(scene: Scene, elementId: string): Scene {
  const clone = structuredClone(scene);
  const element = findElement(clone, elementId);
  if (!element) {
    throw new FathomIntegrityError(`unknown element: '${elementId}'`, "unknown_element");
  }
  // v0.12 scale: the typed-relation dangling check is CONSTANT work — it does
  // not depend on `other` — so the scan is hoisted out of the per-element
  // reference loop below. It used to re-scan the whole relations collection
  // once per element (O(elements × relations) for a constant check; ~17ms at
  // 1k×2k, quadratic-unfriendly at the audit's 10k×100k scale). The first
  // referencing relation in collection order is found once, and the throw
  // keeps its original position in the loop (after each element's own
  // reference checks), so the error precedence is unchanged.
  const referencedByRelation = (clone.semantic_layer.relations ?? []).find(
    (relation) => relation.source === elementId || relation.target === elementId,
  );
  for (const other of allElements(clone)) {
    if (other.id === elementId) continue;
    if (other.category === "edges") {
      const edge = other as import("./types.js").EdgeElement;
      if (edge.source === elementId || edge.target === elementId) {
        throw new FathomIntegrityError(
          `cannot remove '${elementId}': edge '${other.id}' references it`,
          "dangling_reference",
        );
      }
    }
    if (other.category === "comments") {
      const comment = other as import("./types.js").CommentElement;
      if (comment.anchor === elementId) {
        throw new FathomIntegrityError(
          `cannot remove '${elementId}': comment '${other.id}' is anchored to it`,
          "dangling_reference",
        );
      }
    }
    if (other.category === "containers") {
      const container = other as ContainerElement;
      if ((container.contains ?? []).includes(elementId)) {
        throw new FathomIntegrityError(
          `cannot remove '${elementId}': container '${other.id}' contains it`,
          "dangling_reference",
        );
      }
    }
    if ((other.derives_from ?? []).includes(elementId)) {
      throw new FathomIntegrityError(
        `cannot remove '${elementId}': element '${other.id}' derives_from it`,
        "dangling_reference",
      );
    }
    // v0.8 T2: a typed relation may not be left dangling — the element stays
    // until the relation is removed first (the same convention as edges,
    // comments, containers and derives_from).
    if (referencedByRelation !== undefined) {
      throw new FathomIntegrityError(
        `cannot remove '${elementId}': relation '${referencedByRelation.relation_id}' references it`,
        "dangling_reference",
      );
    }
  }

  if (element.key !== undefined) {
    retireKey(clone, elementId, element.key, "deleted");
  }
  const collection = clone.semantic_layer[COLLECTION_OF[element.category]] as SemanticElement[];
  const index = collection.findIndex((el) => el.id === elementId);
  collection.splice(index, 1);
  // Retire the visual representation together with the semantic element.
  delete clone.visual_layer.elements[elementId];
  return finalize(clone);
}

/**
 * Set the visual representation of a semantic element. Pure: returns a new
 * scene; the semantic layer is untouched (the visual layer defines no
 * meaning, INV-14).
 */
export function setVisual(scene: Scene, elementId: string, visual: VisualInput): Scene {
  const clone = structuredClone(scene);
  if (!findElement(clone, elementId)) {
    throw new FathomIntegrityError(`unknown element: '${elementId}'`, "unknown_element");
  }
  if (!visual || typeof visual !== "object") {
    throw new FathomValidationError("visual must be an object", "invalid_visual");
  }
  if (!VISUAL_SHAPES.includes(visual.shape)) {
    throw new FathomValidationError(
      `invalid shape '${visual.shape}' (expected one of ${VISUAL_SHAPES.join(", ")})`,
      "invalid_shape",
    );
  }
  for (const axis of ["x", "y", "w", "h"] as const) {
    const value = visual[axis];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new FathomValidationError(`visual.${axis} must be a finite number`, "invalid_visual");
    }
  }
  const element: import("./types.js").VisualElement = {
    shape: visual.shape,
    x: visual.x,
    y: visual.y,
    w: visual.w,
    h: visual.h,
    ...(visual.style !== undefined ? { style: visual.style } : {}),
    ...(visual.z !== undefined ? { z: visual.z } : {}),
  };
  clone.visual_layer.elements[elementId] = element;
  return finalize(clone);
}

/** Re-exported for convenience: the semantic layer shape used by builders. */
export type { SemanticLayer };