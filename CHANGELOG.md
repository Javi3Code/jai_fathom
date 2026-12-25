# Changelog — FATHOM

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

### Internal version mapping

The code, tests and design records reference internal hardening iteration versions
(v0.10 through v0.19). These are **internal iteration labels, not public releases**:
they are folded into the public releases below — the v0.10 hardening ships in 0.1.0,
and the v0.11–v0.19 hardening iterations (lease-based locking, bulk scene assembly,
complexity pins, interaction-matrix suites, and the rest) ship in 0.1.1. The public
version sequence is only 0.1.0 → 0.1.1; the internal labels exist so code comments,
tests and design records can cite the iteration that introduced a change.

## [Unreleased]

Backlog sweep (`odd/tasks/fathom-backlog-sweep.md`, T1–T4): product improvements and
backlog liquidation. No version bump and no release date yet.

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
  (`fathom-mcp-discovery`) exposing `fathom_discover`, `fathom_tools` and `fathom_invoke`
  over the frozen 41-tool surface — it hosts the real server internally, so invoke calls
  are forwarded verbatim with no duplicated routing; the frozen surface and `server.ts`
  are untouched.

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

### Fixed

- **Lock renewal transient retry** (`core/src/lock.ts`): the lease heartbeat's
  owner-record write now goes through the transient-retry path and surfaces a typed
  `lock_error` instead of a raw fs error — a transient Windows EPERM/EBUSY no longer
  silently kills the heartbeat and expires a live lease; success-path semantics are
  unchanged.

### Docs

- **Windows support claim corrected** (`core/README.md`): the README still said Windows
  was unsupported pending a portability pass, but the lock store is Windows-hardened and
  CI runs a non-blocking Windows job — the stale claim is corrected.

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

## [0.1.1] — 2026-12-22

Hardening and design iteration after the first public release.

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

## [0.1.0] — 2026-12-22

First public release. FATHOM — the intelligent thinking space: a canvas where humans and
AI agents build visual knowledge together, not an AI whiteboard but a thinking and design
environment where an idea starts messy, develops through conversation with agents, becomes
diagrams, and ends as a designed system.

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

[0.1.1]: https://github.com/Javi3Code/jai_fathom/releases/tag/v0.1.1
[0.1.0]: https://github.com/Javi3Code/jai_fathom/releases/tag/v0.1.0