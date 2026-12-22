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
  two-layer scene JSON contract (visual + semantic), stable element keys, agent proposals,
  an atomic scene store, and a **frozen 40-tool MCP surface** so other agents and tools
  can embed the board. Scene contract **0.6.0**, board contract **0.3.0**.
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

## License

Apache 2.0-NC — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).