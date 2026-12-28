/**
 * FATHOM core scale benchmark (external review P1: "measure scalability with
 * large scenes" — a runnable measurement tool, NOT a test).
 *
 * Measures, at increasing scales (1k / 5k / 10k elements, 2x typed relations
 * per element — the v012 convention), the wall-clock time and the record
 * count of the public paths the scale story rests on:
 *
 *   1. buildSceneBulk        — the O(N) bulk assembly (v0.14, the additive
 *                              path around the pure builders' O(scene)-per-op
 *                              frozen contract),
 *   2. store round-trip      — saveScene + getScene (write + read-back with
 *                              the schema/integrity gates on both sides),
 *   3. updateScene mutate    — lock -> load -> mutate (100 titles) ->
 *                              validate -> integrity -> atomic write,
 *   4. listInbox             — the board-wide decision queue (v0.6): board
 *                              read + scene scan with the schema/integrity
 *                              gates on every scene file,
 *   5. boardPulse            — the live control surface (v0.6): one inbox
 *                              aggregation plus the applied-side scene scan
 *                              and the board dimensions,
 *   6. recordCommand append  — one append to the 600-entry command log
 *                              (v0.8): read + validate + rewrite the WHOLE
 *                              log per append (O(n) per append, O(n^2) over
 *                              n appends — compactCommandLog is the remedy),
 *   7. buildSceneHistory     — the navigable version chain over the scene
 *                              records with a command-log window (v0.9 T1),
 *   8. compactCommandLog     — the REM compaction over a 600-entry log
 *                              (v0.9 T4, anchor-preserving retention).
 *
 * It asserts NOTHING (a measurement tool, not a test) and exits 0; a thrown
 * operation surfaces as a non-zero exit with the error, which is a failure of
 * the measurement, not an assertion.
 *
 * Run (no build step — tsx resolves the TypeScript sources, the same pattern
 * as renderer/export-scene.mjs):
 *
 *   core/node_modules/.bin/tsx core/bench/bench.mjs        (from the repo root)
 *   node_modules/.bin/tsx bench/bench.mjs                  (from core/)
 *
 * Opt-in 100k scale (external review S3 — the eval asked for 100k elements,
 * not just 10k): add --with-100k (or --scale=100k) to append a 100k tier to
 * the default 1k/5k/10k run. The default run is unchanged. --scale accepts
 * only "100k"; any other value errors out instead of silently running the
 * default.
 *
 * Or against the built dist with plain node (after `pnpm --dir core build`):
 *
 *   node core/bench/bench.mjs
 *
 * The loader prefers core/src via tsx and falls back to core/dist, so both
 * entry points work without touching package.json.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HUMAN = { kind: "human", origin: "bench:human" };
const AGENT = { kind: "agent", origin: "bench:agent" };

/** The measured scales: elements; relations are 2x per element (v012 ratio). */
const SCALES = [
  { label: "1k", elements: 1000 },
  { label: "5k", elements: 5000 },
  { label: "10k", elements: 10000 },
];
/** Opt-in extra tier (external review S3): --with-100k or --scale=100k.
 *  --scale accepts only "100k"; any other value is a usage error (non-zero
 *  exit) so a mistyped scale can never be mistaken for the default run. */
const WITH_100K = (() => {
  let with100k = process.argv.includes("--with-100k");
  for (const arg of process.argv) {
    if (!arg.startsWith("--scale=")) continue;
    const value = arg.slice("--scale=".length);
    if (value !== "100k") {
      console.error(
        `bench: unsupported --scale value "${value}" — the only supported ` +
          "scale is 100k (use --scale=100k or --with-100k to add the 100k " +
          "tier to the default 1k/5k/10k run).",
      );
      process.exit(2);
    }
    with100k = true;
  }
  return with100k;
})();
const RELATION_RATIO = 2;
/** Titles patched by the measured updateScene mutation. */
const PATCH_COUNT = 100;
/** Command-log entries recorded per scale (the history spine + compaction feed). */
const COMMAND_COUNT = 600;
/** buildSceneHistory page size (PROVENANCE_TRACE_LIMIT_MAX — the full cost). */
const HISTORY_LIMIT = 500;
/** compactCommandLog keep window. */
const COMPACT_KEEP = 100;

/** The public exports the benchmark measures — a stale dist misses some. */
const REQUIRED_EXPORTS = [
  "buildSceneBulk",
  "saveScene",
  "getScene",
  "updateScene",
  "createBoard",
  "saveBoard",
  "createPrimarySpace",
  "listInbox",
  "boardPulse",
  "recordCommand",
  "listCommands",
  "buildSceneHistory",
  "compactCommandLog",
];

function missingExports(core) {
  return REQUIRED_EXPORTS.filter((name) => typeof core[name] !== "function");
}

/**
 * Load the core: prefer the TypeScript sources through tsx (no build step,
 * the renderer/export-scene.mjs pattern — plain node cannot load core/src
 * because the .js import specifiers only resolve under tsx); fall back to
 * the built dist so plain `node core/bench/bench.mjs` works after a build.
 * A dist that predates an export (e.g. a build older than v0.14, missing
 * buildSceneBulk) is reported as stale instead of failing mid-measurement.
 */
async function loadCore() {
  try {
    const core = await import("../src/index.ts");
    const missing = missingExports(core);
    if (missing.length > 0) {
      throw new Error(`core/src is missing exports: ${missing.join(", ")}`);
    }
    return { core, via: "core/src (tsx)" };
  } catch (srcErr) {
    try {
      const core = await import("../dist/src/index.js");
      const missing = missingExports(core);
      if (missing.length > 0) {
        throw new Error(`core/dist is stale (missing exports: ${missing.join(", ")})`);
      }
      return { core, via: "core/dist (built)" };
    } catch (distErr) {
      console.error(
        "bench: could not load the core.\n" +
          "  run with tsx (no build step):  core/node_modules/.bin/tsx core/bench/bench.mjs\n" +
          "  or build first:                pnpm --dir core build  (then: node core/bench/bench.mjs)\n" +
          `  core/src: ${srcErr?.message ?? srcErr}\n` +
          `  core/dist: ${distErr?.message ?? distErr}`,
      );
      process.exit(1);
    }
  }
}

function timeIt(fn) {
  const t0 = performance.now();
  const out = fn();
  return { ms: performance.now() - t0, out };
}

async function timeItAsync(fn) {
  const t0 = performance.now();
  const out = await fn();
  return { ms: performance.now() - t0, out };
}

const nodeId = (i) => `el:bench-${i}`;

/** Key grammar: the numeric suffix caps at 4 digits, so each single-letter
 * prefix block holds exactly 9999 keys (A1..A9999, B1..B9999, ...). */
const KEYS_PER_BLOCK = 9999;
/** Single-letter prefixes A..Z: the last valid block index is 25 (Z), so the
 * scheme caps at (25 + 1) * 9999 = 259,974 elements. */
const MAX_KEY_BLOCK = 25;

/**
 * Element keys: the key grammar caps a numeric suffix at 4 digits
 * (^[A-Z]{1,2}[0-9]{1,4}$), so keys spill into the next letter prefix after
 * each block of KEYS_PER_BLOCK — A1..A9999, then B1..B9999, and so on (keys
 * stay unique and valid — INV-02). The 10k scale spills into B after
 * A1..A9999; the opt-in 100k scale spans blocks A..K. The formula is
 * identical to the old two-branch form for every scale up to 10k.
 */
function keyFor(i) {
  const block = Math.floor(i / KEYS_PER_BLOCK);
  if (block > MAX_KEY_BLOCK) {
    throw new Error(
      `bench: element index ${i} needs key block ${block} — the single-letter ` +
        `key prefix scheme (A..Z, ${KEYS_PER_BLOCK} elements per block) caps at ` +
        `${((MAX_KEY_BLOCK + 1) * KEYS_PER_BLOCK).toLocaleString("en-US")} ` +
        "elements; two-letter prefixes are not implemented.",
    );
  }
  const suffix = (i % KEYS_PER_BLOCK) + 1;
  return `${String.fromCharCode(65 + block)}${suffix}`;
}

/** Descriptor batch at the given scale: n nodes + 2n typed relations. */
function makeDescriptors(n) {
  const elements = [];
  for (let i = 0; i < n; i += 1) {
    elements.push({
      id: nodeId(i),
      category: "nodes",
      semantic_type: "concept",
      title: `node ${i}`,
      provenance: i % 2 === 0 ? HUMAN : AGENT,
      key: keyFor(i),
    });
  }
  const relations = [];
  for (let r = 0; r < n * RELATION_RATIO; r += 1) {
    relations.push({
      rel_type: "rel:evidence-for",
      source: nodeId(r % n),
      target: nodeId((r + 1) % n),
      provenance: r % 2 === 0 ? HUMAN : AGENT,
    });
  }
  return { elements, relations };
}

async function main() {
  const { core, via } = await loadCore();

  const scales = WITH_100K
    ? [...SCALES, { label: "100k", elements: 100000 }]
    : SCALES;

  console.log("FATHOM core scale benchmark");
  console.log(
    `node ${process.version} — core loaded from ${via}; ` +
      `scales: ${scales.map((s) => s.label).join("/")} elements, ` +
      `${RELATION_RATIO}x typed relations; updateScene patches ${PATCH_COUNT} titles; ` +
      `command log: ${COMMAND_COUNT} entries (+ one measured append); ` +
      "measurement only — no assertions.",
  );
  console.log("");

  const rows = [];
  for (const scale of scales) {
    const n = scale.elements;
    const r = n * RELATION_RATIO;
    const space = `page:bench-${scale.label}`;
    const dir = mkdtempSync(join(tmpdir(), "fathom-bench-"));
    try {
      const { elements, relations } = makeDescriptors(n);

      // 1. buildSceneBulk — the O(N) bulk assembly (one finalize gate).
      let t = timeIt(() =>
        core.buildSceneBulk({ space_id: space, elements, relations }),
      );
      let scene = t.out;
      rows.push({ scale: scale.label, op: "buildSceneBulk", ms: t.ms, ops: n + r });

      // 2. Store round-trip — saveScene + getScene (gates on both sides).
      t = timeIt(() => {
        core.saveScene(dir, scene);
        return core.getScene(dir, space);
      });
      rows.push({ scale: scale.label, op: "store round-trip (save+get)", ms: t.ms, ops: n + r });

      // 3. updateScene mutate — lock -> load -> mutate -> validate -> write.
      t = await timeItAsync(() =>
        core.updateScene(dir, space, (s) => {
          for (let i = 0; i < PATCH_COUNT; i += 1) {
            s.semantic_layer.nodes[i].title = `patched-${i}`;
          }
          return s;
        }),
      );
      scene = t.out;
      rows.push({ scale: scale.label, op: `updateScene (patch ${PATCH_COUNT})`, ms: t.ms, ops: n + r });

      // Board setup (NOT measured): register the bench space so the inbox
      // and the pulse have a board to read (both require board.json).
      let board = core.createBoard();
      board = core.createPrimarySpace(board, {
        space_id: space,
        title: `bench ${scale.label}`,
      });
      core.saveBoard(dir, board);

      // 4. listInbox — board read + scene scan with the schema/integrity
      //    gates (the v0.6 decision queue over the scene files).
      t = timeIt(() => core.listInbox(dir));
      rows.push({ scale: scale.label, op: "listInbox", ms: t.ms, ops: n + r });

      // 5. boardPulse — the v0.6 control surface: one inbox aggregation +
      //    the applied-side scene scan + the board dimensions.
      t = timeIt(() => core.boardPulse(dir));
      rows.push({ scale: scale.label, op: "boardPulse", ms: t.ms, ops: n + r });

      // Command-log setup (NOT measured): 600 entries, some payload-
      // referencing scene records so the history spine links are exercised.
      for (let i = 0; i < COMMAND_COUNT; i += 1) {
        core.recordCommand(dir, {
          kind: "cmd:bench-op",
          actor: "bench",
          payload: i % 3 === 0 ? { i, source: nodeId(i % n) } : { i },
          space_id: space,
        });
      }
      // 6. recordCommand append — one append to the 600-entry log: the
      //    append reads, validates and rewrites the WHOLE log (O(n) per
      //    append, O(n^2) over n appends). This extra entry is removed by
      //    the compaction below (keep 100).
      t = timeIt(() =>
        core.recordCommand(dir, {
          kind: "cmd:bench-append",
          actor: "bench",
          payload: { appended: true },
          space_id: space,
        }),
      );
      rows.push({
        scale: scale.label,
        op: `recordCommand append (log ${COMMAND_COUNT})`,
        ms: t.ms,
        ops: COMMAND_COUNT,
      });

      const entries = core.listCommands(dir, { limit: HISTORY_LIMIT }).entries;

      // 7. buildSceneHistory — collect + chronological sort over every
      //    scene record, spine-linked against the command window.
      t = timeIt(() =>
        core.buildSceneHistory(scene, entries, { limit: HISTORY_LIMIT }),
      );
      rows.push({ scale: scale.label, op: "buildSceneHistory", ms: t.ms, ops: n + r });

      // 8. compactCommandLog — anchor-preserving retention over the log.
      t = timeIt(() => core.compactCommandLog(dir, { keep: COMPACT_KEEP }));
      rows.push({
        scale: scale.label,
        op: `compactCommandLog (keep ${COMPACT_KEEP})`,
        ms: t.ms,
        ops: COMMAND_COUNT,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // The table: scale | operation | ms | ops | ops/s.
  const scaleW = Math.max(...rows.map((row) => row.scale.length), 5);
  const opW = Math.max(...rows.map((row) => row.op.length), 9);
  const header =
    "scale".padEnd(scaleW) +
    "  " +
    "operation".padEnd(opW) +
    "  " +
    "ms".padStart(10) +
    "  " +
    "ops".padStart(8) +
    "  " +
    "ops/s".padStart(10);
  console.log(header);
  console.log("-".repeat(header.length));
  for (const row of rows) {
    const opsPerSec = row.ms > 0 ? (row.ops / row.ms) * 1000 : 0;
    console.log(
      row.scale.padEnd(scaleW) +
        "  " +
        row.op.padEnd(opW) +
        "  " +
        row.ms.toFixed(1).padStart(10) +
        "  " +
        String(row.ops).padStart(8) +
        "  " +
        Math.round(opsPerSec).toLocaleString("en-US").padStart(10),
    );
  }
  console.log("");
  console.log(
    "ops = scene records the operation processes (elements + relations; the\n" +
      "command-log rows count log entries). Wall-clock varies by machine —\n" +
      "compare scales and ratios, not absolute numbers.",
  );
}

main().catch((err) => {
  console.error("bench: operation failed (measurement failure, not an assertion):");
  console.error(err);
  process.exit(1);
});