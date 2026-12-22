# Verdict — FATHOM consolidated direction (T5, S9, S8, S1, S3)

Route: ui-web — contract design/ui_design_agents/AGENTS.md — deliverable
design/fathom-workspace/04-espacio.html, 05-estados.html (+ updated index.html, DESIGN.md,
design.json, brief-t5.md)

Date: 2026-12-20. Rounds: 3 (round 1 one finding fixed, rounds 2 and 3 identical: converged).
Write surface for this run: `design/` of `jai_fathom` (human declared for T4 and repeated for T5).
The module contract's default write surface is `design/ui_design_agents/` in the ai_suite
workspace; the deliverable lives in this repository's `design/fathom-workspace/`, the same slug as
the T4 delivery. `docs/` and `odd/` were not touched, so the gentle-design ODD Log entry for
`odd/tasks/fathom-fundamentos.md` is refused and reported, not performed. Nothing was committed
(instructed not to commit).

## Deliverable

- `04-espacio.html` — the consolidated direction, two states: (1) in session with a pending
  Architect proposal (preview on canvas, numbered ledger in the Agent tab, single decision anchored
  under the proposed cluster: Aceptar primary, Modificar, Rechazar), composer in the
  `transcribing` voice state, selection handles on `Contexto semántico`, two comment pins, layer
  switch Visual / Semántica; (2) empty canvas with the three channels (voz, mano, prompt), quick
  actions and the right panel collapsed to a 56 px strip.
- `05-estados.html` — state gallery: (a) semantic mode and the two-layer inspector (semantic layer
  above, visual layer below) plus the seven semantic categories with counts; (b) the four voice
  states `idle`, `listening`, `transcribing`, `responding` and the audio-unavailable degraded
  state; (c) direct prompt: Text-to-Canvas and Canvas-to-Agent with the selection context
  (viaja / no viaja); (d) direct manipulation tiles (select + multi-select, drag + resize,
  connector drag, pen + sticky text editing, shapes + text, grouping) with shortcuts; (e) proposal
  states `pending` / `accepted` / `rejected` and the Modify path; (f) comments and Visual Review;
  (g) Time Travel history; (h) Canvas Linking; (i) Export PNG/SVG/PDF; (j) agent error and unsaved
  page.
- `index.html` — updated: recommended direction first (04 and 05), keep/drop table for the three
  previous directions, the three previous artboards as evidence, shared semantic legend.
- `DESIGN.md` — extended, additive: 17 colors (`e-*`), 4 typography roles (`e-*`), 22 components
  (`e-*`) and prose for the consolidated direction; the `d1`–`d3` tokens of directions 01–03 remain.
- `design.json` — manifest updated, artboards 04 and 05 added first, 01–03 kept as evidence.
- `brief-t5.md` — brief for this iteration, including the per-direction keep/drop table.
- `gates/t5-round-1/`, `gates/t5-round-2/`, `gates/t5-round-3/` — raw gate records per round
  (contract lint + diff, static check-design + legacy-scan, live gate JSON + three screenshots).
- `gates/t5-gateway/` — raw gateway surfaces (design-full gates, declaration, error record).
- Previous T4 files (`01-mesa-de-trabajo.html`, `02-doble-capa.html`, `03-escenario.html`,
  `brief.md`, `verdict.md`, `gates/gate-*`, `gates/gateway/`) are unchanged.

## Checks executed

Noise controls held constant across the three rounds: Lighthouse `device: desktop`, viewport
`1280x720`, `includePreservedMessages: false`, `lighthouse_audit` `mode: "snapshot"`, element set =
the rendered DOM of three pages (`index.html`, `04-espacio.html`, `05-estados.html`). The three
previous artboards 01–03 are unchanged evidence from T4; they are scanned by gates 1 and 2 but not
re-measured by the live gate in this iteration.

### Gate 1 — contract (`script`)

- `npx -y @google/design.md@0.4.0 lint DESIGN.md` → exit 0 in rounds 1, 2 and 3; `summary.errors`
  0, `warnings` 0, `infos` 1 (`token-summary`: 59 colors, 8 typography scales, 4 rounding levels, 4
  spacing tokens, 53 components). Record: `gates/t5-round-N/gate-1-contract-lint.json`.
- `npx -y @google/design.md@0.4.0 diff <T4 DESIGN.md> <current DESIGN.md>` → exit 0; `regression:
  false`; `tokens.colors` added 17, removed 0, modified 0; `tokens.typography` added 4, removed 0,
  modified 0; `tokens.components` added 22, removed 0, modified 0; `rounded` and `spacing` 0/0/0;
  findings before 0/0/1 and after 0/0/1, delta 0. The previous document is the T4 `DESIGN.md` as
  committed at 25cf1f7, copied to the session scratch directory before editing (a real previous
  file, not a self-comparison). Record: `gates/t5-round-N/gate-1-contract-diff.json`.

### Gate 2 — static (`script`)

- `node design/ui_design_agents/scripts/check-design.mjs . --json` (run from the deliverable
  directory, six HTML files) → exit 0; `scannedFileCount` 6, `ruleCount` 19, findings 0 (error 0,
  warning 0, info 0) in rounds 1, 2 and 3. Record: `gates/t5-round-N/gate-2-check-design.json`.
- `npx -y modern-web-guidance@1.0.4 legacy-scan index.html 01-mesa-de-trabajo.html
  02-doble-capa.html 03-escenario.html 04-espacio.html 05-estados.html --json` → exit 0;
  `scannedFileCount` 6, `activeRuleCount` 52, `activeGuideCount` 38, `totalFindings` 0; 0 confirmed
  after triage (raw list empty). Record: `gates/t5-round-N/gate-2-legacy-scan.json`.

### Gate 3 — live browser (`headless`)

Tool: `chrome-devtools-mcp@1.15.0` (cached pin), flags `--headless --isolated --viewport 1280x720
--experimentalStructuredContent --no-usage-statistics`, driven over stdio from a scratch script in
the session TMPDIR; pages served from a local node static server on `127.0.0.1` (ephemeral port).
Calls per page: `new_page`, `list_pages`, `lighthouse_audit`, `list_console_messages`
`types:["issue"]`, four `evaluate_script` (orphaned inputs, contrast, globals, tap targets) plus
two extra observation scripts (page overflow, infinite-animation count and h1 opacity),
`take_snapshot`, `take_screenshot`, `press_key` Tab and `press_key` Shift+Tab. Raw records:
`gates/t5-round-N/gate-3/gate-3-live.json` and three PNGs per round.

Round 1 (measured, before the fix):

| page | Lighthouse acc / bp / seo / agentic | passed / failed audits | failing audits | issues | orphaned inputs | contrast measured | min ratio | targets | under 48x48 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| index.html | 100 / 100 / 100 / 100 | 28 / 0 | none | 0 | 0 of 0 | 81 | 5.13:1 | 5 | 0 (min 130x48) |
| 04-espacio.html | 95 / 100 / 100 / 0 | 34 / 2 | `aria-required-children` (accessibility), `agent-accessibility-tree` (agentic-browsing) | 0 | 0 of 2 | 132 | 5.13:1 | 50 | 0 (min 48x48) |
| 05-estados.html | 100 / 100 / 100 / 100 | 36 / 0 | none | 0 | 0 of 10 | 251 | 5.13:1 | 47 | 0 (min 48x48) |

Globals on all three pages: `lang: "es"`, title present, viewport `width=device-width,
initial-scale=1`, `prefers-reduced-motion` `present`. Document overflow 0 px on all three pages.
Infinite animations 0, h1 opacity 1 on all three pages.

Round 2 (after the round 1 correction) and round 3: identical counts.

| page | Lighthouse acc / bp / seo / agentic | passed / failed audits | issues | orphaned inputs | contrast measured | min ratio | targets | under 48x48 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| index.html | 100 / 100 / 100 / 100 | 28 / 0 | 0 | 0 of 0 | 81 | 5.13:1 | 5 | 0 (min 130x48) |
| 04-espacio.html | 100 / 100 / 100 / 100 | 36 / 0 | 0 | 0 of 2 | 132 | 5.13:1 | 50 | 0 (min 48x48) |
| 05-estados.html | 100 / 100 / 100 / 100 | 36 / 0 | 0 | 0 of 10 | 251 | 5.13:1 | 47 | 0 (min 48x48) |

Contrast is the simplified flat-pair snippet (computed `color` against the nearest painted
background). Ratios are valid for the flat pairs it read; it ignores gradients, transparency and
background images, and it reads CSS `color`, not SVG `fill`, so SVG text fill contrast is not
measured by it. The artboards use flat fills; the canvas has a radial-gradient dot grid and the
pending halos are translucent circles with no text over them.

Overflow observation (extra, not a pass criterion): document scrollWidth equals clientWidth at
1280 px on all three pages (0 px). The per-container check flagged 7 SVG `<text>` nodes in
05-estados.html where SVG text bounding boxes exceed their box; the document itself does not
overflow.

### Named `headless` checks — recorded as not applicable, never as pass

- `headless:modal-focus-trap` — none of the three pages contains a modal dialog; the inside set is
  empty (`F = 0`), so the check does not apply. No modal was added to manufacture a pass.
- `headless:shift-tab-reverse-walk` — same reason: no forward sequence exists. One `Tab` press per
  page landed on the first focusable link (index: `link "Ver dirección consolidada →"`;
  04-espacio and 05-estados: `link "FATHOM · direcciones"`); one `Shift+Tab` press from there
  produced no focused node in the page snapshot. No full forward cycle was walked.
- `headless:capture-gate` — no shader, animated background or 3D scene exists; the artboards are
  static (measured infinite-animation count 0 on all three pages). The check was not run; status
  `unproven`, not pass.

### Gateway surfaces (design-full, run from the ai_suite design root)

- `python3 .agents/skills/design-full/scripts/refresh_capability_index.py --check` → exit 1:
  "capability index is stale: design/.agents/skills/design-master/assets/capability-index.md
  differs from generated output". Pre-existing in the ai_suite design workspace; this run wrote
  nothing there. Gateway gate 1 `fail`.
- `gateway_gates.py --run <scratch>/gwrun --json` → gate 1 `fail` (above), gate 2 `pass`
  (`installer_regression.sh` exit 0), gate 3 `headless` `pass` (`compose_stack.py --check` and
  `emit_agent.py --check` on the generated trivial stack; blind spots
  `no-live-agent-model-dispatch`, `rendered-output-quality`, `front-procedure-correctness`),
  gate 4 `judgement` `gate_unavailable` (no human observation recorded); overall `fail` with
  blocking failure gate 1. Records: `gates/t5-gateway/`.
- `compose_stack.py --self-check` → 2 of 3 cases failed (`valid_single_front`,
  `declared_cross_front`): `E_UNRESOLVED_AXIS: declared path does not exist:
  design/video/runs/2026-12-15-studio-proof/verdict.md` (pre-existing, absent from the ai_suite
  design workspace).
- Stack declaration for this brief (`compose_stack.py --check --declaration <scratch declaration>`):
  `E_UNRESOLVED_AXIS: declared path does not exist: design/fathom-workspace/verdict-t5.md`. The
  `{deliverable}` axis does not resolve against the capability index write surface
  (`design/ui_design_agents`) because the deliverable is written to the human-declared surface
  (`design/` of `jai_fathom`). Blocked axis, declared and not improvised; record:
  `gates/t5-gateway/compose-stack-declaration.txt`.
- `install_design_agent.sh --check` was not run: no agent installation is part of this brief and
  `--install`/`--uninstall` need an explicit human decision.

## Correction rounds

- **Round 1 finding** (gate 3, `04-espacio.html`): Lighthouse accessibility 95 and agentic
  browsing 0 with two failing audits: `aria-required-children` (the collapse button sat inside
  the `role="tablist"` container, which requires only `tab` children) and
  `agent-accessibility-tree` (the same malformed tree).
- **Fix**: the collapse button moved out of the role="tablist" into a sibling `.tabbar` wrapper
  (markup of the panel header in `04-espacio.html` only; no design change, same position on
  screen).
- **Round 2**: all three pages 100 on all four categories, 0 failing audits, 0 issues, 0 orphaned
  inputs, contrast 0 fails, tap targets 0 under 48x48; gate 1 and 2 unchanged.
- **Round 3**: every count identical to round 2. Convergence test met: two consecutive rounds
  with the same gates and noise controls, no contract finding increase, no gate count increase,
  and no remaining blocking findings.

## Judgement observations (never blocking)

- The consolidated direction reads as one workspace: warm paper, one accent, one violet for
  pending; the three channel labels (`voz`, `mano`, `prompt`) share one mono style and one weight.
- The single decision point (anchored bar under the proposed cluster) removes the duplicate set of
  Accept/Modify/Reject buttons that direction 01 had in both bar and panel.
- The empty canvas reads calmer than any of the three previous directions: three equal channel
  cards, no panel, the prompt field focused.
- The state gallery is long by design (ten sections); a reader has to use the section headings to
  navigate. It documents states, it is not a product screen.
- Micro labels (`--fs-1` 11 px, `--fs-2` 12 px) are smaller than the 13 px the rules catalogue
  names for above-the-fold text; they are mono metadata and type labels, and the catalogue's
  headless rule for that threshold is not part of the gate 3 pass criterion, so it was not gated.

## Outside any check

- Everything rendered at a viewport other than 1280x720 (the artboards declare 1440x900 in
  `design.json`); no mobile 390x844 pass was run.
- Interaction states: hover, focus-visible, drag, connector-drag, text editing, grouping, proposal
  accepted and rejected; the HTML is static and the artboards contain no JavaScript.
- Contrast over the radial-gradient dot grid, the translucent pending halos and any composited
  layer; the measured ratios are flat pairs only. SVG text `fill` contrast is not read by the
  snippet (it reads CSS `color`), so node type labels, edge labels, badge numbers and pins drawn
  inside SVG are not measured there.
- Contrast escalation with `axe-core` was not run: the escalation scope in `references/gates.md`
  is a page served from the `design/ui_design_agents` workspace; this deliverable is served from
  `jai_fathom`.
- Heading hierarchy, DOM-versus-visual order and focus order beyond the one Tab and one Shift+Tab
  press per page recorded in the raw file.
- `headless:modal-focus-trap`, `headless:shift-tab-reverse-walk`, `headless:capture-gate`
  (not applicable, see above).
- The three previous artboards 01–03 were not re-measured by the live gate in this iteration.
- Composition intent, motion choreography, copy tone and whether the set reads as designed:
  judgement only; no gate returns a number for them.
- Real FATHOM runtime behaviour: engine, renderer, agent dispatch, voice module and TTS are open
  decisions (ADR 0006, ADR 0007) and were not implemented or tested. No model server was started
  or changed; the native listener on 127.0.0.1:8000 was only observed with `lsof`.

## Files changed

- `design/fathom-workspace/04-espacio.html`: new, consolidated direction, two states.
- `design/fathom-workspace/05-estados.html`: new, state gallery (ten sections).
- `design/fathom-workspace/index.html`: updated index: recommended direction, keep/drop table,
  previous directions as evidence, shared legend.
- `design/fathom-workspace/DESIGN.md`: additive contract for the consolidated direction (17 colors,
  4 typography roles, 22 components, prose).
- `design/fathom-workspace/design.json`: manifest updated with artboards 04 and 05.
- `design/fathom-workspace/brief-t5.md`: new, brief for this iteration with keep/drop decisions.
- `design/fathom-workspace/verdict-t5.md`: this file.
- `design/fathom-workspace/gates/t5-round-1/*`: raw lint, diff, check-design, legacy-scan,
  `gate-3/gate-3-live.json` and three PNGs.
- `design/fathom-workspace/gates/t5-round-2/*`: same set for round 2.
- `design/fathom-workspace/gates/t5-round-3/*`: same set for round 3.
- `design/fathom-workspace/gates/t5-gateway/*`: gateway gate records, declaration and error record.

Untouched: `docs/`, `odd/`, the three previous artboards, their T4 records, the ai_suite design
workspace.

Refused (declared, not performed): ODD Log append to `odd/tasks/fathom-fundamentos.md`; commit;
any install, payment, model download or second model server; `install_design_agent.sh --install`.

Registry refresh still needed: no. No front, skill or contract in ai_suite changed; the stale
capability index observed in gateway gate 1 is a pre-existing condition of the ai_suite design
workspace, reported above and left untouched.
