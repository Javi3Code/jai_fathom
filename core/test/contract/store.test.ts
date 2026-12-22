/**
 * T2 contract: scene persistence (INV-13 atomic writes under lock; frozen
 * store API in odd/tasks/fathom-core-oneshot.md «Persistencia», adapted to the
 * v0.2 contract in odd/tasks/fathom-core-v0.2.md «Contrato de datos 0.2.0»).
 *
 * Pinned: file naming `<encodeURIComponent(spaceId)>.json`, save -> get equality,
 * rejected input never written (no file created / existing bytes identical),
 * invalid mutate leaves the file byte-identical, concurrent updateScene calls
 * all apply, typed store errors for missing/invalid/corrupt scenes, and the
 * v0.3 read rule: a stored valid 0.1.0 or 0.2.0 scene is upgraded on read (the
 * file on disk is not rewritten by a read), an unknown version is rejected as
 * unsupported_schema_version and a schema-invalid stored scene as invalid_scene.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomStoreError,
  FathomValidationError,
  addElement,
  getScene,
  saveScene,
  sceneFilePath,
  updateScene,
  validateScene,
} from "../../src/index.js";
import type { Scene } from "../../src/index.js";
import { HUMAN, addNode, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-store-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

describe("store: frozen file naming", () => {
  it("sceneFilePath is <encodeURIComponent(spaceId)>.json", () => {
    expect(sceneFilePath("/tmp/scenes", "page:smoke")).toBe(
      join("/tmp/scenes", "page%3Asmoke.json"),
    );
    expect(sceneFilePath(scenesDir, "page:smoke")).toBe(
      join(scenesDir, encodeURIComponent("page:smoke") + ".json"),
    );
    // An xspace id encodes the same way.
    expect(sceneFilePath(scenesDir, "xspace:dev_a1")).toBe(
      join(scenesDir, "xspace%3Adev_a1.json"),
    );
  });

  it("saveScene writes exactly that file and creates missing directories", () => {
    const nested = join(scenesDir, "nested", "scenes");
    const scene = makeScene("page:nested");
    expect(existsSync(nested)).toBe(false);
    saveScene(nested, scene);
    expect(existsSync(join(nested, "page%3Anested.json"))).toBe(true);
    expect(getScene(nested, "page:nested")).toEqual(scene);
  });
});

describe("store: save -> get round-trip", () => {
  it("save then get returns an equal scene", () => {
    let scene = makeScene("page:store-equal");
    scene = addNode(scene, "A1", "Captura de contexto");
    scene = addElement(scene, "documents", {
      semantic_type: "spec",
      title: "spec",
      provenance: HUMAN,
    });
    saveScene(scenesDir, scene);
    const got = getScene(scenesDir, "page:store-equal");
    expect(got).toEqual(scene);
    expect(validateScene(got).valid).toBe(true);
  });
});

describe("store: rejected input is never written", () => {
  it("an invalid scene (0.6.0-shaped but schema-broken) creates no file", () => {
    // v0.6: the truly invalid fixture is a 0.6.0 scene that fails the schema
    // (a malformed node key); the version itself is accepted by upgradeScene.
    let base = makeScene("page:never-written");
    base = addNode(base, "A1", "node");
    const bad = structuredClone(base);
    bad.semantic_layer.nodes[0].key = "a1-lower"; // fails ^[A-Z]{1,2}[0-9]{1,4}$
    expect(() => saveScene(scenesDir, bad)).toThrow(FathomValidationError);
    try {
      saveScene(scenesDir, bad);
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("invalid_scene");
    }
    expect(existsSync(sceneFilePath(scenesDir, "page:never-written"))).toBe(false);
  });

  it("an unknown schema_version is rejected as unsupported_schema_version and creates no file", () => {
    // upgradeScene runs first: any version other than
    // 0.1.0/0.2.0/0.3.0/0.4.0/0.5.0/0.6.0 is refused with its own typed code,
    // before the schema layer.
    const bad = { ...makeScene("page:never-written"), schema_version: "9.9.9" } as unknown as Scene;
    expect(() => saveScene(scenesDir, bad)).toThrow(FathomValidationError);
    try {
      saveScene(scenesDir, bad);
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("unsupported_schema_version");
    }
    expect(existsSync(sceneFilePath(scenesDir, "page:never-written"))).toBe(false);
  });

  it("an invalid save over an existing scene leaves the file byte-identical", () => {
    let scene = makeScene("page:store-guard");
    scene = addNode(scene, "A1");
    saveScene(scenesDir, scene);
    const file = sceneFilePath(scenesDir, "page:store-guard");
    const before = readFileSync(file);
    // 0.6.0-shaped but schema-broken: the write must be refused wholesale.
    const bad = structuredClone(scene);
    bad.semantic_layer.nodes[0].key = "bad-key";
    expect(() => saveScene(scenesDir, bad)).toThrow(FathomValidationError);
    try {
      saveScene(scenesDir, bad);
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("invalid_scene");
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    // The stored scene is still the original valid one.
    expect(getScene(scenesDir, "page:store-guard")).toEqual(scene);
  });

  it("an invalid mutate in updateScene throws and leaves the file byte-identical", async () => {
    let scene = makeScene("page:store-mutate");
    scene = addNode(scene, "A1", "original");
    saveScene(scenesDir, scene);
    const file = sceneFilePath(scenesDir, "page:store-mutate");
    const before = readFileSync(file);

    await expect(
      updateScene(scenesDir, "page:store-mutate", (s) => ({ ...s, schema_version: "9.9.9" }) as Scene),
    ).rejects.toThrow(FathomValidationError);
    try {
      await updateScene(scenesDir, "page:store-mutate", (s) => ({ ...s, schema_version: "9.9.9" }) as Scene);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("invalid_scene");
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    // The stored scene is still the original.
    expect(getScene(scenesDir, "page:store-mutate").semantic_layer.nodes[0].title).toBe("original");
  });

  it("updateScene on a missing space throws the typed store error", async () => {
    await expect(
      updateScene(scenesDir, "page:missing-space", (s) => s),
    ).rejects.toThrow(FathomStoreError);
    try {
      await updateScene(scenesDir, "page:missing-space", (s) => s);
      expect.unreachable();
    } catch (error) {
      expect((error as FathomStoreError).code).toBe("scene_not_found");
    }
  });
});

describe("store: typed read errors", () => {
  it("getScene on a missing space throws scene_not_found", () => {
    expect(() => getScene(scenesDir, "page:never-saved")).toThrow(FathomStoreError);
    try {
      getScene(scenesDir, "page:never-saved");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FathomStoreError);
      expect((error as FathomStoreError).code).toBe("scene_not_found");
    }
  });

  it("getScene on a corrupt file throws invalid_json", () => {
    const file = sceneFilePath(scenesDir, "page:corrupt");
    mkdirSync(scenesDir, { recursive: true });
    writeFileSync(file, "{ not json", "utf8");
    expect(() => getScene(scenesDir, "page:corrupt")).toThrow(FathomStoreError);
    try {
      getScene(scenesDir, "page:corrupt");
      expect.unreachable();
    } catch (error) {
      expect((error as FathomStoreError).code).toBe("invalid_json");
    }
    rmSync(file, { force: true });
  });

  it("getScene on a stored-but-schema-invalid scene throws invalid_scene", () => {
    // v0.6: the fixture is a 0.6.0-version scene that fails the schema (a
    // malformed node key); an unknown version is its own code (see below).
    const file = sceneFilePath(scenesDir, "page:stored-invalid");
    mkdirSync(scenesDir, { recursive: true });
    let scene = makeScene("page:stored-invalid");
    scene = addNode(scene, "A1", "node");
    const broken = structuredClone(scene);
    broken.semantic_layer.nodes[0].key = "a1-lower";
    writeFileSync(file, JSON.stringify(broken, null, 2), "utf8");
    expect(() => getScene(scenesDir, "page:stored-invalid")).toThrow(FathomValidationError);
    try {
      getScene(scenesDir, "page:stored-invalid");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FathomValidationError);
      expect((error as FathomValidationError).code).toBe("invalid_scene");
    }
    rmSync(file, { force: true });
  });

  it("getScene on a stored unknown-version scene throws unsupported_schema_version", () => {
    const file = sceneFilePath(scenesDir, "page:stored-bad-version");
    mkdirSync(scenesDir, { recursive: true });
    const scene = makeScene("page:stored-bad-version");
    writeFileSync(file, JSON.stringify({ ...scene, schema_version: "9.9.9" }, null, 2), "utf8");
    expect(() => getScene(scenesDir, "page:stored-bad-version")).toThrow(FathomValidationError);
    try {
      getScene(scenesDir, "page:stored-bad-version");
      expect.unreachable();
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("unsupported_schema_version");
    }
    rmSync(file, { force: true });
  });

  it("getScene upgrades a stored valid 0.1.0 scene on read without rewriting the file", () => {
    // v0.6 read rule: a stored 0.1.0 scene stays readable; the read lifts it
    // to 0.6.0 in memory, content preserved, and does NOT touch the file.
    const file = sceneFilePath(scenesDir, "page:stored-legacy");
    mkdirSync(scenesDir, { recursive: true });
    let scene = makeScene("page:stored-legacy");
    scene = addNode(scene, "A1", "legacy node");
    // True stored 0.1.0 shape: the v0.8 relations collection and the v0.9
    // provenance traces never existed.
    const { relations: _relations, ...semanticLayer } = scene.semantic_layer;
    const nodes = semanticLayer.nodes.map(({ provenance_trace: _trace, ...node }) => node);
    const legacy = {
      ...scene,
      schema_version: "0.1.0",
      semantic_layer: { ...semanticLayer, nodes },
    };
    writeFileSync(file, JSON.stringify(legacy, null, 2), "utf8");
    const before = readFileSync(file);

    const got = getScene(scenesDir, "page:stored-legacy");
    expect(got.schema_version).toBe("0.6.0");
    expect(validateScene(got).valid).toBe(true);
    // The lift adds the new relation structure as empty; content preserved.
    expect(got.semantic_layer.relations).toEqual([]);
    expect(got.semantic_layer.nodes).toEqual(legacy.semantic_layer.nodes);
    expect(got.semantic_layer.keys).toEqual(legacy.semantic_layer.keys);
    expect(got.semantic_layer.nodes[0].key).toBe("A1");
    expect(got.semantic_layer.nodes[0].title).toBe("legacy node");
    // A read never rewrites: the stored file is still 0.1.0.
    expect(readFileSync(file).equals(before)).toBe(true);
    const stored = JSON.parse(readFileSync(file, "utf8")) as { schema_version: string };
    expect(stored.schema_version).toBe("0.1.0");
    rmSync(file, { force: true });
  });
});

describe("store: concurrency (INV-13, lock serializes writers)", () => {
  it("5 concurrent updateScene calls adding a comment each -> 5 comments, all applied", async () => {
    let scene = makeScene("page:concurrent-comments");
    scene = addNode(scene, "A1", "anchor");
    saveScene(scenesDir, scene);
    const anchorId = nodeIdByKey(scene, "A1");

    const results = await Promise.all(
      [0, 1, 2, 3, 4].map((i) =>
        updateScene(scenesDir, "page:concurrent-comments", (current) =>
          addElement(current, "comments", {
            semantic_type: "note",
            title: `note ${i}`,
            provenance: HUMAN,
            anchor: anchorId,
            body: `c${i}`,
          }),
        ),
      ),
    );
    expect(results).toHaveLength(5);

    const final = getScene(scenesDir, "page:concurrent-comments");
    expect(final.semantic_layer.comments).toHaveLength(5);
    expect(final.semantic_layer.comments.map((c) => c.body).sort()).toEqual([
      "c0",
      "c1",
      "c2",
      "c3",
      "c4",
    ]);
    // The anchor element survived all five concurrent writers.
    expect(final.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1"]);
    expect(validateScene(final).valid).toBe(true);
  });

  it("concurrent writers on distinct spaces do not interfere", async () => {
    const [s1, s2] = await Promise.all([
      (async () => {
        const scene = makeScene("page:space-one");
        saveScene(scenesDir, scene);
        return updateScene(scenesDir, "page:space-one", (s) => addNode(s, "A1", "one"));
      })(),
      (async () => {
        const scene = makeScene("page:space-two");
        saveScene(scenesDir, scene);
        return updateScene(scenesDir, "page:space-two", (s) => addNode(s, "A2", "two"));
      })(),
    ]);
    expect(s1.semantic_layer.nodes[0].key).toBe("A1");
    expect(s2.semantic_layer.nodes[0].key).toBe("A2");
    expect(getScene(scenesDir, "page:space-one").semantic_layer.nodes[0].title).toBe("one");
    expect(getScene(scenesDir, "page:space-two").semantic_layer.nodes[0].title).toBe("two");
  });
});

describe("store: valid mutate applies and is returned", () => {
  it("updateScene returns the new scene and getScene equals it afterwards", async () => {
    let scene = makeScene("page:apply-update");
    scene = addNode(scene, "A1", "old title");
    saveScene(scenesDir, scene);
    const id = nodeIdByKey(scene, "A1");
    const updated = await updateScene(scenesDir, "page:apply-update", (s) =>
      addNode(s, "A2", "added by mutate"),
    );
    expect(updated).not.toBe(scene);
    expect(updated.semantic_layer.nodes.map((n) => n.title)).toEqual(["old title", "added by mutate"]);
    expect(getScene(scenesDir, "page:apply-update")).toEqual(updated);
    // The mutate input scene was not mutated in place (builders are pure).
    expect(scene.semantic_layer.nodes).toHaveLength(1);
  });
});