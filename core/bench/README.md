# core/bench — FATHOM core scale benchmark

A runnable **measurement tool** (not a test): it asserts nothing and exits 0.
It answers the external review's P1 — *"measure scalability with large
scenes"* — with repeatable numbers instead of one-off timings.

## How to run

Preferred: no build step — `tsx` resolves the TypeScript sources directly
(the same pattern as `renderer/export-scene.mjs`):

```sh
core/node_modules/.bin/tsx core/bench/bench.mjs   # from the repo root
node_modules/.bin/tsx bench/bench.mjs             # from core/
```

Plain `node` works against the built dist (after `pnpm --dir core build`):

```sh
node core/bench/bench.mjs
```

Plain node cannot load `core/src` (the `.js` import specifiers only resolve
under tsx), and a dist older than v0.14 lacks `buildSceneBulk` — the loader
detects both and prints which entry point to use.

## What it measures

At increasing scales — **1k / 5k / 10k elements** with **2× typed relations
per element** (the v012 ratio), a 600-entry command log, and a 100-title
mutation — the wall-clock time and record count of the five public paths the
scale story rests on:

| Operation | What it exercises |
| --- | --- |
| `buildSceneBulk` | the O(N) bulk assembly (v0.14): single pass, per-item O(1) guards, ONE finalize gate |
| store round-trip (`saveScene` + `getScene`) | write + read-back with the schema/integrity gates on both sides |
| `updateScene` (patch 100 titles) | lock → load → mutate → validate → integrity → atomic write |
| `buildSceneHistory` | the navigable version chain (v0.9 T1): collect + chronological sort over every scene record, spine-linked against the command window |
| `compactCommandLog` | the REM compaction (v0.9 T4): anchor-preserving retention over the log |

Output is a table of `scale | operation | ms | ops | ops/s`, where `ops` is
the scene records the operation processes (elements + relations; the
command-log rows count log entries).

## Expected order of magnitude

On the development machine (Node 22, 2026-06), the whole run takes ~3 s and
the numbers scale **linearly** — 10× the elements cost ≈ 10× the ms per
operation:

- **Store path (linear per operation):** `saveScene`/`getScene`/`updateScene`
  each process the whole scene once (validate + integrity + atomic write), so
  per-operation cost is O(scene) — ~17 ms at 1k, ~70 ms at 5k, ~135 ms at
  10k for the round-trip. A sequence of k such operations is O(k·N) total;
  that is the documented design (whole-document atomic writes, validate-
  before-write INV-13), not a hidden defect.
- **`buildSceneBulk` (linear per build):** one O(N) pass + one finalize —
  ~45 ms at 10k elements + 20k relations. (The first scale can look slower
  than the second: JIT warm-up and ajv schema compilation land on the first
  build.)
- **`buildSceneHistory` / `compactCommandLog`:** sub-150 ms at every measured
  scale (history sorts all records; compaction rewrites the 600-entry log).

Compare **scales and ratios**, not absolute numbers — wall-clock varies by
machine.

## The pure-builders caveat (frozen contract)

The pure builders (`addElement`/`addRelation`/…) are **O(scene) per operation
BY the frozen contract**: every builder returns a NEW scene (structuredClone
purity) and `finalize()` validates the WHOLE scene before returning
(INV-13 validate-before-write). Bulk construction through them is therefore
O(N²) total — which is exactly why `buildSceneBulk` exists (v0.14) and why
this benchmark measures the bulk path, not the builder loop. The v012/v014
contract suites pin the correctness side at moderate scale; this script is
the repeatable measurement side.

## Scope notes

- Dependency-free: only `node:fs`/`node:os`/`node:path` + the core's public
  API. No package.json changes.
- Every run creates a fresh `mkdtemp` scenes directory and removes it in
  teardown — nothing is written inside the repository.
- CI-optional: ~3 s end to end; not wired into `pnpm test` (a sibling unit
  owns package.json).