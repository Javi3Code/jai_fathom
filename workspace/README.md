# FATHOM workspace — live read-only viewer

The functional workspace over real core scenes
(`odd/tasks/fathom-visual-workspace-v1.md`, S1/S2): a minimal dependency-free
HTTP bridge (`server.mjs`) wrapping the semantic core, plus a browser viewer
shell (`index.html` + `app.js`) that renders live scenes through the existing
pure renderer pipeline (`renderer/render.js`, `renderer/interact.js` — loaded
as-is, no duplicated layout/render/interaction logic).

**The viewer is read-only; the bridge's only write surface is the record-only
proposal → human-decision discipline (ADR 0005).** `POST /api/proposals`
creates a `pending` proposal through the core `proposeAction` and
`POST /api/proposals/:id/decide` records a human decision through the core
`decideProposal` — neither ever mutates the scene or the store. The scene file
stays byte-identical; the bridge's durable proposal ledger
(`workspace/proposal-ledger.json`, gitignored) is the only document written
from an HTTP request. Every other non-GET method is rejected `405`.

## Run

No build step — the bridge runs under `tsx` against `core/src` (the same
loader pattern as `core/bench/bench.mjs`; it falls back to `core/dist` after
`pnpm --dir core build`, so plain `node workspace/server.mjs` also works):

```sh
# from the repo root
core/node_modules/.bin/tsx workspace/server.mjs
```

Then open <http://127.0.0.1:4173/>. The bridge binds to `127.0.0.1` only and
rejects any non-loopback Host/Origin with `403 forbidden_host` (the
DNS-rebinding guard).

Environment:

| Variable                | Default                            | Meaning                                                       |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------- |
| `FATHOM_SCENES_DIR`     | `./scenes`                         | scenes directory (same resolution as the MCP server)          |
| `FATHOM_WORKSPACE_PORT` | `4173`                             | listen port                                                   |
| `FATHOM_LEDGER_PATH`    | `./workspace/proposal-ledger.json` | durable proposal ledger — the write path's only written document |

## Endpoints

Read-only `GET` routes plus the record-only `POST` write path; every other
method is rejected `405 method_not_allowed`.

| Route | Method | Response |
| ---------------------------- | ------ | -------- |
| `/api/health`                | GET    | `{ ok: true }` |
| `/api/spaces`                | GET    | `{ spaces: [{ space_id, title?, kind? }] }` — board.json spaces when a valid board exists; otherwise the scene files in the scenes dir (board/command-log/version-snapshots documents and `*.lock` excluded). A missing/corrupt board degrades to the file listing or an empty list, never a crash. |
| `/api/proposals`             | GET    | `?space_id=…` — a read-only listing of the bridge ledger entries for that space (proposal_id, state, preview, payload, variants). No scene read, no write; an unknown space lists empty. `400 invalid_input` for a missing/bad space_id. |
| `/api/sessions`              | GET    | `?space_id=…` — the space's work sessions through the core board reader (read-only). A missing board degrades to an empty list, never a crash; `400 invalid_input` for a missing/bad space_id. |
| `/api/inbox`                 | GET    | `?space_id=…` (`&limit=1..500`) — the space's decision-queue items through the core `listInbox` aggregation (read-only). A missing board degrades to an empty list + zero totals; `400 invalid_input` for a missing/bad space_id. |
| `/api/scenes/:id`            | GET    | the validated, upgrade-on-read scene JSON via the core `getScene`. Errors: `404 scene_not_found`, `400 invalid_input` (grammar), `422` for other typed domain failures, `500 internal` — typed code in the body, never a stack trace or an absolute host path. |
| `/`, `/index.html`, `/app.js`, `/ui-view.mjs`, `/renderer/render.js`, `/renderer/interact.js`, `/ui/tokens.css`, `/ui/glass.css`, `/ui/components.js` | GET | the static viewer surface (fixed whitelist, read-only): the viewer shell, the pure UI skeleton view helper (`ui-view.mjs`), the renderer scripts, and the shared Fathom Glass stylesheets + web components from the repo's `ui/` directory. |
| `/api/proposals`             | POST   | `{ space_id, actor, change_kind, target?, payload?, preview?, variants? }` — creates a PENDING proposal via the core `proposeAction` (record-only) and records it in the bridge ledger; `201 { proposal_id, status: "pending" }`. The editing kinds `modify`/`discard` require `payload.element_id`; `variants` is the optional candidate set (2..5). `400 invalid_input`, `404 scene_not_found`. Never writes the scene. |
| `/api/proposals/:id/decide`  | POST   | `{ outcome, actor, selected_variant?, patch? }` — records the human decision (accepted/modified/rejected) via the core `decideProposal` and returns the decided proposal. `404 not_found` (unknown id), `400 invalid_input`, `409 already_decided`. Never writes the scene. |

## Viewer

- Space picker from `/api/spaces`; selecting a space fetches `/api/scenes/:id`
  and renders it through the pure pipeline: `FathomRender.layoutScene(scene)`
  → RenderModel → `FathomRender.drawScene(ctx, model)`.
- `FathomInteract` drives pan/zoom/hit-test/selection/search; the semantic
  inspector reads the live RenderModel.
- The prompt → propose → decide loop (the `ui/` web components) writes through
  `POST /api/proposals` / `POST /api/proposals/:id/decide` — record-only; the
  canvas never mutates the scene.
- Bridge errors (no spaces, scene fetch failure) surface as a visible message,
  never a blank canvas.

### UI skeleton view (scenes with `semantic_layer.ui_surfaces`)

Scenes whose `semantic_layer.ui_surfaces` is non-empty are drawn as a **UI
skeleton canvas** instead of the element canvas: the viewer lays the scene out
through the renderer's pure `FathomRender.layoutUiSkeleton(scene, mode)` model
and paints each box (rect + role/label text) from the model's geometry and
resolved visuals - deterministic 2D-context painting, no DOM measuring. The
raw scene comes from the existing `GET /api/scenes/:id` (it already returns
`ui_surfaces` and the optional `visual_layer.ui_boxes`); no server contract
change.

- **View-mode toggle** (toolbar button `Vista UI`, the `btn-semantic`
  aria-pressed precedent): **Esqueleto** (skeleton-only, the default - ignores
  `visual_layer.ui_boxes`, wireframe geometry/defaults) <-> **Estilo** (styled
  - uses the stored `ui_boxes` overrides; missing/invalid fields fall back to
  the skeleton geometry/defaults).
- The toggle is a **view mode only**: it changes the view state and
  re-renders; the scene and its stored `visual_layer.ui_boxes` styles are
  never written, so toggling back restores the exact styled render. A fresh
  scene always starts in the default skeleton-only mode.
- Scenes **without** `ui_surfaces` keep today's element canvas untouched
  (the toggle is disabled for them).
- The pure view state lives in `workspace/ui-view.mjs` (classic browser
  script exposing `globalThis.FathomUiView`, no CommonJS/ES module export
  branch, served read-only by the bridge): `hasUiSurfaces(scene)`,
  `normalizeUiViewMode(mode)`, `toggleUiViewMode(mode)`,
  `uiSkeletonView(scene, mode, layoutUiSkeleton)`, `uiViewModeLabel(mode)`,
  `uiViewControls(scene, mode)` and
  `applyUiViewControls(button, scene, mode, sceneReady)`. It is DOM-free, so
  the whole toggle behaviour is testable in Node.
- `uiViewControls(scene, mode)` is the single source of the user-facing
  view-control state: `{ enabled, mode, label, pressed, status }` — the
  toggle button is disabled when `enabled` is false (scenes without
  `ui_surfaces`), `label` is `Vista UI: Esqueleto` / `Vista UI: Estilo`,
  `pressed` is the `aria-pressed` value (`"true"` for styled, `"false"` for
  skeleton) and `status` is the toggle status line.
- `applyUiViewControls(button, scene, mode, sceneReady)` applies that state
  observably to the toggle through a **minimal element interface**
  (`disabled`, `textContent`, `setAttribute` — no DOM in `ui-view.mjs`):
  disabled when the scene is not ready or has no `ui_surfaces`, the mode
  label as text, and `aria-pressed` from `pressed`. It is the one function
  that mutates: it **mutates the received button's** minimal interface
  (`disabled`, `textContent`, `aria-pressed`) and never mutates the scene.
  The button must carry `setAttribute` — a missing button or one without
  `setAttribute` fails loudly with an explicit `TypeError` **before any
  mutation** (all-or-nothing: no silent no-op, no partial state). `app.js`
  only calls this helper (and reads `status` from `uiViewControls`); the
  wiring is pinned behaviorally in `workspace/test/ui-view.test.mjs` by
  booting the real `app.js` over a fake DOM — not by substring proofs of its
  source.
- **Global-only load contract**: `ui-view.mjs` is a classic script that
  exposes **only** `globalThis.FathomUiView` — no CommonJS (`module.exports`)
  and no ES module export syntax. `index.html` loads it with a plain
  `<script>` tag before `app.js`; Node tests execute the same classic script
  via a side-effect import and read the global. Pinned by tests: a dynamic
  import produces an empty module namespace (no named exports), and loading
  the file in a fresh sandbox (no `module`/`exports` in scope) attaches the
  global with the full pure API.

### Command palette + two-keystroke model (ADR 0015)

The viewer's keyboard-first interaction contract
(`docs/ai/adr/0015-command-palette-and-two-keystroke-model.md`, S5):

- **⌘K palette = the front door.** The `fg-palette` component (`ui/components.js`)
  is the single keyboard door; its command list comes from the pure
  `commandCatalog(context)` in `ui-view.mjs`, refreshed on every state change.
  The catalog is ordered **primary → secondary → view**: the primary action
  leads (the front door), the secondary group is the ⌘K secondary-actions
  panel, then the read-only view commands. `enabled` tracks the context
  (scene/selection/pending-candidate/inline-draft); the runners guard the
  disabled ones with a guiding status.
- **Two-keystroke model** (`resolveEnterAction`): on the canvas, **Enter =
  the primary action on the selected element** — launching a harness session
  (a client-side draft in the *Sesiones de harness* panel; view-only, never a
  scene/store write). Enter on an *unselected* focused node still selects it,
  and shift+Enter keeps the additive toggle (the previous behavior); Escape /
  Clear still clear the selection. **⌘K = the secondary-actions panel.**
  Behavior note: Enter on an already-selected node used to be a no-op
  (`selectNode` is idempotent); it now launches the primary action.
- **Searchable `?` cheatsheet** (`cheatsheetEntries` + `searchCheatsheet`):
  `?` opens the cheatsheet, the search input filters the listing
  (case-insensitive substring over keys + label + group; empty/invalid
  queries are total), Escape / ✕ close it. Escape closes the modal from
  **any focus** while it is open (a document-level listener — the search
  input is not the only focusable surface), and opening it from the ⌘K
  palette command runner focuses the search input too (the re-focus is
  deferred past the palette component's opener-restore after `run()`).
- **Inline→session promotion** (`createSessionDraft` / `promoteSessionDraft`):
  a submitted prompt lands as an **inline draft** (the chip above the prompt
  bar); **P** (or the palette's *promote* command) promotes it to the harness
  session panel. The session drafts are immutable pure state — deterministic
  `sdraft:N` ids, new arrays on every transition. The viewer bounds the
  listing (`SESSION_DRAFTS_MAX = 20` in `app.js`): past the cap the oldest
  drafts are evicted first and the ids are re-indexed by position, so a long
  keyboard session grows neither the array nor the panel without bound and
  the ids stay unique. The eviction is **announced, never silent**: the status
  line carries the number of oldest drafts dropped plus the cap. The draft
  `scope` keeps the baseline «sin alcance» text when there is no selection —
  the structural `null` of the scope chip never leaks into the draft field —
  and the harness row renders the draft scope directly (single source of
  truth, no masking fallback).
- **Design gates**: contrast — existing `--fg-*` tokens only (no new colors);
  visible focus — the shell's `:focus-visible` accent ring;
  focus restored on close — the cheatsheet records its opener and restores
  focus on Escape/✕ (the palette component does the same for ⌘K);
  `prefers-reduced-motion` — the cheatsheet appearance animation lives inside
  `@media (prefers-reduced-motion: no-preference)` and simply appears under
  `reduce`.

The pure ADR 0015 state lives in `workspace/ui-view.mjs` alongside the view
helpers: `resolveEnterAction(ctx)`, `commandCatalog(ctx)`,
`cheatsheetEntries()`, `searchCheatsheet(query)`,
`createSessionDraft(drafts, entry, state)`, `promoteSessionDraft(drafts, id)`
plus the `ENTER_ACTION_*` / `GROUP_*` / `SESSION_STATE_*` constants. All DOM-free
and total, so the whole contract is testable in Node; the observable wiring is
pinned in `workspace/test/ui-view.test.mjs` by booting the real `app.js` over
a fake DOM (palette front door, Enter two-keystroke, `?` cheatsheet with focus
restored, inline→session promotion).

## Tests

```sh
# from the repo root (bridge endpoint tests, node:test under tsx)
core/node_modules/.bin/tsx --test workspace/test/server.test.mjs

# UI skeleton view + toggle + ADR 0015 interaction contract tests
# (pure helper + fake-DOM boot + static surface)
core/node_modules/.bin/tsx --test workspace/test/ui-view.test.mjs
```

The core suite (`pnpm --dir core test`, incl. the v0.13 decoupling test) and
`pnpm --dir core typecheck` stay green — the workspace adds nothing to
`core/src` (the decoupling scan covers `core/src` only).