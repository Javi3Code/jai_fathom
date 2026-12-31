/**
 * FATHOM workspace — UI skeleton view tests (odd/tasks/fathom-ui-skeleton-view.md T2, S3).
 *
 * node:test suite for the view-state helper (workspace/ui-view.mjs) extracted
 * from the browser shell so the skeleton-only <-> styled toggle is testable
 * without a browser or DOM: default mode, toggle transition, no scene
 * mutation, styled scenes yielding skeleton geometry, element scenes staying
 * on the element canvas, the user-facing view controls helper (including
 * applyUiViewControls' loud TypeError guard and its button-mutation
 * contract), plus the observable control wiring (the real app.js booted over
 * a fake DOM, S3 R3-003: no more substring proofs of app.js), the drawn
 * rendering path (S4 R3-002: recorded fake-DOM canvas operations prove the
 * styled mode changes what is drawn), the global-only load contract
 * (S4 R3-004) and the static surface the viewer needs (`/ui-view.mjs` served
 * by the bridge, the classic-script load path, index.html wiring).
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

test("applyUiViewControls applies the observable control state to a minimal element interface", () => {
  const UI = loadUiView();
  const fixture = uiSceneFixture();
  const snapshot = JSON.stringify(fixture);

  // The minimal element interface the helper operates on (no DOM): the
  // button carries `disabled`, `textContent` and `setAttribute`.
  function fakeButton() {
    const attrs = {};
    return {
      disabled: true,
      textContent: "stale",
      attrs,
      setAttribute(name, value) { attrs[name] = String(value); },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
    };
  }

  // Scene with surfaces + scene ready + skeleton mode: enabled, Esqueleto.
  const b1 = fakeButton();
  const c1 = UI.applyUiViewControls(b1, fixture, "skeleton", true);
  assert.equal(b1.disabled, false);
  assert.equal(b1.textContent, "Vista UI: Esqueleto");
  assert.equal(b1.getAttribute("aria-pressed"), "false");
  assert.deepEqual(c1, UI.uiViewControls(fixture, "skeleton"));

  // Styled mode: Estilo label + pressed true.
  const b2 = fakeButton();
  const c2 = UI.applyUiViewControls(b2, fixture, "styled", true);
  assert.equal(b2.disabled, false);
  assert.equal(b2.textContent, "Vista UI: Estilo");
  assert.equal(b2.getAttribute("aria-pressed"), "true");
  assert.deepEqual(c2, UI.uiViewControls(fixture, "styled"));

  // Scene without surfaces: disabled even when the scene is ready.
  const b3 = fakeButton();
  UI.applyUiViewControls(b3, elementSceneFixture(), "skeleton", true);
  assert.equal(b3.disabled, true);
  assert.equal(b3.textContent, "Vista UI: Esqueleto");
  assert.equal(b3.getAttribute("aria-pressed"), "false");

  // Scene not ready (no model loaded): disabled even with surfaces.
  const b4 = fakeButton();
  UI.applyUiViewControls(b4, fixture, "styled", false);
  assert.equal(b4.disabled, true);
  assert.equal(b4.textContent, "Vista UI: Estilo");
  assert.equal(b4.getAttribute("aria-pressed"), "true");

  // Unknown modes normalise deterministically (skeleton-only controls).
  const b5 = fakeButton();
  UI.applyUiViewControls(b5, fixture, "bogus", true);
  assert.equal(b5.disabled, false);
  assert.equal(b5.textContent, "Vista UI: Esqueleto");
  assert.equal(b5.getAttribute("aria-pressed"), "false");

  // The helper is pure: the scene is never mutated.
  assert.equal(JSON.stringify(fixture), snapshot);
});

test("applyUiViewControls fails loudly (TypeError) on a missing or setAttribute-less button, with no partial mutation", () => {
  const UI = loadUiView();
  const fixture = uiSceneFixture();

  // A missing / non-object button fails with an explicit TypeError — the
  // baseline's loud failure, never a silent no-op.
  for (const bad of [null, undefined, 0, "button", true]) {
    assert.throws(
      () => UI.applyUiViewControls(bad, fixture, "skeleton", true),
      TypeError,
      "a " + String(bad) + " button must fail with TypeError",
    );
  }

  // A button object WITHOUT setAttribute (or with a non-function one):
  // TypeError BEFORE any mutation — disabled/textContent stay untouched
  // (no partial state, no stale-but-returned controls).
  const noSetAttr = { disabled: true, textContent: "stale" };
  assert.throws(() => UI.applyUiViewControls(noSetAttr, fixture, "styled", true), TypeError);
  assert.equal(noSetAttr.disabled, true, "no partial mutation: disabled untouched");
  assert.equal(noSetAttr.textContent, "stale", "no partial mutation: textContent untouched");

  const badSetAttr = { disabled: false, textContent: "stale", setAttribute: "nope" };
  assert.throws(() => UI.applyUiViewControls(badSetAttr, fixture, "skeleton", true), TypeError);
  assert.equal(badSetAttr.disabled, false, "no partial mutation: disabled untouched");
  assert.equal(badSetAttr.textContent, "stale", "no partial mutation: textContent untouched");

  // The valid path applies the state COMPLETELY (all-or-nothing): one call
  // sets all three observable fields and returns the applied controls.
  function minimalButton() {
    const attrs = {};
    return {
      disabled: true,
      textContent: "stale",
      setAttribute(name, value) { attrs[name] = String(value); },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
    };
  }
  const b = minimalButton();
  const controls = UI.applyUiViewControls(b, fixture, "styled", true);
  assert.equal(b.disabled, false);
  assert.equal(b.textContent, "Vista UI: Estilo");
  assert.equal(b.getAttribute("aria-pressed"), "true");
  assert.deepEqual(controls, UI.uiViewControls(fixture, "styled"));
});

// --- S3 (R3-003): the observable wiring, proved with a fake DOM ---------------
//
// The real app.js is booted in a vm sandbox over a minimal fake DOM and a
// fake bridge fetch. The view-control wiring (toggle disabled/label/
// aria-pressed/status, scene never written) is asserted through the fake
// elements — no substring-presence proofs of app.js source text.

/** Minimal fake element: the interface the view controls operate on. */
function makeFakeElement(id) {
  const attrs = {};
  return {
    id,
    tagName: "DIV",
    disabled: false,
    textContent: "",
    value: "",
    hidden: false,
    className: "",
    type: "",
    rows: 0,
    style: {},
    clientWidth: 800,
    clientHeight: 600,
    width: 0,
    height: 0,
    attrs,
    listeners: {},
    children: [],
    setAttribute(name, value) { attrs[name] = String(value); },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
    removeAttribute(name) { delete attrs[name]; },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    appendChild(child) { this.children.push(child); return child; },
    focus() {},
    // One stable fake context per element (app.js grabs it once at boot);
    // its recorded operations are readable via the element's ctx recorder
    // (this.__ctx.recorder).
    getContext() { if (!this.__ctx) this.__ctx = makeFakeCtx(); return this.__ctx.ctx; },
    classList: { add() {}, remove() {} },
  };
}

/**
 * Fake 2D context: every method is a no-op, style properties are stored —
 * and every operation is RECORDED (property sets + method calls with their
 * arguments) so tests can assert what was actually drawn (S4 R3-002: the
 * drawn output, not source substrings). Recording goes through an explicit
 * named recorder (`record`/`reads`) returned alongside the context instead
 * of a reserved key on the proxy target (S2: R2-fake-ctx-dual-role /
 * R3-TEST-HARNESS), so the get/set traps stay symmetric — any property
 * assignment is recorded and stored alike — and the drawn-output proof is
 * auditable.
 */
function makeFakeCtx() {
  const calls = [];
  const recorder = {
    record(op) { calls.push(op); },
    reads() { return calls; },
  };
  const target = {};
  const ctx = new Proxy(target, {
    get(t, prop) {
      if (!(prop in t)) {
        t[prop] = function (...args) { recorder.record({ op: "call", method: String(prop), args }); };
      }
      return t[prop];
    },
    set(t, prop, value) {
      recorder.record({ op: "set", prop: String(prop), value });
      t[prop] = value;
      return true;
    },
  });
  return { ctx, recorder };
}

test("fake ctx recorder: explicit record/reads, symmetric get/set traps, no reserved key on the target", () => {
  const { ctx, recorder } = makeFakeCtx();

  // reads() starts empty and exposes the recorded operations.
  assert.deepEqual(recorder.reads(), []);

  // Property sets are recorded AND stored symmetrically: a later read of the
  // same property returns the stored value.
  ctx.fillStyle = "#123456";
  assert.deepEqual(recorder.reads(), [{ op: "set", prop: "fillStyle", value: "#123456" }]);
  assert.equal(ctx.fillStyle, "#123456");

  // Method calls are recorded with their arguments (and stay no-ops).
  ctx.fillRect(1, 2, 3, 4);
  assert.deepEqual(recorder.reads()[1], { op: "call", method: "fillRect", args: [1, 2, 3, 4] });

  // No reserved key: assigning the former dual-role name `__calls` is treated
  // like any other property — recorded AND readable back. The old proxy was
  // asymmetric here: the set wrote the target while reads kept returning the
  // closure array, so target and reads diverged. Symmetry is the contract.
  ctx.__calls = ["sentinel"];
  const reads = recorder.reads();
  assert.deepEqual(reads[2], { op: "set", prop: "__calls", value: ["sentinel"] });
  assert.deepEqual(ctx.__calls, ["sentinel"]);

  // The proxy target carries no seeded reserved key: own keys only appear
  // when the code under test stores or lazily creates them.
  const fresh = makeFakeCtx();
  assert.deepEqual(Object.keys(fresh.ctx), []);
});

/**
 * Boot the real app.js over a fake DOM + fake bridge fetch serving `scene`.
 * Returns the element registry and the last scene body served (to prove the
 * viewer never writes the scene).
 */
function bootViewerApp(scene) {
  const elements = {};
  const document = {
    getElementById(id) {
      if (!elements[id]) elements[id] = makeFakeElement(id);
      return elements[id];
    },
    createElement(tag) { return makeFakeElement(tag); },
    createTextNode(text) { return { nodeType: 3, text }; },
    addEventListener() {},
  };
  let servedScene = null;
  function fakeFetch(url) {
    let body;
    if (url === "/api/spaces") {
      body = { spaces: [{ space_id: scene.scene_id, title: "Fixture" }] };
    } else if (url === "/api/scenes/" + encodeURIComponent(scene.scene_id)) {
      servedScene = structuredClone(scene);
      body = servedScene;
    } else if (url.startsWith("/api/proposals")) {
      body = { proposals: [] };
    } else if (url.startsWith("/api/sessions")) {
      body = { sessions: [] };
    } else if (url.startsWith("/api/inbox")) {
      body = { items: [], totals: null };
    } else {
      return Promise.reject(new Error("unexpected fetch: " + url));
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  }
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    fetch: fakeFetch,
    document,
    devicePixelRatio: 1,
    prompt: () => null,
    addEventListener() {},
    FathomRender: require(join(repoRoot, "renderer", "render.js")),
    FathomInteract: require(join(repoRoot, "renderer", "interact.js")),
    FathomUiView: loadUiView(),
  };
  sandbox.window = sandbox;
  runInNewContext(readFileSync(join(workspaceDir, "app.js"), "utf8"), sandbox);
  return { elements, servedSceneRef: () => servedScene };
}

/** Let the boot fetch/promise chains settle (microtasks drain before the timer). */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test("app.js wires the view toggle observably: enabled + Esqueleto/Estilo label + aria-pressed + status, scene never written", async () => {
  const UI = loadUiView();
  const fixture = uiSceneFixture();
  const snapshot = JSON.stringify(fixture);
  const { elements, servedSceneRef } = bootViewerApp(fixture);
  await settle();

  const btn = elements["btn-ui-mode"];
  const status = elements["status"];
  assert.ok(btn, "app.js must query the btn-ui-mode toggle");

  // Boot state: scene with surfaces loaded -> toggle enabled, skeleton mode.
  assert.equal(btn.disabled, false, "the toggle must be enabled for a scene with ui_surfaces");
  assert.equal(btn.textContent, "Vista UI: Esqueleto");
  assert.equal(btn.getAttribute("aria-pressed"), "false");

  // Click: skeleton -> styled (label, aria-pressed and status all follow).
  assert.ok(btn.listeners.click && btn.listeners.click.length === 1, "the toggle must carry one click handler");
  btn.listeners.click[0]();
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, "Vista UI: Estilo");
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  assert.equal(status.textContent, UI.uiViewControls(fixture, "styled").status);

  // Click again: styled -> skeleton (round trip restores the exact state).
  btn.listeners.click[0]();
  assert.equal(btn.textContent, "Vista UI: Esqueleto");
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.equal(status.textContent, UI.uiViewControls(fixture, "skeleton").status);

  // View-only: neither the stored scene nor the served scene JSON is written.
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.equal(JSON.stringify(servedSceneRef()), snapshot);
});

// --- S4 (R3-002): the rendering path — styled mode changes what is DRAWN ------
//
// The fake-DOM boot harness records every canvas 2D operation (property sets
// + method calls). These assertions prove the styled mode actually changes
// the drawn output and that the painted visuals come from the pure
// layoutUiSkeleton model of each mode — closing the rendering-path proof
// without substring assertions over app.js source text.

function drawnFills(calls) {
  return calls.filter((c) => c.op === "set" && c.prop === "fillStyle").map((c) => c.value);
}

function drawnTexts(calls) {
  return calls.filter((c) => c.op === "call" && c.method === "fillText").map((c) => c.args[0]);
}

test("app.js draws through the layoutUiSkeleton model: styled mode changes what is drawn vs skeleton (recorded fake-DOM ctx)", async () => {
  const UI = loadUiView();
  const fixture = uiSceneFixture();
  const { elements } = bootViewerApp(fixture);
  await settle();

  const stage = elements["stage"];
  stage.getContext("2d"); // the stable fake context app.js draws through
  const calls = stage.__ctx.recorder.reads();
  assert.ok(Array.isArray(calls) && calls.length > 0,
    "the stage canvas must record drawing calls");

  // Boot draw (skeleton mode): everything recorded up to here.
  const skeletonCalls = calls.slice();
  const skeletonFills = drawnFills(skeletonCalls);
  const skeletonTexts = drawnTexts(skeletonCalls);

  // Toggle to styled: capture the new draw segment produced by the click.
  const btn = elements["btn-ui-mode"];
  const before = calls.length;
  btn.listeners.click[0]();
  const styledCalls = calls.slice(before);
  const styledFills = drawnFills(styledCalls);
  const styledTexts = drawnTexts(styledCalls);

  // The drawn output actually changes between the two modes.
  assert.notDeepEqual(skeletonCalls, styledCalls,
    "styled mode must change what is drawn, not only the control state");

  // The painted visuals come from the pure layoutUiSkeleton model of each
  // mode: every box fill of the model appears as a recorded fillStyle.
  const skeletonModel = UI.uiSkeletonView(fixture, "skeleton", layoutUiSkeleton).model;
  const styledModel = UI.uiSkeletonView(fixture, "styled", layoutUiSkeleton).model;
  assert.ok(skeletonModel.boxes.length > 0 && styledModel.boxes.length > 0);
  for (const box of skeletonModel.boxes) {
    assert.ok(skeletonFills.includes(box.fill),
      "skeleton draw must paint the skeleton model's box fill " + box.fill);
  }
  for (const box of styledModel.boxes) {
    assert.ok(styledFills.includes(box.fill),
      "styled draw must paint the styled model's box fill " + box.fill);
  }

  // The styled header override (#ABCDEF) is painted ONLY in styled mode;
  // the skeleton wireframe default (#0D1B2E) is painted in skeleton mode
  // (boxes without a stored ui_boxes entry keep the wireframe default in
  // styled mode too — the model-driven assertions above cover that).
  assert.ok(styledFills.includes("#ABCDEF"), "styled draw must paint the ui_boxes override");
  assert.ok(!skeletonFills.includes("#ABCDEF"), "skeleton draw must ignore the ui_boxes override");
  assert.ok(skeletonFills.includes("#0D1B2E"), "skeleton draw must paint the wireframe default");

  // The drawn legend announces the active mode (view state in the output).
  assert.ok(skeletonTexts.includes("FATHOM · UI skeleton — esqueleto"),
    "the skeleton draw must announce the skeleton mode");
  assert.ok(styledTexts.includes("FATHOM · UI skeleton — estilo"),
    "the styled draw must announce the styled mode");
});

test("app.js keeps the view toggle disabled for scenes without ui_surfaces (click is a no-op)", async () => {
  const elementScene = elementSceneFixture();
  const snapshot = JSON.stringify(elementScene);
  const { elements, servedSceneRef } = bootViewerApp(elementScene);
  await settle();

  const btn = elements["btn-ui-mode"];
  const status = elements["status"];
  assert.equal(btn.disabled, true, "the toggle must stay disabled without ui_surfaces");
  assert.equal(btn.textContent, "Vista UI: Esqueleto");
  assert.equal(btn.getAttribute("aria-pressed"), "false");

  // A click on the disabled toggle changes nothing (no mode switch, no status).
  const statusBefore = status.textContent;
  btn.listeners.click[0]();
  assert.equal(btn.textContent, "Vista UI: Esqueleto");
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  assert.equal(status.textContent, statusBefore);
  assert.equal(JSON.stringify(elementScene), snapshot);
  assert.equal(JSON.stringify(servedSceneRef()), snapshot);
});

// --- S4 (R3-004): the global-only load contract, pinned ----------------------

test("ui-view.mjs is a global-only classic script: no named exports, sandbox load attaches the global", async () => {
  // Dynamic ESM import of the same file produces NO named exports — the
  // module surface is the global alone.
  const ns = await import(new URL("../ui-view.mjs", import.meta.url).href);
  assert.deepEqual(Object.keys(ns), [], "dynamic import must not produce named exports");
  assert.equal(Object.getOwnPropertyNames(ns).length, 0, "the module namespace must stay empty");

  // Loaded as a classic script in a fresh sandbox (no module/exports in
  // scope), it attaches globalThis.FathomUiView with the full pure API.
  const text = readFileSync(join(workspaceDir, "ui-view.mjs"), "utf8");
  const sandbox = {};
  runInNewContext(text, sandbox);
  assert.ok(sandbox.FathomUiView, "the classic script must attach globalThis.FathomUiView");
  assert.equal(sandbox.module, undefined, "the sandbox must not need a CommonJS module");
  assert.equal(sandbox.exports, undefined, "the sandbox must not need a CommonJS exports");
  for (const name of [
    "hasUiSurfaces", "normalizeUiViewMode", "toggleUiViewMode",
    "uiSkeletonView", "uiViewModeLabel", "uiViewControls", "applyUiViewControls",
  ]) {
    assert.equal(typeof sandbox.FathomUiView[name], "function",
      "FathomUiView." + name + " must be exposed on the global");
  }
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
  // S3 (R3-003): the app.js wiring is no longer substring-proved — the
  // observable control wiring is pinned behaviorally by the fake-DOM tests
  // above (bootViewerApp), not by source-text presence checks.
  const helper = readFileSync(join(workspaceDir, "ui-view.mjs"), "utf8");
  assert.ok(helper.includes("Esqueleto") && helper.includes("Estilo"), "the helper must label both view modes");
});
