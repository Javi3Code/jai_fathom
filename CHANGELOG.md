# Changelog — FATHOM

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Table of contents

| Release | Date | One-liner |
| --- | --- | --- |
| [0.2.0](#020--2027-01-01) | 2027-01-01 | Embed Protocol bridge, UI skeleton 0.7.0, Rhizoma adapter and hardening since 0.1.2 |
| [0.1.2](#012--2026-12-25) | 2026-12-25 | Backlog sweep (T1–T4): product improvements and backlog liquidation |
| [0.1.1](#011--2026-12-22) | 2026-12-22 | Hardening and design iteration after the first public release |
| [0.1.0](#010--2026-12-22) | 2026-12-22 | First public release |

### Internal version mapping

The code, tests and design records reference internal hardening iteration versions
(v0.10 through v0.19). These are **internal iteration labels, not public releases**:
they are folded into the public releases below — the v0.10 hardening ships in 0.1.0,
and the v0.11–v0.19 hardening iterations (lease-based locking, bulk scene assembly,
complexity pins, interaction-matrix suites, and the rest) ship in 0.1.1. The public
version sequence is 0.1.0 → 0.1.1 → 0.1.2; the internal labels exist so code comments,
tests and design records can cite the iteration that introduced a change.

## [0.2.0] — 2027-01-01

Embed Protocol bridge, UI skeleton 0.7.0, Rhizoma memory adapter, crash-recovery contracts and hardening since 0.1.2.

> **Highlight** — the Embed Protocol bridge (`embed/`): any host app (desktop, web, agent app) can embed FATHOM through a versioned handshake, a live SSE scene feed and the record-only proposal → human-decision flow, or redesign its own UI over the scene JSON.

### Added

- **Embed Protocol bridge** (`embed/`, ADR 0017): dependency-free HTTP bridge for host apps — versioned handshake (`embed_protocol_version` via `X-Fathom-Embed`), live SSE scene-change feed, record-only proposal → preview → human-decision flow (ADR 0005), loopback-only bind with Host/Origin guard; docs `docs/ai/design/embed-protocol.md` + `docs/ai/integration-hosts.md` (routes for Jai full agent, agentOs, PiP); 45 contract tests.
- **Optional Rhizoma memory-provider adapter (increment 1)**
  (`core/src/integrations/`): a generic `MemoryProvider` abstraction with
  `RhizomaMcpAdapter` (search/related via MCP stdio — the product-facing primary
  path) and `RhizomaCliAdapter` (index via `rhiz remember`, search fallback), plus
  two additive discovery tools `fathom_index_scene` and `fathom_semantic_search` —
  the discovery surface grows from 4 to **6 tools** (the frozen 41-tool surface is
  untouched); per-element provenance on indexed memories, `FATHOM_RHIZOMA_*` env
  configuration, and deny-by-default degradation through a typed
  `integration_unavailable` error.
- **Rhizoma memory-provider adapter (increment 2)**
  (`core/test/contract/v033-semantic-search-e2e.test.ts`,
  `core/mcp/discovery-server.ts`): an end-to-end semantic-search contract suite
  proving the enabled-and-indexable configuration against the real rhiz —
  env-resolved provider, index→search→resolve-to-living-element, and the provider
  close/ownership rule pinned both ways; `fathom_index_scene` reports an observable
  `indexed` count and per-element failure info on partial writes (additive; the
  success payload is unchanged); the `fathom_semantic_search` description matches
  the real provenance (`space_id`, `element_id` — no key/title/semantic_type
  overclaim); and `integration_unavailable` guidance names the provider kind
  (indexing requires `FATHOM_RHIZOMA_PROVIDER=cli`; the MCP kind cannot index).
- **Rhizoma memory-provider adapter (increment 3)**
  (`core/mcp/discovery-server.ts`,
  `core/test/contract/v034-suggest-relations.test.ts`): a new discovery tool
  `fathom_suggest_relations` — the discovery surface grows from 6 to **7 tools**
  (the frozen 41-tool surface is untouched) — that queries the memory provider's
  related surface, maps hits back to living scene elements via provenance, dedups
  existing relations and pending proposals, and creates PENDING `relate` proposals
  through the library proposal flow (ADR 0005 — a human decides, nothing is
  applied); default relation type `rel:suggested`; the CLI provider degrades to a
  typed `provider_unsupported`.
- **Rhizoma memory-provider integration docs + pre-installation preset**
  (`INTEGRATIONS.md`, `README.md`): a new «Rhizoma memory provider (optional)»
  section documenting the optional, deny-by-default adapter — the three memory
  discovery tools (`fathom_index_scene`, `fathom_semantic_search`,
  `fathom_suggest_relations`; the discovery surface grew 4 → 7 tools, the frozen
  41-tool surface untouched), the `mcp` / `cli` provider kinds (the Rhizoma MCP
  exposes no write tool, so indexing goes through `rhiz remember`), the exact
  `FATHOM_RHIZOMA_*` env configuration with a copy-pasteable pre-installation
  preset, and the typed degradation codes (`integration_unavailable`,
  `provider_unsupported`, `provider_error`). Docs only — no code changes.
- **Task-oriented workflow documentation** (`WORKFLOWS.md`): six workflow
  walkthroughs over the frozen 41-tool MCP surface — start a thinking session on
  a new idea, explore an idea in an xspace, decide a batch of proposals, roll a
  space back with version restore, mount the discovery surface under a context
  budget, and clear the human decision queue — each with the exact tool sequence
  and the human decision points (ADR 0005), plus an end-to-end narrative
  walkthrough (idea → discussion → proposal → approval → diagram) mapped to the
  deterministic e2e script (`core/test/e2e/mcp-e2e.mjs`) and the workspace viewer
  (`workspace/`). Linked from `README.md` and `INTEGRATIONS.md`. Docs only — the
  frozen API is untouched; no new tools, no code changes.
- **License clarification (non-operative)**: an «About this license» note in
  `README.md` and a clearly marked non-operative clarification block in
  `LICENSE` stating that the operative restriction is the Excluded-Parties
  clause (Section 10) — a named-entity exclusion with enumerated excluded uses —
  not a general non-commercial clause, and that the license is not standard
  Apache 2.0. No operative term changed; the license is not renamed.
- **Process-crash recovery contract suite**
  (`core/test/contract/v031-process-crash-recovery.test.ts`): a REAL crash — a child
  process SIGKILLed mid-write while holding the scene lock inside a long mutate (no
  finally, no cleanup, no heartbeat) — and the store recovers from the remnants
  userspace locking cannot prevent: the live scene is always the last committed valid
  version (atomic temp+rename, never partial), typed reads keep working (a write
  against the dead holder's live lease fails with typed `lock_timeout`, never a
  crash), and the lock remnant is reclaimable once the dead holder's lease window
  passes, with per-document locking isolating the crash. Documented in the new
  «Residual TOCTOU windows in userspace locking» subsection of `core/README.md`.
- **Crash-recovery extension + command-log append concurrency contract**
  (`core/test/contract/v031-process-crash-recovery.test.ts`,
  `core/test/contract/v036-log-concurrency.test.ts`): the SIGKILL mid-write
  coverage extends from the scene store to `board.json`, `command-log.json` and
  `version-snapshots.json` — after the crash each on-disk document is either the
  previous or the next valid state, never truncated/partial/unparseable, with the
  dead holder's lock remnant reclaimable; plus a two-writer concurrent
  command-log append contract (explicit and generated command ids) pinning that
  both writers either both succeed with no lost or duplicated entry, or fail with
  a typed error deterministically — never a corrupt log.
- **Benchmark cases for inbox, board pulse and command-log append**
  (`core/bench/bench.mjs`, `core/bench/README.md`, `core/README.md`): the
  large-scene bench now measures `listInbox`, `boardPulse` and the
  `recordCommand` append on the 600-entry log, with a recorded expanded run; the
  documented command-log growth bound is **O(n) per append** (each append reads,
  validates and rewrites the whole log) and **O(n²) over n appends**, with
  `_command_log_compact` as the documented remedy.
- **UI skeleton contract slice — scene contract 0.7.0** (ADR 0016,
  `odd/tasks/fathom-ui-skeleton.md` S5 / T3;
  `core/schema/scene.schema.json`, `core/src/types.ts`, `core/src/schema.ts`,
  `core/src/upgrade.ts`, `core/src/scene.ts`, `core/src/proposals.ts`,
  `core/src/index.ts`, `core/mcp/server.ts`, `core/mcp/server.test.ts`,
  `core/agent-card.json`, `core/README.md`, `README.md`): adds the
  governed `semantic_layer.ui_surfaces[]` collection (surfaces of strictly
  parented, acyclic boxes: `box_id`/`parent`/`role`/`label` — target-agnostic,
  **no breakpoints**, no geometry) and the additive optional opaque
  `visual_layer.ui_boxes` style map (`ui_box_id -> object`, renderer-owned,
  INV-14; absent/empty = skeleton-only, present = styled; governed keys, cascade
  prune on replace/discard, `ui_style_set` with `{}` clears). Four additive
  scene-pure `change_kind` values (`ui_surface_add`, `ui_surface_replace`,
  `ui_surface_discard`, `ui_style_set`) through the existing
  `_scene_propose` → `_proposal_decide` flow (pending never mutates; applied
  surfaces stamp a proposal `provenance_trace`; no new `cmd:` kind). Typed
  errors `ui_root_violation`, `ui_unknown_parent`, `ui_parent_cycle` plus the
  reused `duplicate_id`/`dangling_reference`/`invalid_payload`/`invalid_input`/
  `unknown_target`/`target_mismatch`. MCP mirrors: strict zod payload schemas in
  `validatePayloadForKind` (payload, surface, box and nested `provenance` are
  strict) and the unchanged frozen 41-tool surface (`change_kind` enum widens
  only). Docs: `core/README.md` (Scene contract v0.7 and invariants
  INV-18…INV-23), root `README.md` and the `core/agent-card.json` descriptions.
  Contract tests in `core/test/contract/v037-ui-skeleton.test.ts` and the
  round-trip UI surface case in `core/test/contract/roundtrip.test.ts`.
- **UI skeleton view iteration — renderer + workspace visualization**
  (S4 / T3 of `odd/tasks/fathom-ui-skeleton-view.md`; `renderer/render.js`,
  `renderer/test/render.test.mjs`, `workspace/ui-view.mjs`, `workspace/app.js`,
  `workspace/index.html`, `workspace/server.mjs`,
  `workspace/test/ui-view.test.mjs`, `workspace/test/server.test.mjs`): the first
  rendering iteration of the UI skeleton line (no core contract change). Renderer
  (pure, DOM-free, additive alongside `layoutScene`/`drawScene`/`modelToSvg`):
  `layoutUiSkeleton(scene, mode)` turns a 0.7.0 scene's `semantic_layer.ui_surfaces`
  into a deterministic tree layout of boxes in two modes — `skeleton` ignores
  `visual_layer.ui_boxes` entirely (wireframe defaults) and `styled` interprets the
  opaque per-box style with validated overrides and fallback — plus
  `uiSkeletonToSvg(model)` for pure SVG serialisation; the existing element pipeline
  for element scenes is untouched. **7 new node tests** in
  `renderer/test/render.test.mjs` (suite 28 pass). Workspace viewer: renders the UI
  skeleton for scenes with non-empty `ui_surfaces` through the renderer's pure model
  via the pure view helper `workspace/ui-view.mjs` (dual-load, no DOM), with a
  toolbar view-only toggle `#btn-ui-mode` **Esqueleto ↔ Estilo** (default
  skeleton-only; never mutates the scene, stored styles preserved); the bridge
  whitelists `/ui-view.mjs` in its static surface; scenes without surfaces keep the
  element canvas untouched. **6 new tests** (`workspace/test/ui-view.test.mjs`) plus a
  stale `workspace` schema_version pin updated to `0.7.0` (suite 66/66 pass).

### Changed

- **Scene contract 0.7.0 and additive MCP `change_kind` enum widening**
  (`core/schema/scene.schema.json`, `core/src/schema.ts`, `core/src/upgrade.ts`,
  `core/mcp/server.ts`, `core/agent-card.json`): `SCHEMA_VERSION` is `"0.7.0"`;
  stored `0.1.0`–`0.6.0` scenes lift on read to `0.7.0` (the `0.6.0 → 0.7.0`
  lift adds `semantic_layer.ui_surfaces: []` and leaves `visual_layer` untouched;
  older lifts chain); writes always store `0.7.0`. The frozen 41-tool MCP surface
  keeps its exact input property sets — only the `change_kind` enum values widen
  by the four additive UI skeleton kinds — and `_scene_validate` validates 0.7.0.
  Existing tests pinning the current contract version updated to `0.7.0`.
- **Windows lock-portability closeout — gating CI matrix**
  (`.github/workflows/ci.yml`, `README.md`, `core/README.md`): `windows-latest` is
  promoted into the gating `core` matrix (install/typecheck/build/test) and the
  signal-only non-blocking `windows` job (`continue-on-error: true`) is removed — the
  rename/rmdir-based userspace lock is hardened against Windows transient errors
  (bounded EPERM/EBUSY/EACCES retries, delete-pending `mkdir` handling, v0.20 trash
  sweep), pinned by `core/test/contract/v020-lock-stress.test.ts`. The stale
  «not yet Windows-compatible» exclusion comment is replaced with the accurate
  hardened-lock statement; README and `core/README.md` now document Windows as a
  gating CI signal, no longer pending full validation.
- **Single-scan board pulse** (`core/src/pulse.ts`, `core/src/inbox.ts`):
  `_board_pulse` derives the decided-proposal counts and the scheduling snapshot
  from the same scene scan `listInbox` performs — each scene file is read and
  validated at most once per space per call, with output shape and values
  byte-identical to before. Filtered `listInbox` keeps baseline parity: it skips
  non-matching spaces before `getScene` (unrelated corrupt scenes are ignored,
  O(1) reads on a space filter), while `boardPulse` still runs one unfiltered
  scan.

### Removed

- **`scanAndListInbox` / `InboxScanResult` dead inbox exports** (`core/src/inbox.ts`):
  the v0.36 additive single-pass export and its result interface are removed —
  the deletion landed in commit `049953f` (`refactor(core): dedupe transient
  retry and drop dead inbox export`), which predates this candidate base, so
  the entry documents the removal for readers of the Unreleased section rather
  than announcing a new change. They had no consumers in the repository (`_board_pulse` derives its counts and
  scheduling snapshot from `scanSceneProposals` + `listInboxFromScan` directly).
  Migration: use `listInbox` for the inbox result, or compose
  `scanSceneProposals` + `listInboxFromScan` when the scene scan is needed
  alongside the aggregation. The Windows CI gate is unaffected by this removal:
  it relies on the already-hardened lease lock (bounded EPERM/EBUSY/EACCES
  retries, delete-pending `mkdir` handling, trash-gated release), not on the
  removed export.

### Fixed

- **Explicit retry success sentinel — a thrown `null` is never success**
  (`core/src/fs-retry.ts`, `core/src/lock.ts`, `core/src/store.ts`): the shared
  bounded retry loops returned `null` as the success sentinel, so an operation
  that threw exactly `null` was reported as success — in `store.ts` the caller's
  `if (error !== null) throw error` would silently treat a failed atomic rename
  as a successful write (a data-integrity trap). The loops now return an
  explicit `RetryOutcome` (`{ ok: true }` / `{ ok: false, error }`); every
  caller (`lock.ts` acquire/renew/release paths, `store.ts` rename retry) is
  updated and the sentinel is pinned in
  `core/test/contract/fs-retry.test.ts`. Behavior is otherwise unchanged
  (same transient code set, bounded budget, typed errors).
- **Rhizoma memory adapter advisory-review hardening (increment 5)**
  (`core/mcp/discovery-server.ts`, `core/src/integrations/`,
  `core/test/contract/v035-hardening.test.ts`): the advisory-review hardening pass
  over the three memory discovery tools and the Rhizoma adapters — the discovery
  tools gain a typed write path with the scene-materialization prelude wrapped, a
  bounded `top_k` (1..100, typed `invalid_input` before any provider call), a
  space-id grammar gate before any store/provider access, the env-resolution
  `reason` surfaced in `integration_unavailable`, and `openWorldHint: true` on all
  three; the dual error shape, the external write boundary and the whole-store
  search default are documented in the tool descriptions; the `FakeProvider` is
  aligned to the real adapters' provenance; the CLI adapter bounds child output
  (10 MiB cap) with a narrowed child environment, uses a single-source binary
  default, plumbs the resolved binary path, and switches to type-only imports;
  record retention is documented (the adapter never prunes); and a new v035
  hardening suite plus batch/dedup/forwarding/error-mapping pins prove the
  discipline through the MCP protocol surface.
- **Transient Windows retry in atomic document writes** (`core/src/store.ts`):
  `writeAtomic` routes its `rename` through a bounded transient-error retry
  (EPERM/EBUSY/EACCES, 3 retries with 25 ms backoff) mirroring the lock layer's
  policy — a transient error that clears within the bound succeeds, a persistent
  one still surfaces the typed `write_error` with the temp file cleaned and the
  target intact, and POSIX first-attempt behavior is unchanged (no extra delay).
- **`_priority_set` scans scenes outside the board lock** (`core/mcp/server.ts`,
  `core/test/contract/v036-priority-lock.test.ts`): the `prp:` scene-scan
  pre-check runs before `updateBoard` acquires the board lock (the documented
  TOCTOU window is accepted, same class as `batchVersionPreconditions`); error
  precedence is unchanged — blank `actor` → `invalid_input` first, then the
  entity grammar (`invalid_input`), `board_not_found`, `unknown_proposal` /
  `already_decided` — and the surgical inverse on command-log failure stays.

---

## [0.1.2] — 2026-12-25

Backlog sweep (`odd/tasks/fathom-backlog-sweep.md`, T1–T4): product improvements and
backlog liquidation.

> **Highlight** — the version-restore API (Time Travel / INV-17): per-version scene
> snapshots and the additive `_version_restore` tool grow the frozen MCP surface to 41.

### Added

- **Version-restore API (Time Travel / INV-17)** (`core/src/versions.ts`): per-version
  scene snapshots in a separate store (`<scenesDir>/version-snapshots.json`, outside
  `board.json`) and the additive human-actor tool `_version_restore` — the frozen MCP
  surface grows from 40 to **41 tools** (the frozen 40 keep their exact shape). Restore
  writes the stored snapshot into the space scene atomically, creates a NEW immutable
  version anchored to the active branch, records `cmd:version-restored` in the command
  log, and never touches sessions («restaurar escena, conservar la sesión», BRD FR-19 /
  FR-26; ADR 0005 untouched). Typed errors: `unknown_version`,
  `version_snapshot_unavailable`, `invalid_version_snapshot`. Docs synced:
  `core/README.md`, `core/agent-card.json`, `.agents/skills/fathom-core/SKILL.md`.
- **Interactive reference renderer** (`renderer/interact.js`): a pure, dependency-free
  interaction model for the reference canvas — viewport pan/zoom with zoom-to-cursor,
  hit-testing, selection, search/filter, semantic-layer toggle and undo/redo history —
  plus pure SVG export (`modelToSvg` in `renderer/render.js`); `renderer/demo.html` is
  rewired as a thin wiring shell (works from `file://`). Pure-model tests in
  `renderer/test/render.test.mjs`; `renderer/README.md` updated.
- **Deterministic MCP e2e evidence harness** (`core/test/e2e/`): an end-to-end test that
  drives a full agentic session over FATHOM's stdio MCP surface (adapter → session →
  question/answer → proposal → decision → board pulse) with exact assertions and a
  durable run record (`odd/evidence/agent-os-e2e/run-record.json`). Ticket
  `odd/tasks/agent-os-fathom-e2e-evidence.md` moved `proposed` → `evidenced` (signals 3–5
  labeled and cited; signal 4 registers the one pending owner decision — the audio module,
  ADR 0006 — so promotion remains a non-automatic owner decision).
- **MCP discovery surface** (`core/mcp/discovery-server.ts`): an additive stdio server
  (`fathom-mcp-discovery`) exposing `fathom_discover`, `fathom_tools`, `fathom_invoke`
  and `fathom_element` over the frozen 41-tool surface — it hosts the real server
  internally, so invoke calls are forwarded verbatim with no duplicated routing; the
  frozen surface and `server.ts` are untouched. `fathom_element` is the additive
  context-dimension read (one element's content by id via the library function
  `getElementContent`, read-only, never a real-surface tool).
- **Memory and context caps** (`core/src/sessions.ts`): `agent_contexts` trims to the
  most recent `AGENT_CONTEXTS_MAX` (200) entries in `recordContext` and `openSession`
  (a context referenced by a work session is integrity-protected and never dropped —
  the cap trims, never rejects); comment bodies copied into a built context cap at
  `CONTEXT_COMMENT_BODY_MAX` (2000 code points, post-redaction) with an explicit
  `…[truncated]` marker.
- **Element content read by element id** (`core/src/elements.ts`): the additive library
  function `getElementContent(scenesDir, spaceId, elementId)` returns a structuredClone
  of one living element — the element-id grammar is validated before any filesystem
  access (typed `invalid_input`; missing space → `scene_not_found`; missing element →
  `unknown_element`). Exported from the barrel and exposed as the 4th discovery tool
  `fathom_element`; the frozen 41-tool surface is untouched.
- **Version-snapshot retention** (`core/src/versions.ts`): conservative domain
  functions bounding the snapshot store growth — NO new MCP tool, frozen surface
  untouched. Dedup (non-destructive): `saveVersionSnapshot` stores an additive
  `scene_ref { version_id }` instead of a duplicate scene copy when the incoming scene
  is deep-equal to the space's last snapshot (refs flatten to the content holder at
  write time; overwriting a referenced entry materializes its referrers — zero data
  loss; `getVersionSnapshot` resolves refs, dangling/cyclic → `invalid_version_snapshot`).
  Explicit-only compaction: `compactVersionSnapshots(scenesDir, { keep_per_space,
  actor })` keeps the newest N per space (integer 1..1000, default 100) plus protected
  entries (current-latest, recent `pre_restore_version` backups, chain heads,
  transitive ref-targets), removes the rest under the lock, returns
  `{ removed, kept, total_before, total_after }` (removals reported, never silent;
  `cmd:snapshots-compacted` recorded best-effort); validation before any filesystem
  access; no automatic sweep on write; a pruned version degrades through the existing
  typed `version_snapshot_unavailable`.
- **Lluvia delivery — rejected-variant history and batch review output**
  (`core/src/proposals.ts`, `core/mcp/server.ts`): `decideProposal` records the
  considered-but-rejected variant set (`rejected_variants`: ids + labels) on the
  decision record before discarding the candidate set (additive optional field within
  scene schema 0.6.0, no bump, no backfill); `_batch_list` summaries gain additive
  review keys for actions with candidate history (pending/rejected list candidates;
  decided reconstructs selected + rejected from the decision record). Summaries never
  expose payloads; actions without candidate history keep the exact frozen 7-key shape.
- **Lluvia delivery — variant_request linked to delivered proposals**
  (`core/src/sessions.ts`): `session.variant_request` gains optional `proposal_ids`
  (additive board field, no bump); `_scene_propose` best-effort stamps the committed
  proposal id when its origin matches a session carrying a variant request (documented
  three-form convention: `ses:<slug>`, `session:ses:<slug>`, bare `<slug>`; any miss or
  failure never fails the propose). `markVariantRequestDelivered` is a pure best-effort
  mutator (dedupe, bounded ≤8 most-recent-wins).
- **Workspace UX increments 1–4** (`workspace/`): read-only live visual workspace
  increments over the core, ADR 0005 respected end-to-end (proposals + preview +
  approval, never silent writes; the scene file stays byte-identical, pinned). Inc 1:
  pending proposals visible on the canvas as ghost overlays with a record-only preview
  panel (read-only `GET /api/proposals`). Inc 2: candidate sets in the review bar
  (radio chips, `selected_variant` forwarded) plus a human JSON-patch «Modificar»
  action. Inc 3: human-authored editing as proposals — inspector Editar/Eliminar build
  `modify`/`discard` proposals through the existing propose path; the prompt bar takes
  a real create payload (optional `tipo:` prefix; full text travels as the element's
  embedded prompt). Inc 4: a durable proposal ledger persisted atomically to JSON
  (`FATHOM_LEDGER_PATH` → `./workspace/proposal-ledger.json`; missing/corrupt file
  degrades to an empty ledger, never a crash) and collaboration visibility — read-only
  `GET /api/sessions` and `GET /api/inbox` through the bridge with a viewer
  «Colaboración» panel.
- **Fathom Glass UI foundation and embeddable web components** (`ui/`): design tokens +
  liquid-glass material (`ui/tokens.css`, `ui/glass.css`), embeddable web components
  (panel, button, palette, review-bar — `ui/components.js`), demo pages, and a 1k-element
  stress demo with a build/render/p95 harness.
- **Agnostic audio adapter module** (`audio/`): STT/TTS ports (`audio/ports.mjs`) +
  config-bound local adapters (`audio/adapters/`) — the ADR 0006 local-first audio shape,
  agnostic over the provider.
- **Tauri v2 desktop shell** (`src-tauri/`): a minimal spike embedding the `ui/` bundle in
  a system webview with a restrictive CSP, promoted to a real app config with generated
  icons.
- **Read-only live workspace viewer** (`workspace/`): a dependency-free HTTP bridge over
  the core + a browser viewer rendering live scenes through the pure renderer pipeline;
  loopback Host/Origin guard; the ADR 0005 write path (POST proposal + decide endpoints,
  record-only — never mutates the scene or store); Fathom Glass restyle; embedded-prompt
  probabilistic flow.
- **Additive optional embedded prompt on scene elements** (`core/src/`): a
  backward-compatible element field carrying the full prompt text (the workspace write
  path travels it).
- **Minimal reference renderer** (`renderer/`): a TS-free ESM Canvas 2D renderer behind a
  RenderModel contract (the base the interactive canvas builds on).
- **Repeatable large-scene benchmark** (`core/bench/`): a measurement tool (not a test)
  with an opt-in 100k scale and recorded reproducible results; runs via `tsx` against
  sources or `node` against dist.
- **Manual-dispatch release workflow + RELEASING procedure**
  (`.github/workflows/release.yml`, `RELEASING.md`): SHA-pinned actions, an `npm-publish`
  environment gate, a release-ref guard, and `NPM_TOKEN`-gated `npm publish --provenance
  --access public`.

### Changed

- **Docs/ADR status sweep** (`odd/tasks/fathom-backlog-sweep.md` T4): root README updated
  (interactive renderer, `core/bench/`, CI, packaging, 41-tool surface); `docs/ai/README.md`
  status table reflects reality; ADR 0008 → Aceptado (AGENTS.md: the semantic core is the
  configurable piece and the installed surface is its first consumer; `core/` packaging);
  ADRs 0009–0014 → Aceptado with dated implementation notes citing their code paths
  (`core/src/spaces.ts`, `core/src/keys.ts`, `core/src/sessions.ts`, MCP annotations +
  `_scene_search`, proposal-batch contract); ADR 0006 remains Propuesto (single pending
  owner decision: audio TTS form) and ADR 0015 remains Propuesto (design-only,
  `design/fathom-workspace/` T11–T13); backlog dispositions recorded in
  `odd/tasks/fathom-planteamiento.md` (Log L5) and `odd/tasks/fathom-backlog-sweep.md`
  (Log L3).
- **Windows CI portability job** (`.github/workflows/ci.yml`): a non-blocking
  `windows-latest` job runs the same core steps with `continue-on-error`, collecting
  Windows portability evidence while lock portability is pending validation; the main CI
  signal is unchanged.
- **`buildSceneHistory` performance** (`core/src/provenance.ts`): two behavior-preserving
  allocation-hotspot optimizations — a `compareCodePoints` fast path when neither string
  contains surrogate code units (UTF-16 code-unit order equals code-point order there;
  astral inputs fall through to the unchanged loop), and the per-record
  `structuredClone` of `provenance_trace` replaced with a spread (the schema pins the
  trace to three string fields, so the spread is a complete clone). Measured ~6.5x
  faster at 100k scale (838 ms → ~124–129 ms, −85%) with identical output; new
  equivalence pins (comparator vs an independent code-point reference, total-order
  properties, shuffled-sort permutation, order/tie-break/total, clone-not-alias +
  purity, paging); `compareCodePoints` is NOT exported (no public API change).
- **`server.ts` helper dedup** (`core/mcp/server.ts`): extracted `recordCommandWithPolicy`
  (policy-parameterized command recording — store-error-only absorption vs strict) and
  `requireActor` (the non-empty-actor guard) replacing the inlined duplicates across six
  recorders and eight guards; behavior-preserving, suite totals identical.
- **CI matrix and release hardening** (`.github/workflows/`): the core matrix scoped to
  `ubuntu-latest` + `macos-latest` pending Windows lock portability; release actions pinned
  to immutable SHAs with an environment gate, a release-ref guard and a default-branch API
  fallback.
- **Packaging** (`core/package.json`): ship `LICENSE` in the tarball and guard publish
  with `prepublishOnly` (build + test).
- **`buildSceneHistory` spine links** (`core/src/provenance.ts`): O(C + sum k log k)
  instead of O(page × C).

### Fixed

- **Lock renewal transient retry** (`core/src/lock.ts`): the lease heartbeat's
  owner-record write now goes through the transient-retry path and surfaces a typed
  `lock_error` instead of a raw fs error — a transient Windows EPERM/EBUSY no longer
  silently kills the heartbeat and expires a live lease; success-path semantics are
  unchanged.
- **Fencing re-check on lock renewal** (`core/src/lock.ts`): `renewLockSync`
  re-verifies the fencing sidecar right before the owner-record write — a token above
  the holder's means the lock was re-acquired (steal), so the renewal fails with typed
  `lock_lost` instead of resurrecting the stale record; a missing/lower sidecar is the
  recoverable case and proceeds, so the no-steal success path is behaviorally
  identical. The window is narrowed, not closed (still check-then-act; full closure
  needs OS-level atomic fencing) — documented honestly in `lock.ts`.
- **`fathom_invoke` advertises `destructiveHint: true`**
  (`core/mcp/discovery-server.ts`): the discovery pass-through forwards arbitrary
  real-surface tools including mutators, so `destructiveHint: false` misrepresented it.
- **Snapshot compaction report is best-effort** (`core/src/versions.ts`):
  `compactVersionSnapshots` wrote the `cmd:snapshots-compacted` report outside the lock
  after the removals commit; a non-`FathomStoreError` there surfaced an exception after
  removals had already landed — any report error is now absorbed.
- **Discovery surface review findings** (`core/mcp/discovery-server.ts`): tool summaries
  now carry `title` so title-only matches are self-consistent; parity tests use a fresh
  directory per test (order-independent) with a recursive store copy; the args-omitted
  no-arg invoke path is pinned; the space-constants comment clarified.
- **Lock hardening batch** (`core/src/lock.ts`): trash-gated lease release (errno,
  residue, move-back), narrowed lease-release race + adversarial lock stress suite,
  residual lease-lock advisories (sidecar, reclaim race, heartbeat), command-log heartbeat
  guard + async reclaim race, compaction provenance window (rewrite-time re-validation),
  and `acquireLock` never throws a raw fs error (Windows EPERM/EBUSY) — the suite passes on
  the 3-OS CI matrix.
- **Workspace bridge hardening** (`workspace/server.mjs`): loopback Host/Origin guard,
  hardened scrub, empty-dir default, 422/500 typed-error tests, single node lookup;
  null-safe inspector model access + first-wins id map; O(nodes+edges) inspector lookup.
- **Renderer dual-load fix** (`renderer/`): IIFE-wrap the dual-load modules to stop the
  browser const-api collision.
- **Bench input validation** (`core/bench/`): validate `--scale`, guard the keyFor prefix,
  reconcile recorded results.

### Docs

- **Windows support claim corrected** (`core/README.md`): the README still said Windows
  was unsupported pending a portability pass, but the lock store is Windows-hardened and
  CI runs a non-blocking Windows job — the stale claim is corrected.
- **External developer guide tracked** (`INTEGRATIONS.md`): moved to the repo root as a
  tracked file; the fencing limitation documented and linked from `core/README.md`.
- **`design/` gitignored**: the design canvases are local-only.

### Tests

- **Restore fault-injection suite** (`core/test/contract/v024-restore-fault-injection.test.ts`):
  injects a failure at each stage of the documented `_version_restore` write order
  (snapshot persistence, board commit, scene write) and pins the typed errors,
  byte-identical scene on failure, and recovery via the `pre_restore_version` backup;
  `core/README.md` gains a "Recovery under failure" note.
- **MCP compensation-failure and edge pins** (`core/test/contract/v010-atomicity.test.ts`):
  9 behavior pins for previously untested failure paths — the `_event_action`
  compensation-failure branch (documented residual orphan window), the `_priority_set`
  surgical-inverse branches, and `_space_derive` empty-key ordering; all pins passed
  immediately, confirming the documented behavior.
- **Durable lock renewal probe suite** (`core/test/contract/v015-lease-verifier.test.ts`):
  7 regression probes (P1–P7) pinning the final renewal behavior (transient retry +
  typed `lock_error`; fencing re-check) — attempt counts, no-sleep success path,
  byte-identical owner record on persistent failure, non-transient no-retry, heartbeat
  survival, `lock_lost` regression, and sidecar read-but-never-written on renewal.
  Complements `v015-lease.test.ts` (the steal race stays pinned there).
- **Fence-null renewal branch pin** (`core/test/contract/v015-lease-verifier.test.ts`):
  probes asserting `renewLockSync` proceeds when the fencing sidecar is missing or
  damaged (reads as null) — the recoverable case of the fencing re-check.
- **v0.23 cross-document consistency + restore-concurrency suites**
  (`core/test/contract/`): cross-document consistency and restore-concurrency contract
  suites; v0.19 interaction-matrix — capability interactions hold in combination.
- **Workspace bridge endpoint tests** (`workspace/test/`): 422/500 typed-error tests under
  `node:test`.

---

## [0.1.1] — 2026-12-22

Hardening and design iteration after the first public release.

> **Highlight** — the lease-based lock: owner token, monotonic fencing token, renewal
> heartbeat and ownership-checked release — a stale owner can no longer delete a live
> holder's lock or write after losing the lease.

### Added

- **Lease-based lock** (`core/src/lock.ts`): owner token, monotonic fencing token,
  renewal heartbeat, and ownership-checked release — a stale owner can no longer delete
  a live holder's lock or write after losing the lease; shared by scene, board and
  command log. Hardened against orphaned-lock wedging and damaged fencing sidecars.
- **Bulk O(N) scene assembly** (`buildSceneBulk`) closing the large-scale construction gap.
- **Enforced canvas-decoupling invariant**: a boundary fitness test proves `core/src` never
  imports renderer/DOM APIs; the JSON scene contract is the only coupling point.
- **Scale/consistency demonstrations** (v012/v014/v017): integrity and bounded growth at
  scale, and compaction vs provenance/version/routine interaction invariants.
- **Design system**: T17 «lifecycle», T18 «renderer-swap», T19 «datasheet die» (liquid-glass
  relief futurism).

---

## [0.1.0] — 2026-12-22

First public release. FATHOM — the intelligent thinking space: a canvas where humans and
AI agents build visual knowledge together, not an AI whiteboard but a thinking and design
environment where an idea starts messy, develops through conversation with agents, becomes
diagrams, and ends as a designed system.

> **Highlight** — the semantic core (`@fathom/core`): the two-layer scene contract,
> stable element keys, agent proposals with preview + human approval, and the frozen
> 40-tool MCP surface.

### Added

- **Semantic core** (`@fathom/core`): two-layer scene contract (scene schema 0.6.0 + board
  contract 0.3.0), stable element keys, agent proposals with preview + human approval
  (ADR 0005), atomic scene store, and the frozen 40-tool MCP surface.
- **v0.10 hardening**: closed the 45 accumulated RDD advisories across atomicity & audit
  trail, read-path guards, validation & grammar unification, telemetry correctness, growth
  bounds, and a test-pin sweep; surgical-inverse compensation for `_priority_set`;
  single-sourced expiry sweep; bounded growth hot paths.
- **Design system** (`design/fathom-workspace`): the T16 «Especimen Vivo» direction — the
  canvas as one living organism (bioluminescent specimen under glass), proposals as
  luminous droplets that crystallize into amber on human decision, focal-aperture decision
  door, orbital composition, custom relation-glyph system, and flocking agent motes.
- Apache 2.0-NC license and third-party notices.

[0.2.0]: https://github.com/Javi3Code/jai_fathom/releases/tag/v0.2.0
[0.1.2]: https://github.com/Javi3Code/jai_fathom/releases/tag/v0.1.2
[0.1.1]: https://github.com/Javi3Code/jai_fathom/releases/tag/v0.1.1
[0.1.0]: https://github.com/Javi3Code/jai_fathom/releases/tag/v0.1.0