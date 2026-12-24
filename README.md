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

## What's inside

- **Semantic core** — [`@fathom/core`](core/): the configurable piece of FATHOM. A
  two-layer scene JSON contract (visual + semantic), stable element keys, agent proposals
  with human approval, an atomic scene store, a version-restore API (Time Travel), and a
  **frozen 41-tool MCP surface** — the frozen 40-tool surface plus the additive
  `_version_restore` — so other agents and tools can embed the board. Scene contract
  **0.6.0**, board contract **0.3.0**.
- **Packaging** — the core ships as a publishable library: `core/package.json` whitelists
  `files` (`dist`, `README.md`, `LICENSE`) and exposes the `fathom-mcp` bin
  (`./dist/mcp/server.js`), with the MCP server and Agent Card (`core/agent-card.json`).
- **Releasing** — [`RELEASING.md`](RELEASING.md): the release procedure for
  `@fathom/core` (version bump, CHANGELOG cut, the manual-dispatch release
  workflow, the `NPM_TOKEN` secret, provenance). Publishing is a human
  decision; nothing publishes automatically.
- **Reference renderer** — [`renderer/`](renderer/README.md): an interactive reference
  canvas in dependency-free vanilla JS, kept outside `core/src` behind the JSON contract.
  A pure interaction model (`renderer/interact.js` — pan/zoom with zoom-to-cursor,
  hit-testing, selection, search/filter, semantic-layer toggle, undo/redo history), pure
  layout/draw (`renderer/render.js`) and pure SVG export (`modelToSvg`); `renderer/demo.html`
  is a thin wiring shell that works from `file://`.
- **External developer guide** — [`INTEGRATIONS.md`](INTEGRATIONS.md): MCP
  deployment examples, library integration, the agent-creation tutorial, the extension
  guide, contract migrations and compatibility guarantees.
- **Benchmark** — [`core/bench/`](core/bench/README.md): a repeatable large-scene scale
  benchmark (a measurement tool, not a test); runs via `tsx` against sources or `node`
  against the built dist.
- **CI** — [`.github/workflows/ci.yml`](.github/workflows/ci.yml): core install/test/
  typecheck/build on an `ubuntu-latest` + `macos-latest` matrix (`windows-latest`
  intentionally excluded pending lock portability).
- **Design system** — [`design/fathom-workspace`](design/fathom-workspace/DESIGN.md):
  the visual direction for the workspace, from early sketches to the «Especimen Vivo»
  direction (the canvas as one living organism).

## Quickstart

The semantic core lives in [`core/`](core/) (Node >= 22, pnpm):

```sh
cd core
pnpm install
pnpm test        # vitest
pnpm build       # tsc
pnpm typecheck   # tsc --noEmit
```

Run the scale benchmark and open the interactive reference canvas:

```sh
core/node_modules/.bin/tsx core/bench/bench.mjs   # from the repo root
open renderer/demo.html                           # works from file://
```

## License

Apache 2.0-NC — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).