# Changelog — FATHOM

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[0.1.0]: https://github.com/Javi3Code/jai_fathom/releases/tag/v0.1.0