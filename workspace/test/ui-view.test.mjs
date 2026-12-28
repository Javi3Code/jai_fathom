/**
 * FATHOM workspace — UI skeleton view tests (odd/tasks/fathom-ui-skeleton-view.md T2, S3).
 *
 * node:test suite for the PURE view-state helper (workspace/ui-view.mjs)
 * extracted from the browser shell so the skeleton-only <-> styled toggle is
 * testable without a browser or DOM: default mode, toggle transition, no
 * scene mutation, styled scenes yielding skeleton geometry, element scenes
 * staying on the element canvas, the user-facing view controls helper — plus
 * the static surface the viewer needs (`/ui-view.mjs` served by the bridge,
 * the classic-script load path, index.html/app.js wiring).
 *
 * Run under tsx (the bridge loads core/src through tsx, no build step):
 *
 *   core/node_modules/.bin/tsx --test workspace/test/ui-view.test.mjs   (repo root)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { loadCore, createServer } from "../server.mjs";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const workspaceDir = join(here, "..");
const repoRoot = join(workspaceDir, "..");

const { layoutUiSkeleton, uiSkeletonToSvg } = require(join(repoRoot, "renderer", "render.js"));

/** Temp dirs created by this suite (removed in after()). */
const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "fathom-ui-view-test-"));
  tempDirs.push(dir);
  return dir;
}

let core;
let uiView;

before(async () => {
  core = await loadCore();
  // The helper is a classic script exposing globalThis.FathomUiView — imported
  // here as an ESM side-effect module, which executes it and attaches the
  // global (the same path the browser <script> tag uses).
  await import(new URL("../ui-view.mjs", import.meta.url).href);
  uiView = globalThis.FathomUiView;
});

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

/** Pure view helper: fail loudly if the module did not attach its API. */
function loadUiView() {
  assert.ok(uiView, "workspace/ui-view.mjs must attach globalThis.FathomUiView");
  return uiView;
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** A scene with two UI surfaces and a stored ui_boxes style map. */
function uiSceneFixture() {
  return {
    scene_id: "scn:ui-view-fixture",
    schema_version: "0.7.0",
    space_id: "page:fathom",
    visual_layer: {
      elements: {},
      ui_boxes: {
        "uib:root": { fill: "#112233", stroke: "#445566", textColor: "#FEDCBA" },
        "uib:header": { x: 40, y: 30, w: 300, h: 80, fill: "#ABCDEF", stroke: "#123456", textColor: "#FFFFFF" },
      },
    },
    semantic_layer: {
      nodes: [],
      edges: [],
      relations: [],
      ui_surfaces: [
        {
          surface_id: "uis:home",
          title: "Home",
          boxes: [
            { box_id: "uib:root", parent: null, role: "screen", label: "Home" },
            { box_id: "uib:header", parent: "uib:root", role: "header", label: "Top bar" },
            { box_id: "uib:card", parent: "uib:root", role: "card", label: "Card" },
          ],
        },
      ],
    },
  };
}

/** The same scene without the stored style map (the style-less twin). */
function stylelessTwin() {
  const twin = uiSceneFixture();
  delete twin.visual_layer.ui_boxes;
  return twin;
}

/** A plain element scene (no ui_surfaces) — today's element canvas. */
function elementSceneFixture() {
  return {
    scene_id: "scn:element-fixture",
    schema_version: "0.7.0",
    space_id: "page:fathom",
    visual_layer: { elements: {} },
    semantic_layer: {
      nodes: [{ id: "el:1", category: "nodes", semantic_type: "concept", title: "A", key: "A1" }],
      edges: [],
      relations: [],
    },
  };
}

// --- pure view-state helper ---------------------------------------------------

test("default view mode is skeleton-only for a scene with surfaces and ignores stored ui_boxes", () => {
  const UI = loadUiView();
  const fixture = uiSceneFixture();
  assert.equal(UI.DEFAULT_MODE, "skeleton");
  assert.equal(UI.hasUiSurfaces(fixture), true);

  const view = UI.uiSkeletonView(fixture, undefined, layoutUiSkeleton);
  assert.equal(view.active, true);
  assert.equal(view.mode, "skeleton");
  assert.ok(view.model, "the skeleton view must carry the rendered model");
  assert.equal(view.model.mode, "skeleton");
  for (const box of view.model.boxes) assert.equal(box.styled, false);
  // Default skeleton view == the style-less twin's skeleton layout.
  assert.equal(
    JSON.stringify(view.model),
    JSON.stringify(layoutUiSkeleton(stylelessTwin(), "skeleton")),
  );
  // The default mode is also what an explicit "skeleton" request produces.
  assert.equal(
    JSON.stringify(view.model),
    JSON.stringify(UI.uiSkeletonView(fixture, "skeleton", layoutUiSkeleton).model),
  );
});

test("toggle transitions skeleton <-> styled as a view mode only: the scene and its stored styles are never mutated", () => {
  const UI = loadUiView();
  const fixture = uiSceneFixture();
  const snapshot = JSON.stringify(fixture);
  const frozen = deepFreeze(structuredClone(fixture));

  // skeleton -> styled
  assert.equal(UI.toggleUiViewMode("skeleton"), "styled");
  const styledView = UI.uiSkeletonView(frozen, UI.toggleUiViewMode("skeleton"), layoutUiSkeleton);
  assert.equal(styledView.active, true);
  assert.equal(styledView.mode, "styled");
  assert.equal(styledView.model.mode, "styled");
  const styledHeader = styledView.model.boxes.find((b) => b.box_id === "uib:header");
  assert.ok(styledHeader);
  assert.equal(styledHeader.styled, true);
  assert.deepEqual(
    [styledHeader.x, styledHeader.y, styledHeader.w, styledHeader.h],
    [40, 30, 300, 80],
  );
  assert.deepEqual([styledHeader.fill, styledHeader.stroke, styledHeader.textColor], ["#ABCDEF", "#123456", "#FFFFFF"]);

  // styled -> skeleton
  assert.equal(UI.toggleUiViewMode("styled"), "skeleton");
  const skeletonView = UI.uiSkeletonView(frozen, UI.toggleUiViewMode("styled"), layoutUiSkeleton);
  assert.equal(skeletonView.mode, "skeleton");
  const skeletonHeader = skeletonView.model.boxes.find((b) => b.box_id === "uib:header");
  assert.ok(skeletonHeader);
  assert.equal(skeletonHeader.styled, false);
  assert.notDeepEqual(
    [skeletonHeader.x, skeletonHeader.y, skeletonHeader.w, skeletonHeader.h],
    [40, 30, 300, 80],
  );
  assert.deepEqual([skeletonHeader.fill, skeletonHeader.stroke, skeletonHeader.textColor], ["#0D1B2E", "#22D3EE", "#E8F1F8"]);

  // Toggling back and forth preserves the stored styles (identical styled model).
  assert.equal(UI.toggleUiViewMode(UI.toggleUiViewMode("skeleton")), "skeleton");
  const styledAgain = UI.uiSkeletonView(frozen, "styled", layoutUiSkeleton);
  assert.equal(JSON.stringify(styledAgain.model), JSON.stringify(styledView.model));

  // The frozen scene proves no mutation happened in any mode; the stored map
  // keeps every style entry when observed through the original scene.
  assert.equal(JSON.stringify(frozen), snapshot);
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.equal(
    JSON.stringify(UI.uiSkeletonView(fixture, "styled", layoutUiSkeleton).model),
    JSON.stringify(styledView.model),
  );

  // Defensive: an unknown mode normalises to skeleton-only (deterministic).
  assert.equal(UI.normalizeUiViewMode("bogus"), "skeleton");
  assert.equal(UI.toggleUiViewMode("bogus"), "styled");
  assert.equal(UI.hasUiSurfaces(null), false);
});

test("a styled scene in skeleton mode yields the exact same model/SVG as its style-less twin", () => {
  const UI = loadUiView();
  const styledScene = uiSceneFixture();
  const twin = stylelessTwin();
  const fromStyled = UI.uiSkeletonView(styledScene, "skeleton", layoutUiSkeleton);
  const fromTwin = UI.uiSkeletonView(twin, "skeleton", layoutUiSkeleton);
  assert.equal(JSON.stringify(fromStyled.model), JSON.stringify(fromTwin.model));
  assert.equal(uiSkeletonToSvg(fromStyled.model), uiSkeletonToSvg(fromTwin.model));
  assert.ok(fromStyled.model.boxes.length > 0);
});

test("scenes without ui_surfaces yield no skeleton view (the element canvas stays untouched)", () => {
  const UI = loadUiView();
  const elementScene = elementSceneFixture();
  assert.equal(UI.hasUiSurfaces(elementScene), false);
  for (const mode of [undefined, "skeleton", "styled"]) {
    const view = UI.uiSkeletonView(elementScene, mode, layoutUiSkeleton);
    assert.equal(view.active, false);
    assert.equal(view.model, null);
  }
  // Empty / malformed / missing collections also produce no skeleton view.
  const empty = structuredClone(elementScene);
  empty.semantic_layer.ui_surfaces = [];
  assert.equal(UI.uiSkeletonView(empty, "skeleton", layoutUiSkeleton).active, false);
  const malformed = structuredClone(elementScene);
  malformed.semantic_layer.ui_surfaces = "nope";
  assert.equal(UI.uiSkeletonView(malformed, "skeleton", layoutUiSkeleton).active, false);
  assert.equal(UI.hasUiSurfaces({}), false);
  // The element pipeline itself is untouched for that scene.
  const { layoutScene } = require(join(repoRoot, "renderer", "render.js"));
  const a = layoutScene(elementScene);
  const b = layoutScene(structuredClone(elementScene));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test("uiViewControls exposes the user-facing toggle state for scenes with surfaces", () => {
  const UI = loadUiView();
  const fixture = uiSceneFixture();
  const snapshot = JSON.stringify(fixture);

  assert.deepEqual(UI.uiViewControls(fixture, undefined), {
    enabled: true,
    mode: "skeleton",
    label: "Vista UI: Esqueleto",
    pressed: "false",
    status: "Vista UI: Esqueleto — esqueleto sin estilos (ignora visual_layer.ui_boxes).",
  });
  assert.deepEqual(UI.uiViewControls(fixture, "skeleton"), {
    enabled: true,
    mode: "skeleton",
    label: "Vista UI: Esqueleto",
    pressed: "false",
    status: "Vista UI: Esqueleto — esqueleto sin estilos (ignora visual_layer.ui_boxes).",
  });
  assert.deepEqual(UI.uiViewControls(fixture, "styled"), {
    enabled: true,
    mode: "styled",
    label: "Vista UI: Estilo",
    pressed: "true",
    status: "Vista UI: Estilo — usa visual_layer.ui_boxes (solo lectura; los estilos guardados no se tocan).",
  });

  // The helper is pure: the scene is untouched.
  assert.equal(JSON.stringify(fixture), snapshot);
});

test("uiViewControls disables the toggle for scenes without ui_surfaces", () => {
  const UI = loadUiView();
  const elementScene = elementSceneFixture();
  for (const mode of [undefined, "skeleton", "styled"]) {
    const controls = UI.uiViewControls(elementScene, mode);
    assert.equal(controls.enabled, false);
    assert.equal(controls.pressed, mode === "styled" ? "true" : "false");
  }
  assert.equal(UI.uiViewControls({}, "styled").enabled, false);
  assert.equal(UI.uiViewControls(null, "skeleton").enabled, false);
});

test("toggleUiViewMode feeds uiViewControls the expected next control state", () => {
  const UI = loadUiView();
  const fixture = uiSceneFixture();
  const nextStyled = UI.toggleUiViewMode(UI.DEFAULT_MODE);
  assert.deepEqual(UI.uiViewControls(fixture, nextStyled), {
    enabled: true,
    mode: "styled",
    label: "Vista UI: Estilo",
    pressed: "true",
    status: "Vista UI: Estilo — usa visual_layer.ui_boxes (solo lectura; los estilos guardados no se tocan).",
  });

  const nextSkeleton = UI.toggleUiViewMode(nextStyled);
  assert.deepEqual(UI.uiViewControls(fixture, nextSkeleton), {
    enabled: true,
    mode: "skeleton",
    label: "Vista UI: Esqueleto",
    pressed: "false",
    status: "Vista UI: Esqueleto — esqueleto sin estilos (ignora visual_layer.ui_boxes).",
  });
});

// --- static viewer surface: the helper must be loadable by the browser shell ---

test("the bridge serves the pure UI-view helper (/ui-view.mjs) as a classic script", async () => {
  const scenesDir = makeTempDir();
  const ledgerPath = join(makeTempDir(), "proposal-ledger.json");
  const server = createServer({ scenesDir, core, ledgerPath });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/ui-view.mjs`);
    assert.equal(res.status, 200, "/ui-view.mjs must be served");
    assert.equal(res.headers.get("content-type"), "text/javascript; charset=utf-8");
    const text = await res.text();
    assert.ok(text.length > 0, "/ui-view.mjs must not be empty");
    assert.ok(text.includes("FathomUiView"), "the served helper must define the FathomUiView global");
    assert.ok(!text.includes("module.exports"), "the helper must not carry a dead CommonJS export branch");
    assert.ok(text.includes("globalThis.FathomUiView"), "the helper must attach globalThis.FathomUiView");
    // Exercise the real classic-script load path: a fresh global with no
    // CommonJS module/exports still receives the FathomUiView global.
    const sandbox = {};
    runInNewContext(text, sandbox);
    assert.ok(sandbox.FathomUiView, "the classic script must attach globalThis.FathomUiView");
    assert.equal(sandbox.FathomUiView.uiViewControls(uiSceneFixture(), "styled").label, "Vista UI: Estilo");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("index.html loads ui-view.mjs before app.js and carries the UI view-mode toggle control", () => {
  const html = readFileSync(join(workspaceDir, "index.html"), "utf8");
  const helperAt = html.indexOf('src="./ui-view.mjs"');
  const appAt = html.indexOf('src="./app.js"');
  assert.ok(helperAt >= 0, "index.html must load ./ui-view.mjs");
  assert.ok(appAt > helperAt, "./ui-view.mjs must load before ./app.js");
  assert.ok(html.includes('id="btn-ui-mode"'), "index.html must carry the UI view-mode toggle button");
  const app = readFileSync(join(workspaceDir, "app.js"), "utf8");
  const helper = readFileSync(join(workspaceDir, "ui-view.mjs"), "utf8");
  assert.ok(app.includes("FathomUiView"), "app.js must consume the FathomUiView helper");
  assert.ok(app.includes("btn-ui-mode"), "app.js must wire the UI view-mode toggle");
  assert.ok(app.includes("layoutUiSkeleton"), "app.js must render through the pure layoutUiSkeleton model");
  assert.ok(app.includes("UI.uiViewControls"), "app.js must assign the view controls from the pure helper");
  assert.ok(helper.includes("Esqueleto") && helper.includes("Estilo"), "the helper must label both view modes");
});
