# Brief — FATHOM visual directions (T4, S8, S1, S3)

## Decision the interface must enable

Choose a visual and interaction direction for the FATHOM desktop workspace ("FATHOM — The
Intelligent Thinking Space", tagline *Think it. Draw it. Build it.*) that makes visible what the
product blueprint fixed in `docs/ai/`:

- every element carries two layers — visual (how it looks) and semantic (what it means) — and
  the UI shows the semantic one, not only the shape (`docs/ai/product-vision.md`, Principios;
  `docs/ai/technical-architecture.md`, Modelo de información);
- the seven semantic categories (Nodes, Edges, Containers, Documents, Media, Agent actions,
  Comments) are readable on the canvas and in the right panel
  (`docs/ai/design/information-architecture.md`, taxonomía);
- the agent is an active participant and every agent action is a proposal with preview and
  human approval: Accept / Modify / Reject (`docs/ai/interaction-ux.md`, flujo de aprobación;
  `docs/ai/design/user-flows.md`, flujo de propuesta);
- the canvas occupies practically the whole screen, with four zones: left sidebar (Projects,
  Spaces, Pages, assets), main canvas, right panel (Agent / Properties / Comments), bottom
  composer (text, voice, commands) (`docs/ai/interaction-ux.md`, UI de cuatro zonas;
  `docs/ai/design/screen-specs-phase1.md`, layout).

## Audience

The human who thinks and designs (operator and product user) and the specialised agents that
propose changes on the same canvas (Architect, Flow, Research, Brainstorm, Critic, Builder,
Facilitator). Product copy in Spanish; identifiers and state names as `docs/ai/design/*` writes
them (`pending`, `accepted`, `rejected`, `component`, `concept`, `task`, `dependency`,
`transition`, `communication`).

## Constraints

- Free stack, zero payment: no paid plan, no billable key, no metered MCP, no generated API, no
  model downloads, no installs. Static self-contained HTML artboards only: inline CSS, JS and
  SVG; system font stacks; no network fetch, no CDN, no external font or image.
- One model server on this host: the native `sh.brew.omlx` job on `http://127.0.0.1:8000`; the
  run never starts or changes a second one.
- Write surface for this run: `design/` of `jai_fathom` only (human declared). Inside it the
  gentle-design layout `design/<slug>/` (index page, direction pages, manifest, `DESIGN.md`).
- Two states at minimum: empty canvas, and in-session with a pending proposal.
- At least two, ideally three, clearly distinct directions: different visual language, layout
  emphasis and agent-panel interaction, each with its trade-off.

## Non-goals

- No production implementation, no production stack choice (ADR 0007 stays open), no runtime
  engine, no code for the canvas engine or the agent engine.
- No decision on the audio module / TTS (ADR 0006 stays Propuesto): the voice surfaces are shown
  as states the design doc already names (`idle`, `listening`, `transcribing`, `responding`).
- No edit outside `design/`; `docs/` and `odd/` stay untouched (so the gentle-design ODD Log
  append to `odd/tasks/fathom-fundamentos.md` is refused and reported, not performed).
- No self-scored quality claim; measured numbers and what stays outside only.

## Sources the directions capitalise

- `docs/ai/product-vision.md` (Qué es, Qué NO es, Principios)
- `docs/ai/interaction-ux.md` (tres formas, UI de cuatro zonas, flujo de aprobación, agentes)
- `docs/ai/technical-architecture.md` (modelo en dos capas, siete categorías)
- `docs/ai/brd.md` secciones 1–5 y 7 (OB-1..OB-3, FR-1..FR-19)
- `docs/ai/design/README.md`, `information-architecture.md`, `user-flows.md`,
  `ui-system.md`, `screen-specs-phase1.md`
- `docs/ai/adr/0002` (dos capas), `0005` (propuestas), context only
