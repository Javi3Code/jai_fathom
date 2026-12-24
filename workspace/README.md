# FATHOM workspace — live read-only viewer

The functional read-only workspace over real core scenes
(`odd/tasks/fathom-visual-workspace-v1.md`, S1/S2): a minimal dependency-free
HTTP bridge (`server.mjs`) wrapping the semantic core, plus a browser viewer
shell (`index.html` + `app.js`) that renders live scenes through the existing
pure renderer pipeline (`renderer/render.js`, `renderer/interact.js` — loaded
as-is, no duplicated layout/render/interaction logic).

**Read-only v1: the bridge exposes no write/mutation endpoint and no viewer
control mutates the scene or the store.** The only write path in the product
stays the proposal → human-decision discipline (ADR 0005) through the MCP
server.

## Run

No build step — the bridge runs under `tsx` against `core/src` (the same
loader pattern as `core/bench/bench.mjs`; it falls back to `core/dist` after
`pnpm --dir core build`, so plain `node workspace/server.mjs` also works):

```sh
# from the repo root
core/node_modules/.bin/tsx workspace/server.mjs
```

Then open <http://127.0.0.1:4173/>. The bridge binds to `127.0.0.1` only.

Environment:

| Variable               | Default      | Meaning                                        |
| ---------------------- | ------------ | ---------------------------------------------- |
| `FATHOM_SCENES_DIR`    | `./scenes`   | scenes directory (same resolution as the MCP server) |
| `FATHOM_WORKSPACE_PORT`| `4173`       | listen port                                    |

## Endpoints (all GET; every other method is rejected 405)

| Route              | Response                                                                  |
| ------------------ | ------------------------------------------------------------------------- |
| `/api/health`      | `{ ok: true }`                                                            |
| `/api/spaces`      | `{ spaces: [{ space_id, title?, kind? }] }` — board.json spaces when a valid board exists; otherwise the scene files in the scenes dir (board/command-log/version-snapshots documents and `*.lock` excluded). A missing/corrupt board degrades to the file listing or an empty list, never a crash. |
| `/api/scenes/:id`  | the validated, upgrade-on-read scene JSON via the core `getScene`. Errors: `404 scene_not_found`, `400 invalid_input` (grammar), `422` for other typed domain failures, `500 internal` — typed code in the body, never a stack trace or an absolute host path. |
| `/`, `/index.html`, `/app.js`, `/renderer/render.js`, `/renderer/interact.js` | the static viewer surface (fixed whitelist, read-only). |

## Viewer

- Space picker from `/api/spaces`; selecting a space fetches `/api/scenes/:id`
  and renders it through the pure pipeline: `FathomRender.layoutScene(scene)`
  → RenderModel → `FathomRender.drawScene(ctx, model)`.
- `FathomInteract` drives pan/zoom/hit-test/selection/search; the semantic
  inspector reads the live RenderModel.
- Bridge errors (no spaces, scene fetch failure) surface as a visible message,
  never a blank canvas.

## Tests

```sh
# from the repo root (bridge endpoint tests, node:test under tsx)
core/node_modules/.bin/tsx --test workspace/test/server.test.mjs
```

The core suite (`pnpm --dir core test`, incl. the v0.13 decoupling test) and
`pnpm --dir core typecheck` stay green — the workspace adds nothing to
`core/src` (the decoupling scan covers `core/src` only).