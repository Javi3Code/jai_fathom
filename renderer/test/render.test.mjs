/**
 * FATHOM reference renderer — boundary contract + interaction model tests.
 *
 * Run from the repo root:  node --test renderer/test/
 *
 * The pure part of the contract is DOM-free (no document/window access —
 * these tests run in Node, where any DOM reference would throw), fast and
 * dependency-free (node:test only). The canvas painting half (drawScene)
 * needs a real 2D context and is exercised by demo.html, not here.
 *
 * The interaction model (renderer/interact.js — viewport pan/zoom, hit
 * testing, selection, filter, semantic-layer toggle, undo/redo history) and
 * the SVG export (modelToSvg) are pinned here as PURE functions: every test
 * runs the real public API on frozen inputs and asserts the observable
 * result, so the DOM layer (demo.html) stays a thin wiring shell.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const rendererDir = join(here, "..");

const { layoutScene, modelToSvg } = require(join(rendererDir, "render.js"));

const scene = JSON.parse(readFileSync(join(rendererDir, "sample-scene.json"), "utf8"));

// The interaction model is required lazily inside the tests so a missing
// module fails each interaction test individually (and the boundary tests
// above stay green while the model is being built test-first).
function loadInteract() {
  return require(join(rendererDir, "interact.js"));
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

test("layoutScene is deterministic: the same scene produces a byte-identical model", () => {
  const a = layoutScene(scene);
  const b = layoutScene(scene);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test("layoutScene is pure: a frozen scene lays out without mutation or DOM access", () => {
  const frozen = deepFreeze(structuredClone(scene));
  const model = layoutScene(frozen);
  assert.ok(model.nodes.length > 0, "expected laid-out nodes");
  // Purity proof: the scene is deep-frozen (ESM strict mode throws on any
  // mutation attempt) and this runs in Node, where document/window are
  // undefined (any DOM access would throw).
});

test("RenderModel is renderer-agnostic: two renderers over the same model see the same node/edge sets", () => {
  const model = layoutScene(scene);

  // Renderer A: the minimal id-list consumer.
  const listRenderer = (m) => ({
    nodes: m.nodes.map((n) => n.id).sort(),
    edges: m.edges.map((e) => e.id).sort(),
  });

  // Renderer B: a different consumer (tone statistics) over the SAME model.
  const statsRenderer = (m) => ({
    nodes: m.nodes.map((n) => n.id).sort(),
    edges: m.edges.map((e) => e.id).sort(),
    tones: m.nodes.map((n) => n.tone).sort(),
  });

  const a = listRenderer(model);
  const b = statsRenderer(model);
  assert.deepEqual(a.nodes, b.nodes);
  assert.deepEqual(a.edges, b.edges);
  assert.equal(a.nodes.length, model.nodes.length);
  assert.equal(a.edges.length, model.edges.length);

  // Every edge resolves to a laid-out node (the model is self-contained).
  const ids = new Set(model.nodes.map((n) => n.id));
  for (const e of model.edges) {
    assert.ok(ids.has(e.source), `edge ${e.id} source ${e.source} is not a laid-out node`);
    assert.ok(ids.has(e.target), `edge ${e.id} target ${e.target} is not a laid-out node`);
  }
});

test("model tones follow the FATHOM language: crystal -> amber edge, pending proposal -> amber node", () => {
  const model = layoutScene(scene);
  const crystal = model.edges.find((e) => e.kind === "relation" && e.tone === "amber");
  assert.ok(crystal, "expected at least one amber (crystallized) relation edge");
  const draft = model.edges.find((e) => e.kind === "relation" && e.tone === "cyan");
  assert.ok(draft, "expected at least one cyan (draft) relation edge");
  const pending = model.nodes.find((n) => n.kind === "proposal" && n.tone === "amber");
  assert.ok(pending, "expected the pending proposal node to be amber (the human gate)");
});

test("layout geometry is finite and inside the model space", () => {
  const model = layoutScene(scene);
  for (const n of model.nodes) {
    for (const v of [n.x, n.y, n.w, n.h]) {
      assert.ok(Number.isFinite(v), `node ${n.id} has a non-finite coordinate`);
    }
    assert.ok(n.x >= 0 && n.x + n.w <= model.width + 1e-6, `node ${n.id} exceeds the model width`);
    assert.ok(n.y >= 0 && n.y + n.h <= model.height + 1e-6, `node ${n.id} exceeds the model height`);
  }
  for (const e of model.edges) {
    assert.ok(e.points.length >= 2, `edge ${e.id} needs at least two path points`);
    for (const [x, y] of e.points) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `edge ${e.id} has a non-finite point`);
    }
  }
});

/* ------------------------------------------------------------------------ */
/* UI skeleton layout + SVG (renderer/render.js — pure, DOM-free)            */
/* ------------------------------------------------------------------------ */

// Lazy load: a missing function fails each UI test individually while the
// element-scene boundary tests above stay green.
function loadUi() {
  const api = require(join(rendererDir, "render.js"));
  return {
    layoutUiSkeleton: api.layoutUiSkeleton,
    uiSkeletonToSvg: api.uiSkeletonToSvg,
    api,
  };
}

function uiSceneFixture() {
  return {
    scene_id: "scn:ui-fixture",
    schema_version: "0.7.0",
    space_id: "page:fathom",
    visual_layer: {
      elements: {},
      ui_boxes: {
        "uib:root": { fill: "#112233", stroke: "#445566", textColor: "#FEDCBA" },
        "uib:header": { x: 40, y: 30, w: 300, h: 80, fill: "#ABCDEF", stroke: "#123456", textColor: "#FFFFFF" },
        "uib:body": { x: "bad", y: null, w: -10, h: 0, fill: 42, stroke: "  ", textColor: {} },
      },
    },
    semantic_layer: {
      nodes: [],
      edges: [],
      containers: [],
      documents: [],
      media: [],
      agent_actions: [],
      comments: [],
      keys: { counters: {}, tombstones: {}, aliases: [] },
      relations: [],
      ui_surfaces: [
        {
          surface_id: "uis:home",
          title: "Home & <dashboard>",
          boxes: [
            { box_id: "uib:root", parent: null, role: "page", label: "Page" },
            { box_id: "uib:header", parent: "uib:root", role: "header", label: "Top <nav>" },
            { box_id: "uib:body", parent: "uib:root", role: "content", label: "Body" },
            { box_id: "uib:card", parent: "uib:body", role: "card" },
          ],
          provenance: { kind: "human", origin: "test" },
          created_at: "2026-01-01T00:00:00Z",
        },
        {
          surface_id: "uis:settings",
          title: "Settings",
          boxes: [
            { box_id: "uib:settings-root", parent: null, role: "page" },
            { box_id: "uib:settings-form", parent: "uib:settings-root", role: "form", label: "Form" },
          ],
          provenance: { kind: "human", origin: "test" },
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
    },
  };
}

function stylelessTwin() {
  const twin = uiSceneFixture();
  delete twin.visual_layer.ui_boxes;
  return twin;
}

test("UI skeleton layout is deterministic and pure: same scene -> equal model, scene never mutated", () => {
  const { layoutUiSkeleton } = loadUi();
  const fixture = uiSceneFixture();
  const before = JSON.stringify(fixture);
  const frozen = deepFreeze(structuredClone(fixture));

  for (const mode of ["skeleton", "styled"]) {
    const a = layoutUiSkeleton(fixture, mode);
    const b = layoutUiSkeleton(frozen, mode);
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(a.mode, mode);
    assert.equal(a.sceneId, "scn:ui-fixture");
  }
  assert.equal(JSON.stringify(fixture), before); // stored style untouched by either mode
  assert.ok(Array.isArray(layoutUiSkeleton(fixture).boxes));
});

test("skeleton mode ignores visual_layer.ui_boxes completely: styled scene == its style-less twin", () => {
  const { layoutUiSkeleton, uiSkeletonToSvg } = loadUi();
  const styled = layoutUiSkeleton(uiSceneFixture(), "skeleton");
  const plain = layoutUiSkeleton(stylelessTwin(), "skeleton");
  assert.equal(JSON.stringify(styled), JSON.stringify(plain));
  assert.equal(uiSkeletonToSvg(styled), uiSkeletonToSvg(plain));
  assert.ok(styled.boxes.length > 0);
  for (const box of styled.boxes) assert.equal(box.styled, false);
  assert.equal(layoutUiSkeleton(uiSceneFixture()).mode, "skeleton");
  // unknown mode is defensive: falls back to skeleton-only
  assert.equal(
    JSON.stringify(layoutUiSkeleton(uiSceneFixture(), "bogus")),
    JSON.stringify(styled),
  );
});

test("styled mode applies numeric geometry overrides and visual props, with styled flags", () => {
  const { layoutUiSkeleton } = loadUi();
  const fixture = uiSceneFixture();
  const skeleton = layoutUiSkeleton(fixture, "skeleton");
  const styled = layoutUiSkeleton(fixture, "styled");

  const style = fixture.visual_layer.ui_boxes;
  const header = styled.boxes.find((b) => b.box_id === "uib:header");
  assert.ok(header);
  assert.deepEqual(
    { x: header.x, y: header.y, w: header.w, h: header.h },
    { x: style["uib:header"].x, y: style["uib:header"].y, w: style["uib:header"].w, h: style["uib:header"].h },
  );
  assert.equal(header.fill, "#ABCDEF");
  assert.equal(header.stroke, "#123456");
  assert.equal(header.textColor, "#FFFFFF");
  assert.equal(header.styled, true);
  assert.equal(header.label, "Top <nav>");
  assert.equal(header.parent, "uib:root");
  assert.equal(header.role, "header");
  assert.equal(header.surface_id, "uis:home");

  const root = styled.boxes.find((b) => b.box_id === "uib:root");
  assert.equal(root.fill, "#112233");
  assert.equal(root.stroke, "#445566");
  assert.equal(root.textColor, "#FEDCBA");
  assert.equal(root.styled, true);
  // geometry of the styled header really differs from skeleton geometry
  const skHeader = skeleton.boxes.find((b) => b.box_id === "uib:header");
  assert.notEqual(JSON.stringify([skHeader.x, skHeader.y, skHeader.w, skHeader.h]), JSON.stringify([header.x, header.y, header.w, header.h]));
  // skeleton geometry and wireframe visuals are untouched by style overrides
  assert.deepEqual([skHeader.fill, skHeader.stroke, skHeader.textColor], ["#0D1B2E", "#22D3EE", "#E8F1F8"]);
  // a box with no ui_boxes entry stays unstyled with default visuals
  const card = styled.boxes.find((b) => b.box_id === "uib:card");
  assert.equal(card.styled, false);
  assert.deepEqual([card.fill, card.stroke, card.textColor], [skeleton.boxes.find((b) => b.box_id === "uib:card").fill, skeleton.boxes.find((b) => b.box_id === "uib:card").stroke, skeleton.boxes.find((b) => b.box_id === "uib:card").textColor]);
  // label is omitted when the box has none
  assert.ok(!("label" in card));
});

test("styled mode falls back to skeleton geometry and defaults for missing or invalid style values", () => {
  const { layoutUiSkeleton } = loadUi();
  const fixture = uiSceneFixture();
  const skeleton = layoutUiSkeleton(fixture, "skeleton");
  const styled = layoutUiSkeleton(fixture, "styled");
  const skBody = skeleton.boxes.find((b) => b.box_id === "uib:body");
  const stBody = styled.boxes.find((b) => b.box_id === "uib:body");
  // x:"bad", y:null, w:-10, h:0 -> every field falls back to skeleton geometry
  assert.deepEqual(
    [stBody.x, stBody.y, stBody.w, stBody.h],
    [skBody.x, skBody.y, skBody.w, skBody.h],
  );
  // fill:42, stroke:"  ", textColor:{} -> default visuals
  assert.deepEqual(
    [stBody.fill, stBody.stroke, stBody.textColor],
    [skBody.fill, skBody.stroke, skBody.textColor],
  );
  assert.equal(stBody.styled, true); // entry object present, fields fell back

  // non-object / array ui_boxes entries never throw and stay unstyled defaults
  for (const bad of ["oops", 42, null, [1, 2]]) {
    const mutated = uiSceneFixture();
    mutated.visual_layer.ui_boxes["uib:card"] = bad;
    const model = layoutUiSkeleton(mutated, "styled");
    const card = model.boxes.find((b) => b.box_id === "uib:card");
    const skCard = skeleton.boxes.find((b) => b.box_id === "uib:card");
    assert.deepEqual([card.x, card.y, card.w, card.h], [skCard.x, skCard.y, skCard.w, skCard.h]);
    assert.deepEqual([card.fill, card.stroke, card.textColor], [skCard.fill, skCard.stroke, skCard.textColor]);
    assert.equal(card.styled, false);
  }
  // numeric non-finite/string/bool fields on an object entry also fall back
  for (const bad of [{ x: NaN, y: Infinity, w: "10", h: true }, {}]) {
    const mutated = uiSceneFixture();
    mutated.visual_layer.ui_boxes["uib:card"] = bad;
    const model = layoutUiSkeleton(mutated, "styled");
    const card = model.boxes.find((b) => b.box_id === "uib:card");
    const skCard = skeleton.boxes.find((b) => b.box_id === "uib:card");
    assert.deepEqual([card.x, card.y, card.w, card.h], [skCard.x, skCard.y, skCard.w, skCard.h]);
    assert.deepEqual([card.fill, card.stroke, card.textColor], [skCard.fill, skCard.stroke, skCard.textColor]);
    assert.equal(card.styled, true);
  }
});

test("styled mode accepts valid CSS color tokens in both model and SVG", () => {
  const { layoutUiSkeleton, uiSkeletonToSvg } = loadUi();
  const validTokens = [
    // hex variants
    "#abc",
    "#A1B2C3",
    "#11223344",
    // rgb / rgba
    "rgb(10, 20, 30)",
    "rgba(10, 20, 30, 0.5)",
    "rgb(10 20 30 / 50%)",
    "rgba(100%, 0%, 0%, 1)",
    // hsl / hsla
    "hsl(120, 100%, 50%)",
    "hsla(120, 100%, 50%, 0.3)",
    "hsl(120deg 100% 50% / 0.3)",
    // standard CSS named colors (case-insensitive)
    "red",
    "rebeccapurple",
    "CornflowerBlue",
    "transparent",
  ];
  for (const token of validTokens) {
    const fixture = uiSceneFixture();
    fixture.visual_layer.ui_boxes["uib:header"] = {
      fill: token,
      stroke: token,
      textColor: token,
    };
    const model = layoutUiSkeleton(fixture, "styled");
    const header = model.boxes.find((b) => b.box_id === "uib:header");
    assert.deepEqual(
      [header.fill, header.stroke, header.textColor],
      [token, token, token],
      `valid token ${JSON.stringify(token)} should be accepted in the model`,
    );
    const svg = uiSkeletonToSvg(model);
    assert.ok(
      svg.includes(`fill="${token}"`),
      `valid token ${JSON.stringify(token)} should reach the SVG fill`,
    );
    assert.ok(
      svg.includes(`stroke="${token}"`),
      `valid token ${JSON.stringify(token)} should reach the SVG stroke`,
    );
    assert.ok(
      svg.includes(`font-size="12" fill="${token}">Top &lt;nav&gt;`),
      `valid token ${JSON.stringify(token)} should reach the SVG label text fill`,
    );
  }
});

// Shared probe harness for the paint-token contract: lays out the header box
// with `token` in all three style slots and asserts one token's outcome in
// the model and the SVG. `expected` is the [fill, stroke, textColor] triple
// the token must resolve to; `kind` attributes the failure messages to the
// behavior under test (verbatim pass-through, boundary clamping, malformed
// rejection) so each sub-test stays independently readable.
function paintTokenProbe() {
  const { layoutUiSkeleton, uiSkeletonToSvg } = loadUi();
  const skeleton = layoutUiSkeleton(uiSceneFixture(), "skeleton");
  const skHeader = skeleton.boxes.find((b) => b.box_id === "uib:header");
  const defaults = [skHeader.fill, skHeader.stroke, skHeader.textColor];

  const layoutWith = (token) => {
    const fixture = uiSceneFixture();
    fixture.visual_layer.ui_boxes["uib:header"] = { fill: token, stroke: token, textColor: token };
    const model = layoutUiSkeleton(fixture, "styled");
    return { header: model.boxes.find((b) => b.box_id === "uib:header"), svg: uiSkeletonToSvg(model) };
  };

  const assertToken = (token, expected, kind) => {
    const { header, svg } = layoutWith(token);
    const t = JSON.stringify(token);
    const e = JSON.stringify(expected[0]);
    const [modelMsg, rectMsg, labelMsg] = {
      verbatim: [
        `in-range token ${t} must pass through byte-identical in the model`,
        `in-range token ${t} must reach the SVG rect byte-identical`,
        `in-range token ${t} must reach the SVG label text fill byte-identical`,
      ],
      clamp: [
        `boundary token ${t} must clamp to ${e} in the model`,
        `boundary token ${t} must reach the SVG rect as ${e}`,
        `boundary token ${t} must reach the SVG label text fill as ${e}`,
      ],
      reject: [
        `malformed token ${t} must fall back to skeleton defaults in the model`,
        `malformed token ${t} must fall back in the SVG rect`,
        `malformed token ${t} must fall back for label text`,
      ],
    }[kind];
    assert.deepEqual([header.fill, header.stroke, header.textColor], expected, modelMsg);
    assert.ok(
      svg.includes(`fill="${expected[0]}" stroke="${expected[1]}"`),
      rectMsg,
    );
    assert.ok(
      svg.includes(`font-size="12" fill="${expected[2]}">Top &lt;nav&gt;`),
      labelMsg,
    );
  };

  return { defaults, assertToken };
}

test("paint-token probe: in-range tokens pass through byte-identical (verbatim path)", () => {
  const { assertToken } = paintTokenProbe();

  // Verbatim path: in-range tokens reach the model and the SVG byte-identical.
  // Uppercase function names, decimals, hue units and modular hue are all
  // preserved exactly as written (the README promises this pass-through).
  const verbatimTokens = [
    "RGB(255, 0, 0)", // uppercase function name at the 255 boundary
    "rgb(0, 0, 0)", // lower boundary
    "rgb(12.5, 200.25, 30)", // decimal components
    "HSLA(120, 50%, 50%, 0.3)", // uppercase hsla with decimal alpha
    "hsl(120deg, 100%, 50%)", // hue in deg
    "hsl(2.0944rad, 50%, 50%)", // hue in rad
    "hsl(133.3333grad, 50%, 50%)", // hue in grad
    "hsl(0.3333turn, 50%, 50%)", // hue in turn
    "hsl(400, 100%, 50%)", // modular hue beyond 360
    "hsl(-120, 50%, 50%)", // modular negative hue
  ];
  for (const token of verbatimTokens) {
    assertToken(token, [token, token, token], "verbatim");
  }
});

test("paint-token probe: boundary tokens clamp to the valid range (CSS Color 4)", () => {
  const { assertToken } = paintTokenProbe();

  // Boundary clamps: one step outside the valid range clamps to the boundary
  // and re-serialises in canonical comma form (CSS Color 4).
  const boundaryClamps = [
    ["rgb(256, 0, 0)", "rgb(255, 0, 0)"],
    ["rgb(-0.5, 0, 0)", "rgb(0, 0, 0)"],
    ["rgba(10, 20, 30, 1.001)", "rgba(10, 20, 30, 1)"],
    ["hsl(120, 100.5%, 50%)", "hsl(120, 100%, 50%)"],
  ];
  for (const [token, expected] of boundaryClamps) {
    assertToken(token, [expected, expected, expected], "clamp");
  }
});

test("paint-token probe: malformed tokens reject and fall back to skeleton defaults", () => {
  const { defaults, assertToken } = paintTokenProbe();

  // Malformed rejection: unusable tokens (including uppercase function names
  // with bad args) fall back to the skeleton defaults everywhere.
  const malformedTokens = [
    "RGB(foo, 0, 0)",
    "rgb(255, 0)",
    "hsla(120, 50%, 50%, xyz)",
  ];
  for (const token of malformedTokens) {
    assertToken(token, defaults, "reject");
  }
});

test("styled mode accepts out-of-range CSS numeric args and clamps them in model and SVG (CSS Color 4)", () => {
  const { layoutUiSkeleton, uiSkeletonToSvg } = loadUi();
  // CSS Color 4 clamps out-of-range numeric args instead of rejecting them:
  // rgb components 0-255 (or 0-100%), saturation/lightness 0-100%, alpha
  // 0-1 (or 0-100%); the hue is modular, so any finite angle stays valid.
  const clampCases = [
    ["rgb(300, 0, 0)", "rgb(255, 0, 0)"],
    ["rgb(-20, 0, 0)", "rgb(0, 0, 0)"],
    ["rgb(150%, 0%, 0%)", "rgb(100%, 0%, 0%)"],
    ["rgb(-5%, 0, 0)", "rgb(0%, 0, 0)"],
    ["rgba(10, 20, 30, 2)", "rgba(10, 20, 30, 1)"],
    ["rgba(10, 20, 30, -0.5)", "rgba(10, 20, 30, 0)"],
    ["rgba(10, 20, 30, 150%)", "rgba(10, 20, 30, 100%)"],
    ["hsl(120, 150%, 50%)", "hsl(120, 100%, 50%)"],
    ["hsl(120, -10%, 50%)", "hsl(120, 0%, 50%)"],
    ["hsl(120, 50%, 200%)", "hsl(120, 50%, 100%)"],
    ["hsla(120, 50%, 50%, 1.5)", "hsla(120, 50%, 50%, 1)"],
    ["hsl(400, 100%, 50%)", "hsl(400, 100%, 50%)"], // modular hue: valid, kept as written
    // mixed space syntax: only the clamped components are rewritten
    ["rgb(300 12.5 0 / 200%)", "rgb(255, 12.5, 0, 100%)"],
  ];
  for (const [token, expected] of clampCases) {
    const fixture = uiSceneFixture();
    fixture.visual_layer.ui_boxes["uib:header"] = {
      fill: token,
      stroke: token,
      textColor: token,
    };
    const model = layoutUiSkeleton(fixture, "styled");
    const header = model.boxes.find((b) => b.box_id === "uib:header");
    assert.deepEqual(
      [header.fill, header.stroke, header.textColor],
      [expected, expected, expected],
      `out-of-range token ${JSON.stringify(token)} must clamp to ${JSON.stringify(expected)} in the model`,
    );
    const svg = uiSkeletonToSvg(model);
    assert.ok(
      svg.includes(`fill="${expected}" stroke="${expected}"`),
      `clamped token ${JSON.stringify(token)} must reach the SVG rect as ${JSON.stringify(expected)}`,
    );
    assert.ok(
      svg.includes(`font-size="12" fill="${expected}">Top &lt;nav&gt;`),
      `clamped token ${JSON.stringify(token)} must reach the SVG label text fill`,
    );
  }
});

test("styled mode rejects malformed paint tokens and falls back to skeleton defaults in model and SVG", () => {
  const { layoutUiSkeleton, uiSkeletonToSvg } = loadUi();
  const skeleton = layoutUiSkeleton(uiSceneFixture(), "skeleton");
  const skHeader = skeleton.boxes.find((b) => b.box_id === "uib:header");
  const defaults = [skHeader.fill, skHeader.stroke, skHeader.textColor];
  assert.deepEqual(defaults, ["#0D1B2E", "#22D3EE", "#E8F1F8"]);

  const invalidTokens = [
    "none",
    "#zzz",
    "#12",
    "#12345",
    "redd",
    "rebbecapurple",
    "",
    "   ",
    "#".repeat(65),
    "rgb(foo, bar, baz)",
    "rgb(10, 20)",
    "rgb(10, 20, 30, 40, 50)",
    "hsl(120, 50, 50%)",
    "hsla(120, 50%, 50%, abc)",
    "url(#x)",
    "javascript:alert(1)",
  ];
  for (const token of invalidTokens) {
    const fixture = uiSceneFixture();
    fixture.visual_layer.ui_boxes["uib:header"] = {
      fill: token,
      stroke: token,
      textColor: token,
    };
    const model = layoutUiSkeleton(fixture, "styled");
    const header = model.boxes.find((b) => b.box_id === "uib:header");
    assert.deepEqual(
      [header.fill, header.stroke, header.textColor],
      defaults,
      `invalid token ${JSON.stringify(token)} must fall back to skeleton defaults`,
    );
    const svg = uiSkeletonToSvg(model);
    assert.ok(
      svg.includes(`fill="${defaults[0]}" stroke="${defaults[1]}"`),
      `invalid token ${JSON.stringify(token)} must fall back in the SVG rect`,
    );
    assert.ok(
      svg.includes(`font-size="12" fill="${defaults[2]}">Top &lt;nav&gt;`),
      `invalid token ${JSON.stringify(token)} must fall back for label text (never invisible)`,
    );
  }

  // an explicit invalid textColor falls back to the same default used when textColor is absent
  const withInvalidText = uiSceneFixture();
  withInvalidText.visual_layer.ui_boxes["uib:header"] = {
    fill: "#ABCDEF",
    stroke: "#123456",
    textColor: "notacolor",
  };
  const absentText = uiSceneFixture();
  absentText.visual_layer.ui_boxes["uib:header"] = { fill: "#ABCDEF", stroke: "#123456" };
  const invalidBox = layoutUiSkeleton(withInvalidText, "styled").boxes.find((b) => b.box_id === "uib:header");
  const absentBox = layoutUiSkeleton(absentText, "styled").boxes.find((b) => b.box_id === "uib:header");
  assert.equal(invalidBox.fill, "#ABCDEF");
  assert.equal(invalidBox.stroke, "#123456");
  assert.equal(invalidBox.textColor, defaults[2]);
  assert.equal(invalidBox.textColor, absentBox.textColor);
});

test("UI skeleton boxes: root spans surface, children nest inside parents, order is deterministic", () => {
  const { layoutUiSkeleton } = loadUi();
  const model = layoutUiSkeleton(uiSceneFixture(), "skeleton");
  assert.equal(model.surfaces.length, 2);
  assert.deepEqual(model.surfaces.map((s) => s.surface_id), ["uis:home", "uis:settings"]);
  assert.equal(model.surfaces[0].title, "Home & <dashboard>");
  assert.equal(model.boxes.length, 6);

  const byId = new Map(model.boxes.map((b) => [b.box_id, b]));
  for (const surface of model.surfaces) {
    const own = model.boxes.filter((b) => b.surface_id === surface.surface_id);
    assert.ok(own.length > 0);
    const roots = own.filter((b) => b.parent === null);
    assert.equal(roots.length, 1);
    assert.deepEqual(
      [roots[0].x, roots[0].y, roots[0].w, roots[0].h],
      [surface.x, surface.y, surface.w, surface.h],
    );
  }
  for (const box of model.boxes) {
    for (const v of [box.x, box.y, box.w, box.h]) assert.ok(Number.isFinite(v));
    if (box.parent !== null) {
      const parent = byId.get(box.parent);
      assert.ok(parent, `missing parent ${box.parent}`);
      assert.ok(box.x >= parent.x - 1e-9 && box.y >= parent.y - 1e-9);
      assert.ok(box.x + box.w <= parent.x + parent.w + 1e-9);
      assert.ok(box.y + box.h <= parent.y + parent.h + 1e-9);
    }
  }
  // DFS pre-order: root before children, children sorted by box_id
  assert.deepEqual(model.boxes.filter((b) => b.surface_id === "uis:home").map((b) => b.box_id), [
    "uib:root",
    "uib:body",
    "uib:card",
    "uib:header",
  ]);

  // independent of input array order: reversed surfaces and boxes -> identical model
  const shuffled = uiSceneFixture();
  shuffled.semantic_layer.ui_surfaces.reverse();
  for (const s of shuffled.semantic_layer.ui_surfaces) s.boxes.reverse();
  assert.equal(JSON.stringify(layoutUiSkeleton(shuffled, "skeleton")), JSON.stringify(model));
});

test("UI skeleton layout is defensive for malformed trees and scenes without surfaces", () => {
  const { layoutUiSkeleton, uiSkeletonToSvg } = loadUi();

  // scene with no ui_surfaces (or a malformed collection) behaves as before: empty model
  const bare = structuredClone(scene);
  const empty = layoutUiSkeleton(bare, "skeleton");
  assert.deepEqual(empty.boxes, []);
  assert.deepEqual(empty.surfaces, []);
  assert.equal(uiSkeletonToSvg(empty), uiSkeletonToSvg(structuredClone(empty)));
  const noField = structuredClone(bare);
  delete noField.semantic_layer.ui_surfaces;
  assert.deepEqual(layoutUiSkeleton(noField, "styled").boxes, []);
  const badField = structuredClone(bare);
  badField.semantic_layer.ui_surfaces = "nope";
  assert.deepEqual(layoutUiSkeleton(badField, "skeleton").boxes, []);

  // element scenes still lay out and serialise exactly as before (surfaces ignored there)
  const withEmptySurfaces = structuredClone(scene);
  withEmptySurfaces.semantic_layer.ui_surfaces = [];
  assert.equal(JSON.stringify(layoutScene(scene)), JSON.stringify(layoutScene(withEmptySurfaces)));
  assert.equal(modelToSvg(layoutScene(scene)), modelToSvg(layoutScene(withEmptySurfaces)));

  // malformed surface: multiple roots, unknown parent, cycle, junk box entries
  const malformed = structuredClone(uiSceneFixture());
  malformed.semantic_layer.ui_surfaces = [
    {
      surface_id: "uis:broken",
      title: "Broken",
      boxes: [
        { box_id: "uib:a", parent: null, role: "page" },
        { box_id: "uib:b", parent: null, role: "panel", label: "Second root" },
        { box_id: "uib:c", parent: "uib:missing", role: "orphan", label: "Orphan" },
        { box_id: "uib:d", parent: "uib:e", role: "cycle" },
        { box_id: "uib:e", parent: "uib:d", role: "cycle" },
        { box_id: "", parent: null, role: "junk" },
        null,
        42,
      ],
    },
  ];
  const broken = layoutUiSkeleton(malformed, "styled");
  assert.equal(broken.boxes.length, 5);
  for (const box of broken.boxes) {
    for (const v of [box.x, box.y, box.w, box.h]) assert.ok(Number.isFinite(v));
    assert.ok(box.x >= 0 && box.y >= 0);
    assert.ok(box.x + box.w <= broken.width + 1e-6);
    assert.ok(box.y + box.h <= broken.height + 1e-6);
  }
  assert.equal(JSON.stringify(layoutUiSkeleton(malformed, "styled")), JSON.stringify(broken));
  assert.ok(uiSkeletonToSvg(broken).endsWith("</svg>"));
});

test("uiSkeletonToSvg serialises both modes deterministically with roles, groups and escaped text", () => {
  const { layoutUiSkeleton, uiSkeletonToSvg } = loadUi();
  assert.equal(typeof loadUi().api.layoutUiSkeleton, "function");
  assert.equal(typeof loadUi().api.uiSkeletonToSvg, "function");
  assert.equal(typeof loadUi().api.layoutScene, "function");
  assert.equal(typeof loadUi().api.drawScene, "function");
  assert.equal(typeof loadUi().api.modelToSvg, "function");

  const fixture = uiSceneFixture();
  const skModel = layoutUiSkeleton(fixture, "skeleton");
  const stModel = layoutUiSkeleton(fixture, "styled");
  const skSvg = uiSkeletonToSvg(skModel);
  const stSvg = uiSkeletonToSvg(stModel);
  assert.equal(skSvg, uiSkeletonToSvg(layoutUiSkeleton(fixture, "skeleton")));
  assert.equal(stSvg, uiSkeletonToSvg(layoutUiSkeleton(structuredClone(fixture), "styled")));
  assert.notEqual(skSvg, stSvg);

  for (const svg of [skSvg, stSvg]) {
    assert.ok(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(svg.includes(`viewBox="0 0 ${skModel.width} ${skModel.height}"`));
    // surfaces grouped with id/title, boxes carry role/parent attributes
    assert.ok(svg.includes('class="ui-surface" data-surface-id="uis:home"'));
    assert.ok(svg.includes('class="ui-surface" data-surface-id="uis:settings"'));
    assert.ok(svg.includes("Home &amp; &lt;dashboard&gt;"));
    assert.ok(!svg.includes("<dashboard>"));
    assert.ok(svg.includes('data-role="header"'));
    assert.ok(svg.includes('data-box-id="uib:header"'));
    assert.ok(svg.includes('data-parent="uib:root"'));
    assert.ok(svg.includes("Top &lt;nav&gt;"));
    assert.ok(svg.includes('data-styled="false"'));
  }
  // styled SVG carries the style overrides; skeleton SVG carries defaults only
  assert.ok(stSvg.includes('data-styled="true"'));
  assert.ok(stSvg.includes('fill="#ABCDEF"'));
  assert.ok(stSvg.includes('stroke="#123456"'));
  assert.ok(stSvg.includes('fill="#FFFFFF"'));
  assert.ok(!skSvg.includes("#ABCDEF"));
  assert.ok(!skSvg.includes("#123456"));

  // invalid model is a typed error, not a crash
  assert.throws(() => uiSkeletonToSvg(null), TypeError);
  assert.throws(() => uiSkeletonToSvg({}), TypeError);
});

/* ------------------------------------------------------------------------ */
/* Interaction model (renderer/interact.js) — pure, DOM-free                 */
/* ------------------------------------------------------------------------ */

// A model bigger than the viewport: at scale 1 the pan ranges are
// x in [-400, 0] and y in [-200, 0] for an 800x600 viewport.
const BIG_MODEL = { sceneId: "scn:big", width: 1200, height: 800, nodes: [], edges: [] };
const SMALL_VIEW = { width: 800, height: 600 };
const BIG_VIEW = { width: 2400, height: 1600 };

// Overlapping nodes for hit testing: el:b is drawn after el:a (topmost);
// el:box is a container that must stay BEHIND its children.
const hitNodes = [
  { id: "el:a", kind: "node", title: "Alpha", key: "A1", shape: "card", tone: "cyan", x: 100, y: 100, w: 156, h: 56, tags: ["nodes", "concept"] },
  { id: "el:b", kind: "node", title: "Beta & <b>gamma</b>", key: "B2", shape: "card", tone: "amber", x: 100, y: 100, w: 156, h: 56, tags: ["nodes", "task"] },
  { id: "el:box", kind: "container", title: "Box", key: "", shape: "frame", tone: "cyan", x: 50, y: 50, w: 400, h: 300, tags: ["containers", "group"] },
];
const hitModel = { sceneId: "scn:hit", width: 1200, height: 800, nodes: hitNodes, edges: [] };

function approx(tuples, expected, eps = 1e-9) {
  assert.equal(tuples.length, expected.length);
  for (let i = 0; i < tuples.length; i += 1) {
    assert.ok(Math.abs(tuples[i] - expected[i]) < eps, `expected ~${expected[i]}, got ${tuples[i]}`);
  }
}

test("viewport transforms project exactly between model and screen space", () => {
  const I = loadInteract();
  const vp = { x: 40, y: -20, scale: 1.5 };
  // screen = model * scale + pan
  const s = I.modelToScreen(vp, 10, 20);
  assert.equal(s[0], 10 * 1.5 + 40);
  assert.equal(s[1], 20 * 1.5 - 20);
  // round trip
  const back = I.screenToModel(vp, s[0], s[1]);
  approx(back, [10, 20]);
  // a round trip through arbitrary points is stable
  const p = I.screenToModel(vp, ...I.modelToScreen(vp, 777.5, -333.25));
  approx(p, [777.5, -333.25]);
});

test("pan is exact inside the clamp range, clamped at the edges, and a no-op pan returns the same state object", () => {
  const I = loadInteract();
  const st = I.createState();
  // exact pan (model covers the viewport: x in [-400, 0], y in [-200, 0])
  const moved = I.panState(st, -100, -50, BIG_MODEL, SMALL_VIEW);
  assert.equal(moved.viewport.x, -100);
  assert.equal(moved.viewport.y, -50);
  assert.equal(moved.viewport.scale, 1);
  const moved2 = I.panState(moved, 50, 20, BIG_MODEL, SMALL_VIEW);
  assert.equal(moved2.viewport.x, -50);
  assert.equal(moved2.viewport.y, -30);
  // clamped: panning far beyond the edge pins to the boundary
  const far = I.panState(st, -10000, -10000, BIG_MODEL, SMALL_VIEW);
  assert.equal(far.viewport.x, -400);
  assert.equal(far.viewport.y, -200);
  // invariant: the model always covers the viewport when it is larger
  assert.ok(far.viewport.x <= 0 && far.viewport.x + BIG_MODEL.width >= SMALL_VIEW.width);
  assert.ok(far.viewport.y <= 0 && far.viewport.y + BIG_MODEL.height >= SMALL_VIEW.height);
  // no-op: panning further right/down at the boundary changes nothing -> identity
  const noop = I.panState(st, 1000, 1000, BIG_MODEL, SMALL_VIEW);
  assert.equal(noop, st);
});

test("clampViewport centers the model when it fits inside the viewport", () => {
  const I = loadInteract();
  // at scale 0.5 the 1200x800 model is 600x400 -> centered in 2400x1600
  const vp = I.clampViewport({ x: -500, y: -500, scale: 0.5 }, BIG_MODEL, BIG_VIEW);
  assert.equal(vp.x, (2400 - 600) / 2);
  assert.equal(vp.y, (1600 - 400) / 2);
  assert.equal(vp.scale, 0.5);
});

test("clampViewport clamps the scale into [MIN_SCALE, MAX_SCALE] and is idempotent", () => {
  const I = loadInteract();
  const tooBig = I.clampViewport({ x: 0, y: 0, scale: 100 }, BIG_MODEL, BIG_VIEW);
  assert.equal(tooBig.scale, I.MAX_SCALE);
  const tooSmall = I.clampViewport({ x: 0, y: 0, scale: 0.01 }, BIG_MODEL, BIG_VIEW);
  assert.equal(tooSmall.scale, I.MIN_SCALE);
  // idempotent: clamping an already-clamped viewport is byte-identical
  const once = I.clampViewport({ x: 9999, y: -9999, scale: 2 }, BIG_MODEL, BIG_VIEW);
  const twice = I.clampViewport(once, BIG_MODEL, BIG_VIEW);
  assert.equal(JSON.stringify(once), JSON.stringify(twice));
});

test("zoomToCursor preserves the model point under the cursor when clamping does not bind", () => {
  const I = loadInteract();
  const vp = { x: 0, y: 0, scale: 1 };
  const cursor = [400, 300]; // screen -> model (400, 300) at scale 1
  // zoom in to 2x: the new pan stays inside the clamp range, anchor preserved
  const zoomed = I.zoomToCursor(vp, BIG_MODEL, SMALL_VIEW, cursor[0], cursor[1], 2);
  assert.equal(zoomed.scale, 2);
  approx(I.screenToModel(zoomed, cursor[0], cursor[1]), [400, 300]);
  // the exact anchor math: pan' = cursor - modelPoint * newScale
  assert.equal(zoomed.x, 400 - 400 * 2);
  assert.equal(zoomed.y, 300 - 300 * 2);
  // zoom out below fit: the centering rule takes over (documented behavior)
  const shrunk = I.zoomToCursor(vp, BIG_MODEL, SMALL_VIEW, cursor[0], cursor[1], 0.5);
  assert.equal(shrunk.scale, 0.5);
  assert.equal(shrunk.x, (800 - 600) / 2);
  assert.equal(shrunk.y, (600 - 400) / 2);
});

test("zoomBy anchors at the viewport center", () => {
  const I = loadInteract();
  const vp = { x: 0, y: 0, scale: 1 };
  const z = I.zoomBy(vp, 2, BIG_MODEL, SMALL_VIEW);
  // center anchor (400, 300) at scale 1 -> same math as zoomToCursor there
  assert.equal(z.scale, 2);
  assert.equal(z.x, 400 - 400 * 2);
  assert.equal(z.y, 300 - 300 * 2);
  approx(I.screenToModel(z, 400, 300), [400, 300]);
});

test("viewportToFit fits the model inside the viewport and centers it", () => {
  const I = loadInteract();
  const exact = I.viewportToFit(BIG_MODEL, { width: 600, height: 400 });
  assert.equal(exact.scale, 0.5);
  assert.equal(exact.x, 0);
  assert.equal(exact.y, 0);
  const wide = I.viewportToFit(BIG_MODEL, { width: 2400, height: 800 });
  assert.equal(wide.scale, 1);
  assert.equal(wide.x, (2400 - 1200) / 2);
  assert.equal(wide.y, 0);
});

test("hitTest returns the topmost node and keeps containers behind children in either array order", () => {
  const I = loadInteract();
  // el:b is last among non-containers -> topmost where a and b overlap
  assert.equal(I.hitTest(hitNodes, [150, 120]).id, "el:b");
  // inside the container only -> the container itself is hit
  assert.equal(I.hitTest(hitNodes, [300, 300]).id, "el:box");
  // outside everything -> null
  assert.equal(I.hitTest(hitNodes, [900, 700]), null);
  assert.equal(I.hitTest([], [0, 0]), null);
  // boundary-inclusive boxes
  assert.equal(I.hitTest(hitNodes, [100, 100]).id, "el:b");
  // containers stay behind children regardless of array order
  const containerFirst = [hitNodes[2], hitNodes[0]];
  assert.equal(I.hitTest(containerFirst, [150, 120]).id, "el:a");
  const containerLast = [hitNodes[0], hitNodes[2]];
  assert.equal(I.hitTest(containerLast, [150, 120]).id, "el:a");
  // a container-only point still hits the container when it is last
  assert.equal(I.hitTest(containerLast, [300, 300]).id, "el:box");
});

test("matchesQuery matches key, title and semantic_type case-insensitively; empty query matches all", () => {
  const I = loadInteract();
  const node = { id: "el:x", kind: "node", title: "Canvas core", key: "C1", shape: "card", tone: "cyan", x: 0, y: 0, w: 10, h: 10, tags: ["nodes", "component"] };
  assert.equal(I.matchesQuery(node, "c1"), true);
  assert.equal(I.matchesQuery(node, "C1"), true);
  assert.equal(I.matchesQuery(node, "canvas"), true);
  assert.equal(I.matchesQuery(node, "COMPONENT"), true);
  assert.equal(I.matchesQuery(node, "core"), true);
  assert.equal(I.matchesQuery(node, "  "), true); // whitespace trims to empty
  assert.equal(I.matchesQuery(node, ""), true);
  assert.equal(I.matchesQuery(node, null), true);
  assert.equal(I.matchesQuery(node, "zzz"), false);
  assert.equal(I.matchesQuery(node, "task"), false);
});

test("visibleNodes filters by query and visibleEdges respects the semantic-layer toggle and endpoint visibility", () => {
  const I = loadInteract();
  const model = layoutScene(scene);
  const all = I.visibleNodes(model, { query: "" });
  assert.deepEqual(all.map((n) => n.id), model.nodes.map((n) => n.id)); // deterministic order preserved
  assert.deepEqual(I.visibleNodes(model, { query: "C1" }).map((n) => n.id), ["el:canvas-core"]);
  assert.deepEqual(I.visibleNodes(model, { query: "spec" }).map((n) => n.id), ["el:odd-doc"]); // semantic_type via tags
  const pending = I.visibleNodes(model, { query: "pending" });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].kind, "proposal");
  // semantic-layer toggle off hides the connection layer entirely
  assert.deepEqual(I.visibleEdges(model, { showSemantic: false, query: "" }), []);
  // toggle on, no query: every edge is visible
  assert.equal(I.visibleEdges(model, { showSemantic: true, query: "" }).length, model.edges.length);
  // an edge needs BOTH endpoints visible under the active query
  const fixture = {
    sceneId: "scn:fix", width: 1200, height: 800,
    nodes: [hitNodes[0], hitNodes[1]],
    edges: [{ id: "e1", kind: "edge", source: "el:a", target: "el:b", label: "dep", tone: "cyan", stroke: "solid", points: [[0, 0], [1, 1]] }],
  };
  assert.equal(I.visibleEdges(fixture, { showSemantic: true, query: "" }).length, 1);
  assert.deepEqual(I.visibleEdges(fixture, { showSemantic: true, query: "A1" }), []); // el:b hidden
  assert.deepEqual(I.visibleEdges(fixture, { showSemantic: false, query: "" }), []);
});

test("selection: click replaces, shift toggles add/remove, clear empties, no-ops return the same state object", () => {
  const I = loadInteract();
  const st = I.createState();
  const one = I.selectNode(st, "el:a");
  assert.deepEqual(one.selection, ["el:a"]);
  assert.notEqual(one, st);
  // plain re-click of the same single selection is a no-op -> identity
  assert.equal(I.selectNode(one, "el:a"), one);
  const two = I.selectNode(one, "el:b", { additive: true });
  assert.deepEqual(two.selection, ["el:a", "el:b"]);
  const toggled = I.selectNode(two, "el:a", { additive: true });
  assert.deepEqual(toggled.selection, ["el:b"]); // shift toggles OFF
  const readded = I.selectNode(toggled, "el:a", { additive: true });
  assert.deepEqual(readded.selection, ["el:b", "el:a"]); // re-add appends
  const cleared = I.clearSelection(readded);
  assert.deepEqual(cleared.selection, []);
  assert.equal(I.clearSelection(cleared), cleared); // already empty -> identity
  assert.equal(I.setQuery(st, ""), st); // same query -> identity
});

test("selectAt hits visible nodes only: hit selects, miss clears, additive miss is a no-op", () => {
  const I = loadInteract();
  const model = layoutScene(scene);
  const st = I.createState();
  const selected = I.selectAt(st, model, [500, 640]); // inside el:vision
  assert.deepEqual(selected.selection, ["el:vision"]);
  // miss on empty space clears the selection
  const cleared = I.selectAt(selected, model, [10, 10]);
  assert.deepEqual(cleared.selection, []);
  // additive miss is a no-op -> identity
  assert.equal(I.selectAt(cleared, model, [10, 10], { additive: true }), cleared);
  // hit testing respects the active filter: el:vision is hidden by "C1"
  const filtered = I.setQuery(st, "C1");
  const afterHiddenClick = I.selectAt(filtered, model, [500, 640]);
  assert.deepEqual(afterHiddenClick.selection, []); // hidden node cannot be selected; miss clears
  // and the visible node under the filter is selectable
  const coreVisible = I.selectAt(filtered, model, [700, 540]); // inside el:canvas-core (637.6..793.6, 522.8..578.8)
  assert.deepEqual(coreVisible.selection, ["el:canvas-core"]);
});

test("history: commit/undo/redo over navigation and selection, with no-op and gesture semantics", () => {
  const I = loadInteract();
  const s0 = I.createState();
  const h0 = I.createHistory(s0);
  assert.deepEqual(h0.past, []);
  assert.deepEqual(h0.future, []);
  assert.equal(h0.state, s0);
  assert.equal(I.canUndo(h0), false);
  assert.equal(I.canRedo(h0), false);

  const s1 = I.panState(s0, -100, -50, BIG_MODEL, SMALL_VIEW);
  const h1 = I.commit(h0, s1);
  assert.equal(h1.state, s1);
  assert.deepEqual(h1.past, [s0]);
  assert.deepEqual(h1.future, []);

  const s2 = I.selectNode(h1.state, "el:a");
  const h2 = I.commit(h1, s2);
  assert.equal(I.canUndo(h2), true);
  assert.equal(I.canRedo(h2), false);

  // undo walks back through navigation then selection
  const u1 = I.undo(h2);
  assert.equal(u1.state, s1);
  assert.deepEqual(u1.past, [s0]);
  assert.deepEqual(u1.future, [s2]);
  const u2 = I.undo(u1);
  assert.equal(u2.state, s0);
  assert.equal(I.canUndo(u2), false);
  assert.equal(I.undo(u2), u2); // empty past -> identity
  const r1 = I.redo(u2);
  assert.equal(r1.state, s1);
  assert.deepEqual(r1.future, [s2]);
  const r2 = I.redo(r1);
  assert.equal(r2.state, s2);
  assert.equal(I.canRedo(r2), false);
  assert.equal(I.redo(r2), r2); // empty future -> identity

  // committing the current state is a no-op -> identity
  assert.equal(I.commit(h2, h2.state), h2);
  // committing a new state clears the redo branch
  const branched = I.commit(u1, I.selectNode(u1.state, "el:b"));
  assert.deepEqual(branched.future, []);

  // ephemeral changes (filter, layer toggle) never enter the history
  const e = I.setEphemeral(h0, I.setQuery(s0, "x"));
  assert.equal(e.state.query, "x");
  assert.deepEqual(e.past, []);
  assert.equal(I.undo(e), e);

  // a gesture commits as ONE entry from its pre-state, not per intermediate step
  const mid = I.setEphemeral(h0, I.panState(s0, -40, -20, BIG_MODEL, SMALL_VIEW));
  const finalPan = I.panState(mid.state, -60, -30, BIG_MODEL, SMALL_VIEW);
  const gesture = I.commit(mid, finalPan, s0);
  assert.equal(gesture.state, finalPan);
  assert.deepEqual(gesture.past, [s0]); // the pre-gesture state, not the mid state

  // history is capped: the oldest entries are dropped, the newest kept
  let capped = I.createHistory(I.createState());
  for (let i = 0; i < 205; i += 1) {
    capped = I.commit(capped, I.selectNode(capped.state, `n${i}`));
  }
  assert.equal(capped.past.length, I.MAX_HISTORY);
  assert.equal(capped.state.selection[0], "n204");
  assert.equal(capped.past[0].selection[0], "n4"); // 205 pushes minus the 5 dropped oldest
});

test("the interaction model is pure: frozen states, models and history survive every operation", () => {
  const I = loadInteract();
  const model = deepFreeze(structuredClone(hitModel));
  const st = deepFreeze(I.createState());
  const h = deepFreeze(I.createHistory(st));
  const before = JSON.stringify({ model, st });

  // every public operation runs against frozen inputs without mutating them
  // (ESM strict mode throws on any assignment to a frozen object).
  I.panState(st, -10, -10, model, SMALL_VIEW);
  I.zoomState(st, 1.2, model, SMALL_VIEW);
  I.zoomToCursorState(st, model, SMALL_VIEW, 100, 100, 2);
  I.fitToView(st, model, SMALL_VIEW);
  I.hitTest(model.nodes, [150, 120]);
  I.visibleNodes(model, st);
  I.visibleEdges(model, st);
  I.matchesQuery(model.nodes[0], "a");
  I.selectNode(st, "el:a", { additive: true });
  I.clearSelection(I.selectNode(st, "el:a"));
  I.selectAt(st, model, [150, 120], { additive: true });
  I.setQuery(st, "q");
  I.toggleSemanticLayer(st);
  const committed = I.commit(h, I.panState(st, -10, -10, model, SMALL_VIEW), st);
  I.setEphemeral(h, st);
  I.undo(committed);
  I.redo(I.undo(committed));

  assert.equal(JSON.stringify({ model, st }), before); // inputs byte-identical afterwards
});

test("modelToSvg is deterministic: the same model produces a byte-identical standalone SVG", () => {
  const model = layoutScene(scene);
  const svg1 = modelToSvg(model);
  const svg2 = modelToSvg(model);
  assert.equal(svg1, svg2);
  assert.equal(svg1, modelToSvg(structuredClone(model))); // same content -> same bytes
  assert.equal(svg1, modelToSvg(model, {})); // explicit empty options == default

  // standalone document markers
  assert.ok(svg1.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(svg1.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg1.includes(`viewBox="0 0 ${model.width} ${model.height}"`));
  // content from the model: scene id, a key, an edge label
  assert.ok(svg1.includes(model.sceneId));
  assert.ok(svg1.includes(">C1<"));
  assert.ok(svg1.includes("dependency"));

  // XML escaping of hostile titles
  const hostile = modelToSvg(hitModel);
  assert.ok(hostile.includes("Beta &amp; &lt;b&gt;gamma&lt;/b&gt;"));
  assert.ok(!hostile.includes("<b>gamma"));

  // selection rings: only the selected variant carries the expanded ring
  const vision = model.nodes.find((n) => n.id === "el:vision");
  const withSel = modelToSvg(model, { selected: ["el:vision"] });
  assert.notEqual(withSel, svg1);
  assert.ok(withSel.includes(`x="${vision.x - 4}"`));
  assert.ok(!svg1.includes(`x="${vision.x - 4}"`));

  // invalid input is a typed error, not a crash
  assert.throws(() => modelToSvg(null), TypeError);
});

test("keyboard navigation order is deterministic: visibleNodes keeps the model's id order", () => {
  const I = loadInteract();
  const model = layoutScene(scene);
  const ids = I.visibleNodes(model, { query: "" }).map((n) => n.id);
  assert.deepEqual(ids, [...ids].sort()); // model order is id-sorted
  const filtered = I.visibleNodes(model, { query: "o" }).map((n) => n.id);
  assert.deepEqual(filtered, filtered.filter((id) => ids.indexOf(id) >= 0)); // subset preserves order
  assert.ok(filtered.length > 1); // the sample really has several 'o' matches
});