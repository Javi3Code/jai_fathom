# Brief — FATHOM consolidated direction (T5, S9, S8, S1, S3)

Second design iteration for the same slug `fathom-workspace`. The T4 brief (`brief.md`) still
holds for the three previous directions; they stay in place as evidence. This brief covers the
consolidated direction (`04-espacio.html`, `05-estados.html`) and the updated index.

## Decision the interface must enable

Choose ONE consolidated visual and interaction direction for the FATHOM desktop workspace
("FATHOM — The Intelligent Thinking Space") that combines the best of directions 01 Mesa de
trabajo, 02 Doble capa and 03 Escenario into a simple workspace that is obvious on first sight and
can be acted on through three first-class action channels:

- **Voz (audio)**: capture button in the composer with the states `idle`, `listening`,
  `transcribing`, `responding`; local STT (parakeet); the agent answers by voice when TTS is
  available (`docs/ai/design/user-flows.md`, Voice-to-Canvas; ADR 0006 stays Propuesto).
- **Mano (direct manipulation on canvas)**: select, multi-select, drag, connector drag, resize,
  pen/freehand, sticky, shapes, text, grouping; direct manipulation never requires the agent.
- **Prompt directo (text)**: prompt/command bar for Text-to-Canvas (create) and Canvas-to-Agent
  (act over the current selection as context); what selection travels as context is explicit.

The product blueprint stays the authority (`docs/ai/product-vision.md`,
`docs/ai/interaction-ux.md`, `docs/ai/technical-architecture.md`, `docs/ai/design/*`): two layers
per element (visual and semantic), seven semantic categories, agent actions as proposals with
preview and human approval (Accept / Modify / Reject), four zones with the canvas dominant.

## Audience

The human who thinks and designs (operator and product user) and the specialised agents that
propose changes on the same canvas (Architect, Flow, Research, Brainstorm, Critic, Builder,
Facilitator). Product copy in Spanish; identifiers and state names as `docs/ai/design/*` writes
them (`pending`, `accepted`, `rejected`, `component`, `concept`, `task`, `system`, `dependency`,
`transition`, `communication`).

## Per-direction keep / drop decisions

| Direction | Keep | Drop | Why |
| --- | --- | --- | --- |
| 01 Mesa de trabajo | warm paper palette, canvas-first proportion, proposal decided next to what it proposes, three-tab inspector (Agent / Properties / Comments) | the 12-tool rail as the only access without hierarchy, the always-open panel, the proposal actions duplicated in bar and panel, decorative chrome | warmth and clarity serve "obvious on first sight"; duplicated decisions and always-open chrome contradict simplicity |
| 02 Doble capa | semantic mode as a layer switch, two-layer inspector (semantic above, visual below), numbered ledger mapped to canvas badges, voice states in the composer | dark instrument as the base theme, semantic overlay always on, per-change ticks, three voice state pills visible at once | the two-layer truth must be available and legible, not permanently loud; one light theme, dark as token re-map |
| 03 Escenario | full-bleed canvas with light chrome, shape encodes node type (never colour alone), presence and approval anchored at the proposed cluster | navigation sheet, properties card and composer pill floating at once (four overlays on the canvas), shape as the only type channel, decorative glyphs | floating chrome gives area but four simultaneous overlays is not simple; consolidated to a 56 px canvas bar, one 72 px tool rail, one contextual panel, one composer |

## Constraints

- Free stack, zero payment: no paid plan, billable key, metered MCP, generative API, model
  download or install. Static self-contained HTML artboards only: inline CSS, JS and SVG; system
  font stacks; no network fetch, no CDN, no external font or image.
- One model server on this host: the native `sh.brew.omlx` job on `http://127.0.0.1:8000`; this run
  started no server and changed nothing about it.
- Write surface for this run: `design/fathom-workspace/` of `jai_fathom`. `docs/` and `odd/` stay
  untouched.
- Gates: contract (`@google/design.md@0.4.0` lint + diff against the T4 contract), static
  (`check-design.mjs` + `modern-web-guidance@1.0.4 legacy-scan`), live
  (`chrome-devtools-mcp@1.15.0`, viewport 1280x720, device desktop, snapshot mode).
- Iterate per round with measured numbers until zero blocking findings or an honest report of what
  cannot converge.

## Non-goals

- No production implementation, no production stack choice (ADR 0007 stays open), no runtime
  engine, no code for the canvas engine or the agent engine.
- No decision on the audio module / TTS (ADR 0006 stays Propuesto); voice surfaces are states.
- No edit outside `design/` of `jai_fathom`: the gentle-design ODD Log append to
  `odd/tasks/fathom-fundamentos.md` is refused and reported.
- No commit (instructed not to commit).
- No self-scored quality claim; measured numbers and what stays outside only.

## Sources the direction capitalises

- `docs/ai/product-vision.md`, `docs/ai/interaction-ux.md`, `docs/ai/technical-architecture.md`
- `docs/ai/design/README.md`, `information-architecture.md`, `user-flows.md`, `ui-system.md`,
  `screen-specs-phase1.md`
- `docs/ai/adr/0002` (two layers), `0005` (proposals), `0006` (audio, proposed), `0007` (stack gate)
- Previous run under this slug: `brief.md`, `DESIGN.md` (T4 baseline), `verdict.md`, directions
  01 to 03
- Free-stack evidence: `research/design-agent-free-stack/conclusions.md`, `proposal.md`
