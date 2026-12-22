# Brief — FATHOM Futuro (T6, S10, S9, S8, S1, S3)

Third design iteration for the same slug `fathom-workspace`. The T4 (`brief.md`) and T5
(`brief-t5.md`) briefs still hold for directions 01 to 05; they stay in place as evidence. This
brief covers the recommended direction `06-futuro.html`, its restated state gallery
`07-estados.html`, the updated index, contract, manifest and gate records.

## Decision the interface must enable

Choose ONE visual and interaction direction for the FATHOM desktop workspace ("FATHOM — The
Intelligent Thinking Space") that is **noticeably smoother, cleaner and more pleasant to look at**
than the consolidated direction 04, with **zero complexity and every facility easy**, and a
**future-facing outlook**: imagine how this class of tool feels in the next decade and implement
the closest version today with self-contained HTML, CSS and JavaScript.

## User directive (verbatim, S10)

> NEcesitamos un diseño más smooth, más limpio, más agradable a la vista y 0 complejidad todo
> facilidades (Ve a l futuro, imagina como serán, implementemos lo más cercano)

## What that means, resolved into design decisions

| Directive | Decision in `06-futuro.html` and `07-estados.html` |
| --- | --- |
| smoother, cleaner, more pleasant | generous whitespace, fewer and larger elements, softer radii (18 and 26 px), two-layer soft shadows, one accent plus the pending state only, larger type (15 px body, 13 px minimum), fewer micro-labels |
| zero complexity, every facility easy | the canvas bleeds edge to edge; no left sidebar, no tabbed right panel, no always-open tool rail; one contextual sheet closed by default; one decision point per state; one entry point per channel |
| three equal channels | `voz`, `mano`, `prompt` share one bottom bar, one 48 px height and one monospace label; an empty canvas offers three equal channel cards and never promotes one of them |
| the semantic two-layer model stays visible | the node type label is always inside the node; a `Visual` / `Semántica` switch turns the semantic layer on (category tint, identifier, edge kind) and opens the two-layer inspector |
| agent proposal with preview and approval | the pending proposal is the only violet on the canvas; one card carries `Aceptar` (the single primary action), `Modificar` and `Rechazar` |
| future-facing | the direction board at the end of `06-futuro.html` names six imagined capabilities, what the artboard implements today and the gap between them |
| complete and coherent | `07-estados.html` restates the states of 05 in the calm language: two layers, voice idle/listening/transcribing/responding plus the degraded state, direct prompt with selection context (what travels and what does not), direct manipulation and the `mano` tray, proposal states, four sheet jobs, and error states |

## Audience

The human who thinks and designs (operator and product user) and the specialised agents that
propose changes on the same canvas (Architect, Flow, Research, Brainstorm, Critic, Builder,
Facilitator). Product copy in Spanish; identifiers and state names stay as `docs/ai/design/*`
writes them (`pending`, `accepted`, `rejected`, `component`, `concept`, `task`, `system`,
`dependency`, `transition`, `communication`).

## What got simpler versus direction 04

| Surface in 04 (T5) | In 06 (T6) | Why |
| --- | --- | --- |
| 200 px left sidebar with the project tree and two tool buttons | a 48 px crumb chip that opens the page navigator sheet | one entry point instead of a permanent column |
| 72 px tool rail with the twelve Phase 1 tools always on screen | the `mano` channel in the bottom bar opens a tray with the same twelve tools on demand | progressive disclosure; the canvas pays 0 px |
| 300 px right panel with three tabs, a collapse button and stacked blocks | one 392 px zone holding one thing at a time: the proposal card, or the sheet that replaces it | no tabs, no duplicated decision, no nested blocks |
| 76 px composer under the canvas, separate from the rail | one 72 px bar with `voz`, `mano`, `prompt` and send at the same height | the three channels read as equals in one place |
| numbered ledger in the Agent tab mapping 1:1 to numbered badges | one sentence of intent and one line of scope on the proposal card | fewer elements, same information |
| four semantic category fills on the canvas by default | ink-on-white diagram; tints only with the semantic layer on | restraint: one accent plus pending |
| breadcrumb path, link icon, zoom readout, monospace numerals | crumb with the current page only; no zoom chrome | removed micro-labels that carried no decision |
| 17 chrome colours, 24/13/12/11 px type | 16 chrome colours, 30/20/15/13 px type, one mono label size | fewer tokens, larger text |

## Constraints

- Free stack, zero payment: no paid plan, billable key, metered MCP, generative API, model
  download or install. Self-contained HTML artboards only: inline CSS, JS and SVG; system font
  stacks; no network fetch, no CDN, no external font or image.
- One model server on this host: the native `sh.brew.omlx` job on `http://127.0.0.1:8000`; this run
  started no server and changed nothing about it.
- Write surface for this run: `design/fathom-workspace/` of `jai_fathom`. `docs/` and `odd/` stay
  untouched.
- Gates per round: contract (`@google/design.md@0.4.0` lint + diff against the T5 contract), static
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
- Previous deliveries under this slug: `brief.md`, `brief-t5.md`, `DESIGN.md`, `verdict.md`,
  `verdict-t5.md`, directions 01 to 05
- Free-stack evidence (read-only): `research/design-agent-free-stack/conclusions.md`
