# Third-Party Notices — jai_fathom (FATHOM)

This repository is licensed under the Apache 2.0-NC License (see `LICENSE`).

## Bundled third-party code and assets

None.

The tracked tree contains only project-owned content:
- `.agents/skills/fathom-master/SKILL.md` — project skill (own work).
- `design/fathom-workspace/**` — HTML design directions, design contract, briefs, verdicts and gate records generated for this project; self-contained pages with inline CSS/JS and no external fonts, images, scripts or network fetches.
- `LICENSE`, this file and `.gitignore`.

No third-party dependency, library, font, image, icon, dataset or snippet is bundled or vendored.

## Patterns and ideas absorbed (no third-party code)

FATHOM is an agentic-first own solution (`docs/ai/adr/0001-agentic-first-own-canvas-engine.md`; research case `research/h2a-a2h-canvas/`). Ideas were studied and re-implemented as own patterns; no code, file or asset from these sources is copied, linked or distributed in this repository:

| Source | What was absorbed as an idea | Relationship |
| --- | --- | --- |
| excalidraw / tldraw | two-layer scene JSON; round-trip API shape (`getScene` / `updateScene` style) | idea only |
| ACP | `_`-prefixed extension methods and capability negotiation at initialize | idea only |
| kanvas (XMihura) | `watch` event stream (human actions to agent); atomic JSON writes with lock; propose-approve flow | idea only |
| A2A | Agent Card as JSON discovery document for the surface's skills | idea only |
| MCP | transport exposing the board as a resource plus tools | protocol we integrate with; not bundled code |
| MITNC-1.0 (The Shop) | the no-Claude exclusion adapted into the Apache 2.0-NC License | license text lineage; see `LICENSE` |

## When this file must change

Add an entry here before adding any third-party code, vendored snippet, font, image, icon, dataset or specification excerpt to the repository, with: name, version, source URL, file path(s), and the licence text or notice it requires.