/**
 * T2 contract: the 0.1.0/0.2.0/0.3.0/0.4.0/0.5.0/0.6.0 -> 0.7.0 scene upgrade
 * (odd/tasks/fathom-core-v0.3.md «Contrato 0.3.0 congelado», bumped by
 * odd/tasks/fathom-core-v0.8.md T2 / S3, odd/tasks/fathom-core-v0.9.md T1 /
 * S2, odd/tasks/fathom-core-v0.9.md T3 / S2 and ADR 0016 /
 * odd/tasks/fathom-ui-skeleton.md S5): upgradeScene lifts 0.1.0–0.6.0 to
 * 0.7.0; se escribe siempre 0.7.0. The v0.8 lift adds the new relation
 * structure as empty (`relations: []`) to pre-0.4.0 scenes; the 0.7.0 lift
 * adds `ui_surfaces: []` to every pre-0.7.0 scene; the v0.9 T1 and T3 lifts
 * do NOT backfill provenance traces or crystallization records (pinned in
 * v09-provenance.test.ts and v09-crystallization.test.ts).
 *
 * Pinned: upgradeScene lifts 0.1.0–0.6.0 preserving content, passes 0.7.0
 * through as a clone, rejects any other version with
 * `unsupported_schema_version`, refuses non-objects and legacy-shaped scenes
 * that fail the v0.7 schema with `invalid_scene`; validateScene itself
 * rejects legacy versions (the const rule — only upgradeScene lifts them);
 * saveScene always writes 0.7.0; getScene upgrades on read without rewriting
 * the file; updateScene writes 0.7.0 after a mutate.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FathomValidationError,
  SCHEMA_VERSION,
  getScene,
  saveScene,
  sceneFilePath,
  updateScene,
  upgradeScene,
  validateScene,
} from "../../src/index.js";
import type { LegacyScene010, LegacyScene020, Scene } from "../../src/index.js";
import { addNode, makeScene } from "./helpers.js";

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v02-upgrade-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/**
 * A valid content-bearing scene stamped as a stored legacy document: the v0.8
 * relations collection AND the v0.9 provenance traces are stripped, so the
 * fixture is the true stored shape (a scene that never carried the fields).
 */
function legacyScene(spaceId: string): LegacyScene010 {
  let scene = makeScene(spaceId);
  scene = addNode(scene, "A1", "legacy node");
  const { relations: _relations, ui_surfaces: _ui, ...semanticLayer } = scene.semantic_layer;
  const nodes = semanticLayer.nodes.map(({ provenance_trace: _trace, ...node }) => node);
  return {
    ...scene,
    schema_version: "0.1.0",
    semantic_layer: { ...semanticLayer, nodes },
  } as unknown as LegacyScene010;
}

/** The same scene stamped as a stored 0.2.0 document. */
function legacy020Scene(spaceId: string): LegacyScene020 {
  let scene = makeScene(spaceId);
  scene = addNode(scene, "A1", "v0.2 node");
  const { relations: _relations, ui_surfaces: _ui, ...semanticLayer } = scene.semantic_layer;
  const nodes = semanticLayer.nodes.map(({ provenance_trace: _trace, ...node }) => node);
  return {
    ...structuredClone(scene),
    schema_version: "0.2.0",
    semantic_layer: { ...semanticLayer, nodes },
  } as unknown as LegacyScene020;
}

describe("upgradeScene: the lift is the version bump plus the empty relations collection, nothing is lost", () => {
  it("lifts a 0.1.0 scene to 0.7.0 with content preserved and the input untouched", () => {
    const legacy = legacyScene("page:upgrade-lift");
    const before = structuredClone(legacy);
    const upgraded = upgradeScene(legacy);

    expect(upgraded.schema_version).toBe("0.7.0");
    // The v0.8 lift adds the new relation structure as empty (S3).
    expect(upgraded.semantic_layer.relations).toEqual([]);
    // The 0.7.0 lift adds the empty UI surfaces collection.
    expect(upgraded.semantic_layer.ui_surfaces).toEqual([]);
    expect(validateScene(upgraded).valid).toBe(true);
    // Content preserved: every stored field survives the lift.
    expect(upgraded.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(upgraded.semantic_layer.keys).toEqual(before.semantic_layer.keys);
    expect(upgraded.visual_layer).toEqual(before.visual_layer);
    expect(upgraded.scene_id).toBe(before.scene_id);
    expect(upgraded.space_id).toBe(before.space_id);
    expect(upgraded.semantic_layer.nodes[0].key).toBe("A1");
    expect(upgraded.semantic_layer.nodes[0].title).toBe("legacy node");
    // Purity: the input scene was not mutated (it never carried the field).
    expect(legacy).toEqual(before);
    // The result is a distinct object, not the input.
    expect(upgraded).not.toBe(legacy);
  });

  it("lifts a 0.2.0 scene to 0.7.0 with content preserved and the input untouched", () => {
    const legacy = legacy020Scene("page:upgrade-lift-020");
    const before = structuredClone(legacy);
    const upgraded = upgradeScene(legacy);

    expect(upgraded.schema_version).toBe("0.7.0");
    expect(upgraded.semantic_layer.relations).toEqual([]);
    expect(upgraded.semantic_layer.ui_surfaces).toEqual([]);
    expect(validateScene(upgraded).valid).toBe(true);
    // Content preserved: every stored field survives the lift.
    expect(upgraded.semantic_layer.nodes).toEqual(before.semantic_layer.nodes);
    expect(upgraded.semantic_layer.keys).toEqual(before.semantic_layer.keys);
    expect(upgraded.visual_layer).toEqual(before.visual_layer);
    expect(upgraded.scene_id).toBe(before.scene_id);
    expect(upgraded.space_id).toBe(before.space_id);
    expect(upgraded.semantic_layer.nodes[0].key).toBe("A1");
    expect(upgraded.semantic_layer.nodes[0].title).toBe("v0.2 node");
    // Purity: the input scene was not mutated.
    expect(legacy).toEqual(before);
    // The result is a distinct object, not the input.
    expect(upgraded).not.toBe(legacy);
  });

  it("passes a 0.7.0 scene through as a validated clone", () => {
    const scene = makeScene("page:upgrade-passthrough");
    const before = structuredClone(scene);
    const passed = upgradeScene(scene);
    expect(passed.schema_version).toBe("0.7.0");
    expect(passed).toEqual(before);
    expect(passed).not.toBe(scene);
    expect(scene).toEqual(before);
  });

  it("rejects every other version with unsupported_schema_version", () => {
    const scene = makeScene("page:upgrade-bad");
    // C5 (v0.10 T6): out-of-domain values only — the old loop pinned
    // "0.9.0" (a plausible-looking version) instead of values that can never
    // be a contract version (the T3 C5 pin's OUT_OF_DOMAIN list, plus the
    // missing-version case).
    for (const bad of ["1.0.0", "nonsense", "", "0.1", "v6", "abc", undefined]) {
      const candidate = { ...scene, schema_version: bad } as unknown as Scene;
      expect(() => upgradeScene(candidate), `version '${String(bad)}'`).toThrow(FathomValidationError);
      try {
        upgradeScene(candidate);
        expect.unreachable();
      } catch (error) {
        expect((error as FathomValidationError).code).toBe("unsupported_schema_version");
      }
    }
  });

  it("refuses non-object inputs with invalid_scene", () => {
    for (const bad of [null, undefined, 42, "scene", []]) {
      expect(() => upgradeScene(bad as unknown as Scene)).toThrow(FathomValidationError);
      try {
        upgradeScene(bad as unknown as Scene);
      } catch (error) {
        expect((error as FathomValidationError).code).toBe("invalid_scene");
      }
    }
  });

  it("rejects a 0.1.0-shaped scene that fails the v0.7 schema with invalid_scene", () => {
    // The lift is the version bump, but the result must still satisfy the v0.7
    // contract: a malformed node key fails the schema at the upgrade gate.
    const legacy = legacyScene("page:upgrade-broken");
    legacy.semantic_layer.nodes[0].key = "a1-lower";
    expect(() => upgradeScene(legacy)).toThrow(FathomValidationError);
    try {
      upgradeScene(legacy);
    } catch (error) {
      expect((error as FathomValidationError).code).toBe("invalid_scene");
    }
  });
});

describe("validateScene: stored legacy versions are rejected at the schema layer (only upgradeScene lifts them)", () => {
  it("validateScene on a 0.1.0 or 0.2.0 scene is invalid with a path at /schema_version", () => {
    const legacy = legacyScene("page:validate-legacy");
    const result = validateScene(legacy);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === "/schema_version")).toBe(true);
    // The same content validated as 0.3.0 is valid: the version is the only difference.
    expect(validateScene(upgradeScene(legacy)).valid).toBe(true);
    // 0.2.0 is legacy too: only upgradeScene lifts it.
    const legacy020 = legacy020Scene("page:validate-legacy-020");
    const r2 = validateScene(legacy020);
    expect(r2.valid).toBe(false);
    expect(r2.errors.some((e) => e.path === "/schema_version")).toBe(true);
    expect(validateScene(upgradeScene(legacy020)).valid).toBe(true);
  });
});

describe("the store writes 0.6.0 and upgrades on read", () => {
  it("saveScene writes 0.7.0 even when handed a stored 0.1.0 scene", () => {
    const legacy = legacyScene("page:save-upgrades");
    saveScene(scenesDir, legacy);
    const raw = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:save-upgrades"), "utf8")) as {
      schema_version: string;
    };
    expect(raw.schema_version).toBe("0.7.0");
    // Read back: valid 0.7.0, content preserved, relations and ui_surfaces gained as empty.
    const got = getScene(scenesDir, "page:save-upgrades");
    expect(got.schema_version).toBe("0.7.0");
    expect(got.semantic_layer.relations).toEqual([]);
    expect(got.semantic_layer.ui_surfaces).toEqual([]);
    expect(got.semantic_layer.nodes).toEqual(legacy.semantic_layer.nodes);
    expect(got.semantic_layer.keys).toEqual(legacy.semantic_layer.keys);
  });

  it("saveScene writes 0.7.0 even when handed a stored 0.2.0 scene", () => {
    const legacy = legacy020Scene("page:save-upgrades-020");
    saveScene(scenesDir, legacy);
    const raw = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:save-upgrades-020"), "utf8")) as {
      schema_version: string;
    };
    expect(raw.schema_version).toBe("0.7.0");
    const got = getScene(scenesDir, "page:save-upgrades-020");
    expect(got.schema_version).toBe("0.7.0");
    expect(got.semantic_layer.relations).toEqual([]);
    expect(got.semantic_layer.ui_surfaces).toEqual([]);
    expect(got.semantic_layer.nodes).toEqual(legacy.semantic_layer.nodes);
    expect(got.semantic_layer.keys).toEqual(legacy.semantic_layer.keys);
  });

  it("getScene upgrades a stored 0.1.0 scene on read and does not rewrite the file", () => {
    const file = sceneFilePath(scenesDir, "page:get-upgrades");
    const legacy = legacyScene("page:get-upgrades");
    writeFileSync(file, JSON.stringify(legacy, null, 2), "utf8");
    const before = readFileSync(file);

    const got = getScene(scenesDir, "page:get-upgrades");
    expect(got.schema_version).toBe("0.7.0");
    expect(validateScene(got).valid).toBe(true);
    expect(got.semantic_layer.relations).toEqual([]);
    expect(got.semantic_layer.ui_surfaces).toEqual([]);
    expect(got.semantic_layer.nodes).toEqual(legacy.semantic_layer.nodes);
    expect(got.semantic_layer.keys).toEqual(legacy.semantic_layer.keys);
    // A read never rewrites the stored file.
    expect(readFileSync(file).equals(before)).toBe(true);
    rmSync(file, { force: true });
  });

  it("getScene upgrades a stored 0.2.0 scene on read and does not rewrite the file", () => {
    const file = sceneFilePath(scenesDir, "page:get-upgrades-020");
    const legacy = legacy020Scene("page:get-upgrades-020");
    writeFileSync(file, JSON.stringify(legacy, null, 2), "utf8");
    const before = readFileSync(file);

    const got = getScene(scenesDir, "page:get-upgrades-020");
    expect(got.schema_version).toBe("0.7.0");
    expect(validateScene(got).valid).toBe(true);
    expect(got.semantic_layer.relations).toEqual([]);
    expect(got.semantic_layer.ui_surfaces).toEqual([]);
    expect(got.semantic_layer.nodes).toEqual(legacy.semantic_layer.nodes);
    expect(got.semantic_layer.keys).toEqual(legacy.semantic_layer.keys);
    // A read never rewrites the stored file: it is still 0.2.0 on disk.
    expect(readFileSync(file).equals(before)).toBe(true);
    const stored = JSON.parse(readFileSync(file, "utf8")) as { schema_version: string };
    expect(stored.schema_version).toBe("0.2.0");
    rmSync(file, { force: true });
  });

  it("updateScene upgrades a stored 0.1.0 scene and writes 0.7.0", async () => {
    const file = sceneFilePath(scenesDir, "page:update-upgrades");
    const legacy = legacyScene("page:update-upgrades");
    writeFileSync(file, JSON.stringify(legacy, null, 2), "utf8");

    const updated = await updateScene(scenesDir, "page:update-upgrades", (scene) =>
      addNode(scene, "A2", "added after upgrade"),
    );
    expect(updated.schema_version).toBe("0.7.0");
    expect(updated.semantic_layer.nodes.map((n) => n.key)).toEqual(["A1", "A2"]);
    const raw = JSON.parse(readFileSync(file, "utf8")) as { schema_version: string };
    expect(raw.schema_version).toBe("0.7.0");
    expect(getScene(scenesDir, "page:update-upgrades")).toEqual(updated);
  });

  it("SCHEMA_VERSION is the version every written scene carries", () => {
    expect(SCHEMA_VERSION).toBe("0.7.0");
    let scene = makeScene("page:frozen-version");
    scene = addNode(scene, "A1");
    saveScene(scenesDir, scene);
    const raw = JSON.parse(readFileSync(sceneFilePath(scenesDir, "page:frozen-version"), "utf8")) as {
      schema_version: string;
    };
    expect(raw.schema_version).toBe(SCHEMA_VERSION);
  });
});