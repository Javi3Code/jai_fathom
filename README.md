# FATHOM

**The intelligent thinking space.** A canvas where humans and AI agents build visual
knowledge together: not an AI whiteboard, but a thinking and design environment where an
idea starts messy, develops through conversation with agents, becomes diagrams, and ends
as a designed system.

Three pillars:

- **Visual Workspace** — a canvas as a first-class surface for knowledge, not just documents.
- **Agent Intelligence** — agents that reason over the scene and act through proposals.
- **Human-Agent Collaboration** — agent actions are proposals with preview and human
  approval, never silent writes.

## What's in the repo

- **`core/`** — the semantic core, [`@fathom/core`](core/README.md): a two-layer scene
  JSON contract (visual "how it looks" + semantic "what it means"), stable element keys,
  agent proposals with human approval, an atomic scene store, version restore (Time
  Travel), and a frozen **41-tool MCP surface** plus a 7-tool discovery surface
  (including the optional Rhizoma memory tools). Scene
  contract **0.7.0** (including the ADR 0016 UI skeleton surfaces: `semantic_layer.ui_surfaces[]`
  and the optional opaque `visual_layer.ui_boxes` style map), board contract **0.3.0**.
  Publishable as a library — the `fathom-mcp` and `fathom-mcp-discovery` bins, Agent Card
  at `core/agent-card.json`.
- **`workspace/`** — a read-only live viewer over real core scenes: a dependency-free
  HTTP bridge ([`workspace/server.mjs`](workspace/server.mjs)) plus a browser viewer
  rendering through the pure renderer pipeline, with the ADR 0005 proposal write path
  (record-only — never a silent write). Scenes with `semantic_layer.ui_surfaces` render
  as a UI skeleton canvas via the pure view helper `workspace/ui-view.mjs`, with a
  view-only toolbar toggle **Esqueleto ↔ Estilo** (default skeleton-only; toggling never
  mutates the scene, stored styles preserved); scenes without surfaces keep the element
  canvas. See [`workspace/README.md`](workspace/README.md).
- **`renderer/`** — the reference canvas in dependency-free vanilla JS
  ([`renderer/README.md`](renderer/README.md)): pure interaction model
  (`renderer/interact.js`), pure layout/draw (`renderer/render.js`), pure SVG export,
  plus the additive pure UI skeleton functions `layoutUiSkeleton(scene, mode)`
  (`skeleton` | `styled` deterministic tree layout of `ui_surfaces` boxes) and
  `uiSkeletonToSvg(model)`; `renderer/demo.html` works from `file://`.
- **`ui/`** — the Fathom Glass design system: design tokens + liquid-glass material
  (`ui/tokens.css`, `ui/glass.css`) and embeddable web components (panel, button,
  palette, review-bar — `ui/components.js`).
- **`src-tauri/`** — a Tauri v2 desktop shell embedding the `ui/` bundle in a system
  webview.
- **`audio/`** — an agnostic STT/TTS adapter module (ports + config-bound local adapters;
  the ADR 0006 module shape).
- **`core/bench/`** — a repeatable large-scene scale benchmark (a measurement tool, not a
  test; [`core/bench/README.md`](core/bench/README.md)): scene scale paths plus inbox
  (`listInbox`), board pulse (`boardPulse`) and command-log append measurements, with the
  documented O(n)-per-append growth bound.
- **Process** — [`INTEGRATIONS.md`](INTEGRATIONS.md) (external developer guide: MCP
  deployment, the optional Rhizoma memory provider, library integration, the
  agent-creation tutorial, contract migrations),
  [`WORKFLOWS.md`](WORKFLOWS.md) (task-oriented workflow walkthroughs over the frozen
  41-tool MCP surface, plus the end-to-end idea → diagram walkthrough),
  [`RELEASING.md`](RELEASING.md) (the `@fathom/core` release procedure), and
  [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (core install/test/typecheck/
  build on the gating `ubuntu-latest` + `macos-latest` + `windows-latest` matrix —
  Windows is a gating CI signal since the lock portability hardening).

Local-only (gitignored): `docs/ai/` (the product blueprint), `odd/` (ODD task tracking),
`design/` (design canvases), `.agents/` (agent skills).

## Run it

The semantic core lives in [`core/`](core/) (Node >= 22, pnpm). Build it once:

```sh
cd core
pnpm install
pnpm build       # tsc -> dist/
```

### (a) The MCP server

A stdio MCP server — the surface other agents and tools embed:

```sh
FATHOM_SCENES_DIR=./scenes node dist/mcp/server.js   # or: fathom-mcp (bin)
```

For context-budget-constrained agents, the **discovery surface** is a second stdio server
exposing 7 tools (`fathom_discover`, `fathom_tools`, `fathom_invoke`, `fathom_element`, plus
the three optional memory tools `fathom_index_scene`, `fathom_semantic_search`,
`fathom_suggest_relations`) over the frozen 41-tool surface — mount it and load schemas on
demand:

```sh
FATHOM_SCENES_DIR=./scenes node dist/mcp/discovery-server.js   # or: fathom-mcp-discovery
```

No MCP tool creates the board — initialize `board.json` once through the library
(`createBoard()` + `saveBoard(scenesDir, board)`). Full deployment examples, the library
API, the agent-creation tutorial and the optional Rhizoma memory provider (env preset +
typed degradation): [`INTEGRATIONS.md`](INTEGRATIONS.md).

### (b) The read-only workspace viewer

A live viewer over real core scenes — no build step (the bridge runs under `tsx` against
`core/src`):

```sh
core/node_modules/.bin/tsx workspace/server.mjs   # from the repo root
```

Then open <http://127.0.0.1:4173/>. The bridge binds to `127.0.0.1` only and exposes a
read-only bridge plus the ADR 0005 proposal write path (record-only). Details:
[`workspace/README.md`](workspace/README.md).

### Dev checks

```sh
pnpm --dir core test        # vitest
pnpm --dir core typecheck   # tsc --noEmit
```

## License

Apache 2.0-NC — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

**About this license.** Despite the «-NC» name, this is not a general
non-commercial license, and it is not standard Apache 2.0. The operative
restriction is the Excluded-Parties clause (Section 10 of the LICENSE): all
rights are withheld from a named set of Excluded Parties (Anthropic, PBC, its
affiliates, persons acting for them, and their automated systems), with
enumerated excluded uses for those parties (including model training,
evaluation, and commercial products). Licensees who are not Excluded Parties
receive the copyright and patent grants of Sections 2 and 3 without a general
non-commercial restriction; the no-pass-through rule of Section 10(c) applies
to everyone. The LICENSE file carries a clearly marked non-operative
clarification note stating the same; no operative term was changed.