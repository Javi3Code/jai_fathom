/**
 * FATHOM embed bridge — contract tests (odd/tasks/fathom-embed-bridge.md T1, S3).
 *
 * node:test suite for the embed HTTP bridge (embed/server.mjs) against temp
 * scenes directories built with the core library itself (no fixtures):
 * handshake version negotiation (match / mismatch / missing), the SSE scene
 * change feed (emission on a scene change, heartbeat, clean teardown), the
 * record-only proposal flow (create -> decide leaves the scene byte-identical
 * and the ledger durable), the scene read route, and the loopback Host/Origin
 * guard (403 forbidden_host).
 *
 * Run under tsx (the bridge loads core/src through tsx, no build step):
 *
 *   core/node_modules/.bin/tsx --test embed/test/embed-bridge.test.mjs   (repo root)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as nodeHttpRequest } from "node:http";

import {
  loadCore,
  createServer,
  resolveScenesDir,
  resolveLedgerPath,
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