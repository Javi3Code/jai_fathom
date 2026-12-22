# FATHOM reference renderer (T1 stack decision)

Minimal, real reference renderer for the FATHOM thinking space. TypeScript +
vanilla Canvas 2D was chosen as the reference stack; this directory is the
proof, kept OUTSIDE `core/src` so the v0.13 decoupling boundary test (which
scans `core/src` for DOM/canvas usage) keeps passing. No new dependencies, no
build step.

## Files

- `render.js` — the renderer. Dual-loadable classic script (browser global
  `FathomRender` + Node `require`): `demo.html` must render from `file://`,
  where ES module imports are CORS-blocked.
  - `layoutScene(scene) -> RenderModel` — PURE, deterministic (golden-angle
    spiral, djb2-hashed edge bows; no DOM, no `Math.random`, no scene
    mutation). Same scene → byte-identical model.
  - `drawScene(ctx, model)` — the only DOM-facing half; paints the FATHOM
    Navy HUD Glass language (`design/fathom-workspace/DESIGN.md`, `n` tokens):
    navy `#0A1628` base, cyan `#22D3EE` data, amber `#F59E0B` reserved for
    action / the human gate (pending proposals) / crystallized relations.
- `test/render.test.mjs` — boundary contract tests (node:test, DOM-free):
  determinism/purity of `layoutScene`, RenderModel renderer-agnosticism (two
  renderers over the same model see the same node/edge sets), tone mapping
  (crystal → amber edge, pending proposal → amber node), geometry sanity.
- `export-scene.mjs` — builds the sample scene through the core's PUBLIC API
  (`buildSceneBulk` + `crystallizeRelation` + `proposeAction`) and writes
  `sample-scene.json` + `sample-scene.js`.
- `sample-scene.json` / `sample-scene.js` — generated sample scene (nodes,
  free-form edges, a draft relation, a crystallized relation, a pending
  proposal). Regenerate after changing the export script.
- `demo.html` — self-contained page; open it directly (double-click) and it
  renders the sample scene.

## RenderModel contract (the swappable boundary)

```js
{
  sceneId: string,
  width: number, height: number,          // model space (1200x800)
  nodes: [{                                // sorted by id
    id, kind,                              // "node"|"container"|"document"|"media"|"comment"|"proposal"
    title, key, shape,                     // shape: "card"|"ellipse"|"diamond"|"frame"
    tone,                                  // "cyan" (data) | "amber" (action/gate/crystal) | "muted"
    x, y, w, h, tags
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

Any renderer consumes a RenderModel; two renderers over the same model see the
same node/edge sets (pinned by the test suite). The scene JSON stays the only
core↔renderer coupling point (v0.13 invariant).

## Commands (from the repo root)

```sh
core/node_modules/.bin/tsx renderer/export-scene.mjs   # regenerate the sample scene
node --test renderer/test/render.test.mjs              # run the boundary tests
open renderer/demo.html                                # or double-click it
```