# Verdict — FATHOM Futuro (T6, S10, S9, S8, S1, S3)

Route: ui-web — contract design/ui_design_agents/AGENTS.md — deliverable
design/fathom-workspace/06-futuro.html, 07-estados.html (+ updated index.html, DESIGN.md,
design.json, brief-t6.md)

Date: 2026-12-20. Rounds: 4 (round 1 two findings fixed, round 2 all gates green, round 3 the same
with the screenshots saved, round 4 identical to round 3: converged).
Write surface for this run: `design/` of `jai_fathom` (human declared for T4, repeated for T5 and
repeated for T6). The module contract's default write surface is `design/ui_design_agents/` in the
ai_suite workspace; the deliverable lives in this repository's `design/fathom-workspace/`, the same
slug as T4 and T5. `docs/` and `odd/` were not touched, so the gentle-design ODD Log entry for
`odd/tasks/fathom-fundamentos.md` is refused and reported, not performed. Nothing was committed
(instructed not to commit).

## Deliverable

- `06-futuro.html` — the recommended direction. Two workspace states and one vision board:
  1. **En sesión** (`frame` 1440x900): a full-bleed canvas, a 48 px crumb chip top-left (opens the
     page navigator sheet), a cluster top-right with the `Visual` / `Semántica` switch, the
     `Architect` chip and one `Más` button; an ink-on-white diagram of four accepted nodes and two
     pending nodes with four accepted edges and three pending edges, one node selected with an
     accent ring and four handles, one comment pin; the single decision card (`Architect`,
     `pending`, one sentence of intent, one line of scope, `Aceptar` as the only primary action,
     `Modificar`, `Rechazar`); and one 72 px bottom bar with the three channels at the same height
     (`voz`, `mano`, `prompt` + send). Four contextual sheets (inspector, navigator, agent, more
     actions) are closed by default; opening one hides the proposal card, so only one contextual
     surface is on screen. The `Semántica` switch turns the semantic layer on (category tint,
     identifier, edge kind) and opens the two-layer inspector in the same right zone. Switching
     back or closing the inspector returns to the proposal card.
  2. **Lienzo vacío**: the same top row, a welcome line, three equal channel cards (`voz`, `mano`,
     `prompt`) with one quiet button each, and the same bar with the prompt field drawn focused
     (the single primary affordance of the state).
  3. **Visión y brecha**: a six-row board naming what is imagined for this class of tool, what the
     artboard implements today, and the gap between them.
- `07-estados.html` — state gallery restated in the calm language, seven sections: (a) the two
  layers with the diagram in semantic mode, the two-layer inspector and the seven semantic
  categories with counts; (b) the four voice states `idle`, `listening`, `transcribing`,
  `responding` plus `audio no disponible`; (c) direct prompt: Text-to-Canvas and Canvas-to-Agent
  with the selection as context, what travels and what does not; (d) direct manipulation: the
  `mano` tray with the twelve Phase 1 tools and six gesture tiles (select + lasso, drag + resize,
  connector drag, pen + sticky, shapes + text, group); (e) proposal states `pending`, `accepted`,
  `rejected` and the Modify path; (f) one sheet, four jobs: comments, Time Travel, Canvas Linking,
  export PNG/SVG/PDF; (g) error and degradation states (agent error, unsaved page, page loading).
- `index.html` — updated: recommended direction first (06 and 07), what gets simpler versus 04, the
  five previous artboards as evidence, shared semantic legend in the calm palette.
- `DESIGN.md` — extended, additive: 16 colours (`f-*`), 5 typography roles (`f-*`), 2 rounding
  levels (`f-m` 18 px, `f-l` 26 px), 18 components (`f-*`) and prose for the Futuro direction in
  Overview, Colors, Typography, Layout, Elevation & Depth, Shapes, Components, Do's and Don'ts. The
  `d1`–`d3` and `e` tokens of directions 01 to 05 remain untouched.
- `design.json` — manifest updated: 06 and 07 first, 04, 05 and 01–03 kept as evidence.
- `brief-t6.md` — brief for this iteration, including the directive-to-decision table and the
  simplification table versus direction 04.
- `gates/t6-round-1/` … `gates/t6-round-4/` — raw gate records per round (contract lint + diff,
  static check-design + legacy-scan, live gate JSON, and in rounds 3 and 4 the three PNGs).
- `gates/t6-gateway/` — raw gateway surfaces (design-full gate records, declaration, error record,
  self-check record).
- Previous files (`01`–`05`, `brief.md`, `brief-t5.md`, `verdict.md`, `verdict-t5.md`,
  `gates/gate-*`, `gates/t5-*`, `gates/gateway/`) are unchanged.

## What got simpler versus direction 04 (T5)

| Surface in 04 | In 06 | Effect |
| --- | --- | --- |
| 200 px left sidebar with the project tree and two tool buttons | a 48 px crumb chip that opens the navigator sheet | one entry point instead of a permanent column |
| 72 px tool rail with the twelve Phase 1 tools always on screen | the `mano` channel opens a tray with the same twelve tools | the canvas pays 0 px; the tray is closed by default |
| 300 px right panel with three tabs, a collapse button and stacked blocks | one 392 px zone holding the proposal card **or** the sheet that replaces it | no tabs, no nested blocks, no duplicated decision |
| 76 px composer under the canvas, separate from the rail | one 72 px bar with `voz`, `mano`, `prompt` and send at the same height | the three channels read as equals in one place |
| numbered ledger in the Agent tab mapping 1:1 to canvas badges | one sentence of intent and one line of scope on the card | fewer elements, same information |
| four semantic category fills on the canvas by default | ink-on-white diagram; tints only with the semantic layer on | palette restraint: one accent plus pending |
| breadcrumb path, link icon, zoom readout, numbered badges | crumb with the current page only; no zoom chrome, no badges | micro-labels that carried no decision are gone |
| 17 chrome colours, 24/13/12/11 px type | 16 chrome colours, 30/20/15/13 px type, one 13 px mono label | fewer tokens, larger text |
| 04 had no interaction; the artboard was a still image | 06 carries a real `Visual` / `Semántica` switch and four open/close sheets (inline JS, no dependency) | progressive disclosure is demonstrated, not only described |

## Checks executed

Noise controls held constant across the four rounds: Lighthouse `device: desktop`, viewport
`1280x720`, `includePreservedMessages: false`, `lighthouse_audit` `mode: "snapshot"`, element set =
the rendered DOM of the three changed pages (`index.html`, `06-futuro.html`, `07-estados.html`).
Directions 01–05 are unchanged evidence from T4/T5; they are scanned by gates 1 and 2 (8 files) but
not re-measured by the live gate in this iteration.

### Gate 1 — contract (`script`)

- `npx -y @google/design.md@0.4.0 lint DESIGN.md` → exit 0 in all four rounds; `summary.errors` 0,
  `warnings` 0, `infos` 1 (`token-summary`: 75 colours, 13 typography scales, 6 rounding levels, 4
  spacing tokens, 71 components). Record: `gates/t6-round-N/gate-1-contract-lint.json`.
- `npx -y @google/design.md@0.4.0 diff <T5 DESIGN.md> <current DESIGN.md>` → exit 0;
  `regression: false`; `tokens.colors` added 16, removed 0, modified 0; `tokens.typography` added 5,
  removed 0, modified 0; `tokens.rounded` added 2, removed 0, modified 0; `tokens.components` added
  18, removed 0, modified 0; `tokens.spacing` 0/0/0; findings before 0/0/1 and after 0/0/1, delta 0.
  The previous document is the T5 `DESIGN.md` as committed at b148734, copied to the session
  scratch directory before editing (a real previous file, not a self-comparison). Record:
  `gates/t6-round-N/gate-1-contract-diff.json`.

### Gate 2 — static (`script`)

- `node design/ui_design_agents/scripts/check-design.mjs . --json` (run from the deliverable
  directory) → exit 0 in all four rounds; `scannedFileCount` 8, `ruleCount` 19, findings 0 (error
  0, warning 0, info 0). Record: `gates/t6-round-N/gate-2-check-design.json`.
- `npx -y modern-web-guidance@1.0.4 legacy-scan index.html 06-futuro.html 07-estados.html
  01-mesa-de-trabajo.html 02-doble-capa.html 03-escenario.html 04-espacio.html 05-estados.html
  --json` → exit 0; `scannedFileCount` 8, `activeRuleCount` 52, `activeGuideCount` 38,
  `totalFindings` 0; 0 confirmed after triage (raw list empty). Record:
  `gates/t6-round-N/gate-2-legacy-scan.json`.

### Gate 3 — live browser (`headless`)

Tool: `chrome-devtools-mcp@1.15.0` (cached pin), flags `--headless --isolated --viewport 1280x720
--experimentalStructuredContent --no-usage-statistics`, driven over stdio from a scratch script in
the session TMPDIR; pages served from a local node static server on `127.0.0.1` (ephemeral port).
Calls per page: `new_page`, `list_pages`, `lighthouse_audit`, `list_console_messages`
`types:["issue"]`, six `evaluate_script` (orphaned inputs, contrast, globals, tap targets, page
overflow, motion and heading opacity) plus, from round 2 onward, one observation script for
computed type sizes, `take_snapshot`, `take_screenshot`, `press_key` Tab and `press_key`
Shift+Tab. Raw records: `gates/t6-round-N/gate-3/gate-3-live.json`; screenshots in
`gates/t6-round-3/gate-3/` and `gates/t6-round-4/gate-3/`.

Round 1 (measured, before the fixes):

| page | Lighthouse acc / bp / seo / agentic | passed / failed audits | issues | orphaned inputs | contrast measured | min ratio | targets | under 48x48 | container overflows |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| index.html | 100 / 100 / 100 / 100 | 26 / 0 | 0 | 0 of 0 | 86 | 5.37:1 | 7 | 0 (min 130x48) | 0 |
| 06-futuro.html | 100 / 100 / 100 / 100 | 31 / 0 | 0 | 0 of 2 | 65 | 5.37:1 | 25 | 0 (min 48x48) | 0 |
| 07-estados.html | 100 / 100 / 100 / 100 | 33 / 0 | 0 | 0 of 2 | 164 | 5.37:1 | 26 | 0 (min 48x48) | 8 |

Round 2 (after the fixes) and rounds 3 and 4: identical counts.

| page | Lighthouse acc / bp / seo / agentic | passed / failed audits | issues | orphaned inputs | contrast measured | min ratio | targets | under 48x48 | container overflows |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| index.html | 100 / 100 / 100 / 100 | 26 / 0 | 0 | 0 of 0 | 86 | 5.37:1 | 7 | 0 (min 141x48) | 0 |
| 06-futuro.html | 100 / 100 / 100 / 100 | 31 / 0 | 0 | 0 of 2 | 65 | 5.37:1 | 25 | 0 (min 48x48) | 0 |
| 07-estados.html | 100 / 100 / 100 / 100 | 33 / 0 | 0 | 0 of 2 | 164 | 5.37:1 | 26 | 0 (min 48x48) | 0 |

Globals on all three pages in every round: `lang: "es"`, title present, viewport
`width=device-width, initial-scale=1`, `prefers-reduced-motion` `present`. Document overflow 0 px
on all three pages in every round. Infinite animations 0, h1 opacity 1 on all three pages.

Observation script (not a pass criterion): computed type sizes on all three pages in rounds 2–4
are `[13, 15, 20, 30]` px, minimum above the fold 13 px, 0 elements under 13 px above the fold.

Contrast is the simplified flat-pair snippet (computed `color` against the nearest painted
background). Ratios are valid for the flat pairs it read; it ignores gradients, transparency and
background images, and it reads CSS `color`, not SVG `fill`, so SVG text fill contrast is not
measured by it. The artboards use flat fills for every text surface; the canvas carries a
radial-gradient dot grid and the pending halos are translucent fills with no text over them. The
lowest measured ratio, 5.37:1, is the muted secondary text and the back link on the page
background.

### Named `headless` checks — recorded as not applicable, never as pass

- `headless:modal-focus-trap` — none of the three pages contains a modal dialog (`role="dialog"`,
  `<dialog>`: 0 occurrences); the inside set is empty (`F = 0`), so the check does not apply. No
  modal was added to manufacture a pass.
- `headless:shift-tab-reverse-walk` — same reason: no forward sequence exists. One `Tab` press per
  page landed on the first focusable link (index: `link "Ver dirección Futuro →"`; 06 and 07:
  `link "FATHOM · direcciones"`); one `Shift+Tab` press from there produced no focused node in the
  page snapshot. No full forward cycle was walked.
- `headless:capture-gate` — no shader, animated background or 3D scene exists; the artboards are
  static (measured infinite-animation count 0 on all three pages). The check was not run; status
  `unproven`, not pass.

### Interaction observation (own evaluation, not a gate)

With 06-futuro.html open in the same browser: a click on `Semántica` sets the stage to the semantic
layer, shows the two-layer inspector and hides the proposal card; a click on the crumb opens the
navigator sheet with `aria-expanded="true"`; its close button hides the sheet, returns
`aria-expanded="false"` and restores the proposal card; the inspector stays open while the semantic
layer is on. Console issues after the interactions: 0. This is an observation of the inline script,
not a rule in any gate.

## Correction rounds

- **Round 1 findings** (two, both on `07-estados.html`):
  1. 8 container overflows measured by the page-overflow script: the five voice tiles were laid out
     in a five-column grid at 1280 px, so `article.tile`, `div.dock` and `div.field` had
     `scrollWidth` above `clientWidth`; the document itself did not overflow (0 px).
  2. micro-labels at 12 px in all three pages: 5 elements under 13 px above the fold in index, 7 in
     06, 21 in 07 (recorded by the observation script from round 2 onward; measured on the round 1
     build before the change).
- **Fixes**: the voice gallery became a three-column grid (`class="grid g3"` in
  `07-estados.html`); `--fs-label` moved from 12 px to 13 px in index, 06 and 07, and `f-label` in
  `DESIGN.md` moved from 12 px to 13 px with its prose line.
- **Round 2**: all gates green; container overflows 0 on all three pages; minimum computed size
  above the fold 13 px; distinct computed sizes 4. Screenshots could not be written: the browser
  MCP server restricts file writes to the OS temp directory and returned `Error: Access denied` for
  the workspace path (recorded raw in `gates/t6-round-2/gate-3/gate-3-live.json`).
- **Round 3**: same code, driver writes the PNG to the OS temp directory and copies it into
  `gates/t6-round-3/gate-3/`; every gate count identical to round 2.
- **Round 4**: every gate record identical to round 3 (gate 3 metrics compared field by field,
  contract lint, diff, check-design and legacy-scan compared byte for byte). Convergence test met:
  two consecutive rounds with the same gates, the same driver and the same noise controls, no
  contract finding increase, no gate count increase, no remaining blocking findings.

## Judgement observations (never blocking)

- The first screen of 06 is a single canvas with one decision card; the empty state reads as three
  equal doors and one focused field.
- The palette holds at one accent and one pending state: the diagram reads as ink on white until
  the semantic layer is switched on.
- The three channel labels (`voz`, `mano`, `prompt`) share one style and one height in both states;
  no channel is promoted.
- 07 is a long documentation page by design (seven sections); a reader navigates by its headings.
- Whether the set reads as designed, and whether the future board's imagination is the right one,
  are human judgements; no gate returns a number for either.

## Outside any check

- Everything rendered at a viewport other than 1280x720 (the artboards declare 1440x900 in
  `design.json`); no mobile 390x844 pass was run.
- Interaction states beyond the one scripted observation above: hover, focus-visible, drag,
  connector drag, text editing, grouping, proposal accepted and rejected, the `mano` tray open,
  the voice states as live states; the artboards are static and the tray, voice states and
  proposal states are drawn, not wired.
- Contrast over the radial-gradient dot grid, the translucent pending halos and any composited
  layer; the measured ratios are flat pairs only. SVG text `fill` contrast is not read by the
  snippet (it reads CSS `color`), so node names, type labels, identifiers, edge kind labels and
  the comment pin drawn inside SVG are not measured there.
- Contrast escalation with `axe-core` was not run: the escalation scope in `references/gates.md`
  is a page served from the `design/ui_design_agents` workspace; this deliverable is served from
  `jai_fathom`.
- The catalogue's headless rules that are not part of gate 3's pass criterion: at most 3 font
  sizes in body text (measured 4 distinct computed sizes on each page: 13, 15, 20, 30 px), no KPI
  strip of 3-4 items under the hero (not measured by any script here; the three channel cards sit
  inside a workspace frame, not directly under the hero), heading hierarchy and DOM-versus-visual
  order beyond the one Tab and one Shift+Tab press per page.
- `headless:modal-focus-trap`, `headless:shift-tab-reverse-walk`, `headless:capture-gate` (not
  applicable / unproven, see above).
- The five previous artboards 01–05 were not re-measured by the live gate in this iteration.
- Composition intent, motion choreography (the 180 ms `transform` transitions are declared in CSS
  and were not observed in flight), copy tone, whether the diagram is the right architecture
  example, and whether the imagined future is the right one: judgement only.
- Real FATHOM runtime behaviour: engine, renderer, agent dispatch, voice module and TTS are open
  decisions (ADR 0006, ADR 0007) and were not implemented or tested. No model server was started or
  changed; the native listener on 127.0.0.1:8000 was only observed with `lsof`.

## Gateway surfaces (design-full, run from the ai_suite design root)

- `python3 .agents/skills/design-full/scripts/refresh_capability_index.py --check` → exit 1:
  "capability index is stale: design/.agents/skills/design-master/assets/capability-index.md
  differs from generated output". Pre-existing in the ai_suite design workspace; this run wrote
  nothing there. Gateway gate 1 `fail`.
- `gateway_gates.py --run <scratch> --json` → gate 1 `fail` (above), gate 2 `pass`
  (`installer_regression.sh` exit 0), gate 3 `headless` `pass` (`compose_stack.py --check` and
  `emit_agent.py --check` on the generated trivial stack; blind spots
  `no-live-agent-model-dispatch`, `rendered-output-quality`, `front-procedure-correctness`),
  gate 4 `judgement` `gate_unavailable` (no human observation recorded); overall `fail` with
  blocking failure gate 1. Records: `gates/t6-gateway/gate-1.json` … `gate-4.json` and
  `gateway-gates.json`.
- `compose_stack.py --self-check` → 1 of 3 cases passed (`undeclared_second_front_refused`); 2
  failed (`valid_single_front`, `declared_cross_front`) with `E_UNRESOLVED_AXIS: declared path does
  not exist: design/video/runs/2026-12-15-studio-proof/verdict.md` (pre-existing, absent from the
  ai_suite design workspace). Record: `gates/t6-gateway/compose-self-check.txt`.
- Stack declaration for this brief (`compose_stack.py --check --declaration <declaration>`): the
  `{front}`, `{refs}`, `{roles/skills}` and `{gates}` axes resolved once the gate commands matched
  the capability index verbatim; `{deliverable}` does not resolve: `E_UNRESOLVED_AXIS: declared
  path does not exist: design/fathom-workspace/verdict-t6.md` — the deliverable is written to the
  human-declared surface (`design/` of `jai_fathom`), outside the ai_suite design root the index
  resolves against. Blocked axis, declared and not improvised; record:
  `gates/t6-gateway/compose-stack-declaration.txt`.
- `install_design_agent.sh --check` was not run: no agent installation is part of this brief and
  `--install`/`--uninstall` need an explicit human decision.

## Files changed

- `design/fathom-workspace/06-futuro.html`: new, recommended direction, two states plus the
  vision-and-gap board, with inline CSS and JS (no dependency, no network).
- `design/fathom-workspace/07-estados.html`: new, restated state gallery (seven sections).
- `design/fathom-workspace/index.html`: updated index: recommended direction, simplification table,
  previous directions as evidence, shared legend.
- `design/fathom-workspace/DESIGN.md`: additive contract for the Futuro direction (16 colours, 5
  typography roles, 2 rounding levels, 18 components, prose).
- `design/fathom-workspace/design.json`: manifest updated with 06 and 07 first.
- `design/fathom-workspace/brief-t6.md`: new, brief for this iteration.
- `design/fathom-workspace/verdict-t6.md`: this file.
- `design/fathom-workspace/gates/t6-round-1/*`, `t6-round-2/*`, `t6-round-3/*`, `t6-round-4/*`:
  raw lint, diff, check-design, legacy-scan, `gate-3/gate-3-live.json`, and the three PNGs in
  rounds 3 and 4.
- `design/fathom-workspace/gates/t6-gateway/*`: gateway gate records, declaration, error record,
  self-check record.

Untouched: `docs/`, `odd/`, artboards 01–05, their T4/T5 records, the ai_suite design workspace.

Refused (declared, not performed): ODD Log append to `odd/tasks/fathom-fundamentos.md`; commit;
any install, payment, model download or second model server; `install_design_agent.sh --install`.

Registry refresh still needed: no. No front, skill or contract in ai_suite changed; the stale
capability index observed in gateway gate 1 and the missing `design/video/.../verdict.md` path in
the gateway self-check are pre-existing conditions of the ai_suite design workspace, reported
above and left untouched.
