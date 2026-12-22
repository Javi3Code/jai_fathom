/**
 * Internal element helpers shared by keys, scene builders and integrity checks.
 * Not part of the frozen public API.
 */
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