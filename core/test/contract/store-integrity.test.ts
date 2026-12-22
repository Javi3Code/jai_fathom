/**
 * T2 contract: referential integrity enforcement in the scene store
 * (odd/tasks/fathom-core-harden.md T2/S3). saveScene/getScene/updateScene now
 * reject schema-valid but non-integral scenes (dangling references, cycles)
 * with the typed integrity error instead of persisting them. A derives_from at
 * a tombstoned element stays allowed, and valid scenes round-trip unchanged.
 *
 * Every rejection is pinned through the public store API; a rejected write
 * leaves no file behind and an existing file byte-identical.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomIntegrityError,
  addElement,
  getScene,
  removeElement,
  saveScene,
  sceneFilePath,
  updateScene,
  validateScene,
} from "../../src/index.js";
import type { Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-store-integ-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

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

/** Two containers that contain each other (a contains cycle). */
function sceneWithContainsCycle(): Scene {
  let scene = makeScene("page:integ-cycle");
  scene = addElement(scene, "containers", { semantic_type: "group", title: "c1", provenance: HUMAN });
  scene = addElement(scene, "containers", { semantic_type: "group", title: "c2", provenance: HUMAN });
  const next = structuredClone(scene);
  const c1 = next.semantic_layer.containers[0].id;
  const c2 = next.semantic_layer.containers[1].id;
  next.semantic_layer.containers[0].contains = [c2];
  next.semantic_layer.containers[1].contains = [c1];
  return next;
}

/** Two nodes that derive_from each other (a derives_from cycle). */
function sceneWithDerivesCycle(): Scene {
  let scene = makeScene("page:integ-derives-cycle");
  scene = addNode(scene, "A1");
  scene = addNode(scene, "A2");
  const next = structuredClone(scene);
  const a1 = next.semantic_layer.nodes[0].id;
  const a2 = next.semantic_layer.nodes[1].id;
  next.semantic_layer.nodes[0].derives_from = [a2];
  next.semantic_layer.nodes[1].derives_from = [a1];
  return next;
}

/** Add a visual representation keyed by an element id that does not exist. */
function withDanglingVisual(base: Scene): Scene {
  const next = structuredClone(base);
  next.visual_layer.elements["el:nonexistent"] = {
    shape: "rectangle",
    x: 0,
    y: 0,
    w: 1,
    h: 1,
  };
  return next;
}

describe("store: referential integrity enforcement (T2/S3)", () => {
  it("saveScene rejects dangling edge endpoints: no file created, existing bytes identical", () => {
    // Fresh space: nothing is created.
    let fresh = makeScene("page:integ-dangling-fresh");
    fresh = addNode(fresh, "A1");
    const dangling = withDanglingEdge(fresh);
    expect(validateScene(dangling).valid).toBe(true); // schema-valid, not integral
    expect(() => saveScene(scenesDir, dangling)).toThrow(FathomIntegrityError);
    expect(existsSync(sceneFilePath(scenesDir, "page:integ-dangling-fresh"))).toBe(false);

    // Existing file: stays byte-identical.
    let base = makeScene("page:integ-dangling-existing");
    base = addNode(base, "A1");
    saveScene(scenesDir, base);
    const file = sceneFilePath(scenesDir, "page:integ-dangling-existing");
    const before = readFileSync(file);
    expect(() => saveScene(scenesDir, withDanglingEdge(base))).toThrow(FathomIntegrityError);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("saveScene rejects a cyclic contains", () => {
    const cyclic = sceneWithContainsCycle();
    expect(validateScene(cyclic).valid).toBe(true);
    expect(() => saveScene(scenesDir, cyclic)).toThrow(FathomIntegrityError);
    try {
      saveScene(scenesDir, cyclic);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("contains_cycle");
    }
    expect(existsSync(sceneFilePath(scenesDir, "page:integ-cycle"))).toBe(false);
  });

  it("saveScene rejects a cyclic derives_from", () => {
    const cyclic = sceneWithDerivesCycle();
    expect(validateScene(cyclic).valid).toBe(true);
    expect(() => saveScene(scenesDir, cyclic)).toThrow(FathomIntegrityError);
    try {
      saveScene(scenesDir, cyclic);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("derives_from_cycle");
    }
    expect(existsSync(sceneFilePath(scenesDir, "page:integ-derives-cycle"))).toBe(false);
  });

  it("getScene rejects a stored non-integral file with the typed integrity error", () => {
    let base = makeScene("page:stored-nonintegral");
    base = addNode(base, "A1");
    const dangling = withDanglingEdge(base);
    const file = sceneFilePath(scenesDir, "page:stored-nonintegral");
    mkdirSync(scenesDir, { recursive: true });
    writeFileSync(file, JSON.stringify(dangling, null, 2), "utf8");
    expect(() => getScene(scenesDir, "page:stored-nonintegral")).toThrow(FathomIntegrityError);
    try {
      getScene(scenesDir, "page:stored-nonintegral");
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("dangling_reference");
    }
    rmSync(file, { force: true });
  });

  it("updateScene mutate producing dangling refs throws and leaves the file byte-identical", async () => {
    let base = makeScene("page:update-dangling");
    base = addNode(base, "A1");
    saveScene(scenesDir, base);
    const file = sceneFilePath(scenesDir, "page:update-dangling");
    const before = readFileSync(file);
    await expect(
      updateScene(scenesDir, "page:update-dangling", (s) => withDanglingEdge(s)),
    ).rejects.toThrow(FathomIntegrityError);
    expect(readFileSync(file).equals(before)).toBe(true);
    // The stored scene is still the original valid one.
    expect(getScene(scenesDir, "page:update-dangling")).toEqual(base);
  });

  it("a valid derivation to a tombstoned element still saves and reads", () => {
    let scene = makeScene("page:tombstone-derive");
    scene = addNode(scene, "A1", "parent");
    const a1 = nodeIdByKey(scene, "A1");
    scene = removeElement(scene, a1); // tombstones A1 (no references yet)
    const child = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: "child of retired A1",
      provenance: HUMAN,
      key: "A2",
      derives_from: [a1],
    });
    expect(validateScene(child).valid).toBe(true);
    saveScene(scenesDir, child);
    expect(getScene(scenesDir, "page:tombstone-derive")).toEqual(child);
  });

  it("saveScene rejects a visual reference to a non-existent element", () => {
    let base = makeScene("page:dangling-visual");
    base = addNode(base, "A1");
    const dangling = withDanglingVisual(base);
    expect(validateScene(dangling).valid).toBe(true); // schema-valid, not integral
    expect(() => saveScene(scenesDir, dangling)).toThrow(FathomIntegrityError);
    try {
      saveScene(scenesDir, dangling);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomIntegrityError).code).toBe("dangling_reference");
    }
    expect(existsSync(sceneFilePath(scenesDir, "page:dangling-visual"))).toBe(false);
  });
});