/**
 * Element helpers: the internal element helpers shared by keys, scene
 * builders and integrity checks, plus the additive element content read
 * (`getElementContent` — the context dimension of the «mejorar absolutamente
 * todos» program): a library-level read that returns ONE element's content
 * for an agent holding its id (`el:<uuid>` or `el:<slug>`), without a
 * whole-scene `_scene_get` dump (token-expensive). The frozen 41-tool MCP
 * surface is untouched; `getElementContent` is the additive public export
 * consumed by the discovery server's `fathom_element` tool.
 */
import { FathomIntegrityError, FathomValidationError } from "./errors.js";
import { getScene } from "./store.js";
import type {
  Scene,
  SemanticCategory,
  SemanticElement,
  SemanticLayer,
} from "./types.js";

export type CollectionName = Exclude<keyof SemanticLayer, "keys">;

export const COLLECTION_OF: Record<SemanticCategory, CollectionName> = {
  nodes: "nodes",
  edges: "edges",
  containers: "containers",
  documents: "documents",
  media: "media",
  agent_actions: "agent_actions",
  comments: "comments",
};

/** Every semantic element across the seven collections. */
export function allElements(scene: Scene): SemanticElement[] {
  const sl = scene.semantic_layer;
  return [
    ...sl.nodes,
    ...sl.edges,
    ...sl.containers,
    ...sl.documents,
    ...sl.media,
    ...sl.agent_actions,
    ...sl.comments,
  ];
}

export function findElement(scene: Scene, id: string): SemanticElement | undefined {
  return allElements(scene).find((el) => el.id === id);
}

/** Replace an element inside its collection of the (caller-owned) scene copy. */
export function replaceElement(scene: Scene, mutated: SemanticElement): void {
  const collection = scene.semantic_layer[COLLECTION_OF[mutated.category]] as SemanticElement[];
  const index = collection.findIndex((el) => el.id === mutated.id);
  if (index === -1) {
    throw new Error(`element ${mutated.id} not found in collection ${COLLECTION_OF[mutated.category]}`);
  }
  collection[index] = mutated;
}

/**
 * Element id grammar — mirrors the scene schema `element_id` def
 * (`^el:[a-z0-9][a-z0-9_-]*$`), the same convention as the private mirror in
 * bulk.ts (bulk.ts is outside this change's edit surface).
 */
const ELEMENT_ID_PATTERN = /^el:[a-z0-9][a-z0-9_-]*$/;

/**
 * Read ONE element's content by id — the additive context-dimension read:
 * an agent holding an element id (`el:<uuid>` or `el:<slug>`) fetches that
 * element's content (label, type, category and the content/body fields the
 * element carries) without a whole-scene `_scene_get` dump.
 *
 * Discipline (the existing typed-error conventions, reused — never new codes):
 * - the element id grammar is checked BEFORE any filesystem access (the v022
 *   grammar-before-FS convention): an invalid id throws the typed
 *   `invalid_input` (FathomValidationError);
 * - a missing space throws the typed `scene_not_found` (FathomStoreError —
 *   the getScene store convention);
 * - a missing element throws the typed `unknown_element`
 *   (FathomIntegrityError — the scene.ts integrity convention).
 *
 * Read-only: the scene is loaded through getScene (stored legacy scenes
 * upgrade on read) and the returned element is a copy — mutating it never
 * touches the stored scene.
 */
export function getElementContent(
  scenesDir: string,
  spaceId: string,
  elementId: string,
): SemanticElement {
  if (typeof elementId !== "string" || !ELEMENT_ID_PATTERN.test(elementId)) {
    throw new FathomValidationError(
      `invalid element id '${String(elementId)}' (expected the element id grammar ${ELEMENT_ID_PATTERN.source})`,
      "invalid_input",
    );
  }
  // Missing space -> scene_not_found (the getScene store convention).
  const scene = getScene(scenesDir, spaceId);
  const element = findElement(scene, elementId);
  if (!element) {
    throw new FathomIntegrityError(`unknown element: '${elementId}'`, "unknown_element");
  }
  return structuredClone(element);
}