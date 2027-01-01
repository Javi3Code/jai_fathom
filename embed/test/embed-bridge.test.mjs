/**
 * FATHOM embed bridge — contract tests (odd/tasks/fathom-embed-bridge.md T1, S3).
 *
 * node:test suite for the embed HTTP bridge (embed/server.mjs) against temp
 * scenes directories built with the core library itself (no fixtures):
 * handshake version negotiation (match / mismatch / missing), the SSE scene
 * change feed (emission on a scene change, heartbeat, clean teardown,
 * degraded-tick silence, write-after-close survival), the record-only
 * proposal flow (create -> decide leaves the scene byte-identical and the
 * ledger durable, bridge-side actor validation, selected_variant validation),
 * the scene read route, the loopback Host/Origin guard (403 forbidden_host),
 * the ledger hardening (per-entry malformed warnings, no orphaned temp
 * files on a failed persist), the hygiene slice (sanitized + bounded ledger
 * load warnings, feed teardown accounting — socket-level failure vs orderly
 * close — the empty-port fallback warning, and the core-side pins: an
 * actorless decision is rejected by the core itself, and 'modified' on a
 * variants proposal requires selected_variant like 'accepted').
 *
 * Run under tsx (the bridge loads core/src through tsx, no build step):
 *
 *   core/node_modules/.bin/tsx --test embed/test/embed-bridge.test.mjs   (repo root)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as nodeHttpRequest } from "node:http";

import {
  loadCore,
  createServer,
  resolveScenesDir,
  resolveLedgerPath,
  resolveEmbedPort,
  sanitizeLogValue,
  EMBED_PROTOCOL_VERSION,
  SUPPORTED_EMBED_VERSIONS,
} from "../server.mjs";

/** Temp dirs created by this suite (removed in after()). */
const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "fathom-embed-test-"));
  tempDirs.push(dir);
  return dir;
}

/**
 * Start the embed bridge on an ephemeral port against scenesDir; return
 * { base, port, close }. Every bridge gets an ISOLATED ledger file (a fresh
 * temp dir) unless the test passes an explicit `ledgerPath` (the durability
 * tests reuse one path across two server instances to simulate a restart).
 * The feed defaults are sped up for the tests (fast poll, fast heartbeat).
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

/**
 * Raw HTTP GET over node:http so a test can set the Host/Origin headers (the
 * fetch API forbids setting them). Returns { status, body }.
 */
function rawGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = nodeHttpRequest(
      { host: "127.0.0.1", port, path, method: "GET", headers },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/**
 * Raw HTTP POST with a JSON body over node:http (the proposal surface).
 * Returns { status, body }.
 */
function rawPost(port, path, body, headers = {}) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = nodeHttpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(data),
          ...headers,
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.end(data);
  });
}

/**
 * Open an SSE stream and collect its events. Returns
 * { res, events, comments, waitFor, close }: `waitFor(matchFn)` resolves as
 * soon as a collected event/comment satisfies the predicate (the stream is
 * ordered, so an event written earlier is always parsed earlier).
 */
function openSse(port, path, headers = {}) {
  const events = [];
  const comments = [];
  const waiters = new Set();
  let buffer = "";
  const resPromise = new Promise((resolve, reject) => {
    const req = nodeHttpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "GET",
        headers: { accept: "text/event-stream", ...headers },
      },
      (res) => {
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buffer += chunk;
          let sep;
          while ((sep = buffer.indexOf("\n\n")) !== -1) {
            const raw = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            if (raw.startsWith(":")) {
              comments.push(raw);
            } else {
              const event = /^event:\s*(.+)$/m.exec(raw)?.[1];
              const dataLine = /^data:\s*(.+)$/m.exec(raw)?.[1];
              events.push({
                event,
                data: dataLine !== undefined ? JSON.parse(dataLine) : undefined,
              });
            }
            for (const waiter of [...waiters]) {
              if (waiter.match()) {
                waiters.delete(waiter);
                waiter.resolve();
              }
            }
          }
        });
        res.on("error", reject);
        resolve(res);
      },
    );
    req.on("error", reject);
    req.end();
  });
  return resPromise.then((res) => ({
    res,
    events,
    comments,
    waitFor: (match, timeoutMs = 5_000) =>
      new Promise((resolve, reject) => {
        const waiter = {
          match,
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
        };
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error("timed out waiting for the SSE event"));
        }, timeoutMs);
        if (match()) {
          clearTimeout(timer);
          resolve();
          return;
        }
        waiters.add(waiter);
      }),
    close: () => res.destroy(),
  }));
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
 * connect, wait for the first byte, then resetAndDestroy the socket. Resolves
 * once the RST has been sent — synchronization with the server-side teardown
 * is the caller's job (waitForFeedTeardown), never a fixed wall-clock settle
 * (R3-feed-teardown-reset-timing / R4-rst-probe-timing-assert).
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
 * baseline, or the deadline expires (R3-feed-teardown-reset-timing /
 * R4-rst-probe-timing-assert): the teardown tests synchronize on the stats
 * delta instead of a fixed 250ms wall-clock settle, so they are neither
 * flaky nor slow. The totals are watched (not the live counters) because the
 * live counters roll over at the stats cap (R1-feed-teardown-stats-unbounded).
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

// --- env resolution (mirrors the workspace bridge) ---------------------------

test("resolveScenesDir: FATHOM_SCENES_DIR env wins, then ./scenes fallback", () => {
  assert.equal(resolveScenesDir({ FATHOM_SCENES_DIR: "/tmp/custom" }), "/tmp/custom");
  assert.equal(resolveScenesDir({}), "./scenes");
  // The empty-string boundary falls back to the default (the truthy check).
  assert.equal(resolveScenesDir({ FATHOM_SCENES_DIR: "" }), "./scenes");
});

test("resolveLedgerPath: FATHOM_EMBED_LEDGER_PATH env wins, then ./embed/embed-ledger.json", () => {
  assert.equal(
    resolveLedgerPath({ FATHOM_EMBED_LEDGER_PATH: "/tmp/custom-ledger.json" }),
    "/tmp/custom-ledger.json",
  );
  assert.equal(resolveLedgerPath({}), "./embed/embed-ledger.json");
  assert.equal(resolveLedgerPath({ FATHOM_EMBED_LEDGER_PATH: "" }), "./embed/embed-ledger.json");
});

test("resolveEmbedPort: FATHOM_EMBED_PORT env wins; an explicitly empty value falls back to 4174 (consistent with the sibling vars)", () => {
  assert.equal(resolveEmbedPort({}), 4174);
  // The empty-string boundary falls back to the default (the truthy check),
  // exactly like FATHOM_SCENES_DIR / FATHOM_EMBED_LEDGER_PATH — an empty env
  // value must NOT abort startup.
  assert.equal(resolveEmbedPort({ FATHOM_EMBED_PORT: "" }), 4174);
  assert.equal(resolveEmbedPort({ FATHOM_EMBED_PORT: "5000" }), 5000);
  // Garbage and out-of-range values still resolve to numbers the main entry
  // rejects (NaN / 0) — the fallback only covers the empty/missing case.
  assert.ok(Number.isNaN(resolveEmbedPort({ FATHOM_EMBED_PORT: "abc" })));
  assert.equal(resolveEmbedPort({ FATHOM_EMBED_PORT: "0" }), 0);
});

// --- GET /embed/handshake: version negotiation (spec §2.3) --------------------

test("GET /embed/handshake negotiates a supported embed_protocol_version and reports the scene schema_version", async () => {
  const dir = makeTempDir();
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawGet(bridge.port, "/embed/handshake", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.body}`);
    assert.deepEqual(JSON.parse(res.body), {
      embed_protocol_version: EMBED_PROTOCOL_VERSION,
      scene_schema_version: core.SCHEMA_VERSION,
      capabilities: { feed: ["sse", "poll"], actions: "proposal-ledger" },
      auth: "loopback-only",
    });
  } finally {
    await bridge.close();
  }
});

test("GET /embed/handshake rejects a non-negotiable embed_protocol_version with a typed error (no best-effort mode)", async () => {
  const dir = makeTempDir();
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawGet(bridge.port, "/embed/handshake", { "x-fathom-embed": "0.9.9" });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${res.body}`);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, "unsupported_embed_version");
    assert.match(body.error.message, /0\.9\.9/);
    // Every declared-but-unsupported version is rejected, not just this one.
    for (const version of ["1.0.0", "0.0.1", "not-a-version"]) {
      const other = await rawGet(bridge.port, "/embed/handshake", { "x-fathom-embed": version });
      assert.equal(other.status, 400, `expected 400 for '${version}', got ${other.status}`);
      assert.equal(JSON.parse(other.body).error.code, "unsupported_embed_version");
    }
  } finally {
    await bridge.close();
  }
});

test("GET /embed/handshake rejects a handshake without a declared version (explicit negotiation or nothing)", async () => {
  const dir = makeTempDir();
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawGet(bridge.port, "/embed/handshake");
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${res.body}`);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, "embed_version_required");
  } finally {
    await bridge.close();
  }
});

// --- GET /embed/feed: SSE scene change feed (spec §2.2) ------------------------

test("GET /embed/feed emits scene-updated when the scene changes (isolated temp scenes dir)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "first node");
  const bridge = await startBridge(dir, core, { feedPollMs: 25 });
  try {
    const feed = await openSse(bridge.port, "/embed/feed?space_id=page%3Aalpha", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    try {
      assert.equal(feed.res.statusCode, 200);
      assert.match(feed.res.headers["content-type"], /text\/event-stream/);
      assert.equal(feed.res.headers["cache-control"], "no-store");

      // The ready event carries the negotiated contract and the current scene version.
      await feed.waitFor(() => feed.events.some((event) => event.event === "ready"));
      const ready = feed.events.find((event) => event.event === "ready");
      assert.equal(ready.data.embed_protocol_version, EMBED_PROTOCOL_VERSION);
      assert.equal(ready.data.space_id, "page:alpha");
      assert.equal(ready.data.schema_version, core.SCHEMA_VERSION);

      // No spurious emission while the scene is untouched.
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(
        feed.events.filter((event) => event.event === "scene-updated").length,
        0,
        "an unchanged scene must not emit scene-updated",
      );

      // A scene change (written through the core store, like any other writer)
      // emits exactly the notification: space_id + the scene contract version.
      storeScene(core, dir, "page:alpha", "second node");
      await feed.waitFor(() => feed.events.some((event) => event.event === "scene-updated"));
      const updated = feed.events.find((event) => event.event === "scene-updated");
      assert.equal(updated.data.space_id, "page:alpha");
      assert.equal(updated.data.schema_version, core.SCHEMA_VERSION);
    } finally {
      feed.close();
    }
  } finally {
    await bridge.close();
  }
});

test("GET /embed/feed sends heartbeat comments and tears down cleanly on client disconnect", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core, { feedPollMs: 25, heartbeatMs: 30 });
  try {
    const feed = await openSse(bridge.port, "/embed/feed?space_id=page%3Aalpha", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    await feed.waitFor(() => feed.comments.length > 0);
    assert.match(feed.comments[0], /heartbeat/);
    // Clean teardown: the client disconnects and the bridge still closes
    // without hanging (the feed timers are cleared on disconnect).
    feed.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    await bridge.close();
  }
});

test("GET /embed/feed requires the negotiated embed version and a valid space_id", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core);
  try {
    // No declared version: the feed is part of the negotiated contract.
    const noVersion = await rawGet(bridge.port, "/embed/feed?space_id=page%3Aalpha");
    assert.equal(noVersion.status, 400);
    assert.equal(JSON.parse(noVersion.body).error.code, "embed_version_required");

    // Unsupported version: typed rejection.
    const badVersion = await rawGet(bridge.port, "/embed/feed?space_id=page%3Aalpha", {
      "x-fathom-embed": "9.9.9",
    });
    assert.equal(badVersion.status, 400);
    assert.equal(JSON.parse(badVersion.body).error.code, "unsupported_embed_version");

    // Valid version, missing space_id: typed invalid_input.
    const noSpace = await rawGet(bridge.port, "/embed/feed", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    assert.equal(noSpace.status, 400);
    assert.equal(JSON.parse(noSpace.body).error.code, "invalid_input");

    // Valid version and space_id grammar, unknown scene: 404 scene_not_found.
    const unknown = await rawGet(bridge.port, "/embed/feed?space_id=page%3Aghost", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    assert.equal(unknown.status, 404);
    assert.equal(JSON.parse(unknown.body).error.code, "scene_not_found");
  } finally {
    await bridge.close();
  }
});

// --- GET /embed/scenes/:spaceId ------------------------------------------------

test("GET /embed/scenes/:spaceId returns the validated scene; typed errors for unknown/invalid ids", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawGet(bridge.port, "/embed/scenes/page%3Aalpha");
    assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.body}`);
    const scene = JSON.parse(res.body);
    assert.equal(scene.space_id, "page:alpha");
    assert.equal(scene.schema_version, core.SCHEMA_VERSION);

    const missing = await rawGet(bridge.port, "/embed/scenes/page%3Aghost");
    assert.equal(missing.status, 404);
    assert.equal(JSON.parse(missing.body).error.code, "scene_not_found");

    const invalid = await rawGet(bridge.port, "/embed/scenes/not-an-id");
    assert.equal(invalid.status, 400);
    assert.equal(JSON.parse(invalid.body).error.code, "invalid_input");
  } finally {
    await bridge.close();
  }
});

// --- proposal flow: record-only, scene byte-identical, ledger durable -----------

test("POST /embed/proposals + decide: record-only — scene byte-identical, ledger durable", async () => {
  const dir = makeTempDir();
  const ledgerPath = join(makeTempDir(), "embed-ledger.json");
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core, { ledgerPath });
  let proposalId;
  try {
    // Create: 201 pending, record-only (the scene file and the dir are untouched).
    // The create payload's input carries the provenance and the stable key
    // addElement requires at apply time (the domain owns the payload
    // requirements — the same contract the workspace bridge tests pin).
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "proposed node",
          provenance: { kind: "human", origin: "test" },
          key: "A2",
        },
      },
      preview: "Add a 'proposed node' concept",
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const createdBody = JSON.parse(created.body);
    assert.match(createdBody.proposal_id, /^prp:/);
    assert.equal(createdBody.status, "pending");
    proposalId = createdBody.proposal_id;
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after create");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear after create");

    // Decide: the human decision is recorded; the scene stays byte-identical.
    const decided = await rawPost(bridge.port, `/embed/proposals/${encodeURIComponent(proposalId)}/decide`, {
      outcome: "accepted",
      actor: "human:operator",
    });
    assert.equal(decided.status, 200, `expected 200, got ${decided.status}: ${decided.body}`);
    const decidedBody = JSON.parse(decided.body);
    assert.equal(decidedBody.proposal_id, proposalId);
    assert.equal(decidedBody.state, "accepted");
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after decide");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear after decide");

    // The ledger is durable on disk: the decided record is in the ledger file.
    assert.ok(existsSync(ledgerPath), "the ledger file must exist");
    const onDisk = JSON.parse(readFileSync(ledgerPath, "utf8"));
    const entry = onDisk.entries.find((item) => item.proposal_id === proposalId);
    assert.ok(entry, "the decided proposal must be in the ledger file");
    assert.equal(entry.record.state, "accepted");
    assert.equal(entry.space_id, "page:alpha");

    // A duplicate decision is rejected (the ledger reloaded on a restart still
    // knows the proposal is decided — durability across a bridge restart).
    const restarted = await startBridge(dir, core, { ledgerPath });
    try {
      const duplicate = await rawPost(
        restarted.port,
        `/embed/proposals/${encodeURIComponent(proposalId)}/decide`,
        { outcome: "accepted", actor: "human:operator" },
      );
      assert.equal(duplicate.status, 409, `expected 409, got ${duplicate.status}: ${duplicate.body}`);
      assert.equal(JSON.parse(duplicate.body).error.code, "already_decided");
    } finally {
      await restarted.close();
    }
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must stay byte-identical throughout");
  } finally {
    await bridge.close();
  }
});

test("POST /embed/proposals validates input; decide rejects unknown ids", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core);
  try {
    const badBody = await rawPost(bridge.port, "/embed/proposals", { space_id: "page:alpha" });
    assert.equal(badBody.status, 400);
    assert.equal(JSON.parse(badBody.body).error.code, "invalid_input");

    const unknownSpace = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:ghost",
      actor: "agent:test",
      change_kind: "create",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "x" } },
    });
    assert.equal(unknownSpace.status, 404);
    assert.equal(JSON.parse(unknownSpace.body).error.code, "scene_not_found");

    const unknownProposal = await rawPost(bridge.port, "/embed/proposals/prp:nope/decide", {
      outcome: "accepted",
      actor: "human:operator",
    });
    assert.equal(unknownProposal.status, 404);
    assert.equal(JSON.parse(unknownProposal.body).error.code, "not_found");
  } finally {
    await bridge.close();
  }
});

// --- loopback Host/Origin guard (same discipline as the workspace bridge) -------

test("non-loopback Host is rejected with 403 forbidden_host before any route", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    for (const path of [
      "/embed/handshake",
      "/embed/scenes/page%3Aalpha",
      "/embed/feed?space_id=page%3Aalpha",
    ]) {
      const res = await rawGet(bridge.port, path, { host: "evil.example.com" });
      assert.equal(res.status, 403, `expected 403 for ${path}, got ${res.status}`);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, "forbidden_host");
    }
    // A rebinding Host never reaches a route: nothing is written either.
    const post = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test",
      change_kind: "create",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "x" } },
    }, { host: "evil.example.com" });
    assert.equal(post.status, 403);
    assert.equal(readFileSync(sceneFile, "utf8"), before, "no write may happen for a rebinding Host");
  } finally {
    await bridge.close();
  }
});

test("non-loopback Origin is rejected with 403 forbidden_host", async () => {
  const dir = makeTempDir();
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawGet(bridge.port, "/embed/handshake", {
      origin: "https://evil.example.com",
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).error.code, "forbidden_host");
    // A loopback Origin is accepted.
    const ok = await rawGet(bridge.port, "/embed/handshake", {
      origin: "http://127.0.0.1:4174",
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    assert.equal(ok.status, 200);
  } finally {
    await bridge.close();
  }
});

// --- route discipline -----------------------------------------------------------

test("unknown /embed routes 404 and non-GET methods other than the proposal POSTs 405", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core);
  try {
    const unknown = await rawGet(bridge.port, "/embed/whatever");
    assert.equal(unknown.status, 404);
    assert.equal(JSON.parse(unknown.body).error.code, "not_found");

    // A POST outside the proposal surface is rejected before routing.
    const strayPost = await rawPost(bridge.port, "/embed/scenes/page%3Aalpha", {});
    assert.equal(strayPost.status, 405);
    assert.equal(JSON.parse(strayPost.body).error.code, "method_not_allowed");
  } finally {
    await bridge.close();
  }
});

test("the supported version set contains the negotiated protocol version", () => {
  assert.ok(SUPPORTED_EMBED_VERSIONS.includes(EMBED_PROTOCOL_VERSION));
  assert.equal(EMBED_PROTOCOL_VERSION, "0.1.0");
});

// --- R3-001: bridge-side actor validation on decide -----------------------------

test("POST decide validates the actor bridge-side: missing/empty/non-string actor is 400 invalid_input and the ledger stays pending", async () => {
  const dir = makeTempDir();
  const ledgerPath = join(makeTempDir(), "embed-ledger.json");
  storeScene(core, dir, "page:alpha", "node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core, { ledgerPath });
  let proposalId;
  try {
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "proposed node",
          provenance: { kind: "human", origin: "test" },
          key: "A2",
        },
      },
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    proposalId = JSON.parse(created.body).proposal_id;

    // The documented contract (server header + README): a decide without a
    // valid actor is 400 invalid_input — the same validation the propose
    // route performs bridge-side.
    for (const badActor of [undefined, "", "   ", 42, null, {}]) {
      const body = { outcome: "accepted" };
      if (badActor !== undefined) body.actor = badActor;
      const res = await rawPost(
        bridge.port,
        `/embed/proposals/${encodeURIComponent(proposalId)}/decide`,
        body,
      );
      assert.equal(res.status, 400, `expected 400 for actor ${JSON.stringify(badActor)}, got ${res.status}: ${res.body}`);
      const errBody = JSON.parse(res.body);
      assert.equal(errBody.error.code, "invalid_input");
      assert.match(errBody.error.message, /actor must be a non-empty string/);
    }

    // A rejected decision input leaves the ledger pending and the scene untouched.
    const onDisk = JSON.parse(readFileSync(ledgerPath, "utf8"));
    const entry = onDisk.entries.find((item) => item.proposal_id === proposalId);
    assert.equal(entry.record.state, "pending", "a rejected decide must not touch the ledger record");
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
  } finally {
    await bridge.close();
  }
});

test("POST decide validates the actor before any scene I/O (fail-fast, mirrors propose)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const bridge = await startBridge(dir, core);
  let proposalId;
  try {
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "proposed node",
          provenance: { kind: "human", origin: "test" },
          key: "A2",
        },
      },
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    proposalId = JSON.parse(created.body).proposal_id;

    // The scene disappears between propose and decide: a decide with a VALID
    // actor still reports the scene read failure (404 scene_not_found) — the
    // existing behavior, pinned.
    rmSync(sceneFile);
    const validActor = await rawPost(
      bridge.port,
      `/embed/proposals/${encodeURIComponent(proposalId)}/decide`,
      { outcome: "accepted", actor: "human:operator" },
    );
    assert.equal(validActor.status, 404, `expected 404 for a valid actor on a deleted scene, got ${validActor.status}: ${validActor.body}`);
    assert.equal(JSON.parse(validActor.body).error.code, "scene_not_found");

    // A decide WITHOUT an actor fails fast on the body validation (400
    // invalid_input) — the bridge-side check precedes any scene I/O, exactly
    // like the propose route (which validates the actor before getScene).
    const noActor = await rawPost(
      bridge.port,
      `/embed/proposals/${encodeURIComponent(proposalId)}/decide`,
      { outcome: "accepted" },
    );
    assert.equal(noActor.status, 400, `expected 400 for a missing actor, got ${noActor.status}: ${noActor.body}`);
    assert.equal(JSON.parse(noActor.body).error.code, "invalid_input");
  } finally {
    await bridge.close();
  }
});

// --- R3-003: the SSE degraded-tick path ------------------------------------------

test("GET /embed/feed degrades silently when a tick's scene read fails (deleted scene) and recovers on re-creation", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const bridge = await startBridge(dir, core, { feedPollMs: 25 });
  try {
    const feed = await openSse(bridge.port, "/embed/feed?space_id=page%3Aalpha", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    try {
      await feed.waitFor(() => feed.events.some((event) => event.event === "ready"));

      // The scene is deleted: every poll tick's getScene now fails. The feed
      // must degrade silently — no crash, no invalid emission, stream alive.
      rmSync(sceneFile);
      await new Promise((resolve) => setTimeout(resolve, 150)); // ~6 ticks at 25ms
      assert.equal(
        feed.events.filter((event) => event.event === "scene-updated").length,
        0,
        "a degraded tick must never emit scene-updated",
      );
      assert.equal(feed.res.destroyed, false, "the feed must stay open through degraded ticks");
      // The bridge keeps serving while the feed degrades.
      const healthy = await rawGet(bridge.port, "/embed/handshake", {
        "x-fathom-embed": EMBED_PROTOCOL_VERSION,
      });
      assert.equal(healthy.status, 200, "the bridge must stay healthy during degraded ticks");

      // The scene is re-created (different content): the next tick sees the
      // change and emits exactly the notification again.
      storeScene(core, dir, "page:alpha", "second node");
      await feed.waitFor(() => feed.events.some((event) => event.event === "scene-updated"));
      const updated = feed.events.filter((event) => event.event === "scene-updated");
      assert.equal(updated.length, 1, "recovery must emit exactly one scene-updated");
      assert.equal(updated[0].data.space_id, "page:alpha");
      assert.equal(updated[0].data.schema_version, core.SCHEMA_VERSION);
    } finally {
      feed.close();
    }
  } finally {
    await bridge.close();
  }
});

// --- R3-004: selected_variant validation in decide ---------------------------------

test("POST decide validates selected_variant: unknown/empty is 400; accepted on a variants proposal requires it (core); ignored without variants", async () => {
  const dir = makeTempDir();
  const ledgerPath = join(makeTempDir(), "embed-ledger.json");
  storeScene(core, dir, "page:alpha", "node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core, { ledgerPath });
  try {
    // A proposal WITH a candidate set (ADR 0014: 2..5 entries, each a valid
    // create payload — the core owns the candidate grammar).
    const variants = [
      {
        variant_id: "v1",
        label: "First",
        payload: {
          category: "nodes",
          input: {
            semantic_type: "concept",
            title: "variant one",
            provenance: { kind: "human", origin: "test" },
            key: "B1",
          },
        },
      },
      {
        variant_id: "v2",
        label: "Second",
        payload: {
          category: "nodes",
          input: {
            semantic_type: "concept",
            title: "variant two",
            provenance: { kind: "human", origin: "test" },
            key: "B2",
          },
        },
      },
    ];
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      variants,
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const proposalId = JSON.parse(created.body).proposal_id;
    const decidePath = `/embed/proposals/${encodeURIComponent(proposalId)}/decide`;

    // accepted on a proposal with variants REQUIRES selected_variant (the
    // core owns this requirement; the bridge maps it to 400 invalid_input).
    const missing = await rawPost(bridge.port, decidePath, {
      outcome: "accepted",
      actor: "human:operator",
    });
    assert.equal(missing.status, 400, `expected 400, got ${missing.status}: ${missing.body}`);
    assert.equal(JSON.parse(missing.body).error.code, "invalid_input");
    assert.match(JSON.parse(missing.body).error.message, /requires 'selected_variant'/);

    // An empty selected_variant is a bridge-side invalid_input.
    const empty = await rawPost(bridge.port, decidePath, {
      outcome: "accepted",
      actor: "human:operator",
      selected_variant: "",
    });
    assert.equal(empty.status, 400);
    assert.equal(JSON.parse(empty.body).error.code, "invalid_input");
    assert.match(JSON.parse(empty.body).error.message, /selected_variant must be a non-empty string/);

    // An UNKNOWN selected_variant is 400 invalid_input naming the candidates.
    const unknown = await rawPost(bridge.port, decidePath, {
      outcome: "accepted",
      actor: "human:operator",
      selected_variant: "nope",
    });
    assert.equal(unknown.status, 400, `expected 400, got ${unknown.status}: ${unknown.body}`);
    assert.equal(JSON.parse(unknown.body).error.code, "invalid_input");
    assert.match(JSON.parse(unknown.body).error.message, /unknown selected_variant 'nope'/);
    assert.match(JSON.parse(unknown.body).error.message, /v1, v2/);

    // The failed decides left the ledger pending and the scene untouched.
    const pending = JSON.parse(readFileSync(ledgerPath, "utf8"));
    assert.equal(
      pending.entries.find((item) => item.proposal_id === proposalId).record.state,
      "pending",
    );
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");

    // A VALID selected_variant is recorded: the decision carries it and the
    // rejected candidates as ids+labels (the core's decision record).
    const decided = await rawPost(bridge.port, decidePath, {
      outcome: "accepted",
      actor: "human:operator",
      selected_variant: "v2",
    });
    assert.equal(decided.status, 200, `expected 200, got ${decided.status}: ${decided.body}`);
    const decidedBody = JSON.parse(decided.body);
    assert.equal(decidedBody.state, "accepted");
    assert.equal(decidedBody.decision.selected_variant, "v2");
    assert.deepEqual(decidedBody.decision.rejected_variants, [{ variant_id: "v1", label: "First" }]);
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must stay byte-identical (record-only)");

    // Without variants the core IGNORES selected_variant (behavior unchanged):
    // a rejected decision carrying one still succeeds and records no selection.
    const plain = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "plain node",
          provenance: { kind: "human", origin: "test" },
          key: "C1",
        },
      },
    });
    assert.equal(plain.status, 201);
    const plainId = JSON.parse(plain.body).proposal_id;
    const plainDecide = await rawPost(
      bridge.port,
      `/embed/proposals/${encodeURIComponent(plainId)}/decide`,
      { outcome: "rejected", actor: "human:operator", selected_variant: "ignored" },
    );
    assert.equal(plainDecide.status, 200, `expected 200, got ${plainDecide.status}: ${plainDecide.body}`);
    const plainBody = JSON.parse(plainDecide.body);
    assert.equal(plainBody.state, "rejected");
    assert.equal(plainBody.decision.selected_variant, undefined, "selected_variant is ignored without variants");
  } finally {
    await bridge.close();
  }
});

// --- R4-002: persistLedger leaves no orphaned temp file ------------------------------

test("persistLedger leaves no orphaned temp file when the rename fails (ledger path is a directory)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  // The ledger path IS a directory: the atomic rename over it always fails
  // (EISDIR) — the temp file must not be left behind.
  const ledgerDir = makeTempDir();
  const ledgerPath = join(ledgerDir, "ledger-is-a-dir");
  mkdirSync(ledgerPath);
  const bridge = await startBridge(dir, core, { ledgerPath });
  try {
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "proposed node",
          provenance: { kind: "human", origin: "test" },
          key: "A2",
        },
      },
    });
    // A failed persist degrades to a warning: the response still succeeds.
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const leftovers = readdirSync(ledgerDir).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(leftovers, [], `no orphaned temp file may remain, found: ${leftovers.join(", ")}`);
  } finally {
    await bridge.close();
  }
});

test("persistLedger leaves no orphaned temp file when the write fails (read-only ledger dir)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const ledgerDir = makeTempDir();
  const ledgerPath = join(ledgerDir, "embed-ledger.json");
  chmodSync(ledgerDir, 0o555); // read-only: writeFileSync(tmp) fails with EACCES
  const bridge = await startBridge(dir, core, { ledgerPath });
  try {
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "proposed node",
          provenance: { kind: "human", origin: "test" },
          key: "A2",
        },
      },
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const leftovers = readdirSync(ledgerDir).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(leftovers, [], `no orphaned temp file may remain, found: ${leftovers.join(", ")}`);
  } finally {
    chmodSync(ledgerDir, 0o755);
    await bridge.close();
  }
});

// --- R4-003: the SSE write-after-close guard ------------------------------------------

test("GET /embed/feed survives mass client disconnects during active polling (write-after-close guard)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core, { feedPollMs: 5, heartbeatMs: 5 });
  try {
    // A storm of feeds disconnecting while every poll tick has a pending
    // emission: the bridge must never crash on a write to a closed response
    // and must keep serving.
    for (let round = 0; round < 20; round++) {
      const feeds = [];
      for (let i = 0; i < 5; i++) {
        feeds.push(
          await openSse(bridge.port, "/embed/feed?space_id=page%3Aalpha", {
            "x-fathom-embed": EMBED_PROTOCOL_VERSION,
          }),
        );
      }
      storeScene(core, dir, "page:alpha", `node ${round}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      for (const feed of feeds) feed.close();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const healthy = await rawGet(bridge.port, "/embed/handshake", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    assert.equal(healthy.status, 200, "the bridge must stay healthy after the disconnect storm");
  } finally {
    await bridge.close();
  }
});

// --- R4-004: loadLedger warns per malformed entry --------------------------------------

// --- R1-port-empty-fallback + R4-port-empty-fallback: the empty-value fallback stays, but it is no longer silent ---

test("resolveEmbedPort warns when falling back from an explicitly empty FATHOM_EMBED_PORT (observability for the old loud abort)", () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    // The fallback itself is unchanged: an explicitly empty value still resolves to 4174.
    assert.equal(resolveEmbedPort({ FATHOM_EMBED_PORT: "" }), 4174);
    assert.equal(
      warnings.length,
      1,
      `expected exactly one warning for the empty-value fallback, got ${warnings.length}: ${warnings.join(" | ")}`,
    );
    assert.match(warnings[0], /FATHOM_EMBED_PORT/);
    assert.match(warnings[0], /4174/);
    // A missing value (the normal default case) and a valid value never warn.
    warnings.length = 0;
    assert.equal(resolveEmbedPort({}), 4174);
    assert.equal(resolveEmbedPort({ FATHOM_EMBED_PORT: "5000" }), 5000);
    assert.equal(
      warnings.length,
      0,
      `no warning expected for missing/valid values, got: ${warnings.join(" | ")}`,
    );
  } finally {
    console.warn = originalWarn;
  }
});

// --- R1-decide-actor-tightening: pin the core-side assumption the bridge tightening relies on ---

test("core decideProposal itself rejects an actorless decision (the bridge's actor check mirrors a core contract)", () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  let scene = core.getScene(dir, "page:alpha");
  scene = core.proposeAction(scene, {
    change_kind: "create",
    target: "page:alpha",
    preview: "propose a node",
    origin: "agent:test-harness",
    payload: {
      category: "nodes",
      input: {
        semantic_type: "concept",
        title: "proposed node",
        provenance: { kind: "human", origin: "test" },
        key: "A2",
      },
    },
  });
  const proposalId = scene.semantic_layer.agent_actions.at(-1).proposal_id;

  // The bridge's decide route validates the actor bridge-side BEFORE any
  // scene I/O; this pin makes the safety assumption visible in the suite: the
  // core would reject an actorless decision too (typed invalid_input), so the
  // bridge tightening never lets an actorless decision through.
  for (const badActor of [undefined, "", "   ", 42, null]) {
    const decision = { proposal_id: proposalId, outcome: "accepted" };
    if (badActor !== undefined) decision.actor = badActor;
    assert.throws(
      () => core.decideProposal(scene, decision),
      (err) =>
        err instanceof core.FathomError &&
        err.code === "invalid_input" &&
        /actor must be a non-empty string/.test(err.message),
      `core decideProposal must reject actor ${JSON.stringify(badActor)}`,
    );
  }
  // The rejected decisions touched nothing: the proposal is still pending.
  const pending = scene.semantic_layer.agent_actions.find((action) => action.proposal_id === proposalId);
  assert.equal(pending.state, "pending");
});

// --- R3-004 residual: the 'modified' outcome on a variants proposal behaves like accepted ---

test("POST decide: outcome 'modified' on a variants proposal requires selected_variant like accepted (core-owned mapping)", async () => {
  const dir = makeTempDir();
  const ledgerPath = join(makeTempDir(), "embed-ledger.json");
  storeScene(core, dir, "page:alpha", "node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core, { ledgerPath });
  try {
    const variants = [
      {
        variant_id: "v1",
        label: "First",
        payload: {
          category: "nodes",
          input: {
            semantic_type: "concept",
            title: "variant one",
            provenance: { kind: "human", origin: "test" },
            key: "B1",
          },
        },
      },
      {
        variant_id: "v2",
        label: "Second",
        payload: {
          category: "nodes",
          input: {
            semantic_type: "concept",
            title: "variant two",
            provenance: { kind: "human", origin: "test" },
            key: "B2",
          },
        },
      },
    ];
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      variants,
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const proposalId = JSON.parse(created.body).proposal_id;
    const decidePath = `/embed/proposals/${encodeURIComponent(proposalId)}/decide`;

    // 'modified' WITHOUT selected_variant on a variants proposal: the core
    // requires it exactly like 'accepted' (the core owns the mapping; the
    // bridge maps the typed failure to 400 invalid_input).
    const missing = await rawPost(bridge.port, decidePath, {
      outcome: "modified",
      actor: "human:operator",
    });
    assert.equal(missing.status, 400, `expected 400, got ${missing.status}: ${missing.body}`);
    assert.equal(JSON.parse(missing.body).error.code, "invalid_input");
    assert.match(JSON.parse(missing.body).error.message, /requires 'selected_variant'/);

    // The failed decide left the ledger pending and the scene untouched.
    const pending = JSON.parse(readFileSync(ledgerPath, "utf8"));
    assert.equal(
      pending.entries.find((item) => item.proposal_id === proposalId).record.state,
      "pending",
    );
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");

    // 'modified' WITH a valid selected_variant: recorded like accepted (the
    // decision carries the selection and the rejected candidates as
    // ids+labels); the scene stays byte-identical (record-only).
    const decided = await rawPost(bridge.port, decidePath, {
      outcome: "modified",
      actor: "human:operator",
      selected_variant: "v1",
    });
    assert.equal(decided.status, 200, `expected 200, got ${decided.status}: ${decided.body}`);
    const decidedBody = JSON.parse(decided.body);
    assert.equal(decidedBody.state, "modified");
    assert.equal(decidedBody.decision.selected_variant, "v1");
    assert.deepEqual(decidedBody.decision.rejected_variants, [{ variant_id: "v2", label: "Second" }]);
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must stay byte-identical (record-only)");
  } finally {
    await bridge.close();
  }
});

// --- R1-ledger-log-injection + R4-ledger-warning-unbounded: sanitized, bounded load warnings ---

test("loadLedger sanitizes hostile proposal_ids and caps per-entry warnings (no log forgery, bounded stderr)", async () => {
  const dir = makeTempDir();
  const ledgerPath = join(makeTempDir(), "embed-ledger.json");
  storeScene(core, dir, "page:alpha", "node");
  // Seed a well-formed entry through the bridge so the ledger has a valid record.
  const bridge = await startBridge(dir, core, { ledgerPath });
  let proposalId;
  try {
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "proposed node",
          provenance: { kind: "human", origin: "test" },
          key: "A2",
        },
      },
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    proposalId = JSON.parse(created.body).proposal_id;
  } finally {
    await bridge.close();
  }

  // Inject twelve malformed entries whose proposal_id is hostile: an embedded
  // newline + a forged log prefix, NUL/ESC control characters, and an
  // oversized tail. A corrupted/hostile ledger must not be able to forge log
  // lines or flood stderr.
  const hostileId = `prp:evil\nembed: FAKE LOG LINE\u0000\u001b[31m${"x".repeat(500)}`;
  const onDisk = JSON.parse(readFileSync(ledgerPath, "utf8"));
  for (let i = 0; i < 12; i++) {
    onDisk.entries.push({ proposal_id: hostileId, space_id: "page:alpha", record: "nope" });
  }
  writeFileSync(ledgerPath, JSON.stringify(onDisk, null, 2) + "\n", "utf8");

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  let restarted;
  try {
    restarted = await startBridge(dir, core, { ledgerPath });
  } finally {
    console.warn = originalWarn;
  }
  try {
    // BOUNDED: at most the per-entry detail cap plus one summary line.
    assert.ok(
      warnings.length <= 6,
      `expected at most 6 warning lines (detail cap + summary), got ${warnings.length}`,
    );
    // SINGLE-LINE + SANITIZED: no warning may contain a raw newline or any
    // control character — a forged log line can never appear.
    for (const warning of warnings) {
      assert.ok(!/[\n\r]/.test(warning), `warning must be single-line: ${JSON.stringify(warning)}`);
      assert.ok(
        !/[\u0000-\u001F\u007F]/.test(warning),
        `warning must not contain control characters: ${JSON.stringify(warning)}`,
      );
    }
    // The well-formed entry still loaded: the pending proposal is decidable.
    const decided = await rawPost(
      restarted.port,
      `/embed/proposals/${encodeURIComponent(proposalId)}/decide`,
      { outcome: "rejected", actor: "human:operator" },
    );
    assert.equal(decided.status, 200, `expected 200, got ${decided.status}: ${decided.body}`);
    assert.equal(JSON.parse(decided.body).state, "rejected");
  } finally {
    await restarted.close();
  }
});

// --- R4-feed-teardown-silent: socket-level feed failure vs orderly client close ---

test("feed teardown distinguishes a socket-level failure from an orderly client close (counter + log line, cleanup unchanged)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core, { feedPollMs: 25, heartbeatMs: 10_000 });
  try {
    const stats = bridge.server.feedTeardownStats;
    assert.ok(stats, "the server must expose feed teardown stats");
    const before = {
      closed: stats.closed,
      errored: stats.errored,
      closedTotal: stats.closedTotal,
      erroredTotal: stats.erroredTotal,
    };

    // SOCKET-LEVEL FAILURE: the client RSTs the connection mid-stream. The
    // feed must be cleaned up AND the teardown must be distinguished from an
    // orderly close (counter + a single sanitized log line).
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      await resetFeedConnection(bridge.port);
      // EVENT-DRIVEN synchronization (R3-feed-teardown-reset-timing /
      // R4-rst-probe-timing-assert): wait until the errored teardown registers
      // in the stats instead of a fixed 250ms wall-clock settle.
      await waitForFeedTeardown(stats, "errored", before.erroredTotal);
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(
      stats.errored,
      before.errored + 1,
      "the socket-level failure must bump the errored counter",
    );
    assert.equal(stats.closed, before.closed, "an errored teardown must not count as an orderly close");
    assert.ok(
      warnings.some((warning) => /SSE feed/.test(warning)),
      `the errored teardown must log a distinguishing line, got: ${warnings.join(" | ")}`,
    );
    for (const warning of warnings) {
      assert.ok(!/[\n\r]/.test(warning), `the teardown log line must be single-line: ${JSON.stringify(warning)}`);
    }

    // ORDERLY CLIENT CLOSE: a graceful disconnect counts as closed, not errored.
    const feed = await openSse(bridge.port, "/embed/feed?space_id=page%3Aalpha", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    await feed.waitFor(() => feed.events.some((event) => event.event === "ready"));
    feed.close();
    // EVENT-DRIVEN: the orderly-close counter registers without a fixed settle.
    await waitForFeedTeardown(stats, "closed", before.closedTotal);
    assert.equal(stats.closed, before.closed + 1, "the orderly close must bump the closed counter");
    assert.equal(stats.errored, before.errored + 1, "the orderly close must not bump the errored counter");

    // CLEANUP SEMANTICS UNCHANGED: the bridge stays healthy and closes cleanly
    // (the feed timers are cleared; server.close() does not hang).
    const healthy = await rawGet(bridge.port, "/embed/handshake", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    assert.equal(healthy.status, 200, "the bridge must stay healthy after feed teardowns");
  } finally {
    await bridge.close();
  }
});

// --- R1-feed-teardown-stats-unbounded: bounded teardown stats -------------------------

test("feedTeardownStats stays bounded: live counters roll over at the cap while the lifetime totals keep counting", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const cap = 3;
  const bridge = await startBridge(dir, core, {
    feedPollMs: 25,
    heartbeatMs: 10_000,
    feedTeardownStatsCap: cap,
  });
  try {
    const stats = bridge.server.feedTeardownStats;
    assert.ok(stats, "the server must expose feed teardown stats");
    // Five socket-level failures with a cap of 3: every live counter stays
    // below the cap (rollover), while the lifetime total counts all five —
    // a future serialization can never leak an unbounded per-client record.
    for (let i = 0; i < 5; i++) {
      await resetFeedConnection(bridge.port);
      await waitForFeedTeardown(stats, "errored", i);
    }
    assert.ok(
      stats.errored < cap,
      `the live errored counter must stay below the cap (${cap}), got ${stats.errored}`,
    );
    assert.equal(stats.erroredTotal, 5, "the lifetime errored total must count every teardown");
    assert.equal(stats.closed, 0);
    assert.equal(stats.closedTotal, 0);
  } finally {
    await bridge.close();
  }
});

// --- R4-feed-error-log-unbounded: bounded errored-teardown warnings -------------------

test("errored-teardown warnings are bounded: detail cap + one summary line (a feed storm cannot flood stderr)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core, { feedPollMs: 25, heartbeatMs: 10_000 });
  try {
    const stats = bridge.server.feedTeardownStats;
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      // Eight socket-level failures against the per-server detail cap: at
      // most the detail-cap lines plus ONE summary line — the same bounded
      // pattern as the ledger load warnings.
      for (let i = 0; i < 8; i++) {
        await resetFeedConnection(bridge.port);
        await waitForFeedTeardown(stats, "errored", i);
      }
    } finally {
      console.warn = originalWarn;
    }
    assert.ok(
      warnings.length <= 6,
      `expected at most 6 warning lines (detail cap + one summary), got ${warnings.length}: ${warnings.join(" | ")}`,
    );
    assert.ok(
      warnings.some((warning) => /SSE feed/.test(warning)),
      `the detail lines must describe the teardowns, got: ${warnings.join(" | ")}`,
    );
    assert.ok(
      warnings.some((warning) => /suppress/i.test(warning)),
      `one summary line must signal the suppression, got: ${warnings.join(" | ")}`,
    );
    for (const warning of warnings) {
      assert.ok(!/[\n\r]/.test(warning), `warning must be single-line: ${JSON.stringify(warning)}`);
    }
    // The counters kept counting through the suppression.
    assert.equal(stats.erroredTotal, 8);
  } finally {
    await bridge.close();
  }
});

// --- R3-sanitize-truncation-surrogate: surrogate-safe truncation ----------------------

test("sanitizeLogValue truncation never cuts a surrogate pair and the suffix reports the emitted length", () => {
  const astral = "\u{1D49C}"; // 𝒜 — an astral-plane character (two UTF-16 code units)

  // Case 1: the pair STRADDLES the default cap (80) — a naive slice(0, 80)
  // would cut it in half (a dangling high surrogate). The trailing NUL makes
  // the raw length differ from the escaped (emitted) length, pinning which
  // length the suffix reports.
  const value = "a".repeat(79) + astral + "x".repeat(50) + "\u0000";
  const out = sanitizeLogValue(value);
  assert.ok(out.includes("...(truncated,"), `the value must be truncated at the cap, got: ${out}`);
  // No lone surrogates in either direction: the cut never splits a pair.
  assert.doesNotMatch(out, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "no dangling high surrogate");
  assert.doesNotMatch(out, /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, "no dangling low surrogate");
  // The suffix reports the EMITTED (escaped) length, not the raw length.
  const escaped = value.replace(/[\u0000-\u001F\u007F-\u009F]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  assert.notEqual(escaped.length, value.length, "fixture: escapes must expand the value (raw != emitted)");
  const match = /\.\.\.\(truncated, (\d+) chars\)$/.exec(out);
  assert.ok(match, `the truncation suffix is missing or malformed: ${out}`);
  assert.equal(Number(match[1]), escaped.length, "the suffix must report the emitted length, not the raw length");
  // The dangling high surrogate was dropped: the 79 ASCII chars before the
  // pair survive and the pair itself is not emitted half-way.
  assert.ok(out.startsWith("a".repeat(79)), "the 79 ASCII chars before the pair must survive");

  // Case 2: the pair fits ENTIRELY before the cut — it survives intact (the
  // surrogate-safe truncation never over-truncates).
  const value2 = "a".repeat(78) + astral + "x".repeat(50);
  const out2 = sanitizeLogValue(value2);
  assert.ok(
    out2.startsWith("a".repeat(78) + astral),
    `a whole pair before the cut must survive, got: ${out2}`,
  );
  assert.doesNotMatch(out2, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, "no dangling high surrogate");
  assert.doesNotMatch(out2, /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, "no dangling low surrogate");

  // Case 3: a value within the cap is returned escaped and untouched.
  assert.equal(sanitizeLogValue("plain\nvalue"), "plain\\u000avalue");
});

test("loadLedger logs a per-entry warning when skipping a malformed entry (the well-formed rest load)", async () => {
  const dir = makeTempDir();
  const ledgerPath = join(makeTempDir(), "embed-ledger.json");
  storeScene(core, dir, "page:alpha", "node");
  const bridge = await startBridge(dir, core, { ledgerPath });
  let proposalId;
  try {
    const created = await rawPost(bridge.port, "/embed/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "proposed node",
          provenance: { kind: "human", origin: "test" },
          key: "A2",
        },
      },
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    proposalId = JSON.parse(created.body).proposal_id;

    // Inject five malformed entries around the well-formed one: a non-object,
    // a missing space_id/record, a non-object record, a key/record mismatch
    // and a null.
    const onDisk = JSON.parse(readFileSync(ledgerPath, "utf8"));
    onDisk.entries.push(
      "not-an-object",
      { proposal_id: "prp:bad1" },
      { proposal_id: "prp:bad2", space_id: "page:alpha", record: "nope" },
      { proposal_id: "prp:bad3", space_id: "page:alpha", record: { proposal_id: "prp:mismatch" } },
      null,
    );
    writeFileSync(ledgerPath, JSON.stringify(onDisk, null, 2) + "\n", "utf8");

    // Restart the bridge: the startup load must warn once per malformed entry
    // and still load the well-formed one.
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    let restarted;
    try {
      restarted = await startBridge(dir, core, { ledgerPath });
    } finally {
      console.warn = originalWarn;
    }
    try {
      assert.equal(
        warnings.length,
        5,
        `expected one warning per malformed entry (5), got ${warnings.length}: ${warnings.join(" | ")}`,
      );
      for (const warning of warnings) {
        assert.match(warning, /skipping malformed ledger entry/);
      }
      // The well-formed entry survived the load: the pending proposal is
      // still decidable.
      const decided = await rawPost(
        restarted.port,
        `/embed/proposals/${encodeURIComponent(proposalId)}/decide`,
        { outcome: "rejected", actor: "human:operator" },
      );
      assert.equal(decided.status, 200, `expected 200, got ${decided.status}: ${decided.body}`);
      assert.equal(JSON.parse(decided.body).state, "rejected");
    } finally {
      await restarted.close();
    }
  } finally {
    await bridge.close();
  }
});

// --- review-f6e3dbd8392ae9b4: the warn budget re-arms + the summary carries a rate ---

test("errored-teardown warn budget RE-ARMS after a quiet period and the suppression summary carries a rate (R1-feed-error-warn-permanent-mute / R4-feed-error-warn-cap-forever / R4-suppression-summary-not-rate-limited)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const quietMs = 500;
  const bridge = await startBridge(dir, core, {
    feedPollMs: 25,
    heartbeatMs: 10_000,
    feedErrorWarnQuietMs: quietMs,
  });
  try {
    const stats = bridge.server.feedTeardownStats;
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      // A storm of eight socket-level failures: the detail cap (5) mutes the
      // rest and ONE summary line signals the suppression.
      for (let i = 0; i < 8; i++) {
        await resetFeedConnection(bridge.port);
        await waitForFeedTeardown(stats, "errored", i);
      }
      assert.equal(
        warnings.length,
        6,
        `storm phase: expected 5 detail + 1 summary line, got ${warnings.length}: ${warnings.join(" | ")}`,
      );
      const summary = warnings.find((warning) => /suppress/i.test(warning));
      assert.ok(summary, `the suppression summary must be present, got: ${warnings.join(" | ")}`);
      // RATE/TIMESTAMP: the summary carries the window's error count and its
      // duration so an operator can tell a storm from a quiet feed.
      const rate = /(\d+) errored teardowns in the last ~(\d+)s/.exec(summary);
      assert.ok(rate, `the summary must carry a rate (count + window duration), got: ${summary}`);
      assert.ok(Number(rate[1]) >= 6, `the rate count must cover the storm, got: ${summary}`);
      assert.ok(Number(rate[2]) >= 1, `the window duration must be at least 1s, got: ${summary}`);
      // The budget re-arms after a quiet period: the summary names the quiet
      // window it re-arms after.
      assert.match(summary, new RegExp(`re-arms after ${quietMs}ms of quiet`));

      // QUIET PERIOD: no errored teardown for longer than the quiet window.
      await new Promise((resolve) => setTimeout(resolve, quietMs + 200));

      // Two MORE socket-level failures: the detail budget re-armed, so these
      // log fresh detail lines instead of staying permanently muted.
      await resetFeedConnection(bridge.port);
      await waitForFeedTeardown(stats, "errored", 8);
      await resetFeedConnection(bridge.port);
      await waitForFeedTeardown(stats, "errored", 9);
      assert.equal(
        warnings.length,
        8,
        `after re-arm: expected 2 fresh detail lines (5+1+2), got ${warnings.length}: ${warnings.join(" | ")}`,
      );
      assert.match(warnings[6], /SSE feed/);
      assert.match(warnings[7], /SSE feed/);
      // The counters kept counting through the mute + re-arm.
      assert.equal(stats.erroredTotal, 10);
    } finally {
      console.warn = originalWarn;
    }
  } finally {
    await bridge.close();
  }
});

// --- review-f6e3dbd8392ae9b4: feedTeardownStatsCap is validated ----------------------

test("feedTeardownStatsCap is validated: NaN/Infinity/0/negative fall back to the default 1000 and never corrupt the counters (R1-feed-teardown-stats-cap-unvalidated / R3-feed-teardown-stats-cap-validation)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  for (const badCap of [Number.NaN, Number.POSITIVE_INFINITY, 0, -3]) {
    const bridge = await startBridge(dir, core, {
      feedPollMs: 25,
      heartbeatMs: 10_000,
      feedTeardownStatsCap: badCap,
    });
    try {
      const stats = bridge.server.feedTeardownStats;
      // Two socket-level failures against the (invalid) cap: the counters
      // behave exactly like the default cap of 1000 — finite, incrementing,
      // no rollover, no NaN poisoning.
      await resetFeedConnection(bridge.port);
      await waitForFeedTeardown(stats, "errored", 0);
      await resetFeedConnection(bridge.port);
      await waitForFeedTeardown(stats, "errored", 1);
      assert.ok(
        Number.isFinite(stats.errored) && Number.isFinite(stats.closed),
        `cap ${String(badCap)}: the live counters must stay finite, got ${JSON.stringify(stats)}`,
      );
      assert.equal(stats.errored, 2, `cap ${String(badCap)}: the live errored counter must count (default cap), got ${stats.errored}`);
      assert.equal(stats.erroredTotal, 2, `cap ${String(badCap)}: the lifetime total must count, got ${stats.erroredTotal}`);
      assert.equal(stats.closed, 0);
      assert.equal(stats.closedTotal, 0);
    } finally {
      await bridge.close();
    }
  }
});

// --- review-f6e3dbd8392ae9b4: the monotonicity contract across a rollover ------------

test("feed teardown counters: the live counters WRAP at the cap while closedTotal/erroredTotal stay monotonic across the rollover (contract pin)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const cap = 2;
  const bridge = await startBridge(dir, core, {
    feedPollMs: 25,
    heartbeatMs: 10_000,
    feedTeardownStatsCap: cap,
  });
  try {
    const stats = bridge.server.feedTeardownStats;
    let lastErroredTotal = stats.erroredTotal;
    let lastClosedTotal = stats.closedTotal;
    // Three socket-level failures with cap 2: the live counter wraps
    // 1 -> 0 -> 1 while the lifetime total counts every teardown.
    for (let i = 1; i <= 3; i++) {
      await resetFeedConnection(bridge.port);
      await waitForFeedTeardown(stats, "errored", i - 1);
      assert.equal(
        stats.errored,
        i % cap,
        `the live errored counter must wrap at the cap (expected ${i % cap}, got ${stats.errored})`,
      );
      assert.ok(
        stats.erroredTotal > lastErroredTotal,
        `erroredTotal must be monotonic across the rollover (expected > ${lastErroredTotal}, got ${stats.erroredTotal})`,
      );
      lastErroredTotal = stats.erroredTotal;
    }
    assert.equal(stats.erroredTotal, 3, "the lifetime total must count all three teardowns");
    // Two orderly closes with cap 2: the live closed counter wraps 1 -> 0.
    for (let i = 1; i <= 2; i++) {
      const feed = await openSse(bridge.port, "/embed/feed?space_id=page%3Aalpha", {
        "x-fathom-embed": EMBED_PROTOCOL_VERSION,
      });
      await feed.waitFor(() => feed.events.some((event) => event.event === "ready"));
      feed.close();
      await waitForFeedTeardown(stats, "closed", i - 1);
      assert.equal(
        stats.closed,
        i % cap,
        `the live closed counter must wrap at the cap (expected ${i % cap}, got ${stats.closed})`,
      );
      assert.ok(
        stats.closedTotal > lastClosedTotal,
        `closedTotal must be monotonic across the rollover (expected > ${lastClosedTotal}, got ${stats.closedTotal})`,
      );
      lastClosedTotal = stats.closedTotal;
    }
    assert.equal(stats.closedTotal, 2, "the lifetime closed total must count both closes");
    // The contract: the live counters are NOT monotonic (they wrap) — the
    // *Total fields are the monotonic source of truth.
    assert.ok(stats.errored < cap && stats.closed < cap, "the live counters stay below the cap");
  } finally {
    await bridge.close();
  }
});

// --- review-f6e3dbd8392ae9b4: the guaranteed socket attach is PROVED (late-attach) ----

/**
 * A minimal ServerResponse stand-in for the late-attach probe: an EventEmitter
 * with the write/head surface handleFeed uses. `socket` starts NULL — the
 * late-attach path the guaranteed-attach claim rests on.
 */
function fakeFeedResponse() {
  const res = new EventEmitter();
  res.destroyed = false;
  res.writableEnded = false;
  res.socket = null;
  res.writeHead = () => {};
  res.flushHeaders = () => {};
  res.write = () => true;
  return res;
}

test("the feed socket listener attaches GUARANTEED on the late-attach path: socket null at setup, assigned later, replaced later (R3-socket-event-attach-unproved)", async () => {
  const { handleFeed } = await import("../server.mjs");
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const responses = [];
  try {
    // PHASE 1 — socket NULL at setup, assigned LATER via the 'socket' event
    // (Node's assignSocket): the listener must attach on the event, and a
    // socket-level error on the attached socket is an errored teardown.
    const res = fakeFeedResponse();
    responses.push(res);
    const notes = [];
    const warns = [];
    const sseClients = new Set();
    handleFeed(
      { headers: { "x-fathom-embed": EMBED_PROTOCOL_VERSION } },
      res,
      dir,
      core,
      new URLSearchParams("space_id=page%3Aalpha"),
      { feedPollMs: 50, heartbeatMs: 50 },
      sseClients,
      { note: (kind) => notes.push(kind), warnError: (message) => warns.push(message) },
    );
    assert.equal(res.socket, null, "fixture: the socket must be null at setup");
    assert.equal(notes.length, 0, "no teardown before any socket activity");
    const socketA = new EventEmitter();
    res.emit("socket", socketA);
    socketA.emit("error", new Error("ECONNRESET"));
    assert.deepEqual(notes, ["errored"], "a socket-level error on the late-attached socket is an errored teardown");
    assert.equal(warns.length, 1, "exactly one sanitized warn line");
    assert.match(warns[0], /SSE feed/);
    assert.equal(sseClients.size, 0, "cleanup unregistered the client");
    // Idempotent: a later 'close' after the teardown changes nothing.
    res.emit("close");
    assert.deepEqual(notes, ["errored"], "the first teardown signal wins");

    // PHASE 2 — the socket is REPLACED: only the CURRENT socket counts. An
    // error on the replaced socket is ignored; the new socket's error is the
    // (single) errored teardown.
    const res2 = fakeFeedResponse();
    responses.push(res2);
    const notes2 = [];
    const warns2 = [];
    handleFeed(
      { headers: { "x-fathom-embed": EMBED_PROTOCOL_VERSION } },
      res2,
      dir,
      core,
      new URLSearchParams("space_id=page%3Aalpha"),
      { feedPollMs: 50, heartbeatMs: 50 },
      new Set(),
      { note: (kind) => notes2.push(kind), warnError: (message) => warns2.push(message) },
    );
    const socketOld = new EventEmitter();
    const socketNew = new EventEmitter();
    res2.emit("socket", socketOld);
    res2.emit("socket", socketNew); // replacement
    // The feed's listener was detached from the replaced socket; a stale
    // socket error is handled elsewhere (sentinel), never by the feed.
    const staleHandled = [];
    socketOld.on("error", (error) => staleHandled.push(error.message));
    socketOld.emit("error", new Error("stale socket"));
    assert.deepEqual(staleHandled, ["stale socket"], "fixture: the stale error reached the sentinel, not the feed");
    assert.deepEqual(notes2, [], "an error on the REPLACED socket must not count");
    socketNew.emit("error", new Error("ECONNRESET"));
    assert.deepEqual(notes2, ["errored"], "the current socket's error is the errored teardown");
    assert.equal(warns2.length, 1, "exactly one warn line for the replacement case");

    // PHASE 3 — the socket is present AT SETUP: it attaches immediately (the
    // non-late path still works).
    const res3 = fakeFeedResponse();
    responses.push(res3);
    const notes3 = [];
    const socketAtSetup = new EventEmitter();
    res3.socket = socketAtSetup;
    handleFeed(
      { headers: { "x-fathom-embed": EMBED_PROTOCOL_VERSION } },
      res3,
      dir,
      core,
      new URLSearchParams("space_id=page%3Aalpha"),
      { feedPollMs: 50, heartbeatMs: 50 },
      new Set(),
      { note: (kind) => notes3.push(kind), warnError: () => {} },
    );
    socketAtSetup.emit("error", new Error("ECONNRESET"));
    assert.deepEqual(notes3, ["errored"], "a socket present at setup attaches immediately");
  } finally {
    // Force teardown of every fixture response so no feed timer can outlive
    // the test (cleanup is idempotent).
    for (const res of responses) res.emit("close");
  }
});

// --- review-f6e3dbd8392ae9b4: the bind self-report is honest --------------------------

test("describeBindAddress reports the ACTUAL bind honestly: TCP loopback, IPv6, pipe/Unix and null never claim a false TCP URL (R4-bind-selfreport-fallback-mislabels)", async () => {
  const { describeBindAddress } = await import("../server.mjs");
  // The normal loopback bind: the http URL the probe's lsof-absent fallback
  // verifies.
  assert.equal(
    describeBindAddress({ address: "127.0.0.1", family: "IPv4", port: 4174 }),
    "http://127.0.0.1:4174",
  );
  // An IPv6 literal keeps its brackets.
  assert.equal(
    describeBindAddress({ address: "::1", family: "IPv6", port: 4174 }),
    "http://[::1]:4174",
  );
  // A pipe/Unix address (server.address() returns the PATH string): reported
  // as a pipe, never as a TCP URL.
  assert.equal(describeBindAddress("/tmp/fathom-embed.sock"), "unix pipe /tmp/fathom-embed.sock");
  // No address (not listening / closed): "unknown", never a loopback claim.
  assert.equal(describeBindAddress(null), "unknown");
  assert.equal(describeBindAddress(undefined), "unknown");
});