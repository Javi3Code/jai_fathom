/**
 * FATHOM embed bridge — boundary probes (odd/tasks/fathom-embed-bridge-hygiene-3.md T1, S2).
 *
 * The independent verifier's boundary probes for review-f6e3dbd8392ae9b4,
 * adopted as a durable suite. The probes were NOT executed by the verifier,
 * so each assertion was re-derived against the implemented contract before
 * adoption; one verifier typo was corrected (see the sanitize probe: the
 * exact-cap case expects the ESCAPE form `\u0000` — the literal six
 * characters backslash-u-0-0-0-0 — not a U+FFFD replacement character;
 * sanitizeLogValue escapes control characters, it never substitutes them).
 *
 * The three probes pin the boundaries the advisory slice relies on:
 *
 *   1. feedTeardownStatsCap = 1: the live counter wraps on EVERY increment
 *      (it can never leave 0) while the lifetime totals keep counting — and
 *      the exposed stats SHAPE is pinned (exactly the four documented keys,
 *      so a future field can never leak an unbounded per-client record);
 *   2. the errored-warn detail cap boundary: EXACTLY at the cap (5 detail
 *      lines) NO summary is emitted; one PAST the cap emits exactly one
 *      summary line;
 *   3. sanitizeLogValue boundaries: the empty cut (maxLen 0 truncates
 *      everything and the suffix still reports the EMITTED length) and the
 *      exact-cap boundary (escaped.length === maxLen is NOT truncated — the
 *      check is <=, not <).
 *
 * Run under tsx (repo root):
 *
 *   core/node_modules/.bin/tsx --test embed/test/embed-bridge-hygiene2-boundaries.test.mjs
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as nodeHttpRequest } from "node:http";

import { loadCore, createServer, sanitizeLogValue, EMBED_PROTOCOL_VERSION } from "../server.mjs";

/** Temp dirs created by this suite (removed in after()). */
const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "fathom-embed-boundary-"));
  tempDirs.push(dir);
  return dir;
}

/**
 * Start the embed bridge on an ephemeral port against scenesDir; return
 * { base, port, close } (same contract as the embed-bridge suite).
 */
async function startBridge(scenesDir, core, options = {}) {
  const {
    ledgerPath = join(makeTempDir(), "embed-ledger.json"),
    feedPollMs = 25,
    heartbeatMs = 10_000,
    ...rest
  } = options;
  const server = createServer({ scenesDir, core, ledgerPath, feedPollMs, heartbeatMs, ...rest });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    port,
    server,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
      }),
  };
}

/** Build a stored scene (with one node) through the core public API. */
function storeScene(core, scenesDir, spaceId, title = "node") {
  let scene = core.createScene(spaceId);
  scene = core.addElement(scene, "nodes", {
    semantic_type: "concept",
    title,
    provenance: { kind: "human", origin: "test" },
    key: "A1",
  });
  core.saveScene(scenesDir, scene);
  return scene;
}

/**
 * RST one SSE feed connection mid-stream (the socket-level failure dance):
 * connect, wait for the first byte, then resetAndDestroy the socket.
 */
function resetFeedConnection(port, spaceId = "page%3Aalpha") {
  return new Promise((resolve) => {
    const req = nodeHttpRequest(
      {
        host: "127.0.0.1",
        port,
        path: `/embed/feed?space_id=${spaceId}`,
        method: "GET",
        headers: { accept: "text/event-stream", "x-fathom-embed": EMBED_PROTOCOL_VERSION },
      },
      (res) => {
        res.once("data", () => {
          req.socket.resetAndDestroy();
          resolve();
        });
      },
    );
    req.on("error", () => {}); // the RST surfaces as a client-side error; expected
    req.end();
  });
}

/**
 * Wait until a feed-teardown LIFETIME TOTAL changes from its captured
 * baseline, or the deadline expires (event-driven synchronization — the
 * totals are watched because the live counters roll over at the stats cap).
 */
async function waitForFeedTeardown(stats, key, fromTotal, { timeoutMs = 5_000, pollMs = 10 } = {}) {
  const totalKey = `${key}Total`;
  const deadline = Date.now() + timeoutMs;
  while (stats[totalKey] === fromTotal) {
    if (Date.now() >= deadline) {
      throw new Error(
        `feed teardown '${key}' did not register within ${timeoutMs}ms (stats: ${JSON.stringify(stats)})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

let core;

before(async () => {
  core = await loadCore();
});

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- boundary 1: feedTeardownStatsCap = 1 + the stats shape pin ----------------------

test("boundary: feedTeardownStatsCap=1 — the live counter wraps on every increment (never leaves 0) while the totals count, and the stats shape is pinned", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core, {
    feedPollMs: 25,
    heartbeatMs: 10_000,
    feedTeardownStatsCap: 1,
  });
  try {
    const stats = bridge.server.feedTeardownStats;
    // SHAPE PIN: exactly the four documented keys — the exposed shape is
    // fixed, so a future serialization can never leak an unbounded
    // per-client record.
    assert.deepEqual(
      Object.keys(stats).sort(),
      ["closed", "closedTotal", "errored", "erroredTotal"],
      "the stats shape must be exactly the four documented keys",
    );
    // Three socket-level failures with cap 1: (0 + 1) % 1 === 0 on every
    // increment — the live counter can NEVER leave 0 at this cap, while the
    // lifetime total counts every teardown.
    for (let i = 0; i < 3; i++) {
      await resetFeedConnection(bridge.port);
      await waitForFeedTeardown(stats, "errored", i);
    }
    assert.equal(stats.errored, 0, "with cap 1 the live errored counter wraps every increment (always 0)");
    assert.equal(stats.erroredTotal, 3, "the lifetime total must count every teardown");
    assert.equal(stats.closed, 0);
    assert.equal(stats.closedTotal, 0);
  } finally {
    await bridge.close();
  }
});

// --- boundary 2: exactly at the detail cap emits NO summary; one past emits one -------

test("boundary: exactly at the errored-warn detail cap (5) emits NO summary line; the 6th teardown emits exactly one", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core, {
    feedPollMs: 25,
    heartbeatMs: 10_000,
  });
  try {
    const stats = bridge.server.feedTeardownStats;
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      // EXACTLY at the cap: five socket-level failures fill the detail budget
      // and NOT ONE summary line may appear (the summary belongs to the
      // first teardown PAST the cap).
      for (let i = 0; i < 5; i++) {
        await resetFeedConnection(bridge.port);
        await waitForFeedTeardown(stats, "errored", i);
      }
      assert.equal(
        warnings.length,
        5,
        `exactly at the cap: expected 5 detail lines and no summary, got ${warnings.length}: ${warnings.join(" | ")}`,
      );
      assert.ok(
        !warnings.some((warning) => /suppress/i.test(warning)),
        `exactly at the cap: no summary line may be emitted, got: ${warnings.join(" | ")}`,
      );
      // ONE PAST the cap: the 6th teardown emits exactly one summary line.
      await resetFeedConnection(bridge.port);
      await waitForFeedTeardown(stats, "errored", 5);
      assert.equal(
        warnings.length,
        6,
        `one past the cap: expected 5 detail + 1 summary, got ${warnings.length}: ${warnings.join(" | ")}`,
      );
      const summaries = warnings.filter((warning) => /suppress/i.test(warning));
      assert.equal(summaries.length, 1, `exactly one summary line, got ${summaries.length}`);
      assert.equal(stats.erroredTotal, 6, "the counters kept counting through the suppression");
    } finally {
      console.warn = originalWarn;
    }
  } finally {
    await bridge.close();
  }
});

// --- boundary 3: sanitizeLogValue empty-cut + exact-cap boundaries ---------------------

test("boundary: sanitizeLogValue empty cut (maxLen 0) and exact-cap (escaped.length === maxLen is NOT truncated); the suffix reports the EMITTED length", () => {
  // EMPTY CUT: maxLen 0 truncates everything — the cut is empty, the
  // surrogate logic cannot misfire, and the suffix still reports the
  // emitted (escaped) length.
  assert.equal(sanitizeLogValue("abc", 0), "...(truncated, 3 chars)");
  // A control character inside an empty-cut value is escaped BEFORE the cut:
  // the reported length is the ESCAPED length (7: a + the six-character
  // \u0000 escape), not the raw length (2).
  assert.equal(sanitizeLogValue("a\u0000", 0), "...(truncated, 7 chars)");

  // EXACT-CAP BOUNDARY: escaped.length === maxLen is NOT truncated (the
  // check is <=, not <). "a\u0000" escapes to "a\\u0000" — the literal
  // characters a, backslash, u, 0, 0, 0, 0 (7 chars). VERIFIER TYPO FIXED:
  // the probe expected a U+FFFD replacement character here; sanitizeLogValue
  // ESCAPES control characters (it never substitutes them), so the correct
  // expectation is the escape form.
  assert.equal(sanitizeLogValue("a\u0000", 7), "a\\u0000");
  // One char past the cap: truncated, and the cut never splits a surrogate
  // pair (the cut here ends on an ASCII digit).
  assert.equal(sanitizeLogValue("ab\u0000", 7), "ab\\u000...(truncated, 8 chars)");
});