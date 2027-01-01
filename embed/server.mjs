#!/usr/bin/env node
/**
 * FATHOM embed bridge — the Embed Protocol transport for host apps
 * (odd/tasks/fathom-embed-bridge.md T1, S2; ADR 0017; spec
 * docs/ai/design/embed-protocol.md).
 *
 * A dedicated dependency-free HTTP bridge (the workspace/server.mjs pattern:
 * Node `http`, zero dependencies, tsx against core/src with a core/dist
 * fallback) that gives host apps (Jai full agent, agentOs, PiP, ...) the
 * embed contract on top of the SAME semantic core the workspace bridge and
 * the frozen 41-tool MCP surface use. Additive only: it does not modify the
 * workspace bridge, the core public exports, or the MCP surface.
 *
 * Two contracts coexist and never mix (spec §2.3):
 *   - the SCENE contract (`schema_version`, e.g. 0.7.0): semantics, owned by
 *     the core (upgrade-on-read, writes always store the current version);
 *   - the EMBED contract (`embed_protocol_version`, e.g. 0.1.0): transport,
 *     feed and negotiation, negotiated in the handshake.
 * Negotiation is explicit or nothing: a handshake without a declared version
 * (or with a non-negotiable one) is rejected with a typed error — there is no
 * silent best-effort mode.
 *
 * Endpoints:
 *   GET /embed/handshake            -> negotiates `embed_protocol_version`
 *                                 (X-Fathom-Embed request header; 400
 *                                 embed_version_required when missing, 400
 *                                 unsupported_embed_version when not
 *                                 supported) and reports the scene contract:
 *                                 { embed_protocol_version, scene_schema_version,
 *                                 capabilities: { feed: ["sse","poll"],
 *                                 actions: "proposal-ledger" },
 *                                 auth: "loopback-only" }.
 *   GET /embed/feed               -> ?space_id=… the live scene change feed
 *                                 (spec §2.2 recommendation: SSE). Requires
 *                                 the negotiated X-Fathom-Embed version and a
 *                                 valid space_id (400 invalid_input); 404
 *                                 scene_not_found when the scene does not
 *                                 exist at subscribe time. Emits a `ready`
 *                                 event on subscribe, then `scene-updated`
 *                                 notifications { space_id, schema_version,
 *                                 changed_at } whenever the stored scene
 *                                 changes (the feed only READS — the payload
 *                                 is a notification, never a write channel),
 *                                 plus `: heartbeat` comments to keep the
 *                                 stream alive. Reconnection is a fresh
 *                                 subscribe (no replay; polling is the
 *                                 explicit fallback). Clean teardown: the
 *                                 poll/heartbeat timers are cleared when the
 *                                 client disconnects, and server.close() ends
 *                                 every open feed.
 *   GET /embed/scenes/:spaceId    -> the validated, upgrade-on-read scene via
 *                                 the core getScene (the same reader the
 *                                 workspace bridge and the MCP server use).
 *                                 Typed error -> JSON error body: 404
 *                                 scene_not_found, 400 invalid_input/grammar,
 *                                 422 for other typed domain failures, 500
 *                                 internal (never a stack trace, never an
 *                                 absolute host path).
 *   POST /embed/proposals        -> { space_id, actor, change_kind, target?,
 *                                 payload?, preview?, variants? } creates a
 *                                 PENDING proposal via the core proposeAction
 *                                 (record-only) and records it in the embed
 *                                 ledger; returns 201 { proposal_id, status:
 *                                 "pending" }. Mirrors the workspace bridge
 *                                 write path (ADR 0005): the scene is read
 *                                 through the core getScene (404
 *                                 scene_not_found for an unknown space) and
 *                                 NEVER written — the scene file stays
 *                                 byte-identical. 400 invalid_input for a bad
 *                                 body / empty actor / bad change_kind / bad
 *                                 target / missing editing element_id / bad
 *                                 variants.
 *   POST /embed/proposals/:id/decide -> { outcome, actor, selected_variant?,
 *                                 patch? } records the human decision
 *                                 (accepted|modified|rejected) via the core
 *                                 decideProposal and returns the decided
 *                                 proposal; 404 not_found (unknown proposal
 *                                 id), 400 invalid_input (bad outcome /
 *                                 missing actor / bad selected_variant / bad
 *                                 patch), 409 already_decided. The scene is
 *                                 read but NEVER written (record-only, same
 *                                 discipline as the workspace bridge).
 *
 * The embed ledger (FATHOM_EMBED_LEDGER_PATH env, default
 * ./embed/embed-ledger.json) is the ONLY document written from an HTTP
 * request: pending proposals and their recorded human decisions, persisted
 * atomically on every mutation and loaded on startup (a missing/corrupt file
 * degrades to an empty ledger). Every other non-GET method is rejected with
 * 405 `method_not_allowed`; unknown /embed routes 404.
 *
 * Bind: 127.0.0.1 only (local-first, spec §5). Port: FATHOM_EMBED_PORT
 * (default 4174). Every request is Host/Origin-checked before routing (the
 * DNS-rebinding guard, the workspace bridge discipline): a non-loopback Host,
 * or a non-loopback Origin when one is present, is rejected with 403
 * `forbidden_host` and no scene data.
 *
 * Run (no build step — tsx resolves the TypeScript sources):
 *
 *   core/node_modules/.bin/tsx embed/server.mjs        (from the repo root)
 *   FATHOM_SCENES_DIR=/path/to/scenes core/node_modules/.bin/tsx embed/server.mjs
 */
import { createServer as createHttpServer } from "node:http";
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The embed contract version this bridge implements (spec §2.3 proposal). */
export const EMBED_PROTOCOL_VERSION = "0.1.0";

/**
 * The embed protocol versions this bridge negotiates. Ensanchamiento aditivo
 * ONLY (spec §2.3): a future version adds capabilities or optional fields and
 * never breaks an older host — the set grows, it never shrinks.
 */
export const SUPPORTED_EMBED_VERSIONS = [EMBED_PROTOCOL_VERSION];

/** The public exports the bridge needs (a stale dist misses some). */
const REQUIRED_EXPORTS = [
  "getScene",
  "sceneFilePath",
  "SPACE_ID_PATTERN",
  "SCHEMA_VERSION",
  "FathomError",
  // Action face (ADR 0005): the core proposal functions + their grammars.
  "proposeAction",
  "decideProposal",
  "CHANGE_KINDS",
  "PROPOSAL_ID_PATTERN",
];

/**
 * Load the core: prefer the TypeScript sources through tsx (no build step,
 * the workspace/server.mjs loader pattern — plain node cannot load core/src
 * because the .js import specifiers only resolve under tsx); fall back to the
 * built dist so plain `node embed/server.mjs` works after a build.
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
        "embed: could not load the core.\n" +
          "  run with tsx (no build step):  core/node_modules/.bin/tsx embed/server.mjs\n" +
          "  or build first:                pnpm --dir core build  (then: node embed/server.mjs)\n" +
          `  core/src: ${srcErr?.message ?? srcErr}\n` +
          `  core/dist: ${distErr?.message ?? distErr}`,
      );
      process.exit(1);
    }
  }
}

/** Resolve the scenes directory: FATHOM_SCENES_DIR env, then ./scenes (the same resolution order as the workspace bridge). An explicitly empty env value falls back to the default (the truthy check). */
export function resolveScenesDir(env = process.env) {
  return env.FATHOM_SCENES_DIR || "./scenes";
}

/** Resolve the embed ledger path: FATHOM_EMBED_LEDGER_PATH env, then ./embed/embed-ledger.json (the scenesDir resolution order — an explicitly empty env value falls back to the default). */
export function resolveLedgerPath(env = process.env) {
  return env.FATHOM_EMBED_LEDGER_PATH || "./embed/embed-ledger.json";
}

/**
 * Resolve the listen port: FATHOM_EMBED_PORT env, then 4174 (the sibling env
 * vars' resolution order — an explicitly empty env value falls back to the
 * default instead of aborting startup). Garbage/out-of-range values still
 * resolve to numbers the main entry rejects (NaN / <=0 / >65535 -> exit 2).
 * An EXPLICITLY empty value falls back with a warning (R1/R4-port-empty-
 * fallback): the fallback stays, but operators who relied on the old loud
 * abort keep an observable signal.
 */
export function resolveEmbedPort(env = process.env) {
  if (env.FATHOM_EMBED_PORT === "") {
    console.warn(
      "embed: FATHOM_EMBED_PORT is explicitly empty; falling back to the default port 4174",
    );
  }
  return Number(env.FATHOM_EMBED_PORT || 4174);
}

// --- log hygiene (R1-ledger-log-injection / R4-feed-teardown-silent) ----------------

/** Max length of a sanitized value interpolated into a log line (chars). */
const LOG_ID_MAX_LEN = 80;

/**
 * Rollover cap for the live feed-teardown counters (R1-feed-teardown-stats-
 * unbounded): a live counter never reaches the cap — it rolls over to zero
 * and the lifetime total keeps counting, so the exposed shape stays fixed.
 */
const FEED_TEARDOWN_STATS_CAP = 1_000;

/** Cap on per-server errored-teardown detail warnings (R4-feed-error-log-unbounded). */
const FEED_ERROR_WARN_DETAIL_CAP = 5;

/**
 * Quiet period after which the errored-teardown warn budget RE-ARMS
 * (R1-feed-error-warn-permanent-mute / R4-feed-error-warn-cap-forever): the
 * detail budget latches only WITHIN a storm — a feed that stays quiet for
 * this long and fails again later gets a fresh budget, so a permanent mute
 * is impossible.
 */
const FEED_ERROR_WARN_QUIET_MS = 60_000;

/**
 * Sanitize an untrusted value interpolated into a console warning: escape
 * control characters (newlines, CR, NUL, ESC, ...) so a corrupted/hostile
 * value can never forge a log line, and truncate to a sane length so it
 * cannot flood the log. Truncation is SURROGATE-SAFE (R3-sanitize-
 * truncation-surrogate): the cut never splits a surrogate pair — a dangling
 * high surrogate at the cut is dropped. The truncation suffix reports the
 * EMITTED (escaped) length, not the raw input's length (escapes expand the
 * value, so the raw length would understate it). Exported for the contract
 * tests (additive surface).
 */
export function sanitizeLogValue(value, maxLen = LOG_ID_MAX_LEN) {
  const raw = String(value);
  const escaped = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  if (escaped.length <= maxLen) {
    return escaped;
  }
  let cut = escaped.slice(0, maxLen);
  const lastCodeUnit = cut.charCodeAt(cut.length - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    cut = cut.slice(0, -1); // never leave a dangling high surrogate
  }
  return `${cut}...(truncated, ${escaped.length} chars)`;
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
 * Scrub host paths out of an error message (the workspace bridge discipline):
 * the scenes dir never leaks to the client.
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
  out = out.replace(/file:\/\/[^\s'"<>]*/g, "<path>");
  out = out.replace(/\b[A-Za-z]:[\\/][^\s'"<>]*/g, "<path>");
  out = out.replace(
    new RegExp(`/(?:${POSIX_FILESYSTEM_ROOTS})(?:/[^\\s'"<>]*)*(?![A-Za-z0-9_-])`, "g"),
    "<path>",
  );
  out = out.replace(
    /\/(?:[^\s'"<>]*\/)*[^\s'"<>]*\.[A-Za-z0-9]{1,10}(?=[\s'"<>,;:.)\]]|$)/g,
    "<path>",
  );
  return out;
}

/** Map a typed domain error code to its HTTP status (the workspace bridge contract). */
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
  return 422;
}

/** Send a typed core error (scrubbed of host paths) or a 500 `internal` for an unknown failure. */
function sendCoreError(res, scenesDir, core, error, internalMessage) {
  if (error instanceof core.FathomError) {
    sendError(res, statusForErrorCode(error.code), error.code, scrub(error.message, scenesDir));
    return;
  }
  sendError(res, 500, "internal", internalMessage);
}

// --- embed version negotiation (spec §2.3) --------------------------------------

/**
 * Negotiate the embed contract version from the X-Fathom-Embed request
 * header. Explicit negotiation or NOTHING: a missing declaration is a typed
 * `embed_version_required` failure and a non-negotiable version is a typed
 * `unsupported_embed_version` failure — there is no silent best-effort mode.
 * Returns true when the request may proceed.
 */
function negotiateEmbedVersion(req, res) {
  const declared = req.headers["x-fathom-embed"];
  if (typeof declared !== "string" || declared.trim() === "") {
    sendError(
      res,
      400,
      "embed_version_required",
      "the embed contract requires the X-Fathom-Embed header declaring the embed protocol version (explicit negotiation or nothing — no best-effort mode)",
    );
    return false;
  }
  const version = declared.trim();
  if (!SUPPORTED_EMBED_VERSIONS.includes(version)) {
    sendError(
      res,
      400,
      "unsupported_embed_version",
      `unsupported embed protocol version '${version}' (supported: ${SUPPORTED_EMBED_VERSIONS.join(", ")})`,
    );
    return false;
  }
  return true;
}

// --- GET /embed/handshake ---------------------------------------------------------

/**
 * GET /embed/handshake: negotiate the embed contract and report the scene
 * contract (spec §2.3 / §7). The two contracts stay separate: the handshake
 * answers with the embed `embed_protocol_version` and the scene
 * `scene_schema_version` (the core's single source — never a hardcoded copy).
 */
function handleHandshake(res, core) {
  sendJson(res, 200, {
    embed_protocol_version: EMBED_PROTOCOL_VERSION,
    scene_schema_version: core.SCHEMA_VERSION,
    capabilities: { feed: ["sse", "poll"], actions: "proposal-ledger" },
    auth: "loopback-only",
  });
}

// --- GET /embed/feed: the SSE scene change feed (spec §2.2) ------------------------

/**
 * GET /embed/feed?space_id=…: the live scene change feed over SSE. The feed
 * only READS (spec §2.2: the event payload is a notification, never a write
 * channel — the only way to mutate stays the proposal face). Subscribe
 * requires the negotiated embed version and a valid space_id; the scene must
 * exist at subscribe time (404 scene_not_found). On subscribe the feed emits
 * a `ready` event with the negotiated contract and the current scene version;
 * thereafter it polls the stored scene through the core getScene (the
 * validated, upgrade-on-read path) and emits a `scene-updated` notification
 * whenever the validated scene changes. A tick whose read fails (the scene
 * was deleted, or the file is mid-write) degrades silently — the feed never
 * crashes and never emits an invalid scene. Writes to a closed response are
 * guarded (a destroyed/ended response is never written, and a res 'error'
 * tears the feed down like a disconnect): a write to a closed response would
 * emit an unhandled 'error' event and crash the process. Heartbeat comments
 * keep the stream alive; the timers are cleared on client disconnect (clean
 * teardown). Teardown accounting (R4-feed-teardown-silent): an orderly client
 * close and a socket-level feed failure run the SAME cleanup, but they are
 * distinguished for observability — the errored path bumps
 * `server.feedTeardownStats.errored` and logs one sanitized line; the closed
 * path bumps `server.feedTeardownStats.closed`. The counters are BOUNDED
 * (R1-feed-teardown-stats-unbounded): live counters roll over at
 * `feedTeardownStatsCap` (validated: finite and >= 1, else the default 1000)
 * while the lifetime totals (`closedTotal` / `erroredTotal`) keep counting —
 * the totals are the MONOTONIC source, the live counters wrap — and the
 * errored-path log line is capped per server with a single summary line that
 * carries the window's rate and RE-ARMS after a quiet period
 * (R4-feed-error-log-unbounded / R1-feed-error-warn-permanent-mute). The
 * socket-level listener attaches GUARANTEED (R4-socket-listener-attach-gap):
 * ServerResponse emits 'socket' on every assign/reassign, so the listener is
 * attached even when res.socket is null at setup or replaced later.
 */
export function handleFeed(req, res, scenesDir, core, searchParams, options, sseClients, feedTeardown) {
  if (!negotiateEmbedVersion(req, res)) return;
  const spaceId = searchParams.get("space_id");
  if (typeof spaceId !== "string" || !core.SPACE_ID_PATTERN.test(spaceId)) {
    sendError(
      res,
      400,
      "invalid_input",
      `invalid space_id '${String(spaceId)}' (expected page:<slug> or xspace:<slug>)`,
    );
    return;
  }
  let baseline;
  try {
    baseline = core.getScene(scenesDir, spaceId);
  } catch (error) {
    sendCoreError(res, scenesDir, core, error, "internal error while reading the scene for the feed");
    return;
  }

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    "connection": "keep-alive",
  });
  res.flushHeaders();

  // Write-after-close guard: a write to a closed/ended response emits an
  // unhandled 'error' event (which crashes the process), so every write goes
  // through the canWrite() check, and a res 'error' tears the feed down
  // exactly like a disconnect (clean teardown).
  let pollTimer;
  let heartbeatTimer;
  const canWrite = () => !res.destroyed && !res.writableEnded;
  // Teardown accounting (R4-feed-teardown-silent): the first teardown signal
  // wins; cleanup stays idempotent (timers cleared, client unregistered).
  let teardownKind = null;
  const cleanup = () => {
    clearInterval(pollTimer);
    clearInterval(heartbeatTimer);
    sseClients.delete(res);
    if (attachedSocket) {
      attachedSocket.off("error", onSocketError);
      attachedSocket = null;
    }
  };
  const noteTeardown = (kind, error) => {
    if (teardownKind !== null) return;
    teardownKind = kind;
    if (kind === "errored") {
      feedTeardown.note("errored");
      // BOUNDED (R4-feed-error-log-unbounded): the same detail-cap + summary
      // pattern as the ledger load warnings — a feed storm cannot flood stderr.
      feedTeardown.warnError(
        `embed: SSE feed torn down by a socket-level error (space_id=${sanitizeLogValue(spaceId)}): ${sanitizeLogValue(error?.message ?? error)}`,
      );
    } else {
      feedTeardown.note("closed");
    }
    cleanup();
  };
  const onSocketError = (error) => noteTeardown("errored", error);
  res.on("close", () => noteTeardown("closed"));
  res.on("error", (error) => noteTeardown("errored", error));
  // Node surfaces socket-level failures (e.g. ECONNRESET when the client RSTs
  // the connection) on the SOCKET, not on res — listen there too so a
  // socket-level feed failure is distinguished from an orderly client close.
  // GUARANTEED attach (R4-socket-listener-attach-gap): ServerResponse emits
  // 'socket' whenever a socket is assigned or replaced (assignSocket), so the
  // listener attaches even when res.socket is null at setup or the socket is
  // replaced later — the .errored accounting is guaranteed, not best-effort.
  let attachedSocket = null;
  const attachSocketError = (socket) => {
    if (teardownKind !== null || !socket || socket === attachedSocket) return;
    if (attachedSocket) attachedSocket.off("error", onSocketError);
    attachedSocket = socket;
    socket.on("error", onSocketError);
  };
  attachSocketError(res.socket);
  res.on("socket", attachSocketError);

  const sendEvent = (event, data) => {
    if (!canWrite()) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  sendEvent("ready", {
    embed_protocol_version: EMBED_PROTOCOL_VERSION,
    space_id: spaceId,
    schema_version: baseline.schema_version,
  });

  // Change detection through the validated read path: the serialized scene is
  // the baseline; a tick that cannot read (deleted scene, mid-write file)
  // degrades silently instead of emitting or crashing.
  let lastSerialized = JSON.stringify(baseline);
  pollTimer = setInterval(() => {
    let current;
    try {
      current = core.getScene(scenesDir, spaceId);
    } catch {
      return; // degraded tick: the scene is missing or mid-write
    }
    const serialized = JSON.stringify(current);
    if (serialized === lastSerialized) return;
    lastSerialized = serialized;
    sendEvent("scene-updated", {
      space_id: spaceId,
      schema_version: current.schema_version,
      changed_at: new Date().toISOString(),
    });
  }, options.feedPollMs);
  heartbeatTimer = setInterval(() => {
    if (!canWrite()) return;
    res.write(": heartbeat\n\n");
  }, options.heartbeatMs);

  sseClients.add(res);
}

// --- GET /embed/scenes/:spaceId -----------------------------------------------------

/**
 * GET /embed/scenes/:spaceId: the validated, upgrade-on-read scene via the
 * core getScene (the same reader the workspace bridge and the MCP server use
 * — validation and the version lift are the core's, never re-implemented
 * here). The id is grammar-checked against the single-source SPACE_ID_PATTERN
 * BEFORE any filesystem access: 400 invalid_input. Typed domain failures map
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
    sendError(res, 500, "internal", "internal error while reading the scene");
  }
}

// --- action face: proposals (ADR 0005, mirroring the workspace bridge) ---------------

/** Upper bound for a write-endpoint request body (bytes). */
const MAX_WRITE_BODY_BYTES = 1_000_000;

/**
 * Read and parse a JSON request body for the write endpoints. Returns
 * { ok: true, value } or { ok: false, error }: malformed JSON, an oversized
 * body or a non-object body is a typed invalid_input failure (the endpoint
 * contract), never a crash. Never rejects.
 */
function readJsonBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (tooLarge) return; // keep draining; the cap is already decided
      size += chunk.length;
      if (size > MAX_WRITE_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        resolve({ ok: false, error: "request body is too large" });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        resolve({ ok: false, error: "request body is not valid JSON" });
        return;
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        resolve({ ok: false, error: "request body must be a JSON object" });
        return;
      }
      resolve({ ok: true, value: parsed });
    });
    req.on("error", () => resolve({ ok: false, error: "could not read the request body" }));
  });
}

/**
 * POST /embed/proposals (ADR 0005 / spec §3): create a PENDING proposal
 * through the core proposeAction — record-only, mirroring the workspace
 * bridge write path. The body is validated against the core's own grammar
 * (SPACE_ID_PATTERN, CHANGE_KINDS; the payload shape and every per-kind rule
 * stay the core's — no double casts) plus the editing contract (the optional
 * `target` — the edited element id, defaulting to the space_id — and
 * payload.element_id REQUIRED for the modify/discard editing kinds). The
 * scene is read through the core getScene (404 scene_not_found for an
 * unknown space), and the resulting pending agent_action is recorded in the
 * embed ledger. The write path NEVER mutates the scene or the store: the
 * scene file stays byte-identical (the ledger file is the only written
 * artifact).
 */
function handlePropose(res, scenesDir, core, ledger, body) {
  const spaceId = body.space_id;
  if (typeof spaceId !== "string" || !core.SPACE_ID_PATTERN.test(spaceId)) {
    sendError(
      res,
      400,
      "invalid_input",
      `invalid space_id '${String(spaceId)}' (expected page:<slug> or xspace:<slug>)`,
    );
    return;
  }
  const actor = body.actor;
  if (typeof actor !== "string" || actor.trim() === "") {
    sendError(res, 400, "invalid_input", "actor must be a non-empty string");
    return;
  }
  if (!core.CHANGE_KINDS.includes(body.change_kind)) {
    sendError(
      res,
      400,
      "invalid_input",
      `invalid change_kind '${String(body.change_kind)}' (expected one of ${core.CHANGE_KINDS.join(", ")})`,
    );
    return;
  }
  // The optional `target` is the proposal target (the edited element id for
  // modify/discard); it defaults to the space_id. The core owns the target
  // grammar (a free string: element key, element id or description).
  let target = spaceId;
  if (body.target !== undefined) {
    if (typeof body.target !== "string" || body.target.trim() === "") {
      sendError(res, 400, "invalid_input", "target must be a non-empty string");
      return;
    }
    target = body.target;
  }
  // The editing kinds (modify = update label/content, discard = remove)
  // REQUIRE the edited element id in payload.element_id; the core
  // additionally validates the element's existence at propose time.
  if (body.change_kind === "modify" || body.change_kind === "discard") {
    const payload = body.payload;
    if (
      payload === null ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      typeof payload.element_id !== "string" ||
      payload.element_id.trim() === ""
    ) {
      sendError(
        res,
        400,
        "invalid_input",
        `change_kind '${body.change_kind}' requires payload.element_id (the edited element id)`,
      );
      return;
    }
  }
  const preview = body.preview !== undefined ? body.preview : `Propose '${body.change_kind}' on ${spaceId}`;
  if (typeof preview !== "string" || preview.trim() === "") {
    sendError(res, 400, "invalid_input", "preview must be a non-empty string");
    return;
  }
  if (
    body.payload !== undefined &&
    (body.payload === null || typeof body.payload !== "object" || Array.isArray(body.payload))
  ) {
    sendError(res, 400, "invalid_input", "payload must be an object");
    return;
  }
  // The optional `variants` candidate set is forwarded to the core
  // proposeAction, which owns its grammar (2..5 entries, unique variant_ids,
  // per-entry payload validation — every failure is a typed FathomError
  // mapped to 400 invalid_input below). The bridge never re-implements the
  // candidate-set validation.
  if (body.variants !== undefined && !Array.isArray(body.variants)) {
    sendError(res, 400, "invalid_input", "variants must be an array of candidate entries");
    return;
  }

  let scene;
  try {
    scene = core.getScene(scenesDir, spaceId);
  } catch (error) {
    sendCoreError(res, scenesDir, core, error, "internal error while reading the scene for the proposal");
    return;
  }

  let next;
  try {
    next = core.proposeAction(scene, {
      change_kind: body.change_kind,
      target,
      preview,
      origin: actor,
      ...(body.payload !== undefined ? { payload: body.payload } : {}),
      ...(body.variants !== undefined ? { variants: body.variants } : {}),
    });
  } catch (error) {
    if (error instanceof core.FathomError) {
      // Every proposeAction failure is a validation failure of the proposal
      // input: the endpoint contract is 400 invalid_input (the core's typed
      // message stays, scrubbed; the scenes dir never leaks).
      sendError(res, 400, "invalid_input", scrub(error.message, scenesDir));
      return;
    }
    sendError(res, 500, "internal", "internal error while creating the proposal");
    return;
  }

  // Invariant (the workspace bridge discipline): proposeAction appends
  // exactly one NEW pending agent_action and never touches existing elements.
  const before = new Set(scene.semantic_layer.agent_actions.map((action) => action.proposal_id));
  const added = next.semantic_layer.agent_actions.filter((action) => !before.has(action.proposal_id));
  if (added.length !== 1 || added[0].state !== "pending") {
    sendError(res, 500, "internal", "internal error while recording the proposal");
    return;
  }
  const created = added[0];
  // Record-only (spec §3): the pending proposal lives in the embed ledger —
  // the scene and the store are never written from this request.
  ledger.set(created.proposal_id, { space_id: spaceId, record: created });
  sendJson(res, 201, { proposal_id: created.proposal_id, status: "pending" });
}

/**
 * POST /embed/proposals/:id/decide (ADR 0005 / spec §3): record a human
 * decision on a pending proposal through the core decideProposal, mirroring
 * the workspace bridge. The decision may carry `selected_variant` (required
 * for accepted/modified on a proposal with variants) and `patch` (for a
 * modified decision). The decision is recorded in the embed ledger and the
 * decided proposal is returned; the scene is read through the core getScene
 * but NEVER written — applying an accepted change to the scene is out of
 * scope for the bridge write path (the proposal -> human-decision discipline
 * stays record-only here).
 */
function handleDecide(res, scenesDir, core, ledger, rawId, body) {
  let proposalId;
  try {
    proposalId = decodeURIComponent(rawId);
  } catch {
    sendError(res, 404, "not_found", "no route for the proposal id");
    return;
  }
  if (!core.PROPOSAL_ID_PATTERN.test(proposalId)) {
    sendError(res, 404, "not_found", `unknown proposal id '${proposalId}'`);
    return;
  }
  const entry = ledger.get(proposalId);
  if (!entry) {
    sendError(res, 404, "not_found", `unknown proposal id '${proposalId}'`);
    return;
  }
  if (entry.record.state !== "pending") {
    sendError(
      res,
      409,
      "already_decided",
      `proposal '${proposalId}' is already '${entry.record.state}'`,
    );
    return;
  }

  // Bridge-side actor validation (mirrors the propose route and the
  // documented contract): a missing/empty/non-string actor is a typed
  // invalid_input failure BEFORE any scene I/O — the core would reject it
  // too, but the bridge never forwards an invalid decision body to the core.
  const actor = body.actor;
  if (typeof actor !== "string" || actor.trim() === "") {
    sendError(res, 400, "invalid_input", "actor must be a non-empty string");
    return;
  }

  let scene;
  try {
    scene = core.getScene(scenesDir, entry.space_id);
  } catch (error) {
    sendCoreError(res, scenesDir, core, error, "internal error while reading the scene for the decision");
    return;
  }

  // decideProposal is scene-pure: the pending record lives in the embed
  // ledger, so it is injected into an in-memory clone for the decision — the
  // stored scene is never written.
  const working = scene.semantic_layer.agent_actions.some((action) => action.proposal_id === proposalId)
    ? scene
    : {
        ...scene,
        semantic_layer: {
          ...scene.semantic_layer,
          agent_actions: [...scene.semantic_layer.agent_actions, entry.record],
        },
      };

  const decision = {
    proposal_id: proposalId,
    outcome: body.outcome,
    actor,
  };
  if (body.selected_variant !== undefined) {
    if (typeof body.selected_variant !== "string" || body.selected_variant.trim() === "") {
      sendError(res, 400, "invalid_input", "selected_variant must be a non-empty string");
      return;
    }
    const variants = entry.record.variants;
    if (
      variants !== undefined &&
      !variants.some((variant) => variant.variant_id === body.selected_variant)
    ) {
      sendError(
        res,
        400,
        "invalid_input",
        `unknown selected_variant '${body.selected_variant}' (expected one of ${variants
          .map((variant) => variant.variant_id)
          .join(", ")})`,
      );
      return;
    }
    decision.selected_variant = body.selected_variant;
  }
  if (body.patch !== undefined) {
    if (body.patch === null || typeof body.patch !== "object" || Array.isArray(body.patch)) {
      sendError(res, 400, "invalid_input", "patch must be an object");
      return;
    }
    decision.patch = body.patch;
  }

  let decidedScene;
  try {
    decidedScene = core.decideProposal(working, decision);
  } catch (error) {
    if (error instanceof core.FathomError) {
      if (error.code === "unknown_proposal") {
        sendError(res, 404, "not_found", scrub(error.message, scenesDir));
        return;
      }
      if (error.code === "already_decided") {
        sendError(res, 409, "already_decided", scrub(error.message, scenesDir));
        return;
      }
      if (
        error.code === "invalid_outcome" ||
        error.code === "invalid_input" ||
        error.code === "invalid_variant"
      ) {
        sendError(res, 400, "invalid_input", scrub(error.message, scenesDir));
        return;
      }
      sendError(res, statusForErrorCode(error.code), error.code, scrub(error.message, scenesDir));
      return;
    }
    sendError(res, 500, "internal", "internal error while recording the decision");
    return;
  }

  const decided = decidedScene.semantic_layer.agent_actions.find(
    (action) => action.proposal_id === proposalId,
  );
  if (!decided) {
    sendError(res, 500, "internal", "internal error while recording the decision");
    return;
  }
  ledger.set(proposalId, { ...entry, record: decided });
  sendJson(res, 200, decided);
}

// --- durable embed ledger (mirrors the workspace proposal ledger) -------------------

/**
 * The on-disk ledger shape: { version: 1, entries: [{ proposal_id, space_id,
 * record }] } — the insertion order of the ledger Map is preserved.
 */
function ledgerToDisk(entries) {
  return {
    version: 1,
    entries: Array.from(entries, ([proposal_id, entry]) => ({
      proposal_id,
      space_id: entry.space_id,
      record: entry.record,
    })),
  };
}

/** Cap on per-entry malformed-ledger warnings at load (R4-ledger-warning-unbounded). */
const LEDGER_WARN_DETAIL_CAP = 5;

/**
 * Load the ledger from disk. A missing (or unreadable) file starts EMPTY —
 * never a crash; corrupt JSON, a wrong top-level shape or malformed entries
 * degrade the same way (malformed entries are skipped, the well-formed rest
 * load). The in-memory Map stays the working set; this is only the startup
 * load. Diagnostics are bounded and sanitized (R1-ledger-log-injection /
 * R4-ledger-warning-unbounded): at most LEDGER_WARN_DETAIL_CAP per-entry
 * lines (interpolated ids escaped so a hostile ledger cannot forge log
 * lines), then ONE summary line — stderr stays bounded however corrupt the
 * file is.
 */
function loadLedger(ledgerPath) {
  let text;
  try {
    text = readFileSync(ledgerPath, "utf8");
  } catch {
    return new Map(); // missing (or unreadable) -> start empty
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    console.warn("embed: the proposal ledger file is corrupt; starting with an empty ledger");
    return new Map();
  }
  const raw = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object" && Array.isArray(parsed.entries)
      ? parsed.entries
      : null;
  if (raw === null) {
    console.warn("embed: the proposal ledger file has an unexpected shape; starting with an empty ledger");
    return new Map();
  }
  const entries = new Map();
  let malformedCount = 0;
  let detailEmitted = 0;
  const warnMalformed = (message) => {
    malformedCount += 1;
    if (detailEmitted >= LEDGER_WARN_DETAIL_CAP) return;
    detailEmitted += 1;
    console.warn(message);
  };
  for (const [index, item] of raw.entries()) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      warnMalformed(`embed: skipping malformed ledger entry #${index}: not an object`);
      continue;
    }
    const { proposal_id, space_id, record } = item;
    if (typeof proposal_id !== "string" || typeof space_id !== "string") {
      warnMalformed(`embed: skipping malformed ledger entry #${index}: proposal_id/space_id must be strings`);
      continue;
    }
    if (record === null || typeof record !== "object" || Array.isArray(record)) {
      warnMalformed(
        `embed: skipping malformed ledger entry #${index} ('${sanitizeLogValue(proposal_id)}'): record must be an object`,
      );
      continue;
    }
    if (record.proposal_id !== proposal_id) {
      // key/record mismatch: skip
      warnMalformed(
        `embed: skipping malformed ledger entry #${index} ('${sanitizeLogValue(proposal_id)}'): record.proposal_id does not match the entry key`,
      );
      continue;
    }
    entries.set(proposal_id, { space_id, record });
  }
  if (malformedCount > LEDGER_WARN_DETAIL_CAP) {
    console.warn(
      `embed: the proposal ledger load skipped ${malformedCount} malformed entries in total (per-entry detail capped at ${LEDGER_WARN_DETAIL_CAP})`,
    );
  }
  return entries;
}

/**
 * Persist the ledger ATOMICALLY (write a temp file in the same directory, then
 * rename over the target — a reader never sees a half-written ledger). A
 * persistence failure degrades to a warning: the in-memory ledger stays the
 * working set and the bridge keeps serving. The temp file is removed on BOTH
 * failure paths (the write and the rename) so a failed persist never leaves
 * an orphaned temp file behind.
 */
function persistLedger(ledgerPath, entries) {
  const dir = dirname(ledgerPath);
  const tmp = join(dir, `.${basename(ledgerPath)}.${process.pid}.tmp`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, JSON.stringify(ledgerToDisk(entries), null, 2) + "\n", "utf8");
    renameSync(tmp, ledgerPath);
  } catch (error) {
    // Best-effort cleanup of the temp file (it may not exist if the write
    // itself failed before creating it); the warning stays the only signal.
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to remove
    }
    console.warn(`embed: could not persist the proposal ledger: ${error?.message ?? error}`);
  }
}

/**
 * The embed bridge proposal ledger (ADR 0005 write path): the in-memory Map
 * is the working set; every mutation (propose/decide) is persisted atomically
 * to ledgerPath, and the file is loaded on construction (missing/corrupt ->
 * empty, never a crash). The handlers keep the Map interface (get/set).
 */
function createProposalLedger(ledgerPath) {
  const entries = loadLedger(ledgerPath);
  return {
    get(proposalId) {
      return entries.get(proposalId);
    },
    set(proposalId, entry) {
      entries.set(proposalId, entry);
      persistLedger(ledgerPath, entries);
    },
  };
}

// --- the server ------------------------------------------------------------------------

/** The loopback hostnames the bridge accepts in Host/Origin (the workspace bridge discipline). */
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
 * Build the embed bridge's http.Server. Exported for the contract tests
 * (embed/test/embed-bridge.test.mjs): they start it on an ephemeral port
 * against temp scenes dirs. `core` is the loaded core module (loadCore);
 * `scenesDir` is the resolved scenes directory; `ledgerPath` is the resolved
 * embed ledger file (resolveLedgerPath); `feedPollMs` / `heartbeatMs` tune
 * the SSE feed (defaults 1000 / 15000 ms); `feedTeardownStatsCap` bounds the
 * live feed-teardown counters (default 1000 — R1-feed-teardown-stats-
 * unbounded; the lifetime totals keep counting past the rollover; a
 * non-finite or < 1 value falls back to the default —
 * R3-feed-teardown-stats-cap-validation); `feedErrorWarnQuietMs` is the
 * quiet period after which the errored-teardown warn budget re-arms
 * (default 60000 ms — R1-feed-error-warn-permanent-mute).
 */
export function createServer({
  scenesDir,
  core,
  ledgerPath = resolveLedgerPath(),
  feedPollMs = 1000,
  heartbeatMs = 15_000,
  feedTeardownStatsCap = FEED_TEARDOWN_STATS_CAP,
  feedErrorWarnQuietMs = FEED_ERROR_WARN_QUIET_MS,
}) {
  // The bridge's proposal ledger (ADR 0005 write path): pending proposals and
  // their recorded human decisions, keyed by proposal_id. DURABLE: loaded
  // from ledgerPath on construction and persisted atomically on every
  // mutation, so proposals survive a bridge restart. The write path never
  // mutates the scene or the store — the ledger file is the only written
  // artifact.
  const proposalLedger = createProposalLedger(ledgerPath);
  // Open SSE feeds: server.close() ends every one of them (clean teardown).
  const sseClients = new Set();
  // Feed teardown accounting (R4-feed-teardown-silent): orderly client closes
  // vs socket-level feed failures — exposed on the server for observability
  // and pinned by the contract tests. BOUNDED (R1-feed-teardown-stats-
  // unbounded): the live counters roll over at the cap (they never reach it)
  // while the lifetime totals keep counting — the exposed shape is fixed, so
  // a future serialization can never leak an unbounded per-client record.
  const feedTeardownStats = { closed: 0, errored: 0, closedTotal: 0, erroredTotal: 0 };
  // VALIDATED cap (R1-feed-teardown-stats-cap-unvalidated /
  // R3-feed-teardown-stats-cap-validation): a non-finite or < 1 cap (NaN,
  // Infinity, 0, a negative) would poison the modulo and corrupt the live
  // counters — it falls back to the default instead.
  const statsCap =
    Number.isFinite(feedTeardownStatsCap) && feedTeardownStatsCap >= 1
      ? feedTeardownStatsCap
      : FEED_TEARDOWN_STATS_CAP;
  const noteFeedTeardown = (kind) => {
    const key = kind === "errored" ? "errored" : "closed";
    feedTeardownStats[key] = (feedTeardownStats[key] + 1) % statsCap;
    feedTeardownStats[`${key}Total`] += 1;
  };
  // Errored-teardown warnings are BOUNDED with the same pattern as the ledger
  // load warnings (R4-feed-error-log-unbounded): at most
  // FEED_ERROR_WARN_DETAIL_CAP detail lines per window, then ONE summary line
  // carrying the window's RATE (count + duration) — a feed storm cannot flood
  // stderr. The budget RE-ARMS after a quiet period
  // (R1-feed-error-warn-permanent-mute / R4-feed-error-warn-cap-forever): a
  // storm mutes itself, but a feed that recovers and fails again later is
  // never permanently silenced.
  const warnQuietMs =
    Number.isFinite(feedErrorWarnQuietMs) && feedErrorWarnQuietMs >= 0
      ? feedErrorWarnQuietMs
      : FEED_ERROR_WARN_QUIET_MS;
  let feedErrorWarnDetailEmitted = 0;
  let feedErrorWarnSummaryEmitted = false;
  let feedErrorWarnWindowStart = null;
  let feedErrorWarnWindowCount = 0;
  let lastErroredWarnAt = null;
  const warnFeedTeardownError = (message) => {
    const now = Date.now();
    if (lastErroredWarnAt === null) {
      feedErrorWarnWindowStart = now;
      feedErrorWarnWindowCount = 0;
    } else if (now - lastErroredWarnAt > warnQuietMs) {
      // QUIET PERIOD: re-arm the detail budget and start a fresh window.
      feedErrorWarnDetailEmitted = 0;
      feedErrorWarnSummaryEmitted = false;
      feedErrorWarnWindowStart = now;
      feedErrorWarnWindowCount = 0;
    }
    lastErroredWarnAt = now;
    feedErrorWarnWindowCount += 1;
    if (feedErrorWarnDetailEmitted < FEED_ERROR_WARN_DETAIL_CAP) {
      feedErrorWarnDetailEmitted += 1;
      console.warn(message);
      return;
    }
    if (!feedErrorWarnSummaryEmitted) {
      feedErrorWarnSummaryEmitted = true;
      // RATE/TIMESTAMP (R4-suppression-summary-not-rate-limited): the summary
      // carries the window's error count and its duration so an operator can
      // tell a storm from a quiet feed.
      const windowSeconds = Math.max(
        1,
        Math.round((now - (feedErrorWarnWindowStart ?? now)) / 1000),
      );
      console.warn(
        `embed: suppressing further SSE feed errored-teardown warnings (${feedErrorWarnWindowCount} errored teardowns in the last ~${windowSeconds}s; per-server detail capped at ${FEED_ERROR_WARN_DETAIL_CAP}; the errored counter keeps counting; the budget re-arms after ${warnQuietMs}ms of quiet)`,
      );
    }
  };
  const feedTeardown = { note: noteFeedTeardown, warnError: warnFeedTeardownError };

  const server = createHttpServer(async (req, res) => {
    // DNS-rebinding guard (the workspace bridge discipline): the bridge binds
    // 127.0.0.1 and is a local-only surface. A rebinding page reaches it
    // through the victim's browser with a Host (and possibly Origin) the
    // bridge does not own; anything that is not loopback is rejected BEFORE
    // routing, so no route and no scene data is ever served to it.
    if (
      !isLoopbackHost(req.headers.host) ||
      (req.headers.origin !== undefined && !isLoopbackOrigin(req.headers.origin))
    ) {
      sendError(
        res,
        403,
        "forbidden_host",
        "the embed bridge is a loopback-only local surface; this request's Host/Origin is not loopback",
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

    // ACTION FACE (ADR 0005 / spec §3): POST /embed/proposals and
    // POST /embed/proposals/:id/decide are the only non-GET surface —
    // record-only proposal creation and human-decision recording; they never
    // mutate the scene or the store. Every other non-GET method is rejected
    // before routing.
    const decideMatch =
      req.method === "POST" ? pathname.match(/^\/embed\/proposals\/([^/]+)\/decide$/) : null;
    if (req.method === "POST" && (pathname === "/embed/proposals" || decideMatch)) {
      try {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendError(res, 400, "invalid_input", body.error);
          return;
        }
        if (pathname === "/embed/proposals") {
          handlePropose(res, scenesDir, core, proposalLedger, body.value);
        } else {
          handleDecide(res, scenesDir, core, proposalLedger, decideMatch[1], body.value);
        }
      } catch {
        sendError(res, 500, "internal", "internal error while handling the proposal request");
      }
      return;
    }

    // READ-ONLY + FEED: every other non-GET method is rejected before routing
    // — no endpoint can mutate the scene or the store.
    if (req.method !== "GET") {
      sendError(res, 405, "method_not_allowed", `'${req.method}' is not allowed on this route`);
      return;
    }

    if (pathname === "/embed/handshake") {
      if (!negotiateEmbedVersion(req, res)) return;
      handleHandshake(res, core);
      return;
    }
    if (pathname === "/embed/feed") {
      handleFeed(req, res, scenesDir, core, url.searchParams, { feedPollMs, heartbeatMs }, sseClients, feedTeardown);
      return;
    }
    if (pathname.startsWith("/embed/scenes/")) {
      const rawId = pathname.slice("/embed/scenes/".length);
      if (rawId.length === 0 || rawId.includes("/")) {
        sendError(res, 404, "not_found", `no route for '${pathname}'`);
        return;
      }
      handleScene(res, scenesDir, core, rawId);
      return;
    }
    sendError(res, 404, "not_found", `no route for '${pathname}'`);
  });

  // Clean teardown at shutdown: end every open SSE feed before closing, so
  // server.close() never hangs on a live stream.
  const nativeClose = server.close.bind(server);
  server.close = (...args) => {
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // a feed that is already gone needs no ending
      }
    }
    sseClients.clear();
    return nativeClose(...args);
  };
  server.feedTeardownStats = feedTeardownStats;
  return server;
}

/**
 * Honest bind self-report (R4-bind-selfreport-fallback-mislabels): describe
 * the ACTUAL server.address() result without ever claiming a TCP URL the
 * server is not bound to. A TCP address object becomes its http URL (IPv6
 * literals keep their brackets); a string is a pipe/Unix socket path;
 * a null/undefined address (not listening) is "unknown". Exported for the
 * contract tests (additive surface).
 */
export function describeBindAddress(bound) {
  if (bound === null || bound === undefined) return "unknown";
  if (typeof bound === "string") return `unix pipe ${bound}`;
  if (typeof bound !== "object" || typeof bound.address !== "string") return "unknown";
  if (bound.family === "IPv6" || bound.address.includes(":")) {
    return `http://[${bound.address}]:${bound.port}`;
  }
  return `http://${bound.address}:${bound.port}`;
}

// --- main ------------------------------------------------------------------------------

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const core = await loadCore();
  const scenesDir = resolveScenesDir();
  const ledgerPath = resolveLedgerPath();
  const port = resolveEmbedPort();
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error(`embed: invalid FATHOM_EMBED_PORT '${process.env.FATHOM_EMBED_PORT}'`);
    process.exit(2);
  }
  const server = createServer({ scenesDir, core, ledgerPath });
  // 127.0.0.1 only: the bridge is a local-first surface, never a network service.
  server.listen(port, "127.0.0.1", () => {
    // Truthful self-report (R1-lsof-absent-bind-probe-degrades /
    // R3-probe1-selfreport-fallback / R4-bind-selfreport-fallback-mislabels):
    // describe the ACTUAL bound address from server.address() — never claim a
    // TCP loopback URL the server is not bound to (a pipe/Unix address or a
    // null address is reported as such). The lsof-absent probe fallback then
    // verifies the real bind.
    console.log(
      `FATHOM embed bridge on ${describeBindAddress(server.address())} — scenes dir: ${scenesDir} — ledger: ${ledgerPath}`,
    );
  });
  server.on("error", (error) => {
    console.error(`embed: server error: ${error.message}`);
    process.exit(1);
  });
}