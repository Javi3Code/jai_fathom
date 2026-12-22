/**
 * Shared helpers for the T2 contract suite (core/test/contract/).
 *
 * Not a test file (vitest includes only the test directory's .test.ts files);
 * every helper goes through the public API exported from `../../src/index.js`.
 */
import { createScene, addElement } from "../../src/index.js";
import type { Scene } from "../../src/index.js";

export const HUMAN = { kind: "human", origin: "operator" } as const;
export const AGENT = { kind: "agent", origin: "agent:architect" } as const;

export function makeScene(spaceId = "page:contract"): Scene {
  return createScene(spaceId);
}

/** Add a node with an explicit key (the public API requires keys on nodes). */
export function addNode(scene: Scene, key: string, title = "node"): Scene {
  return addElement(scene, "nodes", {
    semantic_type: "concept",
    title,
    provenance: HUMAN,
    key,
  });
}

/** First node id by key, via the public surface. */
export function nodeIdByKey(scene: Scene, key: string): string {
  const node = scene.semantic_layer.nodes.find((n) => n.key === key);
  if (!node) throw new Error(`no node with key ${key} in contract scene`);
  return node.id;
}

/** Deep-freeze a value so any builder mutation of its input throws. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}