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