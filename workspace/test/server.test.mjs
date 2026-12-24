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
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadCore, createServer, resolveScenesDir } from "../server.mjs";

/** Temp dirs created by this suite (removed in after()). */
const tempDirs = [];

function makeTempScenesDir() {
  const dir = mkdtempSync(join(tmpdir(), "fathom-workspace-test-"));
  tempDirs.push(dir);
  return dir;
}

/** Start the bridge on an ephemeral port against scenesDir; return { base, close }. */
async function startBridge(scenesDir, core) {
  const server = createServer({ scenesDir, core });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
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
    assert.equal(body.schema_version, "0.6.0");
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