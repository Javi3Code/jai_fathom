# Verdict — FATHOM Instrumento, tres niveles (T10, S14, S13, S12, S8, S1)

Front gates 1–3 ran and are green in every round (rounds 1–3). The design-full gateway gate 1
(capability index current) fails on a pre-existing stale index in the `ai_suite` design workspace;
that failure is recorded under Gateway surfaces and was not touched from this repository.

Route: ui-web — contract design/ui_design_agents/AGENTS.md — deliverable
design/fathom-workspace/10-espacios.html, 11-sesiones.html, 12-estados.html (+ updated index.html,
DESIGN.md, design.json, brief-t10.md)

Date: 2026-12-20. Rounds: 3 (round 1 on the first complete build with all three gates green; one
polish pass before round 1 closed the last visual defects listed under Convergence, then rounds 2
and 3 with no code change measured identical numbers and byte-identical static records: converged).
Write surface for this run: `design/` of `jai_fathom` (human declared for T4 and repeated for T5,
T6, T8 and T10). `docs/` and `odd/` were not touched, so the gentle-design ODD Log entry for
`odd/tasks/fathom-fundamentos.md` is refused and reported, not performed. Nothing was committed
(instructed not to commit). No third-party asset, font, image, library or network call was added;
`LICENSE` and `THIRD_PARTY_NOTICES.md` at the repository root were not modified. No model server
was started or changed: one listener was observed on `127.0.0.1:8000` (native omlx, PID 14921).

## Thesis of the direction: Instrumento en tres niveles

The T8 instrument stays and the product evolution becomes its grammar. The canvas is still the
interface: graphite (#0B0E13), one calm jade accent (#5AC8B0), violet (#8F7CFF) reserved for the
one thing that awaits a decision, the single pill with voz, mano and prompt, the ghost proposal
with its anchored decision bar, the before/after compare and undo in place. What T10 adds is that
every box now carries a short key (`A1 · Captura de contexto`), the baseline is a **level mark**
rather than a new surface, and the two new levels — `Exploración` and `Ejecución` — open in their
own frames with their own rails and invariants instead of growing panels on the main canvas.

The futuristic feel is still behavioural: the same violet pending door is now used for the three
things that can change the design — the agent's proposal, the child exploration's consolidation
and a work session's integrated result — so a human learns one door and reads three levels. Colour
was extended with two calm level marks (cool `i-explore` for exploration, warm `i-run` for
execution) that live only on rails, chips and cards; they never fill a node shape, so the semantic
palette stays the only thing that tints a node, and the key chip (`i-key` on `i-key-bg`) stays a
quiet mono label beside the title.

## How each evolution concept appears in the interface

| Concept (authority) | Where it appears | What it looks like |
| --- | --- | --- |
| short element keys (ADR 0010) | `10-espacios.html` frame 1 and 3, `11-sesiones.html` frame 1, `12-estados.html` section 1 | one mono chip in each box corner plus the title (`A1 · Captura de contexto`, `A2 · Análisis del agente`, `H1 · Validación humana`, `P1 · Ejecución del proceso`); the proposed element `A5` carries its key in the pending ink and adopts the calm ink on accept; duplication, merge, delete events and alias resolution drawn as state rows |
| key-based conversation | the prompt field of frames 1 and 2 of `10-espacios.html`, `12-estados.html` section 1 | the field value is a real key instruction (``Explícame el flujo A1 → A2 → H1``, ``Desarrolla la lógica interna de A2``) and the `seen` line names the resolved scope (`Architect ve: A1, A2, H1 · flujo resuelto por clave`); the ambiguous-key and retired-key answers appear as tiles |
| exploration space, parent ↔ child (ADR 0009) | `10-espacios.html` frame 2, frame 3, `12-estados.html` section 2 | a 48 px exploration rail names the lineage (`derivada de A1, A2, H1 · el diseño principal no cambia`) with `← Volver al diseño`; the child canvas decomposes `A2` into `A3`, `A4`, `H2`, `A5` and `A6` with the same shapes, keys and edges; the parent shows only one line indicator `↳ 1 exploración` |
| alternatives, discard, recover | `10-espacios.html` frame 2 rail, `12-estados.html` section 3 | two branch buttons (`Alternativa A`, `Alternativa B`) switch two different decompositions in place; a `descartar` / `recuperar` control dims the branch to 0.22 opacity without touching the parent or the sibling; `kept`, `discarded` and `promoted` are drawn as chips |
| consolidation by accepted proposal | `10-espacios.html` frame 2 decision bar, frame 3 outcome, `12-estados.html` section 5 | violet pending bar at the foot of the child (`Consolidar en el diseño principal: A2 recibe A4, H2 y A5`), the same `Aceptar` / `Modificar` / `Rechazar` shape as the agent proposal, outcome chip `incorporated`, and frame 3 shows the parent with `A2` updated once and its key unchanged |
| harness selector (ADR 0011) | `11-sesiones.html` rails of both frames, `12-estados.html` section 7 | `adaptador` + three chip buttons (`local mcp`, `equipo http`, `cli`), the pressed chip declares its capacities in the launch block (`lee documentos, escribe archivos, sin red`); illustrative placeholders only, OQ-08 stays open and no product is coupled |
| launch with partial context | `11-sesiones.html` frame 1 | the launch block names the objective (`Quiero que desarrolles una implementación funcional de este bloque`), the `VIAJA` / `NO VIAJA` lists, and the scope diagram lights only `A2` and `A3` while `A1`, `H1`, `P1` are attenuated; `Lanzar sesión` is the one explicit action |
| parallel sessions and traceability | `11-sesiones.html` frame 2, `12-estados.html` section 4 | four session cards `Sesión #01 → A2` … `#04 → H2` with `running`, `completed`, `requested`, adapter snapshot, context scope and `Cancelar`; the trace card lists origin elements, saved adapter, context and result |
| results return for review | `11-sesiones.html` frame 2 right column, `12-estados.html` section 5 | result card with its class chips (`code`, `document`) and `Aceptar` / `Pedir cambios` / `Descartar`; accepting opens the violet integration proposal (`pending`), which is decided apart and only then marks `A2 actualizado` |
| design / exploration / execution separation | level marks in every frame, `12-estados.html` section 6 | `diseño` in accent, `exploración` in the cool mark, `ejecución` in the warm mark; the execution rail states the invariant (`el diseño no cambia hasta que aceptes · diseñar o explorar nunca lanza trabajo`); the main canvas carries no session list and the execution surface draws no design change without its pending proposal |

## Simplification versus 08 (T8)

| Surface in 08 | In 10 / 11 | Effect |
| --- | --- | --- |
| boxes carried title + type label only | a key chip joins the type label | one mono label, no chrome; the box is addressable in conversation |
| no exploration surface | one rail + the child canvas in its own frame; the parent keeps one line indicator | depth lives in its own space; the main canvas grows no panel, no tab, no sheet |
| no consolidation surface | one violet decision bar at the foot of the child, the same `Aceptar` / `Modificar` / `Rechazar` shape | the door back to design is the door the agent already uses |
| no execution surface | one execution surface with a rail, a harness selector, a context preview, session cards and a result card | launching work is a separate level, never a side effect of drawing |
| `selbar` with three contextual actions | `selbar` carries `Explorar`, `Lanzar sesión`, `Expandir`, `Preguntar` in the same bar | two entries, one place, only while something is selected |
| three levels implied | one level mark per level, carried by the rail colour and one mono word | the three levels read as three |

## Deliverable

- `10-espacios.html` — three 1440x900 frames: (1) in session, the design canvas with keys, the
  violet ghost of `A5` and `A6`, the dangling exploration indicator, the `selbar` with `Explorar`
  and `Lanzar sesión`, the compare toggle, the decision bar and the pill with a key instruction;
  (2) the child exploration space with its rail, lineage, two switchable alternatives, the
  `descartar` / `recuperar` control and the consolidation decision bar; (3) the return to the
  design with `A2` updated once, the light row of exploration chips (`incorporated`, `kept`,
  `discarded`) and the outcome bar; plus a three-box "what the instrument adds" board.
- `11-sesiones.html` — two 1440x900 frames: (1) launch from a selection with the harness selector,
  the objective block, the permissions rows, the `VIAJA` / `NO VIAJA` context preview and the scope
  diagram; (2) four parallel sessions, the returned result under review, the pending integration
  proposal and the session trace card; plus a three-box board for the three levels.
- `12-estados.html` — state gallery restated for the new concepts in seven sections: keys and
  resolution, the four exploration-space states with lineage and hygiene, alternatives and
  branches, the five session states with partial context, the four result states with the pending
  integration, the three level marks with their hard rules, and harness adapters.
- `index.html` — updated entry: the three T10 artboards first, `Qué cambia frente a la dirección 08`,
  the six spectacular features, directions 08/09 as the previous T8 evidence and 06/07/04/05/01–03
  as earlier evidence, and the shared legend with a new keys-and-levels box.
- `DESIGN.md` — extended, additive: 8 colours (`i-key`, `i-key-bg`, `i-explore`, `i-explore-soft`,
  `i-explore-ink`, `i-run`, `i-run-soft`, `i-run-ink`) and 14 components (`i-key-chip`,
  `i-key-pending`, `i-level-mark`, `i-exploration-rail`, `i-exploration-chip`,
  `i-exploration-space`, `i-branch`, `i-consolidation`, `i-session-rail`, `i-harness-chip`,
  `i-session-card`, `i-session-state`, `i-context-preview`, `i-result-card`), plus prose for the
  three-level Instrumento in Overview, Colors, Typography, Layout, Elevation & Depth, Shapes,
  Components and Do's and Don'ts. The `d1`–`d3`, `e`, `f` and the T8 `i` tokens are untouched.
- `design.json` — manifest updated: 10, 11 and 12 first; 08/09 kept as T8 evidence; 06/07/04/05/01–03
  kept as earlier evidence.
- `brief-t10.md` — brief for this iteration with the evolution-concept-to-decision table and the
  simplification table versus 08.
- `gates/t10-round-1/` … `gates/t10-round-3/` — raw gate records per round (contract lint + diff,
  static check-design + legacy-scan, live gate JSON and four PNGs; round 1 also carries the raw
  interaction observation).
- `gates/t10-gateway/` — raw gateway surfaces (gate records, declaration, compose records).
- Artboards 01–09, their T4/T5/T6/T8 records, `brief.md`, `brief-t5.md`, `brief-t6.md`,
  `brief-t8.md`, `verdict.md`, `verdict-t5.md`, `verdict-t6.md`, `verdict-t8.md`, `layout.json` and
  the earlier `gates/` directories are unchanged.

## Checks executed

Noise controls held constant across the three rounds: Lighthouse `device: desktop`, viewport
`1280x720`, `includePreservedMessages: false`, `lighthouse_audit` `mode: "snapshot"`, element set =
the rendered DOM of the four changed pages (`index.html`, `10-espacios.html`, `11-sesiones.html`,
`12-estados.html`); gate 3 driven by `chrome-devtools-mcp@1.15.0` (npx cache bin) over stdio from a
scratch script in the session TMPDIR against a local node static server on `127.0.0.1`. Artboards
01–09 are unchanged evidence; they are scanned by gates 1 and 2 (13 HTML files) but not re-measured
by the live gate in this iteration.

### Gate 1 — contract (`script`)

- `npx -y @google/design.md@0.4.0 lint DESIGN.md` → exit 0 in all three rounds; `summary.errors` 0,
  `warnings` 0, `infos` 1 (`token-summary`: 101 colours, 18 typography scales, 8 rounding levels,
  4 spacing tokens, 104 components). Record: `gates/t10-round-N/gate-1-contract-lint.json`.
- `npx -y @google/design.md@0.4.0 diff <T8 DESIGN.md> <current DESIGN.md>` → exit 0;
  `regression: false`; `tokens.colors` added 8, removed 0, modified 0; `tokens.components` added
  14, removed 0, modified 0; `tokens.typography` 0/0/0; `tokens.rounded` 0/0/0; `tokens.spacing`
  0/0/0. The previous document is the T8 `DESIGN.md` as committed at 2722552, copied to the session
  scratch directory before editing. Record: `gates/t10-round-N/gate-1-contract-diff.json`.

### Gate 2 — static (`script`)

- `node design/ui_design_agents/scripts/check-design.mjs . --json` (run from the deliverable
  directory) → exit 0 in all three rounds; `scannedFileCount` 13, `ruleCount` 19, findings 0
  (error 0, warning 0, info 0). Record: `gates/t10-round-N/gate-2-check-design.json`.
- `npx -y modern-web-guidance@1.0.4 legacy-scan index.html 01-mesa-de-trabajo.html 02-doble-capa.html
  03-escenario.html 04-espacio.html 05-estados.html 06-futuro.html 07-estados.html 08-lienzo.html
  09-estados.html 10-espacios.html 11-sesiones.html 12-estados.html --json` → exit 0;
  `scannedFileCount` 13, `activeRuleCount` 52, `activeGuideCount` 38, `totalFindings` 0; 0 confirmed
  after triage (raw list empty). Record: `gates/t10-round-N/gate-2-legacy-scan.json`.

### Gate 3 — live browser (`headless`)

Tool: `chrome-devtools-mcp@1.15.0`, flags `--headless --isolated --viewport 1280x720
--experimentalStructuredContent --no-usage-statistics`, driven over stdio from a scratch script in
the session TMPDIR; pages served from a local node static server on `127.0.0.1` (ephemeral port).
Calls per page: `new_page`, `list_pages`, `lighthouse_audit`, `list_console_messages`
`types:["issue"]`, seven `evaluate_script` (orphaned inputs, contrast, globals, tap targets, page
overflow, motion + heading opacity + type sizes, dialog/heading counts), `take_snapshot`,
`take_screenshot`, `press_key` Tab and `press_key` Shift+Tab. Raw records:
`gates/t10-round-N/gate-3/gate-3-live.json`; screenshots in `gates/t10-round-N/gate-3/`.

All three rounds measured the same numbers:

| page | Lighthouse acc / bp / seo / agentic | passed / failed audits | issues | orphaned inputs | contrast measured | min ratio | targets | under 48x48 | container overflows |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| index.html | 100 / 100 / 100 / 100 | 26 / 0 | 0 | 0 of 0 | 130 | 6.96:1 | 12 | 0 (min 125x48) | 0 |
| 10-espacios.html | 100 / 100 / 100 / 100 | 31 / 0 | 0 | 0 of 3 | 77 | 6.34:1 | 32 | 0 (min 48x48) | 0 |
| 11-sesiones.html | 100 / 100 / 100 / 100 | 31 / 0 | 0 | 0 of 0 | 117 | 6.34:1 | 15 | 0 (min 51x48) | 0 |
| 12-estados.html | 100 / 100 / 100 / 100 | 29 / 0 | 0 | 0 of 0 | 176 | 5.22:1 | 1 | 0 (min 1224x48) | 0 |

Globals on all four pages in every round: `lang: "es"`, title present, viewport
`width=device-width, initial-scale=1` (no `user-scalable=no`), `prefers-reduced-motion` `present`.
Document overflow 0 px and container overflows 0 on all four pages in every round. Infinite
animations 0, h1 opacity 1 on all four pages. Distinct computed type sizes on all four pages:
`[13, 15, 20, 32]` px; 0 elements under 13 px above the fold. Dialog count 0 on all four pages.
Headings per page: 29 (index), 8 (10), 8 (11), 41 (12).

Contrast is the simplified flat-pair snippet (computed `color` against the nearest painted
background). Ratios are valid for the flat pairs it read; it ignores gradients, transparency and
background images, and it reads CSS `color`, not SVG `fill`, so SVG text fill contrast (node names,
key chips, type labels, edge kind labels, level labels inside diagrams) is not measured by it.
Every DOM text surface on the four pages is flat; the canvas carries a radial dot grid and the
ghost halo and dashed pending boundary are translucent shapes with no DOM text over them. The
lowest measured ratio, 5.22:1, is the `discarded` chip text on the well surface in
`12-estados.html`; the lowest on the new artboards is 6.34:1 (`a.btn :: ← Volver al diseño` and the
level `cap` labels on the exploration and execution rails).

Tab press (one per page, from the page snapshot): index landed on `link "Ver claves y espacios →"`;
10, 11 and 12 landed on `link "FATHOM · direcciones"`. One `Shift+Tab` press from there produced no
focused node in the page snapshot; no full forward cycle was walked.

### Named `headless` checks — recorded as not applicable / unproven, never as pass

- `headless:modal-focus-trap` — none of the four pages contains a modal dialog (`role="dialog"`,
  `<dialog>`: 0 occurrences); the inside set is empty (`F = 0`), so the check does not apply. No
  modal was added to manufacture a pass.
- `headless:shift-tab-reverse-walk` — same reason: no forward sequence over a dialog exists. No
  full forward cycle was walked.
- `headless:capture-gate` — no shader, animated background or 3D scene exists; infinite-animation
  count at rest is 0 on all four pages. The one-shot 200 ms `stage-in` of the ghost and the 180 ms
  `transform`/`opacity` transitions (rails, branches, discard) are outside the sampled-motion check
  and are declared as proposal in `DESIGN.md`. Status `unproven`, not pass.

### Interaction observation (own evaluation, not a gate)

With `10-espacios.html` and `11-sesiones.html` open in the same browser, scripted clicks followed by
a settle (`gates/t10-round-1/gate-3/observation-interaction.json`):

- `10-espacios.html` design frame: initial `visual / despues / pending`, decision visible, outcome
  hidden; `Semántica` → `layer: semantic`, `aria-pressed: true`, back to `visual` on a second click;
  `antes` → `compare: antes`; `después` → `compare: despues`; `Aceptar` → `proposal: accepted`,
  decision hidden, outcome visible, chip `accepted`; `Deshacer` → `pending`, decision visible,
  outcome hidden; `Rechazar` → `rejected`, chip `rejected`.
- `10-espacios.html` exploration frame: initial `branch: a`, `alt-b` display `none`; `Alternativa B`
  → `branch: b`, `alt-b` visible, `alt-a` `none`, `aria-pressed: true`; `descartar` → `discarded:
  true`, label `recuperar`, and after a 400 ms settle `alt-b` opacity 0.22 (separate probe);
  `recuperar` → `discarded: false`, label `descartar`; `Aceptar` consolidation → decision hidden,
  outcome visible, chip `incorporated`, `is-incorporated` class on; `Deshacer` → decision visible,
  outcome hidden; `Rechazar` → chip `rejected`, text «Rechazada: el diseño principal no cambió»,
  no `is-incorporated` class.
- `11-sesiones.html` launch frame: initial `harness: local` with its capacity line; `equipo http` →
  `harness: equipo`, `aria-pressed: true`, capacity line updated; `Lanzar sesión` → note «Sesión #05
  solicitada: traza A2 + A3 y adaptador guardado».
- `11-sesiones.html` sessions frame: initial result chip `returned`, integration hidden; `Pedir
  cambios` → chip `changes_requested`; `Aceptar` → chip `accepted` and the integration proposal
  becomes visible; `Aceptar integración` → integration hidden, `A2 actualizado` card visible;
  `Descartar` → chip `discarded`.
- Console issues after the interactions: 0 on both pages. This is an observation of the inline
  script, not a rule in any gate.

### Convergence

- **Build** (first complete build): all three gates green at round 1 (0 contract errors, 0 static
  findings).
- **Polish pass** (before round 1 closed, not a separate gate round): ghost `nuevo` labels moved to
  the bottom line so they no longer overlapped the ghost titles; the dangling-exploration indicator
  moved left of the vertical edge and its frame-3 text shortened; the compare toggle moved above
  the ghost zone; the selection bar moved below the first node; the accepted-consolidation ring
  redrawn as a rounded-rect ring in the exploration mark instead of an oversized ellipse; the scope
  diagram of `11-sesiones.html` widened its two nodes and moved its selection rings to rounded
  rectangles; the discard rule was corrected from a wrong attribute value to
  `.stage[data-discarded="true"]`; the trace card and the permissions rows were added to fill the
  execution columns; the inheritance sentence in `12-estados.html` was corrected.
- **Round 1** (final build): all three gates green, no blocking findings, nothing to triage.
- **Round 2 and round 3** (no code change): the four static records byte-identical across rounds 2
  and 3 (`cmp` over `gate-1-contract-lint.json`, `gate-1-contract-diff.json`,
  `gate-2-check-design.json`, `gate-2-legacy-scan.json`); gate 3 metrics compared field by field
  (category scores, audits passed/failed, issues, orphaned inputs, contrast measured/fails/min
  ratio, globals, tap targets, overflow, motion, dialogs) identical on all four pages and identical
  to round 1. Convergence test met.

## Judgement observations (never blocking)

- The key chip reads as part of the box rather than as a control: the eye still lands on the violet
  ghost first, then on the decision bar, then on the keys.
- The three levels read as three because the rails differ in colour and the main canvas has none;
  whether the warm execution mark reads as "running" rather than "warning" is a human judgement.
- The exploration space is quieter than the design canvas, which is the intent: it is the same
  instrument in a different level.
- `12-estados.html` remains a long documentation page by design (seven sections, 41 headings); a
  reader navigates by its headings.
- Whether the two new level marks break the "one accent" restraint of T8, and whether the adapter
  chip should be a single control with a menu instead of a row of three chips, are human
  judgements; no gate returns a number for either.

## Outside any check

- Everything rendered at a viewport other than 1280x720 (the artboards declare 1440x900 in
  `design.json` and the frame is capped at 1440 px); no mobile 390x844 pass was run.
- Interaction states beyond the scripted observation above: hover, focus-visible, drag, connector
  drag, text editing, the `mano` tray, voice states as live states, the alternatives of
  `10-espacios.html` as separate scene documents; the artboards are static and the gates, sessions
  and result states are drawn, not wired to any engine.
- Contrast over the radial dot grid, the translucent ghost halo, the dashed pending boundary, the
  soft rails (`i-explore-soft`, `i-run-soft` are flat but the snippet measures the nearest painted
  background only) and any composited layer; the measured ratios are flat pairs only. SVG text
  `fill` contrast is not read by the snippet: node names, key chips, type labels, edge kinds and
  level labels drawn inside SVG are not measured there.
- Contrast escalation with `axe-core` was not run: its scope is a page served from the
  `design/ui_design_agents` workspace; this deliverable is served from `jai_fathom`.
- The catalogue's headless rules that are not part of gate 3's pass criterion: heading hierarchy
  and DOM-versus-visual order beyond one Tab and one Shift+Tab press per page; the four computed
  type sizes measured per page (13, 15, 20, 32 px) are reported, not gated.
- `headless:modal-focus-trap`, `headless:shift-tab-reverse-walk`, `headless:capture-gate` (not
  applicable / unproven, see above).
- The nine previous artboards 01–09 were not re-measured by the live gate in this iteration.
- Composition intent, motion choreography (180 ms `transform`/`opacity` on rails, branches and
  discard, one-shot 200 ms ghost entrance, measured only settled), copy tone, whether the
  illustrative adapter names (`local mcp`, `equipo http`, `cli`) are the right placeholders, and
  whether the chosen example architecture is the right one: judgement only.
- Real FATHOM runtime behaviour: engine, renderer, agent dispatch, voice module and TTS are open
  decisions (ADR 0006, ADR 0007); keys, exploration spaces, sessions and adapters are `Propuesto`
  directions (ADR 0009–0011) and were not implemented or tested. No model server was started or
  changed; the single listener on `127.0.0.1:8000` was only observed with `lsof`.

## Gateway surfaces (design-full, run from the ai_suite design root)

- `python3 .agents/skills/design-full/scripts/refresh_capability_index.py --check` → exit 1:
  "error: capability index is stale: design/.agents/skills/design-master/assets/capability-index.md
  differs from generated output". Pre-existing in the ai_suite design workspace; this run wrote
  nothing there. Gateway gate 1 `fail`. Record: `gates/t10-gateway/gate-1.txt` and `gate-1.json`.
- `gateway_gates.py --run <scratch> --json` → gate 1 `fail` (above), gate 2 `pass`
  (`installer_regression.sh` exit 0), gate 3 `headless` `pass` (`compose_stack.py --check` and
  `emit_agent.py --check` on the generated trivial stack; blind spots
  `no-live-agent-model-dispatch`, `rendered-output-quality`, `front-procedure-correctness`),
  gate 4 `judgement` `gate_unavailable` (no human observation recorded). Records:
  `gates/t10-gateway/gate-1.json` … `gate-4.json` and `gateway-gates.json`.
- `compose_stack.py --self-check` → 1 of 3 cases passed (`undeclared_second_front_refused`); 2
  failed (`valid_single_front`, `declared_cross_front`) with `E_UNRESOLVED_AXIS: declared path does
  not exist: design/video/runs/2026-12-15-studio-proof/verdict.md` (pre-existing, absent from the
  ai_suite design workspace). Record: `gates/t10-gateway/compose-self-check.txt`.
- Stack declaration for this brief (`compose_stack.py --check --declaration <declaration>`): the
  `{front}`, `{refs}`, `{roles/skills}` and `{gates}` axes resolve; `{deliverable}` does not:
  `error: E_UNRESOLVED_AXIS: declared path does not exist: design/fathom-workspace/verdict-t10.md`
  — the deliverable is written to the human-declared surface (`design/` of `jai_fathom`), outside
  the ai_suite design root the index resolves against. Blocked axis, declared and not improvised;
  record: `gates/t10-gateway/compose-stack-declaration.txt`.
- `install_design_agent.sh --check` was not run: no agent installation is part of this brief and
  `--install`/`--uninstall` need an explicit human decision.

## Files changed

- `design/fathom-workspace/10-espacios.html`: new, three frames (keys + pending proposal, child
  exploration space with alternatives and consolidation, return to design), inline CSS/JS/SVG.
- `design/fathom-workspace/11-sesiones.html`: new, two frames (launch with partial context and
  harness selector, parallel sessions with result review and integration proposal).
- `design/fathom-workspace/12-estados.html`: new, restated state gallery for keys, exploration,
  branches, sessions, results, levels and adapters (seven sections).
- `design/fathom-workspace/index.html`: rewritten entry (T10 artboards first, what changes versus
  08, features, previous directions as evidence, legend with keys and levels).
- `design/fathom-workspace/DESIGN.md`: additive contract (8 colours, 14 components, prose for the
  three-level Instrumento in eight sections).
- `design/fathom-workspace/design.json`: manifest updated with 10, 11 and 12 first.
- `design/fathom-workspace/brief-t10.md`: new, brief for this iteration.
- `design/fathom-workspace/verdict-t10.md`: this file.
- `design/fathom-workspace/gates/t10-round-1/*`, `t10-round-2/*`, `t10-round-3/*`: raw lint, diff,
  check-design, legacy-scan, `gate-3/gate-3-live.json`, the four PNGs per round, and round 1's
  `observation-interaction.json`.
- `design/fathom-workspace/gates/t10-gateway/*`: gateway gate records, declaration, compose records.

Untouched: `docs/`, `odd/`, artboards 01–09, their T4/T5/T6/T8 records, `layout.json`, `LICENSE`,
`THIRD_PARTY_NOTICES.md`, the ai_suite design workspace.

Refused (declared, not performed): ODD Log append to `odd/tasks/fathom-fundamentos.md`; commit;
any install, payment, model download or second model server; `install_design_agent.sh --install`.

Registry refresh still needed: no. No front, skill or contract in ai_suite changed; the stale
capability index and the missing `design/video/.../verdict.md` path observed in the gateway
surfaces are pre-existing conditions of the ai_suite design workspace, reported and left untouched.

## Report

```text
Route: ui-web — contract design/ui_design_agents/AGENTS.md — deliverable design/fathom-workspace/10-espacios.html, 11-sesiones.html, 12-estados.html
Checks executed:
- gate 1 contract (script): npx -y @google/design.md@0.4.0 lint DESIGN.md — 0 errors, 0 warnings, 1 info (101 colours, 18 typography scales, 8 rounding levels, 4 spacing tokens, 104 components)
- gate 1 contract (script): npx -y @google/design.md@0.4.0 diff <T8 DESIGN.md> DESIGN.md — regression false, colors +8/-0/~0, components +14/-0/~0, typography/rounded/spacing 0
- gate 2 static (script): node design/ui_design_agents/scripts/check-design.mjs . --json — scannedFileCount 13, ruleCount 19, findings 0
- gate 2 static (script): npx -y modern-web-guidance@1.0.4 legacy-scan <13 html> --json — scannedFileCount 13, activeRuleCount 52, totalFindings 0, 0 confirmed
- gate 3 live (headless): chrome-devtools-mcp@1.15.0, 1280x720, desktop, mode snapshot — index 100/100/100/100 26/0 audits 0 issues 130 contrast min 6.96:1 12 targets 0 under 48; 10-espacios 100/100/100/100 31/0 0 issues 0 of 3 orphaned 77 contrast min 6.34:1 32 targets 0 under 48; 11-sesiones 100/100/100/100 31/0 0 issues 117 contrast min 6.34:1 15 targets 0 under 48; 12-estados 100/100/100/100 29/0 0 issues 176 contrast min 5.22:1 1 target 0 under 48; 0 container overflows, 0 infinite animations, sizes [13,15,20,32], 0 dialogs
- gate 3 named headless checks: headless:modal-focus-trap not applicable (0 dialogs, F=0); headless:shift-tab-reverse-walk not applicable (no dialog sequence); headless:capture-gate unproven (0 infinite animations, no shader or 3D)
- gateway gate 1 (script): python3 .agents/skills/design-full/scripts/refresh_capability_index.py --check — exit 1, capability index stale (pre-existing in ai_suite)
- gateway gate 2 (script): bash .agents/skills/design-full/tests/installer_regression.sh — exit 0, pass
- gateway gate 3 (headless): compose_stack.py --check + emit_agent.py --check on the generated trivial stack — exit 0, pass, blind spots no-live-agent-model-dispatch, rendered-output-quality, front-procedure-correctness
- gateway gate 4 (judgement): human observation — gate_unavailable (not recorded)
Outside the checks:
- any viewport other than 1280x720 (no mobile 390x844 pass); contrast over the dot grid, halo, dashed boundary and composited layers; SVG text fill contrast; axe escalation; heading hierarchy and visual order beyond one Tab and one Shift+Tab per page; interaction states beyond the scripted observation; artboards 01–09 not re-measured live; composition, choreography, copy tone and the illustrative adapter names are judgement only; no runtime engine, keys, exploration space, session or adapter was implemented or tested (ADR 0006, 0007 open; ADR 0009–0011 Propuesto)
Files changed:
- design/fathom-workspace/10-espacios.html: new, keys and exploration spaces (3 frames)
- design/fathom-workspace/11-sesiones.html: new, execution and work sessions (2 frames)
- design/fathom-workspace/12-estados.html: new, state gallery for the three levels
- design/fathom-workspace/index.html: updated entry
- design/fathom-workspace/DESIGN.md: additive contract (8 colours, 14 components, prose)
- design/fathom-workspace/design.json: manifest updated
- design/fathom-workspace/brief-t10.md: new brief
- design/fathom-workspace/verdict-t10.md: this verdict
- design/fathom-workspace/gates/t10-round-1..3/*, gates/t10-gateway/*: raw gate records
Registry refresh still needed: no
```
