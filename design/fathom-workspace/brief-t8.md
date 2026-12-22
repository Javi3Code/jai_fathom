# Brief — FATHOM Instrumento (T8, S12, S10, S9, S8, S1, S3)

Fourth design iteration for the same slug `fathom-workspace`. The T4 (`brief.md`), T5
(`brief-t5.md`) and T6 (`brief-t6.md`) briefs still hold for directions 01 to 07; they stay in
place as evidence. This brief covers the recommended direction `08-lienzo.html`, its restated
state gallery `09-estados.html`, the updated index, contract, manifest and gate records.

## Decision the interface must enable

Choose ONE visual and interaction direction for the FATHOM desktop workspace ("FATHOM — The
Intelligent Thinking Space") that is **much more simplified, modern, futuristic and agile** than
direction 06, designed for the **agent** and for the **human who wants to see and iterate fast**,
with **spectacular features**, under the zero-payment free stack and self-contained HTML.

## User directive (verbatim, S12)

> Puedes ser mucho más simplificado y MODERNO FUTURISTA AGIL
> Piensa en AGENTE, en HUMANO que quiere ver e iterar rapido, con features espectaculares

## What that means, resolved into design decisions

| Directive | Decision in `08-lienzo.html` and `09-estados.html` |
| --- | --- |
| mucho más simplificado que 06 | the canvas is the interface: two 48 px chips on the top row (page chip + single `Semántica` toggle) replace the crumb menu, the two-button layer switch, the agent chip and the `Más` button; the three channels collapse into one floating pill; the lateral proposal card of 392 px becomes a decision bar anchored under the ghost; the four contextual sheets are gone; the empty canvas drops the three channel cards and keeps only the pill |
| MODERNO FUTURISTA | a refined dark instrument: graphite stage (#0B0E13), one calm jade accent (#5AC8B0), violet reserved for the pending change, edge-light elevation with hairline rings, 32 px display tracking, 13 px monospace state and identity, dot-grid canvas. Futuristic through behaviour, not decoration: the agent stages a ghost on the canvas, a compare toggle isolates the change, the decision bar is attached to it, undo lives in place |
| ÁGIL: ver e iterar rápido | the proposal is a live violet ghost on the canvas with an explicit scope line ("2 nodos · 3 conexiones · el resto intacto"); one decision bar (`Aceptar` with the Enter hint, `Modificar`, `Rechazar`); a `después` / `antes` compare toggle anchored to the ghost; an `outcome` bar with `Deshacer` after accept or reject; the `seen` line above the pill names the selection that travels to the agent; the contextual actions (`Expandir`, `Auto Layout`, `Preguntar`) sit next to the selected node |
| el agente como actor de primera clase | ambient presence that stages and never writes silently: violet ghost zone with boundary, halos and `nuevo` tags; `pending` chip and one-sentence intent; `Architect ve tu selección` line; the ghost is the agent's only way into the scene |
| features espectaculares | six hero tiles in the `Fuego rápido` board and in the gallery section 6: AI Expand, Sketch to Structure, Auto Layout, Visual Review, Canvas Linking, Time Travel, all drawn in the same ghost-staging language with their phase and gap declared |
| completo y coherente | the three channels (voz, mano, prompt) share one pill, one height and one mono label in every state; the semantic two-layer model stays (type label always visible, semantic toggle reveals tint, id and edge kind); voice states idle/listening/transcribing/responding plus the degraded state keep the same pill; proposal states pending/accepted/rejected plus Modificar stay coherent; Spanish UI copy, identifiers and state names as `docs/ai/design/*` writes them |

## Audience

The human who thinks and designs (operator and product user) and the specialised agents that
propose changes on the same canvas (Architect, Flow, Research, Brainstorm, Critic, Builder,
Facilitator). Product copy in Spanish; identifiers and state names stay as `docs/ai/design/*`
writes them (`pending`, `accepted`, `rejected`, `component`, `concept`, `task`, `system`,
`dependency`, `transition`, `communication`).

## What disappears versus direction 06 (T6)

| Surface in 06 (T6) | In 08 (T8) | Why |
| --- | --- | --- |
| top-left crumb button that opens the navigator sheet | one non-interactive page chip | the page name is context, not a menu; the navigator sheet is gone |
| two-button `Visual` / `Semántica` segmented control | one `Semántica` toggle | one control instead of two; visual is the resting state |
| `Architect` agent chip top-right | the agent lives in the decision bar (`Architect`, `pending`) | identity travels with the proposal, not with a permanent chip |
| `Más` button opening a sheet | gone: Time Travel, comments, linking and export live in the features board and the gallery | no permanent affordance for secondary tools |
| 392 px proposal card on a side zone | decision bar (max 1000 px) anchored under the ghost | the canvas stays the interface; the decision sits next to the change |
| four contextual sheets (navigator, agent, inspector, more) | none; contextual actions appear next to the selection and the semantic inspector is documented in 09 | fewer surfaces; progressive disclosure lives on the canvas |
| 72 px bottom bar with five controls | one floating pill with the three channels at the same height | one entry point, same labels, same height |
| empty canvas with three equal channel cards and a focused field | one pill with the three channels and the focused field | the empty state stops repeating the channels |
| light calm palette (#F6F7F9 canvas, #0B6B5C accent) | dark graphite instrument (#0B0E13 canvas, #5AC8B0 accent, #8F7CFF pending) | a 2030 feel declared as a refined instrument, not a gimmick |
| static proposal card, no compare | `después` / `antes` compare toggle anchored to the ghost, outcome bar with `Deshacer` | the iteration loop is visible and reversible |

## Constraints

- Free stack, zero payment: no paid plan, billable key, metered MCP, generative API, model
  download or install. Self-contained HTML artboards only: inline CSS, JS and SVG; system font
  stacks; no network fetch, no CDN, no external font or image.
- One model server on this host: the native `sh.brew.omlx` job on `http://127.0.0.1:8000`; this run
  started no server and changed nothing about it.
- Write surface for this run: `design/fathom-workspace/` of `jai_fathom`. `docs/` and `odd/` stay
  untouched.
- Gates per round: contract (`@google/design.md@0.4.0` lint + diff against the T6 contract), static
  (`check-design.mjs` + `modern-web-guidance@1.0.4 legacy-scan`), live (`chrome-devtools-mcp@1.15.0`,
  viewport 1280x720, device desktop, `lighthouse_audit` mode snapshot).
- Iterate per round with measured numbers until two consecutive identical rounds; report what
  cannot converge.

## Non-goals

- No production implementation, no production stack choice (ADR 0007 stays open), no runtime
  engine, no code for the canvas engine or the agent engine.
- No decision on the audio module or TTS (ADR 0006 stays Propuesto); voice surfaces are states.
- No edit outside `design/` of `jai_fathom`: the gentle-design ODD Log append to
  `odd/tasks/fathom-fundamentos.md` is refused and reported.
- No commit (instructed not to commit).
- No self-scored quality claim; measured numbers and what stays outside only.

## Sources the direction capitalises

- `docs/ai/product-vision.md`, `docs/ai/interaction-ux.md`, `docs/ai/technical-architecture.md`
- `docs/ai/design/README.md`, `information-architecture.md`, `user-flows.md`, `ui-system.md`,
  `screen-specs-phase1.md`
- `docs/ai/adr/0002` (two layers), `0005` (proposals), `0006` (audio, proposed), `0007` (stack gate)
- Previous deliveries under this slug: `brief.md`, `brief-t5.md`, `brief-t6.md`, `DESIGN.md`,
  `verdict.md`, `verdict-t5.md`, `verdict-t6.md`, directions 01 to 07
- Free-stack evidence (read-only): `research/design-agent-free-stack/conclusions.md`
