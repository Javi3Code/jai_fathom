#!/usr/bin/env node
/**
 * FATHOM workspace — read-only HTTP bridge (odd/tasks/fathom-visual-workspace-v1.md T1, S2).
 *
 * The minimal dependency-free bridge between the browser viewer (workspace/
 * index.html + app.js) and the semantic core: Node `http`, zero dependencies,
 * runs under tsx against core/src (the core/bench/bench.mjs loader pattern —
 * no build step). It wraps the SAME code path the MCP server uses: the core
 * board reader (`getBoard`) and the validated scene reader (`getScene`,
 * upgrade-on-read) over a scenes directory resolved exactly like the MCP
 * server (`FATHOM_SCENES_DIR` env -> `./scenes`).
 *
 * READ-ONLY v1 (S2): the bridge exposes NO write/mutation endpoint. Every
 * non-GET method is rejected with 405 `method_not_allowed`; the only write
 * path in the product stays the proposal -> human-decision discipline
 * (ADR 0005) through the MCP server. The bridge may grow toward that later
 * without re-architecting, but v1 never does.
 *
 * Endpoints:
 *   GET /api/health            -> { ok: true }
 *   GET /api/spaces            -> { spaces: [{ space_id, title?, kind? }] }
 *                                 board.json spaces when a (valid) board
 *                                 exists; otherwise the scene files in the
 *                                 scenes dir (board.json, command-log.json,
 *                                 version-snapshots.json and *.lock excluded,
 *                                 space_id decoded from the frozen
 *                                 <encodeURIComponent(space_id)>.json
 *                                 filename). A missing/corrupt board never
 *                                 crashes the listing — it degrades to the
 *                                 file listing or an empty list.
 *   GET /api/scenes/:id        -> the validated, upgrade-on-read scene JSON
 *                                 via the core getScene. Typed error -> JSON
 *                                 error body: 404 scene_not_found, 400
 *                                 invalid_input/grammar, 422 for other typed
 *                                 domain failures, 500 internal (never a
 *                                 stack trace, never an absolute host path).
 *   GET /                      -> the static viewer (index.html, app.js) and
 *                                 the renderer scripts it loads
 *                                 (../renderer/render.js, ../renderer/interact.js),
 *                                 served read-only from a fixed whitelist, plus
 *                                 the shared Fathom Glass stylesheets
 *                                 (/ui/tokens.css, /ui/glass.css) from the
 *                                 repo's ui/ directory.
 *
 * Bind: 127.0.0.1 only. Port: FATHOM_WORKSPACE_PORT (default 4173).
 * Every request is Host/Origin-checked before routing (S3, the DNS-rebinding
 * guard): a non-loopback Host, or a non-loopback Origin when one is present,
 * is rejected with 403 `forbidden_host` and no scene data.
 *
 * Run (no build step — tsx resolves the TypeScript sources):
 *
 *   core/node_modules/.bin/tsx workspace/server.mjs        (from the repo root)
 *   FATHOM_SCENES_DIR=/path/to/scenes core/node_modules/.bin/tsx workspace/server.mjs
 */
import { createServer as createHttpServer } from "node:http";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WORKSPACE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(WORKSPACE_DIR, "..");

/** Documents in the scenes dir that are NOT scene files (frozen names). */
const NON_SCENE_DOCUMENTS = new Set(["board.json", "command-log.json", "version-snapshots.json"]);

/** The public exports the bridge needs (a stale dist misses some). */
const REQUIRED_EXPORTS = [
  "getBoard",
  "getScene",
  "sceneFilePath",
  "SPACE_ID_PATTERN",
  "FathomError",
];

/**
 * Load the core: prefer the TypeScript sources through tsx (no build step,
 * the core/bench/bench.mjs pattern — plain node cannot load core/src because
 * the .js import specifiers only resolve under tsx); fall back to the built
 * dist so plain `node workspace/server.mjs` works after a build.
 */
export async function loadCore() {
  try {
    const core = await import("../core/src/index.ts");
    const missing = REQUIRED_EXPORTS.filter((name) => core[name] === undefined);
    if (missing.length > 0) {
      throw new Error(`core/src is missing exports: ${missing.join(", ")}`);
    }
    return core;
  } catch (srcErr) {
    try {
      const core = await import("../core/dist/src/index.js");
      const missing = REQUIRED_EXPORTS.filter((name) => core[name] === undefined);
      if (missing.length > 0) {
        throw new Error(`core/dist is stale (missing exports: ${missing.join(", ")})`);
      }
      return core;
    } catch (distErr) {
      console.error(
        "workspace: could not load the core.\n" +
          "  run with tsx (no build step):  core/node_modules/.bin/tsx workspace/server.mjs\n" +
          "  or build first:                pnpm --dir core build  (then: node workspace/server.mjs)\n" +
          `  core/src: ${srcErr?.message ?? srcErr}\n` +
          `  core/dist: ${distErr?.message ?? distErr}`,
      );
      process.exit(1);
    }
  }
}

/** Resolve the scenes directory: FATHOM_SCENES_DIR env, then ./scenes (the MCP server's order). An explicitly empty env value falls back to the default (S6: the truthy check, not `??`). */
export function resolveScenesDir(env = process.env) {
  return env.FATHOM_SCENES_DIR || "./scenes";
}

// --- JSON helpers -------------------------------------------------------------

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

/**
 * Scrub host paths out of an error message (the MCP v0.7c discipline): the
 * scenes dir never leaks to the client. Hardened (S4) to strip ANY absolute
 * host path shape, not just the exact resolved scenes-dir string: the
 * resolved scenes dir and its parent verbatim, file:// URLs, Windows drive
 * paths, and POSIX absolute paths that look like filesystem paths (under a
 * well-known root, or with a filename-like final segment). Conservative by
 * design: JSON instance paths (/semantic_layer/nodes/0/key — no dot segment,
 * not a filesystem root) are legitimate message text and stay intact.
 */
const POSIX_FILESYSTEM_ROOTS = "Users|home|tmp|var|etc|private|opt|usr|root|mnt|media|srv|Volumes";

function scrub(message, scenesDir) {
  let out = String(message);
  const resolved = resolve(scenesDir);
  const parent = dirname(resolved);
  for (const needle of new Set([resolved, parent])) {
    if (needle && needle !== ".") {
      out = out.split(needle).join("<scenes dir>");
    }
  }
  // file:// URLs and Windows drive paths, in any shape.
  out = out.replace(/file:\/\/[^\s'"<>]*/g, "<path>");
  out = out.replace(/\b[A-Za-z]:[\\/][^\s'"<>]*/g, "<path>");
  // POSIX absolute paths under a well-known filesystem root (the whole path,
  // segment-boundary checked so /home2 stays intact).
  out = out.replace(
    new RegExp(`/(?:${POSIX_FILESYSTEM_ROOTS})(?:/[^\\s'"<>]*)*(?![A-Za-z0-9_-])`, "g"),
    "<path>",
  );
  // Any other absolute path with a filename-like final segment (a dot in the
  // last segment) — e.g. /whatever/secret.json. Paths without a dot segment
  // (JSON instance paths) are left alone.
  out = out.replace(
    /\/(?:[^\s'"<>]*\/)*[^\s'"<>]*\.[A-Za-z0-9]{1,10}(?=[\s'"<>,;:.)\]]|$)/g,
    "<path>",
  );
  return out;
}

/** Map a typed domain error code to its HTTP status (the T1 contract). */
function statusForErrorCode(code) {
  if (code === "scene_not_found") return 404;
  if (
    code === "invalid_input" ||
    code === "invalid_space_id" ||
    code === "invalid_scene" ||
    code === "invalid_json" ||
    code === "unsupported_schema_version"
  ) {
    return 400;
  }
  // Other typed domain failures (integrity, schema, store) are client-facing
  // validation outcomes, not server faults.
  return 422;
}

// --- /api/spaces ----------------------------------------------------------------

/**
 * Fallback listing: the scene files in the scenes dir. Excludes the non-scene
 * documents (board.json, command-log.json, version-snapshots.json) and lock
 * files; the space_id is the decoded frozen filename stem. A scene file that
 * cannot be parsed still lists (its title is simply absent) — the listing
 * degrades, it never crashes.
 */
function listSceneFiles(scenesDir, core) {
  let names;
  try {
    names = readdirSync(scenesDir);
  } catch {
    return []; // missing (or unreadable) scenes dir -> empty list
  }
  const spaces = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    if (NON_SCENE_DOCUMENTS.has(name)) continue;
    let spaceId;
    try {
      spaceId = decodeURIComponent(name.slice(0, -".json".length));
    } catch {
      continue; // undecodable filename -> not a scene file we can name
    }
    if (!core.SPACE_ID_PATTERN.test(spaceId)) continue;
    const entry = { space_id: spaceId };
    // ASSUMPTION (id-prefix -> kind coupling, S9): the fallback listing has
    // no board, so it derives each space's kind purely from the id prefix
    // (xspace: -> exploration, otherwise primary). This mirrors the board's
    // Space.kind vocabulary; when a board exists its Space.kind is the
    // authoritative source (handleSpaces serves it instead).
    entry.kind = spaceId.startsWith("xspace:") ? "exploration" : "primary";
    // title: the scene's own title field when it carries one (scenes have no
    // required title; the board's Space.title is the primary source).
    try {
      const parsed = JSON.parse(readFileSync(join(scenesDir, name), "utf8"));
      if (parsed && typeof parsed === "object" && typeof parsed.title === "string") {
        entry.title = parsed.title;
      }
    } catch {
      // unparsable scene file: list it without a title (degrade, never crash)
    }
    spaces.push(entry);
  }
  return spaces;
}

/**
 * GET /api/spaces: the board's spaces when a valid board exists (the core
 * board reader — no re-implemented validation); otherwise the scene-file
 * fallback. A missing/corrupt/invalid board degrades to the fallback, never
 * to a crash.
 */
function handleSpaces(res, scenesDir, core) {
  try {
    const board = core.getBoard(scenesDir);
    sendJson(res, 200, {
      spaces: board.spaces.map((space) => ({
        space_id: space.space_id,
        title: space.title,
        kind: space.kind,
      })),
    });
    return;
  } catch {
    // ANY failure of the board read degrades to the scene-file listing
    // (S7): a missing board (board_not_found), invalid JSON, schema or
    // integrity violations, or an unreadable scenes dir — the listing never
    // crashes, whatever the failure mode.
  }
  sendJson(res, 200, { spaces: listSceneFiles(scenesDir, core) });
}

// --- /api/scenes/:id --------------------------------------------------------------

/**
 * GET /api/scenes/:id: the validated, upgrade-on-read scene via the core
 * getScene (the same reader the MCP server uses — validation and the version
 * lift are the core's, never re-implemented here). The id is grammar-checked
 * against the single-source SPACE_ID_PATTERN BEFORE any filesystem access
 * (the MCP boundary discipline): 400 invalid_input. Typed domain failures map
 * to their HTTP status with the typed code in the body; nothing leaks a stack
 * trace or an absolute host path.
 */
function handleScene(res, scenesDir, core, rawId) {
  let spaceId;
  try {
    spaceId = decodeURIComponent(rawId);
  } catch {
    sendError(res, 400, "invalid_input", "malformed percent-encoding in the scene id");
    return;
  }
  if (!core.SPACE_ID_PATTERN.test(spaceId)) {
    sendError(
      res,
      400,
      "invalid_input",
      `invalid space_id '${spaceId}' (expected page:<slug> or xspace:<slug>)`,
    );
    return;
  }
  try {
    const scene = core.getScene(scenesDir, spaceId);
    sendJson(res, 200, scene);
  } catch (error) {
    if (error instanceof core.FathomError) {
      sendError(res, statusForErrorCode(error.code), error.code, scrub(error.message, scenesDir));
      return;
    }
    // Unknown failure: 500 with the typed internal code, never a stack trace.
    sendError(res, 500, "internal", "internal error while reading the scene");
  }
}

// --- static viewer surface ----------------------------------------------------------

/**
 * The fixed static whitelist (no directory walking, no traversal): the viewer
 * shell plus the two pure renderer scripts it loads. The renderer files are
 * served read-only from the repo's renderer/ directory — the viewer is opened
 * through the bridge, which serves them. The shared Fathom Glass stylesheets
 * (ui/tokens.css, ui/glass.css) are served from the repo's ui/ directory the
 * same way: the viewer links them relatively and the bridge serves them.
 */
const STATIC_FILES = new Map([
  ["/", { file: join(WORKSPACE_DIR, "index.html"), type: "text/html; charset=utf-8" }],
  ["/index.html", { file: join(WORKSPACE_DIR, "index.html"), type: "text/html; charset=utf-8" }],
  ["/app.js", { file: join(WORKSPACE_DIR, "app.js"), type: "text/javascript; charset=utf-8" }],
  [
    "/renderer/render.js",
    { file: join(REPO_ROOT, "renderer", "render.js"), type: "text/javascript; charset=utf-8" },
  ],
  [
    "/renderer/interact.js",
    { file: join(REPO_ROOT, "renderer", "interact.js"), type: "text/javascript; charset=utf-8" },
  ],
  [
    "/ui/tokens.css",
    { file: join(REPO_ROOT, "ui", "tokens.css"), type: "text/css; charset=utf-8" },
  ],
  [
    "/ui/glass.css",
    { file: join(REPO_ROOT, "ui", "glass.css"), type: "text/css; charset=utf-8" },
  ],
]);

function handleStatic(res, pathname) {
  const entry = STATIC_FILES.get(pathname);
  if (!entry) {
    sendError(res, 404, "not_found", `no route for '${pathname}'`);
    return;
  }
  let body;
  try {
    if (!statSync(entry.file).isFile()) throw new Error("not a file");
    body = readFileSync(entry.file);
  } catch {
    sendError(res, 500, "internal", `static file unavailable: ${pathname}`);
    return;
  }
  res.writeHead(200, {
    "content-type": entry.type,
    "content-length": body.length,
    "cache-control": "no-store",
  });
  res.end(body);
}

// --- the server ------------------------------------------------------------------------

/** The loopback hostnames the bridge accepts in Host/Origin (S3). */
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "localhost"]);

/**
 * True when a Host header value is a loopback host (127.0.0.1, [::1] or
 * localhost, optionally with a port). Anything else — including a missing or
 * malformed header — is not loopback.
 */
function isLoopbackHost(value) {
  if (typeof value !== "string") return false;
  let host = value.trim().toLowerCase();
  if (host.startsWith("[")) {
    const close = host.indexOf("]");
    if (close === -1) return false;
    const address = host.slice(1, close);
    const port = host.slice(close + 1);
    if (port !== "" && !/^:\d{1,5}$/.test(port)) return false;
    return LOOPBACK_HOSTNAMES.has(address);
  }
  const colon = host.lastIndexOf(":");
  if (colon !== -1) {
    const port = host.slice(colon);
    if (!/^:\d{1,5}$/.test(port)) return false;
    host = host.slice(0, colon);
  }
  return LOOPBACK_HOSTNAMES.has(host);
}

/** True when an Origin header value is a loopback http(s) origin. */
function isLoopbackOrigin(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    // URL.hostname keeps the brackets on IPv6 literals; normalize them away.
    const hostname = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
    return LOOPBACK_HOSTNAMES.has(hostname);
  } catch {
    return false;
  }
}

/**
 * Build the bridge's http.Server. Exported for the endpoint tests
 * (workspace/test/server.test.mjs): they start it on an ephemeral port
 * against temp scenes dirs. `core` is the loaded core module (loadCore);
 * `scenesDir` is the resolved scenes directory.
 */
export function createServer({ scenesDir, core }) {
  return createHttpServer((req, res) => {
    // DNS-rebinding guard (S3): the bridge binds 127.0.0.1 and is a local-only
    // surface. A rebinding page reaches it through the victim's browser with a
    // Host (and possibly Origin) the bridge does not own; anything that is not
    // loopback is rejected BEFORE routing, so no route and no scene data is
    // ever served to it.
    if (
      !isLoopbackHost(req.headers.host) ||
      (req.headers.origin !== undefined && !isLoopbackOrigin(req.headers.origin))
    ) {
      sendError(
        res,
        403,
        "forbidden_host",
        "the workspace bridge is a loopback-only local surface; this request's Host/Origin is not loopback",
      );
      return;
    }

    let url;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      sendError(res, 400, "invalid_input", "malformed request URL");
      return;
    }
    const pathname = url.pathname;

    // READ-ONLY v1: the bridge has no write surface. Every non-GET method is
    // rejected before routing — no endpoint can mutate the scene or the store.
    if (req.method !== "GET") {
      sendError(res, 405, "method_not_allowed", `the workspace bridge is read-only; '${req.method}' is not allowed`);
      return;
    }

    if (pathname === "/api/health") {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (pathname === "/api/spaces") {
      handleSpaces(res, scenesDir, core);
      return;
    }
    if (pathname.startsWith("/api/scenes/")) {
      const rawId = pathname.slice("/api/scenes/".length);
      if (rawId.length === 0 || rawId.includes("/")) {
        sendError(res, 404, "not_found", `no route for '${pathname}'`);
        return;
      }
      handleScene(res, scenesDir, core, rawId);
      return;
    }
    if (pathname.startsWith("/api/")) {
      sendError(res, 404, "not_found", `no route for '${pathname}'`);
      return;
    }

    handleStatic(res, pathname);
  });
}

// --- main ------------------------------------------------------------------------------

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const core = await loadCore();
  const scenesDir = resolveScenesDir();
  const port = Number(process.env.FATHOM_WORKSPACE_PORT ?? 4173);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error(`workspace: invalid FATHOM_WORKSPACE_PORT '${process.env.FATHOM_WORKSPACE_PORT}'`);
    process.exit(2);
  }
  const server = createServer({ scenesDir, core });
  // 127.0.0.1 only: the bridge is a local dev surface, never a network service.
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `FATHOM workspace bridge (read-only) on http://127.0.0.1:${port} — scenes dir: ${scenesDir}`,
    );
  });
  server.on("error", (error) => {
    console.error(`workspace: server error: ${error.message}`);
    process.exit(1);
  });
}