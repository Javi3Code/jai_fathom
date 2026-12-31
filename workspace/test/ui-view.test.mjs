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

/**
 * Focus log (ADR 0015 design gates): every fake element focus() call is
 * recorded here so the "focus restored on close" gate is observable — the
 * suite resets it at each bootViewerApp() and asserts the restored opener.
 */
const focusLog = [];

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
  const element = {
    id,
    tagName: "DIV",
    disabled: false,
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
    focus() { focusLog.push(this.id || "<" + this.tagName + ">"); },
    // One stable fake context per element (app.js grabs it once at boot);
    // its recorded operations are readable via the element's ctx recorder
    // (this.__ctx.recorder).
    getContext() { if (!this.__ctx) this.__ctx = makeFakeCtx(); return this.__ctx.ctx; },
    classList: { add() {}, remove() {} },
  };
  // Real-DOM textContent semantics: assigning replaces the children (the
  // empty-string clear is what the render* functions rely on); the text
  // itself is readable back.
  let text = "";
  Object.defineProperty(element, "textContent", {
    get() { return text; },
    set(value) {
      text = value === "" || value == null ? "" : String(value);
      element.children.length = 0;
    },
  });
  return element;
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
  focusLog.length = 0;
  const elements = {};
  const docListeners = {};
  const document = {
    getElementById(id) {
      if (!elements[id]) elements[id] = makeFakeElement(id);
      return elements[id];
    },
    createElement(tag) { return makeFakeElement(tag); },
    createTextNode(text) { return { nodeType: 3, text }; },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    activeElement: null,
    docListeners,
  };
  let servedScene = null;
  function fakeFetch(url, opts) {
    let body;
    if (opts && opts.method === "POST" && url === "/api/proposals") {
      // The proposal write path (ADR 0005): the bridge creates a PENDING
      // candidate — the fake returns its id so the viewer's two-keystroke
      // accept/promotion flow is observable.
      body = { proposal_id: "prop:fake-1" };
    } else if (url === "/api/spaces") {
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
  return { elements, servedSceneRef: () => servedScene, doc: document, docListeners };
}

/**
 * Dispatch a keydown through the recorded document listeners (the app's
 * global shortcuts), in registration order — the fake-DOM equivalent of a
 * real key press reaching the shell.
 */
function fireDocumentKey(doc, key, opts) {
  const event = Object.assign({
    key,
    metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    target: null,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
  }, opts || {});
  for (const fn of doc.docListeners.keydown || []) fn(event);
  return event;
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

// --- ADR 0015 (T4/S5): the two-keystroke interaction contract ----------------
//
// The pure half of the ⌘K front door / two-keystroke model / searchable `?`
// cheatsheet / inline→session promotion: resolveEnterAction, commandCatalog,
// cheatsheetEntries + searchCheatsheet and the session-draft state helpers.
// The observable half (the real app.js booted over the fake DOM) is pinned
// below: the palette front door, the Enter two-keystroke behavior, the `?`
// cheatsheet with focus restored on close, and the inline→session promotion.

/** ADR 0015: the Enter resolution of the two-keystroke model. */
test("resolveEnterAction: Enter = primary action on a selected element, select otherwise (two-keystroke model)", () => {
  const UI = loadUiView();
  // No scene loaded -> nothing happens (deterministic, total).
  assert.deepEqual(UI.resolveEnterAction({ sceneReady: false, hasSelection: true, focusedSelected: true }),
    { action: "none", reason: "no-scene" });
  assert.deepEqual(UI.resolveEnterAction(null), { action: "none", reason: "no-scene" });
  // shift+Enter stays the additive selection (the previous behavior).
  assert.deepEqual(UI.resolveEnterAction({ sceneReady: true, hasSelection: true, focusedSelected: true, shiftKey: true }),
    { action: "select", reason: "additive" });
  // A selected element under focus -> the PRIMARY action (launch session).
  assert.deepEqual(UI.resolveEnterAction({ sceneReady: true, hasSelection: true, focusedSelected: true }),
    { action: "primary", reason: "selected-element" });
  // A selection exists but the focused node is another one -> select it.
  assert.deepEqual(UI.resolveEnterAction({ sceneReady: true, hasSelection: true, focusedSelected: false }),
    { action: "select", reason: "selection" });
  // Nothing selected -> select the focused node (the previous behavior).
  assert.deepEqual(UI.resolveEnterAction({ sceneReady: true, hasSelection: false, focusedSelected: false }),
    { action: "select", reason: "selection" });
});

/** ADR 0015: the ⌘K palette catalog — primary first (front door), context-aware. */
test("commandCatalog: primary group leads (front door), groups are ordered, enabled flags track context", () => {
  const UI = loadUiView();
  const full = { sceneReady: true, hasSelection: true, pendingCandidate: true, inlineDraft: true };
  const catalog = UI.commandCatalog(full);

  // Every command carries the descriptor shape and a known group.
  assert.ok(Array.isArray(catalog) && catalog.length > 0);
  const groups = new Set(catalog.map((c) => c.group));
  assert.deepEqual([...groups].sort(), ["primary", "secondary", "view"]);
  for (const cmd of catalog) {
    assert.equal(typeof cmd.id, "string");
    assert.ok(cmd.id.length > 0);
    assert.equal(typeof cmd.label, "string");
    assert.ok(cmd.label.length > 0);
    assert.equal(typeof cmd.keywords, "string");
    assert.equal(typeof cmd.enabled, "boolean");
    assert.ok(["primary", "secondary", "view"].includes(cmd.group));
  }
  // Ids are unique (the palette keys its commands by id).
  const ids = catalog.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "command ids must be unique");

  // Group ordering: every primary command precedes every secondary, which
  // precedes every view command — the primary action is the front door.
  const rank = { primary: 0, secondary: 1, view: 2 };
  for (let i = 1; i < catalog.length; i += 1) {
    assert.ok(rank[catalog[i - 1].group] <= rank[catalog[i].group],
      "groups must be ordered primary -> secondary -> view");
  }
  // The primary action is the FIRST command of the catalog.
  assert.equal(catalog[0].id, "session");
  assert.equal(catalog[0].group, "primary");
  assert.equal(catalog[0].enabled, true);

  // Context-aware enabled flags.
  const byId = Object.fromEntries(catalog.map((c) => [c.id, c]));
  assert.equal(byId.session.enabled, true, "session needs scene + selection");
  assert.equal(byId.promote.enabled, true, "promote needs an inline draft");
  assert.equal(byId.accept.enabled, true);
  assert.equal(byId.modify.enabled, true);
  assert.equal(byId.reject.enabled, true);
  assert.equal(byId.dismiss.enabled, true);
  assert.equal(byId.cheatsheet.enabled, true, "the cheatsheet is always available");

  // No scene: only the cheatsheet stays enabled.
  const empty = UI.commandCatalog({ sceneReady: false, hasSelection: false, pendingCandidate: false, inlineDraft: false });
  for (const cmd of empty) {
    assert.equal(cmd.enabled, cmd.id === "cheatsheet",
      "with no scene only the cheatsheet is enabled (got " + cmd.id + ")");
  }
  // Scene without selection/pending/draft: the selection-gated commands drop.
  const noSel = UI.commandCatalog({ sceneReady: true, hasSelection: false, pendingCandidate: false, inlineDraft: false });
  const noSelById = Object.fromEntries(noSel.map((c) => [c.id, c]));
  assert.equal(noSelById.session.enabled, false);
  assert.equal(noSelById.promote.enabled, false);
  assert.equal(noSelById.context.enabled, false);
  assert.equal(noSelById.accept.enabled, false);
  assert.equal(noSelById.prompt.enabled, true);
  assert.equal(noSelById.fit.enabled, true);
  // Pending candidate only: the decision commands come back.
  const pending = UI.commandCatalog({ sceneReady: true, hasSelection: false, pendingCandidate: true, inlineDraft: false });
  const pendingById = Object.fromEntries(pending.map((c) => [c.id, c]));
  assert.equal(pendingById.accept.enabled, true);
  assert.equal(pendingById.session.enabled, false);
  // Inline draft only: promote comes back.
  const draft = UI.commandCatalog({ sceneReady: true, hasSelection: false, pendingCandidate: false, inlineDraft: true });
  assert.equal(Object.fromEntries(draft.map((c) => [c.id, c])).promote.enabled, true);

  // Deterministic + pure: the same context yields the identical catalog.
  assert.deepEqual(UI.commandCatalog(full), catalog);
  assert.deepEqual(UI.commandCatalog(full), UI.commandCatalog(full));
  // A missing context is total (nothing enabled but the cheatsheet).
  assert.deepEqual(UI.commandCatalog(), empty);
});

/** ADR 0015: the `?` cheatsheet is a searchable, total listing. */
test("cheatsheetEntries + searchCheatsheet: searchable, case-insensitive, total on empty/invalid queries", () => {
  const UI = loadUiView();
  const entries = UI.cheatsheetEntries();
  assert.ok(Array.isArray(entries) && entries.length > 0);
  const keys = new Set();
  for (const entry of entries) {
    assert.equal(typeof entry.keys, "string");
    assert.ok(entry.keys.length > 0);
    assert.equal(typeof entry.label, "string");
    assert.ok(entry.label.length > 0);
    assert.equal(typeof entry.group, "string");
    assert.ok(!keys.has(entry.keys), "cheatsheet keys must be unique");
    keys.add(entry.keys);
  }
  // The contract's own shortcuts are discoverable.
  const allKeys = entries.map((e) => e.keys).join(" ");
  assert.ok(allKeys.includes("⌘K"), "the palette shortcut must be listed");
  assert.ok(allKeys.includes("⏎"), "the primary-action shortcut must be listed");
  assert.ok(allKeys.includes("?"), "the cheatsheet shortcut must be listed");
  assert.ok(allKeys.includes("P"), "the promotion shortcut must be listed");

  // Empty / blank / non-string queries return the full listing (total).
  assert.deepEqual(UI.searchCheatsheet(""), entries);
  assert.deepEqual(UI.searchCheatsheet("   "), entries);
  assert.deepEqual(UI.searchCheatsheet(null), entries);
  assert.deepEqual(UI.searchCheatsheet(undefined), entries);
  assert.deepEqual(UI.searchCheatsheet(42), entries);

  // Substring search over keys + label + group, case-insensitive.
  const paletteHits = UI.searchCheatsheet("⌘K");
  assert.ok(paletteHits.length >= 1);
  assert.ok(paletteHits.every((e) => (e.keys + e.label + e.group).toLowerCase().includes("⌘k")));
  const sessionHits = UI.searchCheatsheet("sesión");
  assert.ok(sessionHits.length >= 1, "the session entries must be findable by 'sesión'");
  const upperHits = UI.searchCheatsheet("CHEATSHEET");
  assert.ok(upperHits.length >= 1, "search is case-insensitive");
  assert.deepEqual(upperHits, UI.searchCheatsheet("cheatsheet"));
  // No match -> empty listing (never throws, never returns everything).
  assert.deepEqual(UI.searchCheatsheet("zzz-no-such-entry"), []);
});

/** ADR 0015: inline→session promotion state — immutable, deterministic, total. */
test("createSessionDraft/promoteSessionDraft: immutable inline→session state with deterministic ids", () => {
  const UI = loadUiView();
  // A session draft (the primary action) and an inline draft (a prompt).
  const a = UI.createSessionDraft([], { scope: "A", source: "enter" }, "session");
  assert.deepEqual(a, [{ draft_id: "sdraft:1", scope: "A", source: "enter", state: "session" }]);
  const b = UI.createSessionDraft(a, { scope: "B", source: "prompt", prompt: "idea: B" }, "inline");
  assert.equal(b.length, 2);
  assert.equal(b[1].draft_id, "sdraft:2", "ids are deterministic by position");
  assert.equal(b[1].state, "inline");
  assert.equal(b[1].prompt, "idea: B");

  // Unknown states normalize to "session" (deterministic, total).
  const c = UI.createSessionDraft([], { scope: "C", source: "enter" }, "bogus");
  assert.equal(c[0].state, "session");
  // A non-array drafts argument is treated as empty (total).
  const d = UI.createSessionDraft(null, { scope: "D" }, "inline");
  assert.deepEqual(d, [{ draft_id: "sdraft:1", scope: "D", source: "viewer", state: "inline" }]);
  // A missing entry is total (empty scope/source defaults).
  const e = UI.createSessionDraft([], null, "session");
  assert.deepEqual(e, [{ draft_id: "sdraft:1", scope: "", source: "viewer", state: "session" }]);

  // Immutability: the input arrays are never mutated.
  const frozenA = deepFreeze(structuredClone(a));
  const frozenB = deepFreeze(structuredClone(b));
  const promoted = UI.promoteSessionDraft(frozenB, "sdraft:2");
  assert.equal(JSON.stringify(frozenA), JSON.stringify(a));
  assert.equal(JSON.stringify(frozenB), JSON.stringify(b));
  assert.equal(promoted[1].state, "session", "promotion flips inline -> session");
  assert.equal(promoted[0].state, "session", "the other draft is untouched");
  assert.equal(promoted[1].draft_id, "sdraft:2");
  assert.equal(promoted[1].prompt, "idea: B", "the prompt travels with the draft");
  assert.notEqual(promoted, frozenB, "promotion returns a new array");

  // Total on unknown ids and non-arrays: the listing comes back unchanged.
  assert.deepEqual(UI.promoteSessionDraft(frozenB, "sdraft:999"), JSON.parse(JSON.stringify(b)));
  assert.deepEqual(UI.promoteSessionDraft(null, "sdraft:1"), []);
  // Promoting an already-promoted draft is a no-op (idempotent state).
  const twice = UI.promoteSessionDraft(UI.promoteSessionDraft(frozenB, "sdraft:2"), "sdraft:2");
  assert.equal(twice[1].state, "session");
});

// --- ADR 0015 (T4/S5): the observable wiring, proved with the fake DOM -------
//
// The real app.js booted over the fake DOM: the ⌘K palette front door, the
// Enter two-keystroke model (with the previous selection behavior preserved),
// the searchable `?` cheatsheet with focus restored on close, and the
// inline→session promotion — all through the fake elements, never by
// substring proofs of app.js source text.

test("app.js wires the ⌘K palette as the front door: the primary command leads, the catalog is context-aware", async () => {
  const UI = loadUiView();
  const fixture = elementSceneFixture();
  const { elements } = bootViewerApp(fixture);
  await settle();

  const palette = elements["palette"];
  assert.ok(palette, "app.js must query the fg-palette element");
  assert.ok(Array.isArray(palette.commands) && palette.commands.length > 0,
    "app.js must populate the palette with the command catalog");

  // The front door: the primary action (launch session) is the FIRST command.
  assert.equal(palette.commands[0].id, "session");
  assert.equal(typeof palette.commands[0].run, "function");
  // The secondary panel + view commands are all present, in catalog order.
  const ids = palette.commands.map((c) => c.id);
  for (const id of ["session", "promote", "prompt", "context", "accept", "fit", "semantic", "clear", "cheatsheet"]) {
    assert.ok(ids.includes(id), "the palette must carry the '" + id + "' command");
  }
  assert.ok(ids.indexOf("session") < ids.indexOf("promote"), "primary leads the secondary panel");
  assert.ok(ids.indexOf("promote") < ids.indexOf("fit"), "secondary precedes the view commands");
  for (const cmd of palette.commands) {
    assert.equal(typeof cmd.run, "function", "every palette command must carry a run");
    assert.equal(typeof cmd.label, "string");
  }

  // The catalog tracks context: with a selection the session command stays
  // first after a refresh (the palette is re-wired on state changes).
  const canvas = elements["stage"];
  canvas.listeners.keydown[0]({ key: "ArrowRight", target: canvas, preventDefault() {} });
  canvas.listeners.keydown[0]({ key: "Enter", target: canvas, preventDefault() {} });
  assert.equal(palette.commands[0].id, "session", "the front door survives a selection change");
});

test("app.js two-keystroke Enter: first Enter selects, second Enter launches the primary action; shift+Enter and Escape keep the previous behavior", async () => {
  const UI = loadUiView();
  const fixture = elementSceneFixture();
  const snapshot = JSON.stringify(fixture);
  const { elements, servedSceneRef } = bootViewerApp(fixture);
  await settle();

  const canvas = elements["stage"];
  const status = elements["status"];
  const harness = elements["harness-body"];
  // Session entries are the .rel rows renderDrafts() appends; the "Sin
  // sesiones" hint (a <p class="hint">) is not a session.
  const sessionEntries = () => harness.children.filter((c) => c.className === "rel");
  const key = (k, opts) => canvas.listeners.keydown[0](Object.assign({
    key: k, target: canvas, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    preventDefault() {},
  }, opts || {}));

  // Focus the only node, then Enter #1: SELECT (the previous behavior).
  key("ArrowRight");
  assert.ok(status.textContent.startsWith("Focused:"), "arrow keys focus a node");
  key("Enter");
  assert.ok(status.textContent.startsWith("Selected:"),
    "Enter on an unselected focused node selects it (previous behavior preserved)");
  assert.equal(sessionEntries().length, 0, "selecting must not launch a session");

  // Enter #2 on the now-selected element: the PRIMARY action (ADR 0015).
  key("Enter");
  assert.ok(status.textContent.toLowerCase().includes("sesión de harness"),
    "Enter on a selected element launches the primary action");
  assert.equal(sessionEntries().length, 1, "the primary action lands a session draft in the panel");

  // shift+Enter stays the additive selection (previous behavior preserved).
  key("Enter", { shiftKey: true });
  assert.ok(status.textContent.startsWith("Removed from selection:"),
    "shift+Enter keeps the additive toggle behavior");

  // Enter with nothing selected selects again (previous behavior preserved).
  key("Enter");
  assert.ok(status.textContent.startsWith("Selected:"), "Enter selects when nothing is selected");

  // Escape clears the selection (previous behavior preserved).
  key("Escape");
  assert.equal(status.textContent, "Selection cleared.");

  // View-only: the scene is never written by any of these keystrokes.
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.equal(JSON.stringify(servedSceneRef()), snapshot);
});

test("app.js `?` opens the searchable cheatsheet and restores focus on close (design gates)", async () => {
  const UI = loadUiView();
  const fixture = elementSceneFixture();
  const { elements, doc } = bootViewerApp(fixture);
  await settle();

  const cheatsheet = elements["cheatsheet"];
  const csInput = elements["cs-input"];
  const csList = elements["cs-list"];
  assert.ok(cheatsheet && csInput && csList, "index.html must carry the cheatsheet surface");
  assert.equal(cheatsheet.hidden, true, "the cheatsheet starts closed");

  // `?` opens it: the opener is recorded and the search input takes focus
  // (visible focus on the search field).
  doc.activeElement = elements["stage"];
  const opened = fireDocumentKey(doc, "?");
  assert.equal(opened.defaultPrevented, true, "`?` is consumed by the cheatsheet");
  assert.equal(cheatsheet.hidden, false, "`?` opens the cheatsheet");
  assert.ok(focusLog.includes("cs-input"), "opening focuses the search input");

  // Searchable: the listing follows the query through the pure helper.
  csInput.value = "sesión";
  csInput.listeners.input[0]({ target: csInput });
  const sessionCount = UI.searchCheatsheet("sesión").length;
  assert.ok(sessionCount > 0);
  assert.equal(csList.children.length, sessionCount, "the listing matches the pure search");
  csInput.value = "zzz-no-such-entry";
  csInput.listeners.input[0]({ target: csInput });
  assert.equal(csList.children.length, 1, "no match renders the empty state");
  assert.equal(csList.children[0].textContent, "Sin resultados");

  // Escape closes it and RESTORES focus to the opener (design gate).
  focusLog.length = 0;
  csInput.listeners.keydown[0]({ key: "Escape", target: csInput, preventDefault() {} });
  assert.equal(cheatsheet.hidden, true, "Escape closes the cheatsheet");
  assert.ok(focusLog.includes("stage"), "focus is restored to the opener on close");

  // `?` again reopens (toggle), and the close button also closes + restores.
  fireDocumentKey(doc, "?");
  assert.equal(cheatsheet.hidden, false);
  elements["cs-close"].listeners.click[0]({ target: elements["cs-close"] });
  assert.equal(cheatsheet.hidden, true, "the close button closes the cheatsheet");
  assert.ok(focusLog.includes("stage"), "the close button restores focus too");
});

test("app.js inline→session promotion: a submitted prompt lands as an inline draft; P promotes it to the session panel", async () => {
  const UI = loadUiView();
  const fixture = elementSceneFixture();
  const snapshot = JSON.stringify(fixture);
  const { elements, servedSceneRef, doc } = bootViewerApp(fixture);
  await settle();

  const pbInput = elements["pb-input"];
  const pbDraft = elements["pb-draft"];
  const harness = elements["harness-body"];
  const status = elements["status"];
  // Session entries are the .rel rows renderDrafts() appends; the "Sin
  // sesiones" hint (a <p class="hint">) is not a session.
  const sessionEntries = () => harness.children.filter((c) => c.className === "rel");
  assert.ok(pbDraft, "index.html must carry the inline draft chip");
  assert.equal(pbDraft.hidden, true, "no inline draft before a prompt");

  // Submit a prompt through the write path (record-only, ADR 0005): the
  // quick draft appears INLINE above the prompt bar.
  pbInput.value = "idea: prototipo de promoción";
  pbInput.listeners.keydown[0]({
    key: "Enter", target: pbInput, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    preventDefault() {},
  });
  await settle();
  assert.equal(pbDraft.hidden, false, "the submitted prompt lands as an inline draft");
  assert.ok(pbDraft.textContent.includes("prototipo de promoción"),
    "the inline draft shows the prompt text");
  assert.equal(sessionEntries().length, 0, "an inline draft is not a session yet");

  // P promotes the inline draft to the harness session panel.
  fireDocumentKey(doc, "p", { target: elements["stage"] });
  assert.equal(pbDraft.hidden, true, "promotion clears the inline draft");
  assert.equal(sessionEntries().length, 1, "the draft is promoted to the session panel");
  assert.ok(status.textContent.includes("promovido"), "promotion is announced");

  // P again with no inline draft: a no-op with a guiding status.
  const statusAfterPromote = status.textContent;
  fireDocumentKey(doc, "p", { target: elements["stage"] });
  assert.equal(sessionEntries().length, 1, "no draft is invented");
  assert.ok(status.textContent.includes("No hay borrador inline"),
    "promoting without a draft guides the user");
  assert.notEqual(status.textContent, statusAfterPromote);

  // P is ignored while typing in a field (the shortcut guard).
  pbInput.value = "otra idea";
  fireDocumentKey(doc, "p", { target: pbInput });
  assert.equal(sessionEntries().length, 1, "P inside a text field never promotes");

  // Read-only: the promotion flow never writes the scene.
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.equal(JSON.stringify(servedSceneRef()), snapshot);
});

// --- S2 (R3-scope-title-sentinel-collision): the no-scope case is structural --
//
// A node titled exactly «sin alcance» is valid baseline scene input: the
// scope chip must distinguish the no-scope placeholder from a selected scope
// STRUCTURALLY (the sentinel is null, never a title-colliding string), so a
// sentinel-titled node keeps the "→ " prefix and the "chip scope" accent.

/** A scene whose first node is titled exactly «sin alcance» (the sentinel). */
function scopeSentinelSceneFixture() {
  return {
    scene_id: "scn:scope-sentinel",
    schema_version: "0.7.0",
    space_id: "page:fathom",
    visual_layer: { elements: {} },
    semantic_layer: {
      nodes: [
        { id: "el:1", category: "nodes", semantic_type: "concept", title: "sin alcance", key: "S1" },
        { id: "el:2", category: "nodes", semantic_type: "concept", title: "Normal", key: "N1" },
      ],
      edges: [],
      relations: [],
    },
  };
}

test("app.js scope chip: a node titled «sin alcance» keeps the → prefix and the scope accent (structural no-scope)", async () => {
  const fixture = scopeSentinelSceneFixture();
  const snapshot = JSON.stringify(fixture);
  const { elements, servedSceneRef } = bootViewerApp(fixture);
  await settle();

  const pbScope = elements["pb-scope"];
  const pbHand = elements["pb-hand"];
  const canvas = elements["stage"];
  assert.ok(pbScope, "index.html must carry the prompt scope chip");
  const key = (k, opts) => canvas.listeners.keydown[0](Object.assign({
    key: k, target: canvas, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    preventDefault() {},
  }, opts || {}));

  // No scope: the placeholder branch — plain «sin alcance», no prefix, no accent.
  assert.equal(pbScope.textContent, "sin alcance");
  assert.equal(pbScope.className, "chip");
  assert.equal(pbHand.getAttribute("aria-pressed"), "false");

  // Select the node titled «sin alcance»: a VALID selected scope — the chip
  // must keep the "→ " prefix and the "chip scope" accent (the collision fix).
  key("ArrowRight");
  key("Enter");
  assert.equal(pbScope.textContent, "→ sin alcance",
    "a node titled «sin alcance» renders as a selected scope, not the placeholder");
  assert.equal(pbScope.className, "chip scope");

  // A normal title keeps the same selected-scope rendering (previous behavior).
  key("ArrowRight");
  key("Enter");
  assert.equal(pbScope.textContent, "→ Normal");
  assert.equal(pbScope.className, "chip scope");

  // The hand-anchored (pinned) branch over the sentinel title: the pinned
  // scope keeps the prefix + accent too, and unpinning falls back to the
  // live selection (still the sentinel-titled node -> still a selected scope).
  key("ArrowRight"); // focus wraps to the sentinel node again
  key("Enter");      // select it (replaces the previous selection)
  pbHand.listeners.click[0]({ target: pbHand });
  assert.equal(pbHand.getAttribute("aria-pressed"), "true");
  assert.equal(pbScope.textContent, "→ sin alcance");
  assert.equal(pbScope.className, "chip scope");
  pbHand.listeners.click[0]({ target: pbHand });
  assert.equal(pbHand.getAttribute("aria-pressed"), "false");
  assert.equal(pbScope.textContent, "→ sin alcance", "unpinning keeps the live selection scope");
  assert.equal(pbScope.className, "chip scope");

  // View-only: the scene is never written.
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.equal(JSON.stringify(servedSceneRef()), snapshot);
});

// --- S8 (R3-scope-null-draft-side-effect): the draft scope keeps the baseline --
//
// scopeTitle() returns the structural null for the no-scope case (S2) — that
// null is strictly for the scope chip. The ADR 0015 session drafts keep the
// BASELINE scope text («sin alcance» when there is no selection): the null
// must not leak into the draft's `scope` field (createSessionDraft would
// normalize it to ""), and the harness row renders the draft scope field
// directly — the single source of truth, no masking fallback.

test("app.js prompt submission with no selection: the draft scope keeps the baseline «sin alcance» (the structural null stays chip-only)", async () => {
  const fixture = elementSceneFixture();
  const snapshot = JSON.stringify(fixture);
  const { elements, servedSceneRef, doc } = bootViewerApp(fixture);
  await settle();

  const pbInput = elements["pb-input"];
  const pbScope = elements["pb-scope"];
  const harness = elements["harness-body"];
  const sessionEntries = () => harness.children.filter((c) => c.className === "rel");

  // No selection: the chip shows the structural no-scope placeholder.
  assert.equal(pbScope.textContent, "sin alcance");
  assert.equal(pbScope.className, "chip");

  // Submit a prompt with NOTHING selected (the no-scope prompt path).
  pbInput.value = "idea: sin selección";
  pbInput.listeners.keydown[0]({
    key: "Enter", target: pbInput, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    preventDefault() {},
  });
  await settle();

  // Promote the inline draft to the harness session panel.
  fireDocumentKey(doc, "p", { target: elements["stage"] });
  assert.equal(sessionEntries().length, 1, "the promoted draft lands in the harness panel");

  // Pin the draft scope: the harness row renders the draft's scope field
  // directly — the baseline «sin alcance» text, never the empty string the
  // structural null would normalize to.
  const row = sessionEntries()[0];
  assert.equal(row.children[1].text, "sin alcance — «idea: sin selección»",
    "the no-selection prompt draft keeps the baseline scope text");

  // The chip is untouched by the draft flow: still the structural placeholder.
  assert.equal(pbScope.textContent, "sin alcance");
  assert.equal(pbScope.className, "chip");

  // View-only: the scene is never written.
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.equal(JSON.stringify(servedSceneRef()), snapshot);
});

// --- S3 (R4-cheatsheet-escape-scope): Escape from any focus + palette focus --
//
// The modal cheatsheet must be dismissable with Escape from ANY focus while
// it is open (the search input is not the only focusable surface), and
// opening it from the ⌘K palette command runner must leave the search input
// focused — surviving the palette component's opener-restore after run().

test("app.js cheatsheet: Escape closes the modal from ANY focus while open, and opening from the palette focuses the search input", async () => {
  const fixture = elementSceneFixture();
  const { elements, doc } = bootViewerApp(fixture);
  await settle();

  const cheatsheet = elements["cheatsheet"];
  const stage = elements["stage"];
  const status = elements["status"];

  // Open via `?` with the canvas as the opener.
  doc.activeElement = stage;
  focusLog.length = 0;
  fireDocumentKey(doc, "?");
  assert.equal(cheatsheet.hidden, false, "`?` opens the cheatsheet");
  assert.ok(focusLog.includes("cs-input"), "opening focuses the search input");

  // Focus leaves the input (clicking a listed row leaves focus off the
  // input): Escape from ANY other focus must still close the modal and
  // restore focus to the opener (design gate).
  doc.activeElement = stage;
  focusLog.length = 0;
  const esc = fireDocumentKey(doc, "Escape", { target: stage });
  assert.equal(esc.defaultPrevented, true, "Escape is consumed while the cheatsheet is open");
  assert.equal(cheatsheet.hidden, true, "Escape closes the cheatsheet from any focus");
  assert.ok(focusLog.includes("stage"), "focus is restored to the opener on close");

  // While closed, Escape is NOT owned by the cheatsheet: the canvas keeps
  // its previous behavior (clear selection).
  fireDocumentKey(doc, "Escape", { target: stage });
  stage.listeners.keydown[0]({ key: "Escape", target: stage, preventDefault() {} });
  assert.equal(status.textContent, "Selection cleared.");
  assert.equal(cheatsheet.hidden, true, "Escape on the closed cheatsheet changes nothing");

  // Opening from the ⌘K palette command runner focuses the search input —
  // and survives the palette component's opener-restore: fg-palette._runActive
  // calls run() and then close(), and close() refocuses the opener
  // (ui/components.js contract). The deferred re-focus must win over that steal.
  const cmd = elements["palette"].commands.find((c) => c.id === "cheatsheet");
  assert.ok(cmd, "the palette must carry the cheatsheet command");
  doc.activeElement = stage;
  focusLog.length = 0;
  cmd.run();
  assert.equal(cheatsheet.hidden, false, "the palette command opens the cheatsheet");
  // Simulate the component's synchronous close() opener-restore (the steal).
  stage.focus();
  await settle();
  assert.equal(focusLog[focusLog.length - 1], "cs-input",
    "the search input keeps focus even after the palette restores its opener");

  // And the modal closes from that focus too (Escape from any focus).
  focusLog.length = 0;
  fireDocumentKey(doc, "Escape", { target: stage });
  assert.equal(cheatsheet.hidden, true, "Escape closes the cheatsheet opened from the palette");
  assert.ok(focusLog.includes("stage"), "focus is restored to the opener");
});

// --- S4 (R4-unbounded-session-drafts): bounded session drafts ---------------
//
// The session drafts are bounded by an explicit cap with deterministic
// eviction (the oldest drafts go first), so a long keyboard session grows
// neither the array nor the harness panel without bound; the ids stay unique
// and deterministic (createSessionDraft derives them by position).

/**
 * A plain element scene with `count` nodes (titles N01..Ncount, keys K01..).
 * The renderer orders nodes by element id (render.js placeables.sort), so the
 * ids are zero-padded: the model/focus order then matches the fixture order
 * deterministically (lexicographic on unpadded ids would interleave N1, N10…).
 */
function multiNodeSceneFixture(count) {
  const nodes = [];
  for (let i = 1; i <= count; i += 1) {
    const n = String(i).padStart(2, "0");
    nodes.push({
      id: "el:" + n, category: "nodes", semantic_type: "concept",
      title: "N" + n, key: "K" + n,
    });
  }
  return {
    scene_id: "scn:multi-node",
    schema_version: "0.7.0",
    space_id: "page:fathom",
    visual_layer: { elements: {} },
    semantic_layer: { nodes, edges: [], relations: [] },
  };
}

test("app.js session drafts are bounded: explicit cap, oldest-first eviction, unique deterministic ids", async () => {
  const CAP = 20; // the explicit bound pinned by app.js (SESSION_DRAFTS_MAX)
  const fixture = multiNodeSceneFixture(CAP + 1);
  const snapshot = JSON.stringify(fixture);
  const { elements, servedSceneRef } = bootViewerApp(fixture);
  await settle();

  const canvas = elements["stage"];
  const harness = elements["harness-body"];
  const sessionEntries = () => harness.children.filter((c) => c.className === "rel");
  const key = (k, opts) => canvas.listeners.keydown[0](Object.assign({
    key: k, target: canvas, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
    preventDefault() {},
  }, opts || {}));
  // A session row is [span.kind "sdraft:N · …", textNode scope]; the scope
  // text carries the launched node's description ("K2 — N2 (concept)").
  const rowScopes = () => sessionEntries().map((row) =>
    (row.children[1] && row.children[1].text) || "");
  const rowIds = () => sessionEntries().map((row) => row.children[0].textContent.split(" · ")[0]);
  const launch = () => { key("ArrowRight"); key("Enter"); key("Enter"); };

  const status = elements["status"];
  // Launch one session draft per node (focus -> select -> Enter launches).
  // Below the cap: no eviction is announced.
  for (let i = 0; i < CAP; i += 1) launch();
  assert.ok(!status.textContent.includes("evictado"),
    "no eviction note while the listing stays within the cap");

  // The (CAP+1)-th launch evicts the oldest draft: the status SURFACES it
  // (S9 R4-silent-draft-eviction — the eviction is never silent).
  launch();
  assert.ok(status.textContent.includes("1 borrador más antiguo evictado"),
    "the first eviction is announced in the status line");
  assert.ok(status.textContent.includes("límite de " + CAP + " drafts"),
    "the eviction note names the explicit cap");

  // The panel is bounded: exactly CAP sessions, never CAP + 1.
  assert.equal(sessionEntries().length, CAP,
    "the harness panel is bounded to the explicit cap");
  // Deterministic eviction — the oldest drafts go first: the first launch
  // (N01) is gone while the newest (N21) survives.
  const scopes = rowScopes();
  assert.ok(!scopes.some((s) => s.includes("N01 (")),
    "the oldest draft (N01) is evicted first");
  assert.ok(scopes.some((s) => s.includes("N21 (")), "the newest draft survives");
  // The ids stay unique and deterministic (position-based, re-indexed after
  // eviction — promoteSessionDraft keys on them).
  assert.deepEqual(rowIds(),
    Array.from({ length: CAP }, (_, i) => "sdraft:" + (i + 1)));

  // One more launch past the cap: the ids never collide (a stale position
  // would duplicate a surviving draft's id) and the eviction stays oldest-first.
  launch(); // focus wraps to N01: select + launch again
  assert.equal(sessionEntries().length, CAP, "the cap holds past the bound");
  assert.ok(status.textContent.includes("1 borrador más antiguo evictado"),
    "every evicting launch announces the eviction");
  const scopes2 = rowScopes();
  assert.ok(!scopes2.some((s) => s.includes("N02 (")),
    "the second-oldest draft (N02) is evicted next");
  assert.ok(scopes2.some((s) => s.includes("N01 (")),
    "the re-launched draft (N01) is kept");
  assert.equal(new Set(rowIds()).size, CAP, "ids stay unique past the bound");

  // View-only: the scene is never written by any of these launches.
  assert.equal(JSON.stringify(fixture), snapshot);
  assert.equal(JSON.stringify(servedSceneRef()), snapshot);
});
