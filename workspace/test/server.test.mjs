/**
 * FATHOM workspace bridge — endpoint tests (odd/tasks/fathom-visual-workspace-v1.md T3).
 *
 * node:test suite for the read-only HTTP bridge (workspace/server.mjs) against
 * temp scenes directories built with the core library itself (no fixtures):
 * health, spaces (board present / scene-file fallback / corrupt board),
 * validated scene get, typed error mapping (404 scene_not_found, 400
 * invalid_input), the read-only guarantee (no write endpoint exists), and the
 * static viewer surface.
 *
 * Run under tsx (the bridge loads core/src through tsx, no build step):
 *
 *   core/node_modules/.bin/tsx --test workspace/test/server.test.mjs   (repo root)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { request as nodeHttpRequest } from "node:http";

import { loadCore, createServer, resolveScenesDir, resolveLedgerPath } from "../server.mjs";

/** Temp dirs created by this suite (removed in after()). */
const tempDirs = [];

function makeTempScenesDir() {
  const dir = mkdtempSync(join(tmpdir(), "fathom-workspace-test-"));
  tempDirs.push(dir);
  return dir;
}

/**
 * Start the bridge on an ephemeral port against scenesDir; return { base, close }.
 * Every bridge gets an ISOLATED ledger file (a fresh temp dir) unless the test
 * passes an explicit `ledgerPath` (the durability tests reuse one path across
 * two server instances to simulate a restart) — the ledger never lands in the
 * scenes dir, so the record-only listings stay unaffected.
 */
async function startBridge(scenesDir, core, options = {}) {
  const { ledgerPath = join(makeTempScenesDir(), "proposal-ledger.json"), ...rest } = options;
  const server = createServer({ scenesDir, core, ledgerPath, ...rest });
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
 * Raw HTTP GET over node:http so a test can set the Host/Origin headers
 * (the fetch API forbids setting them). Returns { status, body }.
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
 * Raw HTTP POST with a JSON body over node:http (the write-path surface).
 * `body` is JSON-stringified unless it is already a string (raw-body cases).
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

/** Register a primary space on the workspace board (board.json present). */
function storeBoardWithSpace(core, scenesDir, spaceId, title) {
  storeScene(core, scenesDir, spaceId);
  const current = existsSync(join(scenesDir, "board.json"))
    ? core.getBoard(scenesDir)
    : core.createBoard();
  const board = core.createPrimarySpace(current, { space_id: spaceId, title });
  core.saveBoard(scenesDir, board);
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

// --- scenes-dir resolution (mirrors the MCP server) -------------------------

test("resolveScenesDir: FATHOM_SCENES_DIR env wins, then ./scenes fallback", () => {
  assert.equal(resolveScenesDir({ FATHOM_SCENES_DIR: "/tmp/custom" }), "/tmp/custom");
  assert.equal(resolveScenesDir({}), "./scenes");
});

test("resolveScenesDir: an explicitly empty FATHOM_SCENES_DIR falls back to ./scenes (no throw)", () => {
  // S6: the empty-string boundary must not diverge from the documented default.
  let result;
  assert.doesNotThrow(() => {
    result = resolveScenesDir({ FATHOM_SCENES_DIR: "" });
  });
  assert.equal(result, "./scenes");
});

test("resolveLedgerPath: FATHOM_LEDGER_PATH env wins, then the ./workspace default (same order as scenesDir)", () => {
  assert.equal(resolveLedgerPath({ FATHOM_LEDGER_PATH: "/tmp/custom-ledger.json" }), "/tmp/custom-ledger.json");
  assert.equal(resolveLedgerPath({}), "./workspace/proposal-ledger.json");
  // The empty-string boundary falls back to the default (the truthy check).
  assert.equal(resolveLedgerPath({ FATHOM_LEDGER_PATH: "" }), "./workspace/proposal-ledger.json");
});

// --- /api/health -------------------------------------------------------------

test("GET /api/health returns { ok: true }", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  } finally {
    await bridge.close();
  }
});

// --- /api/spaces: board present ----------------------------------------------

test("GET /api/spaces lists the board spaces when board.json exists", async () => {
  const dir = makeTempScenesDir();
  storeBoardWithSpace(core, dir, "page:alpha", "Alpha space");
  storeBoardWithSpace(core, dir, "page:beta", "Beta space");
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/spaces`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.spaces, [
      { space_id: "page:alpha", title: "Alpha space", kind: "primary" },
      { space_id: "page:beta", title: "Beta space", kind: "primary" },
    ]);
  } finally {
    await bridge.close();
  }
});

// --- /api/spaces: scene-file fallback (no board) ------------------------------

test("GET /api/spaces falls back to scene files when no board exists", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  storeScene(core, dir, "xspace:gamma");
  // Non-scene documents and lock files must be excluded from the listing.
  writeFileSync(join(dir, "command-log.json"), "[]\n");
  writeFileSync(join(dir, "version-snapshots.json"), "{}\n");
  writeFileSync(join(dir, `${encodeURIComponent("page:alpha")}.json.lock`), "");
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/spaces`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.spaces, [
      { space_id: "page:alpha", kind: "primary" },
      { space_id: "xspace:gamma", kind: "exploration" },
    ]);
  } finally {
    await bridge.close();
  }
});

test("GET /api/spaces degrades to an empty list when the scenes dir is missing", async () => {
  const dir = join(makeTempScenesDir(), "does-not-exist");
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/spaces`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { spaces: [] });
  } finally {
    await bridge.close();
  }
});

test("GET /api/spaces never crashes on a corrupt board (degrades to the file listing)", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  writeFileSync(join(dir, "board.json"), "{ this is not json");
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/spaces`);
    assert.equal(res.status, 200);
    const body = await res.json();
    // The corrupt board is ignored; the scene-file fallback still lists the scene.
    assert.deepEqual(body.spaces, [{ space_id: "page:alpha", kind: "primary" }]);
  } finally {
    await bridge.close();
  }
});

// --- /api/scenes/:id ----------------------------------------------------------

test("GET /api/scenes/:id returns the validated scene JSON", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/scenes/${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.space_id, "page:alpha");
    assert.equal(body.schema_version, "0.7.0");
    assert.equal(body.semantic_layer.nodes.length, 1);
    assert.equal(body.semantic_layer.nodes[0].title, "first node");
  } finally {
    await bridge.close();
  }
});

test("GET /api/scenes/:id unknown id -> 404 with the typed code scene_not_found", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/scenes/${encodeURIComponent("page:ghost")}`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error.code, "scene_not_found");
    assert.ok(typeof body.error.message === "string" && body.error.message.length > 0);
  } finally {
    await bridge.close();
  }
});

test("GET /api/scenes/:id invalid grammar -> 400 with the typed code invalid_input", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    for (const bad of ["not-valid", "page:", "xspace:", "PAGE:upper", "page:a b"]) {
      const res = await fetch(`${bridge.base}/api/scenes/${encodeURIComponent(bad)}`);
      assert.equal(res.status, 400, `expected 400 for '${bad}', got ${res.status}`);
      const body = await res.json();
      assert.equal(body.error.code, "invalid_input", `expected invalid_input for '${bad}'`);
    }
  } finally {
    await bridge.close();
  }
});

test("error bodies never leak a stack trace or an absolute host path", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/scenes/${encodeURIComponent("page:ghost")}`);
    const text = await res.text();
    assert.ok(!text.includes("stack"), "body must not contain a stack field");
    assert.ok(!/\n\s+at /.test(text), "body must not contain stack frames");
    assert.ok(!text.includes(dir), "body must not leak the absolute scenes dir");
  } finally {
    await bridge.close();
  }
});

// --- S3: Host/Origin validation (the DNS-rebinding guard) ---------------------

test("GET with a non-loopback Host header is rejected with 403 forbidden_host and no data", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "secret scene content");
  const bridge = await startBridge(dir, core);
  try {
    for (const host of ["evil.example", "evil.example:8080", "attacker.localhost"] ) {
      const res = await rawGet(bridge.port, "/api/health", { Host: host });
      assert.equal(res.status, 403, `Host '${host}' must be rejected, got ${res.status}`);
      const body = JSON.parse(res.body);
      assert.equal(body.error.code, "forbidden_host", `Host '${host}' must carry the typed code`);
      assert.ok(!res.body.includes("secret scene content"), `Host '${host}': no scene data may leak`);
    }
    // The scene endpoint is equally protected: no scene JSON for a rebinding Host.
    const res = await rawGet(bridge.port, `/api/scenes/${encodeURIComponent("page:alpha")}`, {
      Host: "evil.example",
    });
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).error.code, "forbidden_host");
    assert.ok(!res.body.includes("secret scene content"));
  } finally {
    await bridge.close();
  }
});

test("GET with a non-loopback Origin is rejected with 403 forbidden_host", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    for (const origin of ["http://evil.example", "http://evil.example:8080", "null", "https://localhost.evil.example"]) {
      const res = await rawGet(bridge.port, "/api/spaces", { Origin: origin });
      assert.equal(res.status, 403, `Origin '${origin}' must be rejected, got ${res.status}`);
      assert.equal(JSON.parse(res.body).error.code, "forbidden_host", `Origin '${origin}'`);
      assert.ok(!res.body.includes("page:alpha"), `Origin '${origin}': no scene data may leak`);
    }
    // A normal loopback request (no Origin header, loopback Host) still works.
    const res = await fetch(`${bridge.base}/api/spaces`);
    assert.equal(res.status, 200);
    assert.ok((await res.text()).includes("page:alpha"));
  } finally {
    await bridge.close();
  }
});

test("GET with a loopback Host and loopback Origin is accepted", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    for (const host of [
      `127.0.0.1:${bridge.port}`,
      `localhost:${bridge.port}`,
      "127.0.0.1",
      "localhost",
      "[::1]:80",
    ]) {
      const res = await rawGet(bridge.port, "/api/health", { Host: host });
      assert.equal(res.status, 200, `Host '${host}' must be accepted, got ${res.status}`);
    }
    for (const origin of [
      `http://127.0.0.1:${bridge.port}`,
      "http://localhost:1234",
      "http://[::1]:4173",
    ]) {
      const res = await rawGet(bridge.port, "/api/health", { Origin: origin });
      assert.equal(res.status, 200, `Origin '${origin}' must be accepted, got ${res.status}`);
    }
  } finally {
    await bridge.close();
  }
});

// --- S5: the 422/500 typed-error mapping (driven through the public endpoint) --

test("GET /api/scenes/:id typed domain failure (integrity) -> 422 with the typed code, no stack, no host path", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  // Tamper the stored scene: a schema-valid edge whose target does not exist.
  // The core's referential integrity rejects it with the typed code
  // dangling_reference — a typed NON-grammar domain failure (S5).
  const stored = JSON.parse(readFileSync(sceneFile, "utf8"));
  stored.semantic_layer.edges.push({
    id: "el:dangling-edge",
    category: "edges",
    semantic_type: "relation",
    title: "dangling edge",
    provenance: { kind: "human", origin: "test" },
    created_at: new Date().toISOString(),
    source: stored.semantic_layer.nodes[0].id,
    target: "el:does-not-exist",
  });
  writeFileSync(sceneFile, JSON.stringify(stored, null, 2));
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/scenes/${encodeURIComponent("page:alpha")}`);
    const text = await res.text();
    assert.equal(res.status, 422, `expected 422 for a typed domain failure, got ${res.status}`);
    const body = JSON.parse(text);
    assert.equal(body.error.code, "dangling_reference");
    assert.ok(!text.includes("stack"), "body must not contain a stack field");
    assert.ok(!/\n\s+at /.test(text), "body must not contain stack frames");
    assert.ok(!text.includes(dir), "body must not leak the absolute scenes dir");
  } finally {
    await bridge.close();
  }
});

test("typed domain failure messages are scrubbed of ANY absolute host path shape (S4)", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    // Every real core failure path through getScene is typed, so the scrub on
    // the 422 path is driven with a controlled core whose typed failure
    // message carries host-path shapes the exact scenes-dir replacement
    // would miss: another absolute path, a file:// URL, and the scenes
    // dir's parent.
    const otherPath = "/Users/someone/private/scenes/secret.json";
    const fakeCore = {
      ...core,
      getScene: () => {
        throw new core.FathomError(
          `cannot read ${otherPath} (see file://${otherPath}) near ${dirname(dir)}`,
          "integrity",
        );
      },
    };
    const fakeBridge = await startBridge(dir, fakeCore);
    try {
      const res = await fetch(`${fakeBridge.base}/api/scenes/${encodeURIComponent("page:alpha")}`);
      const text = await res.text();
      assert.equal(res.status, 422);
      const body = JSON.parse(text);
      assert.equal(body.error.code, "integrity");
      assert.ok(!text.includes(otherPath), "a foreign absolute path must be scrubbed");
      assert.ok(!text.includes("file://"), "a file:// URL must be scrubbed");
      assert.ok(!text.includes(dir), "the scenes dir must be scrubbed");
      assert.ok(!text.includes(dirname(dir)), "the scenes dir parent must be scrubbed");
      assert.ok(body.error.message.includes("cannot read"), "legitimate message text must survive");
      assert.ok(!/\n\s+at /.test(text), "body must not contain stack frames");
    } finally {
      await fakeBridge.close();
    }
  } finally {
    await bridge.close();
  }
});

test("unknown (non-typed) failure -> 500 internal with no stack trace or host path", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    // Every real core failure path through getScene is typed (FathomError),
    // so the 500 mapping is driven with a controlled core that throws a
    // plain Error — the bridge's unknown-failure branch (S5).
    const fakeCore = {
      ...core,
      getScene: () => {
        throw new Error("unexpected TypeError reading /Users/someone/private/thing.json");
      },
    };
    const fakeBridge = await startBridge(dir, fakeCore);
    try {
      const res = await fetch(`${fakeBridge.base}/api/scenes/${encodeURIComponent("page:alpha")}`);
      const text = await res.text();
      assert.equal(res.status, 500);
      const body = JSON.parse(text);
      assert.equal(body.error.code, "internal");
      assert.ok(!text.includes("stack"), "body must not contain a stack field");
      assert.ok(!/\n\s+at /.test(text), "body must not contain stack frames");
      assert.ok(!text.includes("/Users/someone"), "body must not leak a host path");
      assert.ok(!text.includes(dir), "body must not leak the scenes dir");
      assert.ok(!text.includes("TypeError"), "body must not leak the underlying error message");
    } finally {
      await fakeBridge.close();
    }
  } finally {
    await bridge.close();
  }
});

// --- write path: proposals (ADR 0005 — record-only, never a scene write) ------

test("POST /api/proposals creates a pending proposal and leaves the scene file byte-identical", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "proposed node" } },
      preview: "Add a 'proposed node' concept",
    });
    assert.equal(res.status, 201, `expected 201, got ${res.status}: ${res.body}`);
    const body = JSON.parse(res.body);
    assert.match(body.proposal_id, /^prp:/);
    assert.equal(body.status, "pending");
    assert.deepEqual(Object.keys(body).sort(), ["proposal_id", "status"]);
    // The scene file is byte-identical and no new document appeared: the
    // proposal is record-only (ADR 0005 / S2) — the HTTP write path never
    // mutates the scene or the store.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear");
    // The scene stays proposal-free on read: the pending proposal is recorded
    // by the bridge, never appended to the stored scene.
    const sceneRes = await fetch(`${bridge.base}/api/scenes/${encodeURIComponent("page:alpha")}`);
    assert.equal(sceneRes.status, 200);
    const scene = await sceneRes.json();
    assert.equal(scene.semantic_layer.agent_actions.length, 0);
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals with an unknown space -> 404 scene_not_found, nothing written", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:ghost",
      actor: "agent:test-harness",
      change_kind: "create",
      preview: "ghost proposal",
    });
    assert.equal(res.status, 404);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, "scene_not_found");
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals bad bodies -> 400 invalid_input", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    const cases = [
      ["not json at all", "malformed JSON"],
      [[1, 2, 3], "array body"],
      [{ actor: "agent:x", change_kind: "create", preview: "p" }, "missing space_id"],
      [{ space_id: "not-valid", actor: "agent:x", change_kind: "create", preview: "p" }, "bad space_id grammar"],
      [{ space_id: "page:alpha", actor: "", change_kind: "create", preview: "p" }, "empty actor"],
      [{ space_id: "page:alpha", actor: "agent:x", change_kind: "nonsense", preview: "p" }, "bad change_kind"],
      [{ space_id: "page:alpha", actor: "agent:x", change_kind: "create", preview: "p", payload: "not-an-object" }, "bad payload"],
    ];
    for (const [body, label] of cases) {
      const res = await rawPost(bridge.port, "/api/proposals", body);
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status}`);
      const parsed = JSON.parse(res.body);
      assert.equal(parsed.error.code, "invalid_input", `${label}: expected invalid_input`);
      assert.ok(typeof parsed.error.message === "string" && parsed.error.message.length > 0, `${label}: message`);
    }
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals/:id/decide records the outcome and returns the decided proposal", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "proposed node" } },
      preview: "Add a 'proposed node' concept",
    });
    assert.equal(created.status, 201);
    const { proposal_id } = JSON.parse(created.body);

    const res = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "rejected",
      actor: "human:javi",
    });
    assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.body}`);
    const decided = JSON.parse(res.body);
    assert.equal(decided.proposal_id, proposal_id);
    assert.equal(decided.state, "rejected");
    assert.equal(decided.category, "agent_actions");
    assert.equal(decided.semantic_type, "proposal");
    assert.equal(decided.change_kind, "create");
    assert.ok(decided.decision, "the decision record must be present");
    assert.equal(decided.decision.outcome, "rejected");
    assert.equal(decided.decision.actor, "human:javi");
    assert.match(decided.decision.decision_id, /^dec:/);
    assert.equal(decided.decision.proposal_id, proposal_id);
    // The decision is recorded by the bridge; the scene file stays untouched.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after decide");

    // A second decide on the same proposal is rejected: 409 already_decided.
    const again = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "accepted",
      actor: "human:javi",
    });
    assert.equal(again.status, 409);
    assert.equal(JSON.parse(again.body).error.code, "already_decided");
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must stay byte-identical");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals/:id/decide accepted records the decision without touching the scene", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      // The create payload's input carries the provenance and the stable key
      // addElement requires at apply time (the domain owns the payload
      // requirements; A2 is free — the stored scene's node is A1).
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
    assert.equal(created.status, 201);
    const { proposal_id } = JSON.parse(created.body);

    const res = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "accepted",
      actor: "human:javi",
    });
    assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.body}`);
    const decided = JSON.parse(res.body);
    assert.equal(decided.state, "accepted");
    assert.equal(decided.decision.outcome, "accepted");
    assert.equal(decided.decision.actor, "human:javi");
    // The bridge records the decision; applying it to the scene is out of
    // scope for the bridge write path (the scene file stays byte-identical).
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals/:id/decide unknown proposal id -> 404 not_found", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    for (const id of [
      "prp:00000000-0000-4000-8000-000000000000",
      "not-a-proposal-id",
    ]) {
      const res = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(id)}/decide`, {
        outcome: "rejected",
        actor: "human:javi",
      });
      assert.equal(res.status, 404, `id '${id}': expected 404, got ${res.status}`);
      assert.equal(JSON.parse(res.body).error.code, "not_found", `id '${id}'`);
    }
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals/:id/decide bad outcome or missing actor -> 400 invalid_input", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      preview: "p",
    });
    assert.equal(created.status, 201);
    const { proposal_id } = JSON.parse(created.body);

    for (const body of [
      { outcome: "maybe" },
      { outcome: "ACCEPTED" },
      { outcome: "rejected", actor: "" },
      { outcome: "rejected" },
      "not json",
    ]) {
      const res = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, body);
      assert.equal(res.status, 400, `${JSON.stringify(body)}: expected 400, got ${res.status}`);
      assert.equal(JSON.parse(res.body).error.code, "invalid_input", JSON.stringify(body));
    }
    // The proposal stays pending after the rejected decisions.
    const ok = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "rejected",
      actor: "human:javi",
    });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).state, "rejected");
  } finally {
    await bridge.close();
  }
});

test("write endpoints stay behind the loopback guard: non-loopback Host -> 403 forbidden_host", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawPost(
      bridge.port,
      "/api/proposals",
      { space_id: "page:alpha", actor: "agent:x", change_kind: "create", preview: "p" },
      { Host: "evil.example" },
    );
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).error.code, "forbidden_host");
    assert.equal(readFileSync(sceneFile, "utf8"), before, "no write may happen for a rebinding Host");
  } finally {
    await bridge.close();
  }
});

test("POST to GET-only routes is still 405 method_not_allowed", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    for (const path of [
      "/api/health",
      "/api/spaces",
      `/api/scenes/${encodeURIComponent("page:alpha")}`,
      "/api/proposals/prp:00000000-0000-4000-8000-000000000000",
    ]) {
      const res = await rawPost(bridge.port, path, {});
      assert.equal(res.status, 405, `POST ${path}: expected 405, got ${res.status}`);
      assert.equal(JSON.parse(res.body).error.code, "method_not_allowed", `POST ${path}`);
    }
    // PUT/DELETE on the write routes are equally rejected (POST-only).
    for (const [method, path] of [
      ["PUT", "/api/proposals"],
      ["DELETE", "/api/proposals"],
      ["PUT", `/api/proposals/prp:00000000-0000-4000-8000-000000000000/decide`],
    ]) {
      const res = await new Promise((resolve, reject) => {
        const req = nodeHttpRequest(
          { host: "127.0.0.1", port: bridge.port, path, method, headers: { "content-length": 0 } },
          (r) => {
            let b = "";
            r.setEncoding("utf8");
            r.on("data", (c) => b += c);
            r.on("end", () => resolve({ status: r.statusCode, body: b }));
          },
        );
        req.on("error", reject);
        req.end();
      });
      assert.equal(res.status, 405, `${method} ${path}: expected 405, got ${res.status}`);
    }
  } finally {
    await bridge.close();
  }
});

// --- read path: the proposal ledger listing (UX increment 1, fathom-ux-workspace T1) ---
//
// GET /api/proposals?space_id=… exposes the bridge ledger READ-ONLY so the
// viewer can render pending proposals as ghosts on the canvas. It is a pure
// listing of the in-memory records: no scene read, no write, the scene file
// stays byte-identical (ADR 0005).

test("GET /api/proposals lists the pending ledger entries for a space, scene byte-identical", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "proposed node" } },
      preview: "Add a 'proposed node' concept",
    });
    assert.equal(created.status, 201);
    const { proposal_id } = JSON.parse(created.body);

    const res = await fetch(`${bridge.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200, `expected 200, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.space_id, "page:alpha");
    assert.ok(Array.isArray(body.proposals), "proposals must be an array");
    assert.equal(body.proposals.length, 1);
    const entry = body.proposals[0];
    assert.equal(entry.proposal_id, proposal_id);
    assert.equal(entry.state, "pending");
    assert.equal(entry.change_kind, "create");
    assert.equal(entry.preview, "Add a 'proposed node' concept");
    assert.equal(entry.origin, "agent:test-harness");
    assert.deepEqual(entry.payload, {
      category: "nodes",
      input: { semantic_type: "concept", title: "proposed node" },
    });
    // The listing is READ-ONLY: the scene file is byte-identical and no new
    // document appeared (ADR 0005 — the GET never touches the scene or store).
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after the GET");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear");
  } finally {
    await bridge.close();
  }
});

test("GET /api/proposals lists decided entries with their terminal state", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    const first = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha", actor: "agent:x", change_kind: "create", preview: "first",
    });
    assert.equal(first.status, 201);
    const second = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha", actor: "agent:x", change_kind: "create", preview: "second",
    });
    assert.equal(second.status, 201);
    const decided = await rawPost(
      bridge.port,
      `/api/proposals/${encodeURIComponent(JSON.parse(first.body).proposal_id)}/decide`,
      { outcome: "rejected", actor: "human:javi" },
    );
    assert.equal(decided.status, 200);

    const res = await fetch(`${bridge.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.proposals.length, 2);
    const byId = new Map(body.proposals.map((p) => [p.proposal_id, p]));
    assert.equal(byId.get(JSON.parse(first.body).proposal_id).state, "rejected");
    assert.equal(byId.get(JSON.parse(second.body).proposal_id).state, "pending");
  } finally {
    await bridge.close();
  }
});

test("GET /api/proposals: unknown space -> empty list; missing/bad space_id -> 400 invalid_input", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    // A valid space with no ledger entries lists empty (the ledger is the
    // only record; an unknown space simply has none).
    const empty = await fetch(`${bridge.base}/api/proposals?space_id=${encodeURIComponent("xspace:ghost")}`);
    assert.equal(empty.status, 200);
    const emptyBody = await empty.json();
    assert.deepEqual(emptyBody.proposals, []);

    // The space_id query parameter is required and grammar-checked.
    for (const path of [
      "/api/proposals",
      "/api/proposals?space_id=not-valid",
      "/api/proposals?space_id=",
    ]) {
      const res = await fetch(`${bridge.base}${path}`);
      assert.equal(res.status, 400, `${path}: expected 400, got ${res.status}`);
      const parsed = JSON.parse(await res.text());
      assert.equal(parsed.error.code, "invalid_input", path);
    }
  } finally {
    await bridge.close();
  }
});

test("GET /api/proposals stays behind the loopback guard: non-loopback Host -> 403 forbidden_host", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha", actor: "agent:x", change_kind: "create", preview: "secret preview",
    });
    assert.equal(created.status, 201);
    const res = await rawGet(
      bridge.port,
      `/api/proposals?space_id=${encodeURIComponent("page:alpha")}`,
      { Host: "evil.example" },
    );
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).error.code, "forbidden_host");
    assert.ok(!res.body.includes("secret preview"), "no ledger data may leak to a rebinding Host");
  } finally {
    await bridge.close();
  }
});

// --- UX increment 2 (fathom-ux-workspace T1 inc 2): candidate sets + modify -----
//
// A proposal may carry a candidate set (core `variants`, 2..5 entries); the
// decide endpoint forwards `selected_variant` (required for accepted/modified
// on a variants proposal) and `patch` (for a modified decision). The bridge
// stays record-only: the scene file is byte-identical throughout (ADR 0005).

/** A valid 2-entry candidate set for a create proposal on a stored A1 scene. */
function candidateVariants() {
  return [
    {
      variant_id: "var:a",
      label: "Concisa",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "idea — concisa",
          provenance: { kind: "agent", origin: "test" },
          key: "A2",
        },
      },
    },
    {
      variant_id: "var:b",
      label: "Extendida",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "concept",
          title: "idea — extendida",
          provenance: { kind: "agent", origin: "test" },
          key: "A3",
        },
      },
    },
  ];
}

test("POST /api/proposals with variants records the candidate set; GET /api/proposals lists the variants", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    const variants = candidateVariants();
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      preview: "Add an 'idea' concept",
      variants,
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const { proposal_id } = JSON.parse(created.body);

    const res = await fetch(`${bridge.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.proposals.length, 1);
    const entry = body.proposals[0];
    assert.equal(entry.proposal_id, proposal_id);
    assert.equal(entry.state, "pending");
    assert.deepEqual(entry.variants, variants, "the candidate set must be listed verbatim");
    // Record-only (ADR 0005): the scene file is byte-identical, no new document.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals bad variants -> 400 invalid_input (core grammar: 2..5 unique entries)", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    const one = candidateVariants().slice(0, 1);
    const dup = [
      { variant_id: "var:x", label: "X", payload: { category: "nodes", input: { semantic_type: "concept", title: "x" } } },
      { variant_id: "var:x", label: "Y", payload: { category: "nodes", input: { semantic_type: "concept", title: "y" } } },
    ];
    for (const [variants, label] of [
      ["not-an-array", "non-array variants"],
      [one, "single-entry candidate set"],
      [dup, "duplicate variant_id"],
    ]) {
      const res = await rawPost(bridge.port, "/api/proposals", {
        space_id: "page:alpha",
        actor: "agent:test-harness",
        change_kind: "create",
        preview: "p",
        variants,
      });
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status}`);
      assert.equal(JSON.parse(res.body).error.code, "invalid_input", `${label}: expected invalid_input`);
    }
  } finally {
    await bridge.close();
  }
});

test("decide with a valid selected_variant is accepted and recorded (scene byte-identical)", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    const variants = candidateVariants();
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      preview: "Add an 'idea' concept",
      variants,
    });
    assert.equal(created.status, 201);
    const { proposal_id } = JSON.parse(created.body);

    const res = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "accepted",
      actor: "human:javi",
      selected_variant: "var:b",
    });
    assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.body}`);
    const decided = JSON.parse(res.body);
    assert.equal(decided.state, "accepted");
    assert.equal(decided.decision.outcome, "accepted");
    assert.equal(decided.decision.selected_variant, "var:b", "the decision must record the selected candidate");
    assert.deepEqual(decided.decision.rejected_variants, [{ variant_id: "var:a", label: "Concisa" }]);
    // The selected variant's payload is the applied payload; the candidate
    // set is discarded with the decision (core ADR 0014 behavior).
    assert.deepEqual(decided.payload, variants[1].payload);
    assert.equal(decided.variants, undefined, "the candidate set must be discarded with the decision");
    // Record-only (ADR 0005): the scene file stays byte-identical.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after decide");
  } finally {
    await bridge.close();
  }
});

test("decide with an INVALID selected_variant -> 400 invalid_input; the proposal stays pending", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      preview: "Add an 'idea' concept",
      variants: candidateVariants(),
    });
    assert.equal(created.status, 201);
    const { proposal_id } = JSON.parse(created.body);

    const res = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "accepted",
      actor: "human:javi",
      selected_variant: "var:zzz",
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${res.body}`);
    assert.equal(JSON.parse(res.body).error.code, "invalid_input");
    // The failed decision changed nothing: the proposal is still pending and
    // the scene file is byte-identical.
    const listing = await fetch(`${bridge.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    const listed = await listing.json();
    assert.equal(listed.proposals[0].state, "pending", "a rejected decision must leave the proposal pending");
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
    // A valid decision afterwards still works.
    const ok = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "accepted",
      actor: "human:javi",
      selected_variant: "var:a",
    });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).state, "accepted");
  } finally {
    await bridge.close();
  }
});

test("decide accepted on a variants proposal WITHOUT selected_variant -> 400 invalid_input", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      preview: "Add an 'idea' concept",
      variants: candidateVariants(),
    });
    assert.equal(created.status, 201);
    const { proposal_id } = JSON.parse(created.body);
    const res = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "accepted",
      actor: "human:javi",
    });
    assert.equal(res.status, 400, `expected 400, got ${res.status}: ${res.body}`);
    assert.equal(JSON.parse(res.body).error.code, "invalid_input");
  } finally {
    await bridge.close();
  }
});

test("decide modified with a patch is recorded; a non-object patch -> 400 invalid_input", async () => {
  const dir = makeTempScenesDir();
  const scene = storeScene(core, dir, "page:alpha", "first node");
  const elementId = scene.semantic_layer.nodes[0].id;
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "modify",
      payload: { element_id: elementId, patch: { title: "old title" } },
      preview: "Retitle the first node",
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const { proposal_id } = JSON.parse(created.body);

    // A non-object patch is a typed invalid_input failure.
    const bad = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "modified",
      actor: "human:javi",
      patch: "not-an-object",
    });
    assert.equal(bad.status, 400, `expected 400 for a non-object patch, got ${bad.status}`);
    assert.equal(JSON.parse(bad.body).error.code, "invalid_input");

    // A valid modified decision with a patch is recorded.
    const res = await rawPost(bridge.port, `/api/proposals/${encodeURIComponent(proposal_id)}/decide`, {
      outcome: "modified",
      actor: "human:javi",
      patch: { title: "new title" },
    });
    assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.body}`);
    const decided = JSON.parse(res.body);
    assert.equal(decided.state, "modified");
    assert.equal(decided.decision.outcome, "modified");
    assert.equal(decided.decision.actor, "human:javi");
    // Record-only (ADR 0005): the scene file stays byte-identical.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after decide");
  } finally {
    await bridge.close();
  }
});

// --- UX increment 3 (fathom-ux-workspace T1 inc 3): human-authored editing ----
//
// The viewer's inspector and prompt bar propose REAL edits as proposals: the
// core grammar's editing kinds are `modify` (update label/content) and
// `discard` (remove) — there is no `update`/`remove` change_kind (the core
// CHANGE_KINDS stay the frozen authority; "update"/"remove" are invalid).
// handlePropose forwards the optional `target` (the edited element id) and
// requires payload.element_id for the editing kinds. Record-only throughout:
// the scene file stays byte-identical (ADR 0005).

test("POST /api/proposals change_kind=modify with target + payload is accepted and listed; scene byte-identical", async () => {
  const dir = makeTempScenesDir();
  const scene = storeScene(core, dir, "page:alpha", "first node");
  const elementId = scene.semantic_layer.nodes[0].id;
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "human:viewer",
      change_kind: "modify",
      target: elementId,
      payload: { element_id: elementId, patch: { title: "edited label" } },
      preview: "Editar «first node»",
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const { proposal_id } = JSON.parse(created.body);
    assert.equal(JSON.parse(created.body).status, "pending");

    const res = await fetch(`${bridge.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.proposals.length, 1);
    const entry = body.proposals[0];
    assert.equal(entry.proposal_id, proposal_id);
    assert.equal(entry.state, "pending");
    assert.equal(entry.change_kind, "modify");
    assert.equal(entry.target, elementId, "the forwarded target must be the edited element id");
    assert.deepEqual(entry.payload, { element_id: elementId, patch: { title: "edited label" } });
    assert.equal(entry.preview, "Editar «first node»");
    assert.equal(entry.origin, "human:viewer");
    // Record-only (ADR 0005): the scene file is byte-identical, no new document.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals change_kind=discard with target + payload is accepted and listed; scene byte-identical", async () => {
  const dir = makeTempScenesDir();
  const scene = storeScene(core, dir, "page:alpha", "first node");
  const elementId = scene.semantic_layer.nodes[0].id;
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "human:viewer",
      change_kind: "discard",
      target: elementId,
      payload: { element_id: elementId },
      preview: "Eliminar «first node»",
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const { proposal_id } = JSON.parse(created.body);

    const res = await fetch(`${bridge.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.proposals.length, 1);
    const entry = body.proposals[0];
    assert.equal(entry.proposal_id, proposal_id);
    assert.equal(entry.change_kind, "discard");
    assert.equal(entry.target, elementId, "the forwarded target must be the removed element id");
    assert.deepEqual(entry.payload, { element_id: elementId });
    // Record-only (ADR 0005): the scene file is byte-identical, no new document.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals with a real create payload (label/type/content) is accepted and listed", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    const created = await rawPost(bridge.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "human:viewer",
      change_kind: "create",
      preview: "task: arreglar el login",
      payload: {
        category: "nodes",
        input: {
          semantic_type: "task",
          title: "arreglar el login",
          provenance: { kind: "human", origin: "workspace-viewer" },
          key: "A2",
        },
      },
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    const res = await fetch(`${bridge.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.proposals.length, 1);
    assert.equal(body.proposals[0].change_kind, "create");
    assert.deepEqual(body.proposals[0].payload.input.semantic_type, "task");
    assert.equal(body.proposals[0].payload.input.title, "arreglar el login");
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals bad change_kind (update/remove are NOT core kinds) -> 400 invalid_input", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    for (const kind of ["update", "remove", "edit", "delete"]) {
      const res = await rawPost(bridge.port, "/api/proposals", {
        space_id: "page:alpha",
        actor: "human:viewer",
        change_kind: kind,
        preview: "p",
      });
      assert.equal(res.status, 400, `change_kind '${kind}': expected 400, got ${res.status}`);
      assert.equal(JSON.parse(res.body).error.code, "invalid_input", `change_kind '${kind}'`);
    }
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals modify/discard without payload.element_id -> 400 invalid_input (missing target)", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    const cases = [
      [{ space_id: "page:alpha", actor: "human:viewer", change_kind: "modify", preview: "p" }, "modify without payload"],
      [{ space_id: "page:alpha", actor: "human:viewer", change_kind: "modify", payload: { patch: { title: "x" } }, preview: "p" }, "modify without element_id"],
      [{ space_id: "page:alpha", actor: "human:viewer", change_kind: "modify", payload: { element_id: "", patch: { title: "x" } }, preview: "p" }, "modify with empty element_id"],
      [{ space_id: "page:alpha", actor: "human:viewer", change_kind: "discard", preview: "p" }, "discard without payload"],
      [{ space_id: "page:alpha", actor: "human:viewer", change_kind: "discard", payload: {}, preview: "p" }, "discard without element_id"],
    ];
    for (const [body, label] of cases) {
      const res = await rawPost(bridge.port, "/api/proposals", body);
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status}: ${res.body}`);
      assert.equal(JSON.parse(res.body).error.code, "invalid_input", `${label}: expected invalid_input`);
    }
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
  } finally {
    await bridge.close();
  }
});

test("POST /api/proposals editing kinds with an unknown element_id -> 400 invalid_input (core unknown_target)", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    for (const [kind, payload] of [
      ["modify", { element_id: "el:does-not-exist", patch: { title: "x" } }],
      ["discard", { element_id: "el:does-not-exist" }],
    ]) {
      const res = await rawPost(bridge.port, "/api/proposals", {
        space_id: "page:alpha",
        actor: "human:viewer",
        change_kind: kind,
        target: "el:does-not-exist",
        payload,
        preview: "p",
      });
      assert.equal(res.status, 400, `${kind} unknown element: expected 400, got ${res.status}: ${res.body}`);
      assert.equal(JSON.parse(res.body).error.code, "invalid_input", `${kind} unknown element`);
    }
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
  } finally {
    await bridge.close();
  }
});

// --- UX increment 4 (fathom-ux-workspace T1 inc 4): the DURABLE proposal ledger ---
//
// The bridge ledger persists to a JSON file (the `ledgerPath` option on the
// server factory) so proposals and recorded decisions survive a bridge
// restart. The record-only discipline stays (ADR 0005): the scene file is
// byte-identical and the scenes dir gains no document — the ledger file is the
// only written artifact. A missing or corrupt ledger file degrades to an empty
// ledger; it never crashes the bridge.

test("durability: a pending proposal survives a bridge restart (same ledgerPath)", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const ledgerPath = join(makeTempScenesDir(), "proposal-ledger.json");

  const first = await startBridge(dir, core, { ledgerPath });
  let proposalId;
  try {
    const created = await rawPost(first.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      payload: { category: "nodes", input: { semantic_type: "concept", title: "durable node" } },
      preview: "Add a 'durable node' concept",
    });
    assert.equal(created.status, 201, `expected 201, got ${created.status}: ${created.body}`);
    proposalId = JSON.parse(created.body).proposal_id;
    // The ledger file is written on the mutation and holds the entry.
    assert.ok(existsSync(ledgerPath), "the ledger file must be written on propose");
  } finally {
    await first.close();
  }

  // A NEW server instance (a restart) with the same ledgerPath lists it.
  const second = await startBridge(dir, core, { ledgerPath });
  try {
    const res = await fetch(`${second.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.proposals.length, 1, "the persisted proposal must survive the restart");
    const entry = body.proposals[0];
    assert.equal(entry.proposal_id, proposalId);
    assert.equal(entry.state, "pending");
    assert.equal(entry.change_kind, "create");
    assert.equal(entry.preview, "Add a 'durable node' concept");
    assert.deepEqual(entry.payload, {
      category: "nodes",
      input: { semantic_type: "concept", title: "durable node" },
    });
    // Record-only (ADR 0005): the scene file is byte-identical and the scenes
    // dir gained no document — the ledger file is the only written artifact.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear in the scenes dir");
  } finally {
    await second.close();
  }
});

test("durability: a recorded decision survives a bridge restart", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha", "first node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const ledgerPath = join(makeTempScenesDir(), "proposal-ledger.json");

  const first = await startBridge(dir, core, { ledgerPath });
  let proposalId;
  try {
    const created = await rawPost(first.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:test-harness",
      change_kind: "create",
      preview: "decision durability",
    });
    assert.equal(created.status, 201);
    proposalId = JSON.parse(created.body).proposal_id;
    const decided = await rawPost(
      first.port,
      `/api/proposals/${encodeURIComponent(proposalId)}/decide`,
      { outcome: "rejected", actor: "human:javi" },
    );
    assert.equal(decided.status, 200, `expected 200, got ${decided.status}: ${decided.body}`);
  } finally {
    await first.close();
  }

  // After the restart the proposal lists as decided, and a second decide is
  // still rejected (409 already_decided): the decision record was loaded.
  const second = await startBridge(dir, core, { ledgerPath });
  try {
    const res = await fetch(`${second.base}/api/proposals?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.proposals.length, 1);
    assert.equal(body.proposals[0].proposal_id, proposalId);
    assert.equal(body.proposals[0].state, "rejected", "the persisted decision must survive the restart");
    const again = await rawPost(
      second.port,
      `/api/proposals/${encodeURIComponent(proposalId)}/decide`,
      { outcome: "accepted", actor: "human:javi" },
    );
    assert.equal(again.status, 409);
    assert.equal(JSON.parse(again.body).error.code, "already_decided");
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after decide + restart");
  } finally {
    await second.close();
  }
});

test("durability: a corrupt or missing ledger file starts the bridge empty, never crashes", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const ledgerPath = join(makeTempScenesDir(), "proposal-ledger.json");
  const listPath = `${"/api/proposals"}?space_id=${encodeURIComponent("page:alpha")}`;

  // Missing file -> empty ledger, no crash.
  const missing = await startBridge(dir, core, { ledgerPath });
  try {
    const health = await fetch(`${missing.base}/api/health`);
    assert.equal(health.status, 200);
    const res = await fetch(`${missing.base}${listPath}`);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).proposals, []);
  } finally {
    await missing.close();
  }

  // Corrupt JSON -> empty ledger; the bridge still serves and a new proposal
  // persists over the corrupt file.
  writeFileSync(ledgerPath, "{ this is not json");
  const corrupt = await startBridge(dir, core, { ledgerPath });
  try {
    const res = await fetch(`${corrupt.base}${listPath}`);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).proposals, []);
    const created = await rawPost(corrupt.port, "/api/proposals", {
      space_id: "page:alpha",
      actor: "agent:x",
      change_kind: "create",
      preview: "p",
    });
    assert.equal(created.status, 201);
    const listed = await fetch(`${corrupt.base}${listPath}`);
    assert.equal((await listed.json()).proposals.length, 1);
  } finally {
    await corrupt.close();
  }

  // Valid JSON, wrong shape -> empty ledger.
  writeFileSync(ledgerPath, JSON.stringify({ entries: "not-an-array" }));
  const wrongShape = await startBridge(dir, core, { ledgerPath });
  try {
    const res = await fetch(`${wrongShape.base}${listPath}`);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).proposals, []);
  } finally {
    await wrongShape.close();
  }

  // Malformed entries are skipped; well-formed ones load.
  writeFileSync(
    ledgerPath,
    JSON.stringify({
      entries: [
        { proposal_id: 42, space_id: "page:alpha", record: {} },
        { proposal_id: "prp:00000000-0000-4000-8000-000000000001", space_id: "page:alpha" },
        "not-an-object",
      ],
    }),
  );
  const malformed = await startBridge(dir, core, { ledgerPath });
  try {
    const res = await fetch(`${malformed.base}${listPath}`);
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).proposals, [], "malformed entries must be skipped, never crash");
  } finally {
    await malformed.close();
  }
});

// --- UX increment 4 slice 2 (fathom-ux-workspace T1): collaboration visibility ---
//
// GET /api/sessions and GET /api/inbox expose the core's session/inbox read
// surface READ-ONLY (ADR 0005): the board and the scenes are never written,
// the scene file stays byte-identical and the scenes dir gains no document.
// Sessions come from the board document (getBoard + originating_space_id
// filter — the core has no dedicated session-list function); the inbox comes
// from the core listInbox aggregation. A missing board degrades to an empty
// listing, never a crash.

/** Seed a board with an adapter, a space and one work session (requested). */
function seedBoardWithSession(core, scenesDir, spaceId) {
  storeScene(core, scenesDir, spaceId);
  const board = existsSync(join(scenesDir, "board.json"))
    ? core.getBoard(scenesDir)
    : core.createBoard();
  const withAdapter = core.addAdapter(board, {
    adapter_id: "adp:test-harness",
    kind: "cli",
    endpoint: "http://127.0.0.1:9",
    owner: "test",
  });
  const withSpace = core.createPrimarySpace(withAdapter, { space_id: spaceId, title: "Alpha space" });
  const opened = core.openSession(withSpace, {
    adapter_id: "adp:test-harness",
    originating_space_id: spaceId,
    scope_keys: ["A1"],
    goal: "seeded collaboration goal",
  });
  core.saveBoard(scenesDir, opened.board);
  return opened.session;
}

test("GET /api/sessions lists the seeded work session for a space; scene byte-identical", async () => {
  const dir = makeTempScenesDir();
  const session = seedBoardWithSession(core, dir, "page:alpha");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/sessions?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200, `expected 200, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.space_id, "page:alpha");
    assert.ok(Array.isArray(body.sessions), "sessions must be an array");
    assert.equal(body.sessions.length, 1);
    const listed = body.sessions[0];
    assert.equal(listed.session_id, session.session_id);
    assert.equal(listed.state, "requested");
    assert.equal(listed.goal, "seeded collaboration goal");
    assert.equal(listed.harness_adapter_id, "adp:test-harness");
    assert.equal(listed.originating_space_id, "page:alpha");
    // READ-ONLY (ADR 0005): the scene file is byte-identical and the scenes
    // dir gained no document — the GET never touches the board or the store.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after the GET");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear");
  } finally {
    await bridge.close();
  }
});

test("GET /api/sessions: a space without sessions and a missing board list empty (never crash)", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha"); // scene, no board
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/sessions?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200, `expected 200, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.space_id, "page:alpha");
    assert.deepEqual(body.sessions, []);
  } finally {
    await bridge.close();
  }
  const missing = await startBridge(join(makeTempScenesDir(), "does-not-exist"), core);
  try {
    const res = await fetch(`${missing.base}/api/sessions?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200, `expected 200 for a missing scenes dir, got ${res.status}`);
    assert.deepEqual((await res.json()).sessions, []);
  } finally {
    await missing.close();
  }
});

test("GET /api/sessions: missing/bad space_id -> 400 invalid_input; POST -> 405 method_not_allowed", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    for (const path of [
      "/api/sessions",
      "/api/sessions?space_id=not-valid",
      "/api/sessions?space_id=",
    ]) {
      const res = await fetch(`${bridge.base}${path}`);
      assert.equal(res.status, 400, `${path}: expected 400, got ${res.status}`);
      const parsed = JSON.parse(await res.text());
      assert.equal(parsed.error.code, "invalid_input", path);
    }
    const post = await rawPost(bridge.port, "/api/sessions", {});
    assert.equal(post.status, 405, `POST /api/sessions: expected 405, got ${post.status}`);
    assert.equal(JSON.parse(post.body).error.code, "method_not_allowed");
  } finally {
    await bridge.close();
  }
});

test("GET /api/sessions stays behind the loopback guard: non-loopback Host -> 403 forbidden_host", async () => {
  const dir = makeTempScenesDir();
  seedBoardWithSession(core, dir, "page:alpha");
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawGet(
      bridge.port,
      `/api/sessions?space_id=${encodeURIComponent("page:alpha")}`,
      { Host: "evil.example" },
    );
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).error.code, "forbidden_host");
    assert.ok(!res.body.includes("seeded collaboration goal"), "no session data may leak to a rebinding Host");
  } finally {
    await bridge.close();
  }
});

test("GET /api/inbox lists seeded proposals and questions; the space filter narrows; scene byte-identical", async () => {
  const dir = makeTempScenesDir();
  const session = seedBoardWithSession(core, dir, "page:alpha");
  // A pending proposal in the alpha scene (the inbox's proposal source).
  let alphaScene = core.getScene(dir, "page:alpha");
  alphaScene = core.proposeAction(alphaScene, {
    change_kind: "create",
    target: "page:alpha",
    preview: "pending proposal alpha",
    origin: "agent:test",
  });
  core.saveScene(dir, alphaScene);
  // A pending proposal in a SECOND space (the filter must exclude it).
  storeScene(core, dir, "page:beta");
  let betaScene = core.getScene(dir, "page:beta");
  betaScene = core.proposeAction(betaScene, {
    change_kind: "create",
    target: "page:beta",
    preview: "pending proposal beta",
    origin: "agent:test",
  });
  core.saveScene(dir, betaScene);
  // The alpha session moves to awaiting_input with an open question.
  let board = core.getBoard(dir);
  board = core.transitionSession(board, session.session_id, "running");
  board = core.questionSession(board, { session_id: session.session_id, prompt: "¿cómo continúo?" });
  core.saveBoard(dir, board);

  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/inbox?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200, `expected 200, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.space_id, "page:alpha");
    assert.ok(Array.isArray(body.items), "items must be an array");
    const kinds = body.items.map((item) => item.kind).sort();
    assert.deepEqual(kinds, ["proposal", "question"], "alpha lists its proposal + its question, never beta's");
    const proposal = body.items.find((item) => item.kind === "proposal");
    assert.equal(proposal.preview, "pending proposal alpha");
    assert.equal(proposal.origin, "agent:test");
    assert.equal(proposal.space_id, "page:alpha");
    assert.match(proposal.id, /^prp:/);
    const question = body.items.find((item) => item.kind === "question");
    assert.equal(question.session_id, session.session_id);
    assert.equal(question.preview, "¿cómo continúo?");
    assert.equal(question.origin, "adp:test-harness");
    assert.deepEqual(body.totals, { proposals: 1, questions: 1, results: 0, events: 0, total: 2 });
    // The filter narrows: beta lists only its own proposal.
    const beta = await fetch(`${bridge.base}/api/inbox?space_id=${encodeURIComponent("page:beta")}`);
    assert.equal(beta.status, 200);
    const betaBody = await beta.json();
    assert.deepEqual(betaBody.items.map((item) => item.preview), ["pending proposal beta"]);
    assert.deepEqual(betaBody.totals, { proposals: 1, questions: 0, results: 0, events: 0, total: 1 });
    // READ-ONLY (ADR 0005): the scene file is byte-identical, no new document.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be byte-identical after the GET");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear");
  } finally {
    await bridge.close();
  }
});

test("GET /api/inbox: a missing board lists empty items + zero totals; bad space_id -> 400; POST -> 405", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha"); // scene, no board
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/api/inbox?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200, `expected 200, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.space_id, "page:alpha");
    assert.deepEqual(body.items, []);
    assert.deepEqual(body.totals, { proposals: 0, questions: 0, results: 0, events: 0, total: 0 });
    for (const path of [
      "/api/inbox",
      "/api/inbox?space_id=not-valid",
      "/api/inbox?space_id=",
    ]) {
      const bad = await fetch(`${bridge.base}${path}`);
      assert.equal(bad.status, 400, `${path}: expected 400, got ${bad.status}`);
      assert.equal(JSON.parse(await bad.text()).error.code, "invalid_input", path);
    }
    const post = await rawPost(bridge.port, "/api/inbox", {});
    assert.equal(post.status, 405, `POST /api/inbox: expected 405, got ${post.status}`);
    assert.equal(JSON.parse(post.body).error.code, "method_not_allowed");
  } finally {
    await bridge.close();
  }
  const missing = await startBridge(join(makeTempScenesDir(), "does-not-exist"), core);
  try {
    const res = await fetch(`${missing.base}/api/inbox?space_id=${encodeURIComponent("page:alpha")}`);
    assert.equal(res.status, 200, `expected 200 for a missing scenes dir, got ${res.status}`);
    const body = await res.json();
    assert.deepEqual(body.items, []);
    assert.deepEqual(body.totals, { proposals: 0, questions: 0, results: 0, events: 0, total: 0 });
  } finally {
    await missing.close();
  }
});

test("GET /api/inbox stays behind the loopback guard: non-loopback Host -> 403 forbidden_host", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  let scene = core.getScene(dir, "page:alpha");
  scene = core.proposeAction(scene, {
    change_kind: "create",
    target: "page:alpha",
    preview: "secret inbox preview",
    origin: "agent:test",
  });
  core.saveScene(dir, scene);
  const bridge = await startBridge(dir, core);
  try {
    const res = await rawGet(
      bridge.port,
      `/api/inbox?space_id=${encodeURIComponent("page:alpha")}`,
      { Host: "evil.example" },
    );
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).error.code, "forbidden_host");
    assert.ok(!res.body.includes("secret inbox preview"), "no inbox data may leak to a rebinding Host");
  } finally {
    await bridge.close();
  }
});

// --- read-only guarantee: NO write endpoint exists ----------------------------

test("no write endpoint exists: POST/PUT/PATCH/DELETE on /api/scenes/:id are rejected", async () => {
  const dir = makeTempScenesDir();
  storeScene(core, dir, "page:alpha");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const before = readFileSync(sceneFile, "utf8");
  const bridge = await startBridge(dir, core);
  try {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await fetch(`${bridge.base}/api/scenes/${encodeURIComponent("page:alpha")}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "hijacked" }),
      });
      assert.ok(
        res.status === 405 || res.status === 404,
        `${method} must be rejected with 405/404, got ${res.status}`,
      );
      const body = await res.json();
      assert.ok(body.error && typeof body.error.code === "string", `${method} must return a typed error body`);
    }
    // The store is untouched by every rejected write attempt.
    assert.equal(readFileSync(sceneFile, "utf8"), before, "scene file must be unchanged");
    assert.equal(existsSync(join(dir, `${encodeURIComponent("page:hijacked")}.json`)), false);
  } finally {
    await bridge.close();
  }
});

test("no write endpoint exists: POST/PUT/DELETE on /api/spaces and /api/health are rejected", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    for (const path of ["/api/spaces", "/api/health"]) {
      for (const method of ["POST", "PUT", "DELETE"]) {
        const res = await fetch(`${bridge.base}${path}`, { method });
        assert.ok(
          res.status === 405 || res.status === 404,
          `${method} ${path} must be rejected with 405/404, got ${res.status}`,
        );
      }
    }
  } finally {
    await bridge.close();
  }
});

// --- static viewer surface ----------------------------------------------------

test("the bridge serves the static viewer files and the renderer scripts", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    const cases = [
      ["/", "text/html"],
      ["/index.html", "text/html"],
      ["/app.js", "javascript"],
      ["/ui-view.mjs", "javascript"],
      ["/renderer/render.js", "javascript"],
      ["/renderer/interact.js", "javascript"],
    ];
    for (const [path, typeFragment] of cases) {
      const res = await fetch(`${bridge.base}${path}`);
      assert.equal(res.status, 200, `${path} must be served`);
      assert.ok(
        (res.headers.get("content-type") ?? "").includes(typeFragment),
        `${path} content-type must include ${typeFragment}`,
      );
      assert.ok((await res.text()).length > 0, `${path} must not be empty`);
    }
  } finally {
    await bridge.close();
  }
});

test("the bridge serves the shared Fathom Glass stylesheets (/ui/tokens.css, /ui/glass.css)", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    for (const path of ["/ui/tokens.css", "/ui/glass.css"]) {
      const res = await fetch(`${bridge.base}${path}`);
      assert.equal(res.status, 200, `${path} must be served`);
      assert.equal(
        res.headers.get("content-type"),
        "text/css; charset=utf-8",
        `${path} must be served as text/css`,
      );
      assert.ok((await res.text()).length > 0, `${path} must not be empty`);
    }
  } finally {
    await bridge.close();
  }
});

test("the bridge serves the Fathom Glass components script (/ui/components.js)", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    const res = await fetch(`${bridge.base}/ui/components.js`);
    assert.equal(res.status, 200, "/ui/components.js must be served");
    assert.equal(
      res.headers.get("content-type"),
      "text/javascript; charset=utf-8",
      "/ui/components.js must be served as text/javascript",
    );
    const text = await res.text();
    assert.ok(text.length > 0, "/ui/components.js must not be empty");
    // The served script must be the glass components the viewer wires the
    // prompt -> propose -> decide loop against (fg-palette / fg-review-bar).
    assert.ok(text.includes("fg-palette"), "the served script must define fg-palette");
    assert.ok(text.includes("fg-review-bar"), "the served script must define fg-review-bar");
  } finally {
    await bridge.close();
  }
});

test("unknown /ui/* paths are 404 (only the whitelisted assets are served)", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    for (const path of ["/ui/nope.css", "/ui/../../core/package.json", "/ui/demo.html"]) {
      const res = await fetch(`${bridge.base}${path}`, { redirect: "manual" });
      assert.ok(
        res.status === 404 || res.status === 400,
        `${path} must not be served, got ${res.status}`,
      );
    }
  } finally {
    await bridge.close();
  }
});

test("unknown static paths are 404 and path traversal is refused", async () => {
  const dir = makeTempScenesDir();
  const bridge = await startBridge(dir, core);
  try {
    for (const path of ["/nope.js", "/../core/src/index.ts", "/renderer/../../core/package.json"]) {
      const res = await fetch(`${bridge.base}${path}`, { redirect: "manual" });
      assert.ok(
        res.status === 404 || res.status === 400,
        `${path} must not be served, got ${res.status}`,
      );
    }
  } finally {
    await bridge.close();
  }
});