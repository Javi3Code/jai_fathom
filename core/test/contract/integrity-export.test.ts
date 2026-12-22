/**
 * T2 contract: the exported referential-integrity check
 * (odd/tasks/fathom-core-harden.md T2/S3). The store and consumers share one
 * integrity implementation, exported from the public surface as
 * `assertSceneIntegrity`. It accepts valid scenes and reports dangling
 * references and cycles with the existing FathomIntegrityError codes.
 */
import { describe, expect, it } from "vitest";

import {
  FathomIntegrityError,
  addElement,
  assertSceneIntegrity,
} from "../../src/index.js";
import type { Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene } from "./helpers.js";

/** Clone a node-bearing scene and append an edge whose target does not exist. */
function withDanglingEdge(base: Scene): Scene {
  const next = structuredClone(base);
  next.semantic_layer.edges.push({
    id: "el:dangling-edge",
    category: "edges",
    semantic_type: "dependency",
    title: "points nowhere",
    provenance: HUMAN,
    created_at: new Date().toISOString(),
    source: base.semantic_layer.nodes[0].id,
    target: "el:does-not-exist",
  });
  return next;
}

describe("assertSceneIntegrity (exported integrity check)", () => {
  it("accepts a valid scene without throwing", () => {
    let scene = makeScene("page:integ-export-ok");
    scene = addNode(scene, "A1");
    scene = addNode(scene, "A2");
    scene = addElement(scene, "edges", {
      semantic_type: "dependency",
      title: "a1 -> a2",
      provenance: HUMAN,
      source: scene.semantic_layer.nodes[0].id,
      target: scene.semantic_layer.nodes[1].id,
    });
    expect(() => assertSceneIntegrity(scene)).not.toThrow();
  });

  it("reports a dangling edge endpoint (dangling_reference)", () => {
    let scene = makeScene("page:integ-export-dangling");
    scene = addNode(scene, "A1");
    const dangling = withDanglingEdge(scene);
    expect(() => assertSceneIntegrity(dangling)).toThrow(FathomIntegrityError);
    try {
      assertSceneIntegrity(dangling);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("dangling_reference");
    }
  });

  it("reports a cyclic contains (contains_cycle)", () => {
    let scene = makeScene("page:integ-export-cc");
    scene = addElement(scene, "containers", { semantic_type: "group", title: "c1", provenance: HUMAN });
    scene = addElement(scene, "containers", { semantic_type: "group", title: "c2", provenance: HUMAN });
    const next = structuredClone(scene);
    const c1 = next.semantic_layer.containers[0].id;
    const c2 = next.semantic_layer.containers[1].id;
    next.semantic_layer.containers[0].contains = [c2];
    next.semantic_layer.containers[1].contains = [c1];
    expect(() => assertSceneIntegrity(next)).toThrow(FathomIntegrityError);
    try {
      assertSceneIntegrity(next);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("contains_cycle");
    }
  });

  it("reports a cyclic derives_from (derives_from_cycle)", () => {
    let scene = makeScene("page:integ-export-dc");
    scene = addNode(scene, "A1");
    scene = addNode(scene, "A2");
    const next = structuredClone(scene);
    const a1 = next.semantic_layer.nodes[0].id;
    const a2 = next.semantic_layer.nodes[1].id;
    next.semantic_layer.nodes[0].derives_from = [a2];
    next.semantic_layer.nodes[1].derives_from = [a1];
    expect(() => assertSceneIntegrity(next)).toThrow(FathomIntegrityError);
    try {
      assertSceneIntegrity(next);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("derives_from_cycle");
    }
  });

  it("reports a dangling visual reference (dangling_reference)", () => {
    let scene = makeScene("page:integ-export-visual");
    scene = addNode(scene, "A1");
    const next = structuredClone(scene);
    next.visual_layer.elements["el:nonexistent"] = {
      shape: "rectangle",
      x: 0,
      y: 0,
      w: 1,
      h: 1,
    };
    expect(() => assertSceneIntegrity(next)).toThrow(FathomIntegrityError);
    try {
      assertSceneIntegrity(next);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("dangling_reference");
    }
  });
});