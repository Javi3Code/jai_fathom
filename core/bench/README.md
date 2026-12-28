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

**Opt-in 100k scale** (external review S3 — the eval asked for 100k elements,
not just 10k): append `--with-100k` (or `--scale=100k`) to add a 100k tier to
the default 1k/5k/10k run. The default run is unchanged and still exits 0.
`--scale` accepts only `100k`; any other value is a usage error (non-zero
exit) rather than a silent fallback to the default run:

```sh
core/node_modules/.bin/tsx core/bench/bench.mjs --with-100k   # from the repo root
```

Plain node cannot load `core/src` (the `.js` import specifiers only resolve
under tsx), and a dist older than v0.14 lacks `buildSceneBulk` — the loader
detects both and prints which entry point to use.

## What it measures

At increasing scales — **1k / 5k / 10k elements** with **2× typed relations
per element** (the v012 ratio), a 600-entry command log, and a 100-title
mutation — the wall-clock time and record count of the public paths the
scale story rests on:

| Operation | What it exercises |
| --- | --- |
| `buildSceneBulk` | the O(N) bulk assembly (v0.14): single pass, per-item O(1) guards, ONE finalize gate |
| store round-trip (`saveScene` + `getScene`) | write + read-back with the schema/integrity gates on both sides |
| `updateScene` (patch 100 titles) | lock → load → mutate → validate → integrity → atomic write |
| `listInbox` | the board-wide decision queue (v0.6): board read + scene scan with the schema/integrity gates |
| `boardPulse` | the live control surface (v0.6): ONE unfiltered scene scan feeding the inbox aggregation, the applied-side decided counts and the unfiltered scheduling snapshot + board dimensions |
| `recordCommand` append (log 600) | one append to the 600-entry log: read + validate + rewrite the WHOLE log |
| `buildSceneHistory` | the navigable version chain (v0.9 T1): collect + chronological sort over every scene record, spine-linked against the command window |
| `compactCommandLog` | the REM compaction (v0.9 T4): anchor-preserving retention over the log |

The **command-log append** case measures the per-append cost on the large
(600-entry) log: `recordCommand` reads, validates and rewrites the whole log
on every append, so cost is **O(n) per append** and **O(n²) over n appends**
(see `core/README.md` — `_command_log_compact` is the documented remedy).
The measured append is an extra `cmd:bench-append` entry; the compaction case
below removes it along with the older entries.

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
- **`listInbox` / `boardPulse` (linear per call):** both read and validate
  every scene file through the same `getScene` gate, once per call
  (`listInbox` narrows the scan to the filtered space when `space_id` is
  given). `boardPulse` runs ONE unfiltered scene scan and derives from that
  same scan the inbox aggregation (whichever `space_id` filter the caller
  passed), the applied-side decided-proposal counts and — under a space
  filter — the unfiltered scheduling snapshot; no scene is read twice. On top
  of that scan it builds the board dimensions (org chart, events, scheduling),
  and in the measured run it costs roughly twice `listInbox`. At 10k elements
  `listInbox` is tens of ms and `boardPulse` ~100 ms.
- **`recordCommand` append (linear per append):** ~1 ms for one append to the
  600-entry log; the cost grows with the log size (O(n) per append, O(n²)
  over n appends) — `_command_log_compact` is the documented remedy.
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
- CI-optional: ~3 s end to default; not wired into `pnpm test` (a sibling unit
  owns package.json).

## Recorded results

**This tool asserts nothing.** The numbers below are measurements on one
machine at one point in time, not performance guarantees or regression
thresholds — wall-clock varies by machine, load and Node build. Compare scales
and ratios, not absolute numbers.

- **Date:** 2026-12-24 (original five-operation run; the `listInbox`,
  `boardPulse` and `recordCommand append` cases were added on 2026-12-28).
- **Environment:** macOS 27.2 (Darwin 27.2.0, arm64, `MacStudio-de-javitxy.local`),
  Node `v22.23.5`, core loaded from `core/src` via `tsx` (no build step).
- **Command (default):** `core/node_modules/.bin/tsx core/bench/bench.mjs`
  (exit 0). **Command (100k opt-in):** `... bench.mjs --with-100k` (exit 0,
  ~9.6 s end to end).

Measured ms per operation (default scales; the 100k tier is the opt-in run):

| Scale | buildSceneBulk | store round-trip (save+get) | updateScene (patch 100) | buildSceneHistory | compactCommandLog (keep 100) |
| --- | --- | --- | --- | --- | --- |
| 1k | 46.5 | 18.3 | 17.3 | 10.7 | 15.3 |
| 5k | 29.3 | 75.6 | 68.9 | 38.2 | 69.7 |
| 10k | 49.7 | 140.7 | 118.4 | 91.9 | 122.6 |
| 100k *(opt-in)* | 719.0 | 1834.1 | 1210.3 | 702.3 | 1661.9 |

(`ops` column omitted for width: scene records = elements + 2× relations, i.e.
3k / 15k / 30k / 300k; the command-log rows count the fixed 600 log entries.)

The store path and `updateScene` scale roughly linearly with scene size (the
whole-document atomic write + validate-before-write design), `buildSceneBulk`
stays sub-second even at 100k, and `buildSceneHistory` stays well under a second
at every measured scale. `compactCommandLog` is **not** flat: it reads the scene
file to resolve provenance/crystallization anchors, so its cost grows with scene
size — 1661.9 ms at 100k vs 122.6 ms at 10k (the bench scene carries no
anchors, so that is the scene read/validate cost, not anchor matching). These
are observations on the development machine, not a contract.

### Expanded bench run (new measurement cases)

- **Date:** 2026-12-28
- **Environment:** Node `v26.14.0`, core loaded from `core/src` via `tsx`.
- **Command (default):** `core/node_modules/.bin/tsx core/bench/bench.mjs`
  (exit 0, ~3.3 s end to end; no 100k run for this expansion).

| Scale | listInbox | boardPulse | recordCommand append (log 600) |
| --- | --- | --- | --- |
| 1k | 6.5 | 13.4 | 1.1 |
| 5k | 30.0 | 57.6 | 1.3 |
| 10k | 58.0 | 115.0 | 1.0 |

`listInbox` and `boardPulse` grow with the scene size (both read+validate the
whole scene), while the 600-entry command-log append stays ~1 ms per append;
the quadratic term is in the **sequence** of appends, not a single one.