# Verdict — FATHOM visual directions (T4, S8, S1, S3)

Route: ui-web — contract design/ui_design_agents/AGENTS.md — deliverable
design/fathom-workspace/ (index.html + three direction pages + DESIGN.md)

Date: 2026-12-20. Round: 3 (corrections applied, gates converged).
Write surface for this run: `design/` of `jai_fathom` (human declared). The module contract's
default write surface is `design/ui_design_agents/`; the explicit human instruction for T4
widens it to this repository's `design/` and the deliverable lives at
`design/fathom-workspace/`. `docs/` and `odd/` were not touched, so the gentle-design ODD Log
entry for `odd/tasks/fathom-fundamentos.md` is refused and reported, not performed.

## Deliverable

- `index.html` — direction index and shared semantic legend.
- `01-mesa-de-trabajo.html` — warm paper, canvas-first, anchored proposal bar, three-tab narrow
  inspector. Two states: in-session pending proposal, empty canvas.
- `02-doble-capa.html` — dark instrument, semantic mode on the canvas, numbered proposal ledger,
  voice states in the composer. Two states: in-session pending proposal, empty canvas.
- `03-escenario.html` — full-bleed canvas, floating navigation sheet, properties card and
  composer pill, node shape encodes type, approval anchored at the element. Two states:
  in-session pending proposal, empty canvas.
- `DESIGN.md` — the design-system contract (42 colors, 4 typography scales, 4 spacing tokens,
  4 rounded levels, 31 components).
- `brief.md` — the decision, constraints, non-goals, sources.
- `design.json` — gentle-design manifest (title, brief, feature, artboards with width/height).
- `gates/` — raw gate records, unedited.

## Checks executed

### Gate 1 — contract (`script`)

- `npx -y @google/design.md@0.4.0 lint DESIGN.md` → exit 0; `summary.errors` 0, `warnings` 0,
  `infos` 1 (`token-summary`: 42 colors, 4 typography scales, 4 rounding levels, 4 spacing
  tokens, 31 components). Record: `gates/gate-1-contract-lint.json`.
- `npx -y @google/design.md@0.4.0 diff DESIGN.md DESIGN.md` → exit 0; `regression: false`;
  `tokens.*.{added,removed,modified}` all empty; findings before and after both 0/0/1. This is
  the first round for this document: there is no previous DESIGN.md, so the `diff` compares the
  document with itself as the baseline and is not evidence that the prose did not change.
  Record: `gates/gate-1-contract-diff.json`.

### Gate 2 — static (`script`)

- `node design/ui_design_agents/scripts/check-design.mjs . --json` over the four HTML files →
  exit 0; `scannedFileCount` 4, `ruleCount` 19, findings 0 (error 0, warning 0, info 0).
  Record: `gates/gate-2-check-design.json`.
- `npx -y modern-web-guidance@1.0.4 legacy-scan index.html 01-mesa-de-trabajo.html
  02-doble-capa.html 03-escenario.html --json` → exit 0; `scannedFileCount` 4,
  `activeRuleCount` 52, `activeGuideCount` 38, `totalFindings` 0; 0 confirmed after triage
  (raw list empty). Record: `gates/gate-2-legacy-scan.json`.
- Script rules from `references/rules-catalogue.md` are the ones `check-design.mjs` carries;
  the three source-attributed counts (`font-face-family-count`, `declared-font-size-count`,
  `hero-headline-words`) report 0 findings in that same record.

### Gate 3 — live browser (`headless`)

Tool: `chrome-devtools-mcp@1.15.0` (cached pin), flags `--headless --isolated
--viewport 1280x720 --experimentalStructuredContent --no-usage-statistics` (the same flags as
`.pi/mcp.json`), pages served from `python3 -m http.server` on `127.0.0.1:8765`. Noise
controls: `device: desktop`, viewport 1280x720, `includePreservedMessages: false`,
`lighthouse_audit` `mode: "snapshot"`. Raw record with every tool response, snapshot and
screenshots: `gates/gate-3/gate-3-live.json` plus four PNGs.

| page | Lighthouse (acc / bp / seo / agentic) | passed / failed audits | Chrome issues | orphaned inputs | contrast measured | min ratio | tap targets | under 48x48 | globals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| index.html | 100 / 100 / 100 / 100 | 28 / 0 | 0 | 0 of 0 | 60 | 5.14:1 | 3 | 0 (min 119x48) | lang es, title, viewport, prefers-reduced-motion present |
| 01-mesa-de-trabajo.html | 100 / 100 / 100 / 100 | 37 / 0 | 0 | 0 of 2 | 168 | 5.13:1 | 51 | 0 (min 48x48) | all present |
| 02-doble-capa.html | 100 / 100 / 100 / 100 | 36 / 0 | 0 | 0 of 2 | 193 | 6.41:1 | 46 | 0 (min 48x48) | all present |
| 03-escenario.html | 100 / 100 / 100 / 100 | 36 / 0 | 0 | 0 of 2 | 167 | 6.30:1 | 44 | 0 (min 48x48) | all present |

Contrast is the simplified flat-pair snippet (computed `color` against the nearest painted
background). Ratios are valid for the flat pairs it read; it ignores gradients, transparency and
background images. The artboards use flat fills, a radial-gradient dot grid on the stage and
translucent halo rects inside SVG; text is not painted over those.

### Named `headless` checks — recorded as not applicable, never as pass

- `headless:modal-focus-trap` — the artboards contain no modal dialog. The check's element set
  is the inside of a dialog, so `F = 0`: per its definition that is `empty inside set`, a fail.
  No modal was added to the artboards to manufacture a pass.
- `headless:shift-tab-reverse-walk` — same reason: `no forward sequence`. One `Tab` and one
  `Shift+Tab` press per page were recorded in the raw file: first stop is
  `link "FATHOM · direcciones visuales"` on each direction page, and the reverse press returns
  to it; no full forward cycle was walked.
- `headless:capture-gate` — no shader, animated background or 3D scene exists (the artboards are
  static; `animation-iteration-count: infinite` count is 0 by source inspection, not measured).
  The check was not run; `status` is unproven, not pass.

### Gateway surfaces (design-full, run from the ai_suite design root)

- `python3 .agents/skills/design-full/scripts/refresh_capability_index.py --check` → exit 1:
  "capability index is stale: design/.agents/skills/design-master/assets/capability-index.md
  differs from generated output". Pre-existing in the ai_suite design workspace; this run wrote
  nothing there. Gateway gate 1 `fail`.
- `bash .agents/skills/design-full/tests/installer_regression.sh` (via `gateway_gates.py`) →
  exit 0, pass.
- `python3 .agents/skills/design-full/scripts/gateway_gates.py --run <tmp>/gwrun --json` →
  gate 1 `fail` (above), gate 2 `pass`, gate 3 `headless` `pass` (`compose_stack.py --check` and
  `emit_agent.py --check` on the generated trivial stack; blind spots
  `no-live-agent-model-dispatch`, `rendered-output-quality`, `front-procedure-correctness`),
  gate 4 `judgement` `gate_unavailable` (no human observation recorded). Records copied to
  `gates/gateway/gate-1.json` … `gate-4.json`.
- `python3 .agents/skills/design-full/scripts/compose_stack.py --self-check` → 2 of 3 cases
  failed, both on `valid_single_front` / `declared_cross_front`:
  `E_UNRESOLVED_AXIS: declared path does not exist: design/video/runs/2026-12-15-studio-proof/verdict.md`
  (pre-existing: that run record is absent from the ai_suite design workspace).
- Stack declaration for this brief (`compose_stack.py --check --declaration <tmp>/gateway-declaration.json`):
  `E_UNRESOLVED_AXIS: declared path does not exist: design/fathom-workspace/index.html`.
  The deliverable axis does not resolve against the capability index write surface
  (`design/ui_design_agents`): it was written to the human-declared surface
  (`design/` of `jai_fathom`). Declared, not improvised: the run is delivered under the human's
  explicit surface; the index row is not edited by this run.
- `install_design_agent.sh --check` was not run: no agent installation is part of this brief and
  `--install`/`--uninstall` need an explicit human decision.

## Correction rounds

Round 1 findings (gate 3): `index.html` Lighthouse accessibility-category score 98 with one failing audit
`landmark-one-main`; one Chrome issue per direction page ("A form field element should have an
id or name attribute", count 2); tap targets under 48x48: index 3 of 3 links (height 16),
01 51 of 51 (min 21x16), 02 46 of 46 (min 28x16), 03 44 of 44 (min 28x17).

Fix applied: `<main>` added to index.html; `id` and `name` added to every input; every
interactive element brought to at least 48x48 CSS px (tool buttons 48, tabs 48 min-height,
buttons 48 min-height, send/mic 48, inputs 48 min-height, back link 48 min-height, rail/dock
geometry re-flowed: direction 01 rail widened and diagram offset, direction 02 tool dock moved
to its own row and layer switch moved into the top bar, direction 03 dock widened with the
breadcrumb pill kept clear at 1440); `<meta name="description">` added to all four pages
(SEO 75 → 100, outside the pass criterion but a failing audit).

Round 2: index links still 16 px tall (the selector `.card a.go` did not match the anchor,
which carries no class). Fix: selector changed to `.card .go a`.

Round 3: all gate 3 counts identical to the pass criterion; gate 2 unchanged (0 findings);
gate 1 unchanged (0/0/1, `regression: false`). Convergence test met: two consecutive rounds
with no gate count increasing.

## Judgement observations (never blocking)

- Direction 01 reads calmest; the pending halo and the dashed violet stroke separate the
  proposal from accepted elements at a glance.
- Direction 02 carries the most meaning per element (id, type, meaning line) and the largest
  visual noise; the numbered ledger-to-canvas correspondence is the clearest approval artefact
  of the three.
- Direction 03 gives the canvas the most area and the proposal the shortest path to a decision
  (three buttons beside the proposed cluster); the floating sheet hides canvas area behind it.
- In direction 02 the top bar hint text was shortened to "tipos, ids y relaciones" after the
  screenshot showed it clipped at the 1280 viewport.
- The three direction pages show the same content in two states; the empty states differ only
  in chrome and copy, so their comparison is about the chrome model, not about new content.

## Outside any check

- Everything rendered at a viewport other than 1280x720 (the artboards declare 1440x900 in
  `design.json`); a second viewport (390x844 mobile pass) was not run.
- Interaction states: hover, focus-visible, drag, connector-drag, text-editing, grouping,
  proposal accepted and rejected; the HTML is static, the buttons and inputs do nothing.
- The interactive behaviour of the mockup (no JavaScript exists in the artboards).
- Contrast over the radial-gradient dot grid, the translucent pending halos and any composited
  layer; the measured ratios are flat pairs only.
- Heading hierarchy, DOM-versus-visual order and focus order beyond the one Tab / Shift+Tab
  press recorded per page.
- `headless:modal-focus-trap`, `headless:shift-tab-reverse-walk`, `headless:capture-gate`
  (not applicable, see above).
- Composition intent, motion choreography, copy tone, and whether the set reads as designed:
  judgement only; no gate returns a number for them.
- Real FATHOM runtime behaviour: engine, renderer, agent dispatch and voice module are open
  decisions (ADR 0006, ADR 0007) and were not implemented or tested.

## Files changed

- `design/fathom-workspace/brief.md`: brief, constraints, non-goals, sources.
- `design/fathom-workspace/DESIGN.md`: design-system contract for the three directions.
- `design/fathom-workspace/index.html`: direction index and shared semantic legend.
- `design/fathom-workspace/01-mesa-de-trabajo.html`: direction 01, two states.
- `design/fathom-workspace/02-doble-capa.html`: direction 02, two states.
- `design/fathom-workspace/03-escenario.html`: direction 03, two states.
- `design/fathom-workspace/design.json`: gentle-design manifest.
- `design/fathom-workspace/gates/gate-1-contract-lint.json`: raw lint record.
- `design/fathom-workspace/gates/gate-1-contract-diff.json`: raw diff record (self baseline).
- `design/fathom-workspace/gates/gate-2-check-design.json`: raw static checker record.
- `design/fathom-workspace/gates/gate-2-legacy-scan.json`: raw legacy-scan record.
- `design/fathom-workspace/gates/gate-3/gate-3-live.json`: raw live gate record (4 pages).
- `design/fathom-workspace/gates/gate-3/*.png`: four viewport screenshots (round evidence).
- `design/fathom-workspace/gates/gateway/gate-1.json` … `gate-4.json`: raw gateway gate records.
- `design/fathom-workspace/verdict.md`: this file.

Registry refresh still needed: no — no front, skill or contract changed in `design/`; the
stale capability index observed in gate 1 is a pre-existing condition of the ai_suite design
workspace, reported above and left untouched.
