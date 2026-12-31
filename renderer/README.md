# FATHOM reference renderer (T1 stack decision)

Minimal, real reference renderer for the FATHOM thinking space — now an
interactive reference canvas (backlog B3). TypeScript-free, dependency-free
vanilla JS; this directory is the proof, kept OUTSIDE `core/src` so the
v0.13 decoupling boundary test (which scans `core/src` for DOM/canvas usage)
keeps passing. No new dependencies, no build step, no external URLs: the demo
works from `file://` (classic scripts; ES module imports are CORS-blocked
there).

## Files

- `render.js` — the renderer. Dual-loadable classic script (browser global
  `FathomRender` + Node `require`).
  - `layoutScene(scene) -> RenderModel` — PURE, deterministic (golden-angle
    spiral, djb2-hashed edge bows; no DOM, no `Math.random`, no scene
    mutation). Same scene → byte-identical model.
  - `drawScene(ctx, model)` — the only Canvas-facing half; paints the FATHOM
    Navy HUD Glass language (`design/fathom-workspace/DESIGN.md`, `n` tokens):
    navy `#0A1628` base, cyan `#22D3EE` data, amber `#F59E0B` reserved for
    action / the human gate (pending proposals) / crystallized relations.
  - `modelToSvg(model, {selected}) -> string` — PURE serialisation of a
    RenderModel to a standalone SVG document. Deterministic: the same model
    (and options) always produces byte-identical bytes; mirrors `drawScene`
    (grid, tones, dashed drafts, pending-gate dash, mono key chips) and
    XML-escapes hostile titles.
  - `layoutUiSkeleton(scene, mode) -> UiSkeletonModel` (0.7.0 UI skeleton) —
    PURE, deterministic layout of `semantic_layer.ui_surfaces` boxes: each box
    carries `box_id`, `surface_id`, `parent`, `role`, optional `label`,
    geometry `x/y/w/h`, `styled` flag and resolved `fill`/`stroke`/`textColor`;
    surfaces sorted by id/title, one root spanning its surface slot, children
    nested recursively in sorted (`box_id`) grids (DFS pre-order boxes).
    Modes: `"skeleton"` (default; ignores `visual_layer.ui_boxes` completely,
    wireframe defaults, every box `styled: false`) and `"styled"` (reads the
    renderer-owned opaque `ui_boxes[box_id]`: optional finite numeric `x,y,w,h`
    overrides with `w,h > 0` plus `fill`/`stroke`/`textColor` validated as
    real CSS colors: hex `#rgb`/`#rrggbb`/`#rrggbbaa`, `rgb()`/`rgba()` and
    `hsl()`/`hsla()` with syntactically valid numeric args, or a standard CSS
    named color (case-insensitive, CSS Color 4 table + `transparent`). Per
    CSS Color 4, out-of-range numeric args are CLAMPED, not rejected: rgb
    components 0–255 (or 0–100%), saturation/lightness 0–100%, alpha 0–1 (or
    0–100%); the hue is modular, so any finite angle is valid. The clamped
    color lands in the model and the SVG (e.g. `rgb(300, 0, 0)` →
    `rgb(255, 0, 0)`); in-range tokens pass through byte-identical. Malformed
    tokens (`none`, misspelled hex/names, non-numeric or wrongly-counted
    args, empty/overlong or arbitrary strings) fall back to skeleton
    geometry/defaults in both the model and the SVG without throwing). The
    scene and its stored style map are never mutated by either mode; unknown
    modes fall back to skeleton-only.
  - `uiSkeletonToSvg(model) -> string` — PURE serialisation of a UI skeleton
    model (both modes) to a deterministic standalone SVG: surfaces emitted as
    `<g class="ui-surface">` groups with their box `<g class="ui-box">`
    children (role/parent/styled data attributes), rect + label text, XML-
    escaped titles/labels/attributes, no DOM.
- `interact.js` — the PURE interaction model (browser global
  `FathomInteract` + Node `require`, dual-loadable like `render.js`). No DOM,
  no events, no timers — every function is pure and immutable, so canvas
  behaviour is testable in Node and `demo.html` stays a thin wiring shell:
  - viewport pan/zoom: `screenToModel` / `modelToScreen` / `panViewport` /
    `zoomToCursor` (zoom-to-cursor invariant) / `zoomBy` / `viewportToFit` /
    `clampViewport`;
  - hit testing: `hitTest(nodes, point)` — topmost node (draw order = array
    order), containers stay BEHIND children in either array order, bounding
    boxes (matching how `drawNode` paints every shape);
  - selection: `selectNode` (click replaces, shift toggles add/remove),
    `clearSelection`, `selectAt` (visibility-aware click);
  - search/filter: `matchesQuery` (key / title / tags→semantic_type,
    case-insensitive), `visibleNodes`, `visibleEdges`;
  - semantic-layer toggle: `showSemantic` hides the connection layer (typed
    relations + free-form edges); nodes stay laid out — structure is the
    layout, not the toggle;
  - history: `createHistory` / `commit` / `setEphemeral` / `undo` / `redo` /
    `canUndo` / `canRedo` — view-state snapshots over NAVIGATION and
    SELECTION only (capped at `MAX_HISTORY = 200`); filter and toggle changes
    are ephemeral. Scene editing is deliberately absent (agent actions are
    proposals with a human gate, never silent writes), so there is no
    scene-edit history to fake.
  - Immutability discipline: operations never mutate inputs and return the
    INPUT STATE ITSELF when nothing would change (identity) — that is what
    keeps the history free of empty entries.
- `test/render.test.mjs` — boundary contract + interaction model tests
  (node:test, DOM-free): determinism/purity of `layoutScene`, RenderModel
  renderer-agnosticism, tone mapping, geometry sanity, UI skeleton layout/SVG
  (determinism/purity, skeleton vs styled modes, style overrides and fallback,
  tree nesting/order, malformed-tree defensiveness, escaping), plus pins for
  the interaction model — pan/zoom math and clamping, the zoom-to-cursor
  invariant, hit-testing topmost/containers, selection add/remove/clear,
  filter, layer toggle, history undo/redo (including gesture commits and the
  cap), purity under frozen inputs, and SVG export determinism.
- `export-scene.mjs` — builds the sample scene through the core's PUBLIC API
  (`buildSceneBulk` + `crystallizeRelation` + `proposeAction`) and writes
  `sample-scene.json` + `sample-scene.js`.
- `sample-scene.json` / `sample-scene.js` — generated sample scene (nodes,
  free-form edges, a draft relation, a crystallized relation, a pending
  proposal). Regenerate after changing the export script.
- `demo.html` — self-contained interactive page; open it directly
  (double-click) and it runs the sample scene through the pure model.

## Interaction model — why it stays testable without DOM

`interact.js` keeps the whole interaction surface as pure functions over two
plain data shapes — a viewport `{x, y, scale}` (screen = model·scale + pan)
and a state `{viewport, selection, query, showSemantic}` — plus a history
`{state, past, future}`. There is no document/window reference anywhere, so
`node --test` exercises every behaviour (clamp rules, anchor preservation,
container priority, toggle semantics, undo/redo) directly; the demo only
maps DOM events onto these calls and paints.

Documented clamp rule (pinned by the tests): the scale is clamped into
`[MIN_SCALE = 0.25, MAX_SCALE = 4]`; when the scaled model FITS inside the
viewport it is centered (pan is then fully determined — pan stays inert until
you zoom in); when the model is LARGER it must cover the viewport (no empty
gaps at the edges). Zoom-to-cursor preserves the model point under the
anchor whenever the clamp does not bind.

## Canvas capabilities (demo.html)

- Pan by dragging the background; wheel zooms to the cursor (consecutive
  wheel ticks coalesce into ONE history entry); Fit button.
- Click selects the topmost visible node (shift-click toggles add/remove;
  a miss clears); selection + keyboard focus rings drawn as overlays.
- Semantic inspector panel: key, category, semantic_type, tone, tags,
  proposal state, and the relations/edges touching the selection — all read
  from the RenderModel.
- Keyboard: the canvas is focusable; arrows move between visible nodes
  (cyclic), Enter selects (shift toggles), Escape clears, `+`/`−` zoom,
  Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z (or Ctrl+Y) redo. Tab is NOT trapped —
  it leaves the canvas for the controls, as standard keyboard access
  requires. Focus rings are visible (`:focus-visible` cyan outline) and a
  polite live status line announces focus/selection changes.
- Semantic-layer toggle (aria-pressed) hides/shows the connection layer;
  search box filters by key / title / semantic type.
- Export: SVG via the pure `modelToSvg` (deterministic standalone document,
  selection rings included); PNG via an offscreen canvas + `toBlob` (2x).
- Navy HUD Glass tokens throughout (navy base, cyan data, amber reserved for
  the export actions and pending-gate readouts); transitions exist only
  under `prefers-reduced-motion: no-preference`.

## RenderModel contract (the swappable boundary)

```js
{
  sceneId: string,
  width: number, height: number,          // model space (1200x800)
  nodes: [{                                // sorted by id
    id, kind,                              // "node"|"container"|"document"|"media"|"comment"|"proposal"
    title, key, shape,                     // shape: "card"|"ellipse"|"diamond"|"frame"
    tone,                                  // "cyan" (data) | "amber" (action/gate/crystal) | "muted"
    x, y, w, h, tags                       // tags: [category, semantic_type, (proposal state)]
  }],
  edges: [{                                // sorted by id
    id, kind,                              // "edge" (free-form) | "relation" (typed record)
    source, target, label,
    tone,                                  // amber = crystallized relation
    stroke,                                // "solid" | "dashed" (draft)
    points: [[x, y], ...]                  // polyline, source -> target
  }]
}
```

Any renderer consumes a RenderModel; two renderers over the same model see
the same node/edge sets (pinned by the test suite). The scene JSON stays the
only core↔renderer coupling point (v0.13 invariant).

## UI skeleton render model (0.7.0 UI surfaces)

The additive UI-skeleton pipeline sits beside the element pipeline and never
alters `layoutScene`/`drawScene`/`modelToSvg` for element scenes:

```js
// layoutUiSkeleton(scene, "skeleton" | "styled")
{
  sceneId, mode: "skeleton" | "styled",
  width: 1200, height: 800,
  surfaces: [{ surface_id, title, x, y, w, h }],     // sorted by id/title
  boxes: [{                                        // DFS pre-order per surface
    box_id, surface_id, parent, role, label?,      // label omitted when absent
    x, y, w, h,
    styled,                                        // true only in styled mode with a ui_boxes object entry
    fill, stroke, textColor, depth                 // resolved visuals (wireframe defaults + valid overrides)
  }]
}
```

- `skeleton` mode ignores `visual_layer.ui_boxes` entirely; a styled scene
  yields the exact same skeleton model/SVG as its style-less twin.
- `styled` mode interprets only the renderer-owned opaque `ui_boxes[box_id]`
  fields it knows (`x`, `y`, `w`, `h` finite numeric; `w`/`h` > 0; `fill`,
  `stroke`, `textColor` real CSS color tokens ≤ 64 chars — hex
  `#rgb`/`#rrggbb`/`#rrggbbaa`, `rgb()`/`rgba()`, `hsl()`/`hsla()` with valid
  numeric args, or a standard CSS named color). Per CSS Color 4, out-of-range
  numeric args are CLAMPED, not rejected (rgb components 0–255 or 0–100%,
  saturation/lightness 0–100%, alpha 0–1 or 0–100%; the hue is modular, so
  any finite angle is valid): the clamped color lands in the model and the
  SVG (`rgb(300, 0, 0)` → `rgb(255, 0, 0)`, `hsl(120, 150%, 50%)` →
  `hsl(120, 100%, 50%)`), while in-range tokens pass through byte-identical.
  Malformed values (`none`, `#zzz`, misspelled names, non-numeric or
  wrongly-counted args, empty/overlong, arbitrary strings) fall back to
  skeleton geometry/defaults in the model and the SVG and never throw; an
  invalid `textColor` falls back to the default text color, never leaving
  text invisible. The stored style map is never modified (toggling view mode
  never writes the scene).
- Malformed inputs (non-array `ui_surfaces`, junk box entries, multiple roots,
  unknown parents, cycles) are handled defensively and deterministically; a
  scene without surfaces produces an empty model (`boxes: []`, `surfaces: []`).

## Commands (from the repo root)

```sh
core/node_modules/.bin/tsx renderer/export-scene.mjs   # regenerate the sample scene
node --test renderer/test/render.test.mjs              # boundary + interaction tests
open renderer/demo.html                                # or double-click it
```