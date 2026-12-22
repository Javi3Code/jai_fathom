# Verdict — FATHOM Instrumento (T8, S12, S10, S9, S8, S1, S3)

Front gates 1–3 ran and are green in every round (rounds 1–3). The design-full gateway gate 1
(capability index current) fails on a pre-existing stale index in the `ai_suite` design workspace;
that failure is recorded in Gateway surfaces below and was not touched from this repository.

Route: ui-web — contract design/ui_design_agents/AGENTS.md — deliverable
design/fathom-workspace/08-lienzo.html, 09-estados.html (+ updated index.html, DESIGN.md,
design.json, brief-t8.md)

Date: 2026-12-20. Rounds: 3 (round 1 green on the first build with all three gates; a polish pass
changed 09 diagram geometry and two copy strings without moving any gate count; rounds 2 and 3
identical: converged).
Write surface for this run: `design/` of `jai_fathom` (human declared for T4, repeated for T5, T6
and T8). The module contract's default write surface is `design/ui_design_agents/` in the ai_suite
workspace; the deliverable lives in this repository's `design/fathom-workspace/`, the same slug as
T4, T5 and T6. `docs/` and `odd/` were not touched, so the gentle-design ODD Log entry for
`odd/tasks/fathom-fundamentos.md` is refused and reported, not performed. Nothing was committed
(instructed not to commit). No third-party asset, font, image, library or network call was added;
the LICENSE and THIRD_PARTY_NOTICES.md at the repository root were not modified.

## Thesis of the direction: Instrumento

FATHOM in T8 is a refined dark instrument: a graphite canvas (#0B0E13) with a 7 percent dot grid,
one calm jade accent (#5AC8B0) reserved for channel labels, focus and the primary decision, and
violet (#8F7CFF) reserved for exactly one thing, the agent's pending change. The dark base is
argued, not decorative: against a dark, quiet stage the staged change (a violet ghost with halo
and dashed boundary) is the brightest thing on screen without raising saturation, text contrast is
flat-pair and high (measured minimum 5.22:1 across the three measured pages), and the accent works
as instrument light (channel labels, focus ring, the single primary action) instead of panel fills.
The futuristic feel is carried by behaviour: the agent stages a ghost on the canvas, the compare
toggle isolates the change, the decision bar is physically attached under it, and undo lives in the
same place the decision happened. Precision comes from type (32 px display at -0.03em, 20 px node
names, 15 px body, 13 px monospace state/identity) and from light: edge highlights plus one soft
shadow layer, never glass, blur or gradients over text.

## Simplification versus 06 (what disappeared)

| Surface in 06 (T6) | In 08 (T8) | Effect |
| --- | --- | --- |
| top-left crumb button opening the navigator sheet | one non-interactive page chip | the page name is context, not a menu |
| two-button `Visual` / `Semántica` segmented control | one `Semántica` toggle (aria-pressed) | one control instead of two; visual is the resting state |
| `Architect` agent chip top-right | agent identity lives in the decision bar (`Architect`, `pending`) | identity travels with the proposal, not with permanent chrome |
| `Más` button opening a sheet | gone; Time Travel, comments, linking and export live in the features board and the gallery | no permanent affordance for secondary tools |
| 392 px proposal card on a right zone | decision bar (max 1000 px) anchored under the ghost | the canvas stays the interface; the decision sits next to the staged change |
| four contextual sheets (navigator, agent, inspector, more) | none; contextual actions (`Expandir`, `Auto Layout`, `Preguntar`) sit next to the selection; the two-layer inspector is documented in 09 | fewer surfaces; progressive disclosure happens on the canvas |
| 72 px bottom bar with five controls | one floating pill (max 880 px) with voz, mano, prompt and send at one height | one entry point, same labels, same height |
| empty canvas with three channel cards plus a focused bar | one pill with the three channels and the focused field | the empty state stops repeating the channels |
| light calm palette (#F6F7F9, #0B6B5C, #6D5BE0) | dark graphite instrument (#0B0E13, #5AC8B0, #8F7CFF) with `i-*` tokens | a 2030 feel declared as a refined instrument |
| static proposal card, no compare | `después` / `antes` compare toggle anchored to the ghost, `outcome` bar with `Deshacer` after accept or reject | the iteration loop is visible and reversible in place |

## Spectacular features showcased (hero moments)

The `Fuego rápido` board in `08-lienzo.html` (section 3) draws six tiles in the ghost-staging
language, each with its phase and gap line; `09-estados.html` section 6 restates the feature list
with flow and phase, and the in-session frame of 08 shows two of them in context:

- **AI Expand** — 08 tile 1 (idea node selected, three ghost hypotheses), context action `Expandir`
  next to the selection in the in-session frame; 09 section 6.
- **Sketch to Structure** — 08 tile 2 (freehand stroke → two ghost structured nodes).
- **Auto Layout** — 08 tile 3 (scattered nodes → ghost aligned column), context action `Auto
  Layout` next to the selection; 09 section 6.
- **Visual Review** — 08 tile 4 (comment pin + ghost improvement); comment pin with count `1` on
  Agent Engine in the in-session diagram.
- **Canvas Linking** — 08 tile 5 (linked page as ghost semantic reference).
- **Time Travel** — 08 tile 6 (timeline with ghost previous state); named in the quick-loop note
  and in 09 section 6.
- **Voz ↔ lienzo / Canvas-to-Agent loop** — the in-session frame's `seen` line (`Architect ve tu
  selección: Contexto semántico · concept`) above the pill, and 09 sections 2 and 3 (voice states
  idle/listening/transcribing/responding + degraded state, what travels and what does not).

## Deliverable

- `08-lienzo.html` — the recommended direction. Two workspace frames and one feature board:
  1. **En sesión** (`frame` 1440x900): dark canvas with the architecture diagram (four accepted
     nodes, four accepted edges, one selected `concept` node with accent ring and four handles,
     one comment pin); the agent's proposal staged as a violet ghost zone (two ghost nodes with
     halos and `nuevo` tags, three dashed pending edges, boundary label `pending · propuesta de
     Architect`, a connector anchor to the decision bar); contextual actions (`Expandir`, `Auto
     Layout`, `Preguntar`) in one small bar above the selection; a `después` / `antes` compare
     toggle anchored to the ghost; the single decision bar (`Architect`, `pending`, one sentence
     of intent with scope clause, `Aceptar` with the Enter hint, `Modificar`, `Rechazar`); an
     `outcome` bar with `Deshacer`; top row with the page chip and the single `Semántica` toggle;
     bottom pill with voz, mano, prompt and send at one height, with the `seen` line above it.
     Inline JS wires the layer toggle, the compare toggle, accept/modify/reject, undo and Enter.
  2. **Lienzo vacío**: the same page chip, a welcome line, and the same pill as the only entry
     point, with the prompt field drawn focused and the three channels inside it. No channel
     cards.
  3. **Fuego rápido**: six feature tiles (AI Expand, Sketch to Structure, Auto Layout, Visual
     Review, Time Travel, Canvas Linking), each with an inline SVG miniature in the ghost language
     and a `hoy` / `brecha` line; a closing note names the quick loop and the phase boundary.
- `09-estados.html` — state gallery restated in the instrument language, seven sections: (1) the
  two layers (semantic-mode canvas, two-layer inspector, seven semantic categories with counts,
  type by shape); (2) voice: `idle`, `listening`, `transcribing`, `responding` and `audio no
  disponible`, each drawn as the pill fragment; (3) direct prompt: Text-to-Canvas and
  Canvas-to-Agent with what travels and what does not; (4) `mano`: the twelve Phase 1 tools in the
  tray that opens from the pill, plus six gesture tiles; (5) proposal: `pending`, `accepted`,
  `rejected` and the Modify path; (6) quick loop (pedir, ver, decidir, volver) and the seven
  features with flow and phase; (7) error and degradation states (agent error, unsaved page, page
  loading).
- `index.html` — updated entry: recommended direction first (08 and 09), what disappears versus
  06, the spectacular features, previous directions 06/07/04/05/01–03 as evidence, shared
  semantic legend in the instrument palette.
- `DESIGN.md` — extended, additive: 18 colours (`i-*`), 5 typography roles (`i-*`), 2 rounding
  levels (`i-m` 16 px, `i-l` 24 px), 19 components (`i-*`) and prose for Instrumento in Overview,
  Colors, Typography, Layout, Elevation & Depth, Shapes, Components and Do's and Don'ts. The
  `d1`–`d3`, `e` and `f` tokens and prose remain untouched.
- `design.json` — manifest updated: 08 and 09 first, 06/07/04/05/01–03 kept as evidence.
- `brief-t8.md` — brief for this iteration, with the directive-to-decision table and the
  simplification table versus 06.
- `gates/t8-round-1/` … `gates/t8-round-3/` — raw gate records per round (contract lint + diff,
  static check-design + legacy-scan, live gate JSON and three PNGs; round 3 also carries the raw
  interaction observation).
- `gates/t8-gateway/` — raw gateway surfaces (gate records, declaration, compose records).
- Previous files (`01`–`07`, `brief.md`, `brief-t5.md`, `brief-t6.md`, `verdict.md`,
  `verdict-t5.md`, `verdict-t6.md`, `gates/gate-*`, `gates/t5-*`, `gates/t6-*`, `gates/gateway/`,
  `layout.json`) are unchanged.

## Checks executed

Noise controls held constant across the three rounds: Lighthouse `device: desktop`, viewport
`1280x720`, `includePreservedMessages: false`, `lighthouse_audit` `mode: "snapshot"`, element set =
the rendered DOM of the three changed pages (`index.html`, `08-lienzo.html`, `09-estados.html`);
gate 3 driven by `chrome-devtools-mcp@1.15.0` (npx cache bin) over stdio from a scratch script in
the session TMPDIR against a local node static server on `127.0.0.1`. Directions 01–07 are
unchanged evidence; they are scanned by gates 1 and 2 (10 HTML files) but not re-measured by the
live gate in this iteration.

### Gate 1 — contract (`script`)

- `npx -y @google/design.md@0.4.0 lint DESIGN.md` → exit 0 in all three rounds; `summary.errors` 0,
  `warnings` 0, `infos` 1 (`token-summary`: 93 colours, 18 typography scales, 8 rounding levels, 4
  spacing tokens, 90 components). Record: `gates/t8-round-N/gate-1-contract-lint.json`.
- `npx -y @google/design.md@0.4.0 diff <T6 DESIGN.md> <current DESIGN.md>` → exit 0;
  `regression: false`; `tokens.colors` added 18, removed 0, modified 0; `tokens.typography` added
  5, removed 0, modified 0; `tokens.rounded` added 2, removed 0, modified 0;
  `tokens.components` added 19, removed 0, modified 0; `tokens.spacing` 0/0/0; findings before
  0/0/1 and after 0/0/1, delta 0. The previous document is the T6 `DESIGN.md` as committed at
  b82c37e, copied to the session scratch directory before editing (a real previous file, not a
  self-comparison). Record: `gates/t8-round-N/gate-1-contract-diff.json`.

### Gate 2 — static (`script`)

- `node design/ui_design_agents/scripts/check-design.mjs . --json` (run from the deliverable
  directory) → exit 0 in all three rounds; `scannedFileCount` 10, `ruleCount` 19, findings 0
  (error 0, warning 0, info 0). Record: `gates/t8-round-N/gate-2-check-design.json`.
- `npx -y modern-web-guidance@1.0.4 legacy-scan index.html 01-mesa-de-trabajo.html
  02-doble-capa.html 03-escenario.html 04-espacio.html 05-estados.html 06-futuro.html
  07-estados.html 08-lienzo.html 09-estados.html --json` → exit 0; `scannedFileCount` 10,
  `activeRuleCount` 52, `activeGuideCount` 38, `totalFindings` 0; 0 confirmed after triage (raw
  list empty). Record: `gates/t8-round-N/gate-2-legacy-scan.json`.

### Gate 3 — live browser (`headless`)

Tool: `chrome-devtools-mcp@1.15.0`, flags `--headless --isolated --viewport 1280x720
--experimentalStructuredContent --no-usage-statistics`, driven over stdio from a scratch script in
the session TMPDIR; pages served from a local node static server on `127.0.0.1` (ephemeral port).
Calls per page: `new_page`, `list_pages`, `lighthouse_audit`, `list_console_messages`
`types:["issue"]`, seven `evaluate_script` (orphaned inputs, contrast, globals, tap targets, page
overflow, motion + heading opacity + type sizes, dialog/heading counts), `take_snapshot`,
`take_screenshot`, `press_key` Tab and `press_key` Shift+Tab. Raw records:
`gates/t8-round-N/gate-3/gate-3-live.json`; screenshots in `gates/t8-round-N/gate-3/`.

All three rounds measured the same numbers:

| page | Lighthouse acc / bp / seo / agentic | passed / failed audits | issues | orphaned inputs | contrast measured | min ratio | targets | under 48x48 | container overflows |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| index.html | 100 / 100 / 100 / 100 | 26 / 0 | 0 | 0 of 0 | 110 | 6.96:1 | 9 | 0 (min 125x48) | 0 |
| 08-lienzo.html | 100 / 100 / 100 / 100 | 31 / 0 | 0 | 0 of 0 | 63 | 7.15:1 | 18 | 0 (min 48x48) | 0 |
| 09-estados.html | 100 / 100 / 100 / 100 | 33 / 0 | 0 | 0 of 0 | 167 | 5.22:1 | 26 | 0 (min 48x48) | 0 |

Globals on all three pages in every round: `lang: "es"`, title present, viewport
`width=device-width, initial-scale=1` (no `user-scalable=no`), `prefers-reduced-motion` `present`.
Document overflow 0 px and container overflows 0 on all three pages in every round. Infinite
animations 0, h1 opacity 1 on all three pages. Distinct computed type sizes on all three pages:
`[13, 15, 20, 32]` px; 0 elements under 13 px above the fold. Dialog count 0 on all three pages.

Contrast is the simplified flat-pair snippet (computed `color` against the nearest painted
background). Ratios are valid for the flat pairs it read; it ignores gradients, transparency and
background images, and it reads CSS `color`, not SVG `fill`, so SVG text fill contrast (node
names, type labels, ids, edge kind labels, comment pins, feature miniatures) is not measured by
it. Every DOM text surface on the three pages is flat; the canvas carries a radial dot grid and
the ghost halo and boundary are translucent shapes with no DOM text over them. The lowest measured
ratio, 5.22:1, is the `rejected` chip text on the well surface in `09-estados.html`.

Tab press (one per page, from the page snapshot): index landed on `link "Ver dirección
Instrumento →"`; 08 and 09 landed on `link "FATHOM · direcciones"`. One `Shift+Tab` press from
there produced no focused node in the page snapshot; no full forward cycle was walked.

### Named `headless` checks — recorded as not applicable / unproven, never as pass

- `headless:modal-focus-trap` — none of the three pages contains a modal dialog (`role="dialog"`,
  `<dialog>`: 0 occurrences); the inside set is empty (`F = 0`), so the check does not apply. No
  modal was added to manufacture a pass.
- `headless:shift-tab-reverse-walk` — same reason: no forward sequence over a dialog exists. No
  full forward cycle was walked.
- `headless:capture-gate` — no shader, animated background or 3D scene exists; infinite-animation
  count at rest is 0 on all three pages. The one-shot 200 ms `stage-in` entrance of the ghost zone
  and the 180 ms `transform`/`opacity` transitions are outside the sampled-motion check and are
  declared as proposal in `DESIGN.md`. Status `unproven`, not pass.

### Interaction observation (own evaluation, not a gate)

With `08-lienzo.html` open in the same browser, scripted clicks followed by a 300 ms settle
(`gates/t8-round-3/gate-3/observation-interaction.json`): initial state `visual / despues /
pending`, decision visible, outcome hidden; `Semántica` click → `layer: semantic`,
`aria-pressed: true`, `d-id` opacity 1, concept node fill `rgb(21, 37, 61)` (#15253D); click again
→ back to `visual`, opacity 0. `antes` → `compare: antes`, ghost opacity 0, `aria-pressed: true`;
`después` → ghost opacity 1. `Aceptar` → `proposal: accepted`, decision hidden, outcome visible,
chip `accepted`, ghost node fill `rgb(20, 26, 34)` (surface) with `stroke-dasharray: none`;
`Deshacer` → `pending`, decision visible, outcome hidden; `Rechazar` → `rejected`, chip
`rejected`, ghost opacity 0.22. Console issues after the interactions: 0. This is an observation
of the inline script, not a rule in any gate.

### Convergence

- **Round 1** (first complete build): all three gates green, no blocking findings. Pre-compare: no
  findings to triage.
- **Polish pass** (not a gate round): `09-estados.html` semantic mini diagram — wider task node
  and ghost nodes with recomputed edges and labels so `Aprobar propuesta`, `Validación de esquema`
  and `Registro de auditoría` fit inside their shapes; the Text-to-Canvas input value shortened to
  fit the field; `08-lienzo.html` empty-state welcome line measure widened from 48ch to 62ch so it
  reads on one line.
- **Round 2** (after polish): all three gates re-run; every count identical to round 1.
- **Round 3** (no code change): the four static records byte-identical to round 2 (`cmp` over
  `gate-1-contract-lint.json`, `gate-1-contract-diff.json`, `gate-2-check-design.json`,
  `gate-2-legacy-scan.json`); gate 3 metrics compared field by field (category scores, audits
  passed/failed, issues, orphaned inputs, contrast measured/fails/min ratio, globals, tap targets,
  overflow, motion, dialogs) identical on all three pages. Convergence test met.

## Judgement observations (never blocking)

- The first screen of 08 reads as an instrument: the ghost zone is the only violet and the eye
  lands on the staged change before the decision bar.
- The decision bar under the ghost, the compare toggle on the ghost corner and the contextual
  action bar above the selection form one spatial story (context, change, decision) instead of
  three conversations.
- The empty canvas is quiet to the point of austerity: one line, one sub-line and one pill; whether
  that is too sparse for a first-run user is a human judgement.
- 09 remains a long documentation page by design (seven sections); a reader navigates by its
  headings.
- Whether the dark instrument holds up against the previous light calm direction, and whether the
  six chosen features are the right hero moments, are human judgements; no gate returns a number
  for either.

## Outside any check

- Everything rendered at a viewport other than 1280x720 (the artboards declare 1440x900 in
  `design.json`; the canvas wrapper is capped at 1100 px so the frame keeps the same proportions at
  1440); no mobile 390x844 pass was run.
- Interaction states beyond the scripted observation above: hover, focus-visible, drag, connector
  drag, text editing, grouping, the `mano` tray open, the voice states as live states, the feature
  miniatures as live flows; the artboards are static and the tray, voice states and features are
  drawn, not wired.
- Contrast over the radial dot grid, the translucent ghost halo, the dashed pending boundary and
  any composited layer; the measured ratios are flat pairs only. SVG text `fill` contrast is not
  read by the snippet (it reads CSS `color`), so node names, type labels, identifiers, edge kind
  labels, comment pins and the six feature miniatures drawn inside SVG are not measured there.
- Contrast escalation with `axe-core` was not run: the escalation scope in `references/gates.md`
  is a page served from the `design/ui_design_agents` workspace; this deliverable is served from
  `jai_fathom`.
- The catalogue's headless rules that are not part of gate 3's pass criterion: at most 3 font
  sizes in body text (measured 4 distinct computed sizes on each page: 13, 15, 20, 32 px), no KPI
  strip of 3-4 items under the hero (not measured by any script here; the three-surface feature
  board sits in a later section, not directly after the hero), heading hierarchy and
  DOM-versus-visual order beyond the one Tab and one Shift+Tab press per page.
- `headless:modal-focus-trap`, `headless:shift-tab-reverse-walk`, `headless:capture-gate` (not
  applicable / unproven, see above).
- The seven previous artboards 01–07 were not re-measured by the live gate in this iteration.
- Composition intent, motion choreography (the 180 ms transitions and the one-shot 200 ms
  `stage-in` entrance are declared in CSS and were measured only settled), copy tone, whether the
  diagram is the right architecture example, and whether the imagined future is the right one:
  judgement only.
- Real FATHOM runtime behaviour: engine, renderer, agent dispatch, voice module and TTS are open
  decisions (ADR 0006, ADR 0007) and were not implemented or tested. No model server was started or
  changed; the single listener on `127.0.0.1:8000` was only observed with `lsof`.

## Gateway surfaces (design-full, run from the ai_suite design root)

- `python3 .agents/skills/design-full/scripts/refresh_capability_index.py --check` → exit 1:
  "error: capability index is stale: design/.agents/skills/design-master/assets/capability-index.md
  differs from generated output". Pre-existing in the ai_suite design workspace; this run wrote
  nothing there. Gateway gate 1 `fail`.
- `gateway_gates.py --run <scratch> --json` → gate 1 `fail` (above), gate 2 `pass`
  (`installer_regression.sh` exit 0), gate 3 `headless` `pass` (`compose_stack.py --check` and
  `emit_agent.py --check` on the generated trivial stack; blind spots
  `no-live-agent-model-dispatch`, `rendered-output-quality`, `front-procedure-correctness`),
  gate 4 `judgement` `gate_unavailable` (no human observation recorded); overall `fail` with
  blocking failure gate 1. Records: `gates/t8-gateway/gate-1.json` … `gate-4.json` and
  `gateway-gates.json`.
- `compose_stack.py --self-check` → 1 of 3 cases passed (`undeclared_second_front_refused`); 2
  failed (`valid_single_front`, `declared_cross_front`) with `E_UNRESOLVED_AXIS: declared path does
  not exist: design/video/runs/2026-12-15-studio-proof/verdict.md` (pre-existing, absent from the
  ai_suite design workspace). Record: `gates/t8-gateway/compose-self-check.txt`.
- Stack declaration for this brief (`compose_stack.py --check --declaration <declaration>`): the
  `{front}`, `{refs}`, `{roles/skills}` and `{gates}` axes resolve; `{deliverable}` does not:
  `error: E_UNRESOLVED_AXIS: declared path does not exist: design/fathom-workspace/verdict-t8.md`
  — the deliverable is written to the human-declared surface (`design/` of `jai_fathom`), outside
  the ai_suite design root the index resolves against. Blocked axis, declared and not improvised;
  record: `gates/t8-gateway/compose-stack-declaration.txt`.
- `install_design_agent.sh --check` was not run: no agent installation is part of this brief and
  `--install`/`--uninstall` need an explicit human decision.

## Files changed

- `design/fathom-workspace/08-lienzo.html`: new, recommended direction (in-session frame with
  staged ghost, empty canvas with the single entry pill, six feature tiles), inline CSS/JS/SVG.
- `design/fathom-workspace/09-estados.html`: new, restated state gallery (seven sections).
- `design/fathom-workspace/index.html`: rewritten entry: recommended direction, what disappears
  versus 06, features, previous directions as evidence, shared legend in the instrument palette.
- `design/fathom-workspace/DESIGN.md`: additive contract for Instrumento (18 colours, 5 typography
  roles, 2 rounding levels, 19 components, prose).
- `design/fathom-workspace/design.json`: manifest updated with 08 and 09 first.
- `design/fathom-workspace/brief-t8.md`: new, brief for this iteration.
- `design/fathom-workspace/verdict-t8.md`: this file.
- `design/fathom-workspace/gates/t8-round-1/*`, `t8-round-2/*`, `t8-round-3/*`: raw lint, diff,
  check-design, legacy-scan, `gate-3/gate-3-live.json`, the three PNGs per round, and round 3's
  `observation-interaction.json`.
- `design/fathom-workspace/gates/t8-gateway/*`: gateway gate records, declaration, compose records.

Untouched: `docs/`, `odd/`, artboards 01–07, their T4/T5/T6 records, `layout.json`, `LICENSE`,
`THIRD_PARTY_NOTICES.md`, the ai_suite design workspace.

Refused (declared, not performed): ODD Log append to `odd/tasks/fathom-fundamentos.md`; commit;
any install, payment, model download or second model server; `install_design_agent.sh --install`.

Registry refresh still needed: no. No front, skill or contract in ai_suite changed; the stale
capability index and the missing `design/video/.../verdict.md` path observed in the gateway
surfaces are pre-existing conditions of the ai_suite design workspace, reported and left untouched.
