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
 * WRITE PATH (ADR 0005, odd/tasks/fathom-workspace-writepath.md S2): the
 * bridge grows the proposal -> human-decision discipline as its ONLY write
 * surface — POST /api/proposals creates a `pending` proposal through the
 * core proposeAction (record-only) and POST /api/proposals/:id/decide
 * records a human decision through the core decideProposal. Neither endpoint
 * ever mutates the scene or the store: the pending proposal and the recorded
 * decision live in the bridge's DURABLE proposal ledger (UX increment 4 — a
 * JSON file at the `ledgerPath` option, FATHOM_LEDGER_PATH env, default
 * ./workspace/proposal-ledger.json; written atomically on every mutation and
 * loaded on startup, a missing/corrupt file degrades to an empty ledger),
 * the scene file stays byte-identical, and the ledger file is the only
 * document written from an HTTP request.
 * Every other non-GET method is rejected with 405 `method_not_allowed`.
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
 *   GET /api/proposals         -> ?space_id=… lists the bridge ledger entries
 *                                 for that space (proposal_id, state, preview,
 *                                 payload, variants — the records the write
 *                                 path already holds). READ-ONLY: a pure
 *                                 listing of the bridge ledger, no scene
 *                                 read, no write; the scene file stays
 *                                 byte-identical (ADR 0005). 400
 *                                 invalid_input for a missing/bad space_id;
 *                                 an unknown space lists empty (the ledger is
 *                                 the only record). Decisions still flow
 *                                 exclusively through POST /api/proposals/:id/
 *                                 decide.
 *   GET /api/sessions          -> ?space_id=… lists the work sessions of that
 *                                 space (UX increment 4 slice 2 —
 *                                 collaboration visibility). READ-ONLY over
 *                                 the core board reader (getBoard + the
 *                                 originating_space_id filter — the core has
 *                                 no dedicated session-list function): the
 *                                 board and the scenes are never written.
 *                                 A missing board (or scenes dir) degrades to
 *                                 an empty list, never a crash; 400
 *                                 invalid_input for a missing/bad space_id.
 *   GET /api/inbox             -> ?space_id=… (optional &limit=1..500) lists
 *                                 the decision-queue items of that space
 *                                 through the core listInbox aggregation
 *                                 (pending proposals, awaiting_input
 *                                 questions, returned results, open events —
 *                                 oldest first, with per-kind totals). The
 *                                 core owns the limit grammar (an invalid
 *                                 limit is its typed invalid_input -> 400).
 *                                 READ-ONLY: a missing board (or scenes dir)
 *                                 degrades to an empty list + zero totals,
 *                                 never a crash; 400 invalid_input for a
 *                                 missing/bad space_id.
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
 *                                 (/ui/tokens.css, /ui/glass.css) and the glass
 *                                 web-components script (/ui/components.js)
 *                                 from the repo's ui/ directory.
 *   POST /api/proposals        -> { space_id, actor, change_kind, target?,
 *                                 payload?, preview?, variants? } creates a
 *                                 PENDING proposal via the core proposeAction
 *                                 (record-only) and records it in the bridge
 *                                 ledger; returns 201 { proposal_id, status:
 *                                 "pending" }. `target` is the optional
 *                                 proposal target (UX increment 3 —
 *                                 human-authored editing: the edited element
 *                                 id; defaults to the space_id). The editing
 *                                 kinds `modify`/`discard` REQUIRE
 *                                 payload.element_id (the edited element; the
 *                                 core validates its existence — 400
 *                                 invalid_input). `variants` is the optional
 *                                 candidate set (2..5 entries, the core's
 *                                 grammar — UX increment 2): the proposal
 *                                 carries the candidate set and a decision
 *                                 must select one. 400 invalid_input (bad
 *                                 body / empty actor / bad change_kind /
 *                                 bad target / missing editing element_id /
 *                                 bad variants), 404 scene_not_found
 *                                 (unknown space). Never writes the scene.
 *   POST /api/proposals/:id/decide -> { outcome, actor, selected_variant?,
 *                                 patch? } records the human decision
 *                                 (accepted|modified|rejected) via the core
 *                                 decideProposal and returns the decided
 *                                 proposal; 404 not_found (unknown proposal
 *                                 id), 400 invalid_input (bad outcome /
 *                                 missing actor / bad selected_variant —
 *                                 unknown variant id on a candidate-set
 *                                 proposal / missing selected_variant on a
 *                                 candidate-set decision / bad patch), 409
 *                                 already_decided. Never writes the scene.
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
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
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
  // Write path (ADR 0005): the core proposal functions + their grammars.
  "proposeAction",
  "decideProposal",
  "CHANGE_KINDS",
  "PROPOSAL_ID_PATTERN",
  // Collaboration visibility (UX increment 4 slice 2): the core inbox
  // aggregation (the session listing reads through getBoard above).
  "listInbox",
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

/** Resolve the proposal ledger path: FATHOM_LEDGER_PATH env, then ./workspace/proposal-ledger.json (the scenesDir resolution order — an explicitly empty env value falls back to the default). */
export function resolveLedgerPath(env = process.env) {
  return env.FATHOM_LEDGER_PATH || "./workspace/proposal-ledger.json";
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

/**
 * Send a typed core error (scrubbed of host paths) or a 500 `internal` for an
 * unknown failure — the write-path handlers' shared error mapping (the same
 * discipline as the GET scene reader: never a stack trace, never a host path).
 */
function sendCoreError(res, scenesDir, core, error, internalMessage) {
  if (error instanceof core.FathomError) {
    sendError(res, statusForErrorCode(error.code), error.code, scrub(error.message, scenesDir));
    return;
  }
  sendError(res, 500, "internal", internalMessage);
}

// --- write path: proposals (ADR 0005) ------------------------------------------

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
 * POST /api/proposals (ADR 0005 / S2): create a PENDING proposal through the
 * core proposeAction — record-only. The body is validated against the core's
 * own grammar (SPACE_ID_PATTERN, CHANGE_KINDS; the payload shape and every
 * per-kind rule stay the core's — no double casts) plus the UX increment 3
 * editing contract (the optional `target` — the edited element id, defaulting
 * to the space_id — and payload.element_id REQUIRED for the modify/discard
 * editing kinds). The scene is read through the core getScene (404
 * scene_not_found for an unknown space), and the resulting pending
 * agent_action is recorded in the bridge's durable proposal ledger. The
 * write path NEVER mutates the scene or the store: no scene document is
 * written, the scene file stays byte-identical (the ledger file is the only
 * written artifact).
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
  // UX increment 3 (human-authored editing): the optional `target` is the
  // proposal target the viewer forwards (the edited element id for
  // modify/discard); it defaults to the space_id (the increment 1/2 behavior
  // — every existing caller proposes without a target). The core owns the
  // target grammar (a free string: element key, element id or description).
  let target = spaceId;
  if (body.target !== undefined) {
    if (typeof body.target !== "string" || body.target.trim() === "") {
      sendError(res, 400, "invalid_input", "target must be a non-empty string");
      return;
    }
    target = body.target;
  }
  // The editing kinds (modify = update label/content, discard = remove) are
  // the viewer's human-authored edit surface: they REQUIRE the edited element
  // id in payload.element_id (a payload-less or element-less edit proposal is
  // a typed invalid_input failure here; the core additionally validates the
  // element's existence at propose time — unknown_target -> 400 below).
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
  // UX increment 2 (candidate sets): the optional `variants` candidate set is
  // forwarded to the core proposeAction, which owns its grammar (2..5 entries,
  // unique variant_ids, per-entry payload validation — every failure is a
  // typed FathomError mapped to 400 invalid_input below). The bridge never
  // re-implements the candidate-set validation.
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

  // Invariant (the MCP _scene_propose discipline): proposeAction appends
  // exactly one NEW pending agent_action and never touches existing elements.
  const before = new Set(scene.semantic_layer.agent_actions.map((action) => action.proposal_id));
  const added = next.semantic_layer.agent_actions.filter((action) => !before.has(action.proposal_id));
  if (added.length !== 1 || added[0].state !== "pending") {
    sendError(res, 500, "internal", "internal error while recording the proposal");
    return;
  }
  const created = added[0];
  // Record-only (S2): the pending proposal lives in the bridge ledger — the
  // scene and the store are never written from this request.
  ledger.set(created.proposal_id, { space_id: spaceId, record: created });
  sendJson(res, 201, { proposal_id: created.proposal_id, status: "pending" });
}

/**
 * POST /api/proposals/:id/decide (ADR 0005 / S2): record a human decision on
 * a pending proposal through the core decideProposal. The decision may carry
 * `selected_variant` (UX increment 2 candidate sets: the candidate whose
 * payload is applied; required for accepted/modified on a proposal with
 * variants) and `patch` (for a modified decision). The decision is
 * recorded in the bridge ledger and the decided proposal is returned; the
 * scene is read through the core getScene but NEVER written — applying an
 * accepted change to the scene is out of scope for the bridge write path
 * (the proposal -> human-decision discipline stays record-only here).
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

  let scene;
  try {
    scene = core.getScene(scenesDir, entry.space_id);
  } catch (error) {
    sendCoreError(res, scenesDir, core, error, "internal error while reading the scene for the decision");
    return;
  }

  // decideProposal is scene-pure: the pending record lives in the bridge
  // ledger, so it is injected into an in-memory clone for the decision —
  // the stored scene is never written.
  const working = scene.semantic_layer.agent_actions.some((action) => action.proposal_id === proposalId)
    ? scene
    : {
        ...scene,
        semantic_layer: {
          ...scene.semantic_layer,
          agent_actions: [...scene.semantic_layer.agent_actions, entry.record],
        },
      };

  // UX increment 2 (candidate sets + modify): the decision may carry
  // `selected_variant` (the candidate whose payload is applied — REQUIRED for
  // accepted/modified on a proposal with variants, the core's rule) and
  // `patch` (for a modified decision, merged over the proposal payload patch).
  // The bridge validates the shapes and the selected_variant against the
  // proposal's variant ids BEFORE calling the core; the core stays the
  // authority (its typed invalid_variant/invalid_input failures map to 400
  // invalid_input below).
  const decision = {
    proposal_id: proposalId,
    outcome: body.outcome,
    actor: body.actor,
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

// --- /api/proposals (read-only ledger listing, UX increment 1) -------------------

/**
 * GET /api/proposals?space_id=… (ADR 0005, fathom-ux-workspace T1): the
 * READ-ONLY listing of the bridge proposal ledger for one space, so the
 * viewer can render pending proposals as ghosts on the canvas. A pure listing
 * of the in-memory records the write path already holds — no scene read, no
 * write, the scene file stays byte-identical. The space_id query parameter is
 * grammar-checked against the single-source SPACE_ID_PATTERN (400
 * invalid_input); an unknown space simply has no ledger entries (empty list).
 * Decisions never flow through this route: they stay exclusive to POST
 * /api/proposals/:id/decide.
 */
function handleProposalList(res, core, ledger, searchParams) {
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
  // Insertion order (the ledger Map preserves it): deterministic listing.
  const proposals = [];
  for (const entry of ledger.values()) {
    if (entry.space_id !== spaceId) continue;
    const record = entry.record;
    proposals.push({
      proposal_id: record.proposal_id,
      state: record.state,
      change_kind: record.change_kind,
      target: record.target,
      preview: record.preview,
      origin: record.origin,
      created_at: record.created_at,
      ...(record.payload !== undefined ? { payload: record.payload } : {}),
      ...(record.variants !== undefined ? { variants: record.variants } : {}),
    });
  }
  sendJson(res, 200, { space_id: spaceId, proposals });
}

// --- /api/sessions + /api/inbox (read-only collaboration visibility, UX increment 4 slice 2) ---

/**
 * True when a typed core failure means the board (or the scenes dir) is
 * MISSING: the collaboration listings degrade to an EMPTY list for it (the
 * bridge never crashes on a missing board — the /api/spaces discipline),
 * while every other typed failure keeps its typed error mapping.
 */
function isMissingBoardError(core, error) {
  return (
    error instanceof core.FathomError &&
    (error.code === "board_not_found" || error.code === "scenes_dir_unreadable")
  );
}

/**
 * GET /api/sessions?space_id=… (UX increment 4 slice 2): the READ-ONLY
 * listing of the space's agent work sessions, so the viewer can surface the
 * collaboration state. The core has NO dedicated session-list function — the
 * clean read is the core board reader (getBoard, the same reader /api/spaces
 * uses) filtered by originating_space_id; no core change, no re-implemented
 * validation. A missing board (or scenes dir) degrades to an empty list;
 * every other typed failure maps through sendCoreError. The board and the
 * scenes are never written (ADR 0005).
 */
function handleSessionList(res, scenesDir, core, searchParams) {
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
  let board;
  try {
    board = core.getBoard(scenesDir);
  } catch (error) {
    if (isMissingBoardError(core, error)) {
      sendJson(res, 200, { space_id: spaceId, sessions: [] });
      return;
    }
    sendCoreError(res, scenesDir, core, error, "internal error while reading the board for the session listing");
    return;
  }
  // Board order (the board document's own work_sessions order): deterministic.
  const sessions = [];
  for (const session of board.work_sessions) {
    if (session.originating_space_id !== spaceId) continue;
    sessions.push({
      session_id: session.session_id,
      state: session.state,
      goal: session.goal,
      harness_adapter_id: session.harness_adapter_id,
      originating_space_id: session.originating_space_id,
      created_at: session.created_at,
      updated_at: session.updated_at,
      steer_queue_depth: session.steer_queue?.length ?? 0,
      ...(session.question !== undefined
        ? { open_question: { prompt: session.question.prompt, asked_at: session.question.asked_at } }
        : {}),
    });
  }
  sendJson(res, 200, { space_id: spaceId, sessions });
}

/**
 * GET /api/inbox?space_id=… (&limit=1..500) (UX increment 4 slice 2): the
 * READ-ONLY decision-queue listing for one space through the core listInbox
 * aggregation (pending proposals, awaiting_input questions, returned results,
 * open high events — oldest first, with per-kind totals). The core owns the
 * limit grammar and the aggregation; the bridge only forwards. A missing
 * board (or scenes dir) degrades to an empty list + zero totals; every other
 * typed failure maps through sendCoreError. Nothing is ever written (ADR
 * 0005).
 */
function handleInboxList(res, scenesDir, core, searchParams) {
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
  // Optional limit passthrough: the core owns the grammar (integer 1..500,
  // default 100 — an invalid limit is its typed invalid_input -> 400 below).
  const input = { space_id: spaceId };
  if (searchParams.has("limit")) {
    input.limit = Number(searchParams.get("limit"));
  }
  let result;
  try {
    result = core.listInbox(scenesDir, input);
  } catch (error) {
    if (isMissingBoardError(core, error)) {
      sendJson(res, 200, {
        space_id: spaceId,
        items: [],
        totals: { proposals: 0, questions: 0, results: 0, events: 0, total: 0 },
      });
      return;
    }
    sendCoreError(res, scenesDir, core, error, "internal error while reading the inbox");
    return;
  }
  sendJson(res, 200, {
    space_id: spaceId,
    items: result.items,
    totals: result.totals,
    ...(result.truncated !== undefined ? { truncated: result.truncated } : {}),
  });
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
 * (ui/tokens.css, ui/glass.css) and the glass web-components script
 * (ui/components.js — fg-palette / fg-review-bar, which the viewer wires the
 * prompt -> propose -> decide loop against) are served from the repo's ui/
 * directory the same way: the viewer links them relatively and the bridge
 * serves them.
 */
const STATIC_FILES = new Map([
  ["/", { file: join(WORKSPACE_DIR, "index.html"), type: "text/html; charset=utf-8" }],
  ["/index.html", { file: join(WORKSPACE_DIR, "index.html"), type: "text/html; charset=utf-8" }],
  ["/app.js", { file: join(WORKSPACE_DIR, "app.js"), type: "text/javascript; charset=utf-8" }],
  // The pure UI skeleton view-state helper (odd/tasks/fathom-ui-skeleton-view.md
  // T2): a classic browser script exposing globalThis.FathomUiView (no CommonJS
  // or ES module export branch), served read-only like the renderer scripts so
  // the viewer's skeleton-only <-> styled toggle stays testable without a browser.
  [
    "/ui-view.mjs",
    { file: join(WORKSPACE_DIR, "ui-view.mjs"), type: "text/javascript; charset=utf-8" },
  ],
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
  [
    "/ui/components.js",
    { file: join(REPO_ROOT, "ui", "components.js"), type: "text/javascript; charset=utf-8" },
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

// --- durable proposal ledger (UX increment 4, fathom-ux-workspace T1) ---------------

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

/**
 * Load the ledger from disk. A missing (or unreadable) file starts EMPTY —
 * never a crash; corrupt JSON, a wrong top-level shape or malformed entries
 * degrade the same way (malformed entries are skipped, the well-formed rest
 * load). The in-memory Map stays the working set; this is only the startup
 * load.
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
    console.warn("workspace: the proposal ledger file is corrupt; starting with an empty ledger");
    return new Map();
  }
  const raw = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object" && Array.isArray(parsed.entries)
      ? parsed.entries
      : null;
  if (raw === null) {
    console.warn("workspace: the proposal ledger file has an unexpected shape; starting with an empty ledger");
    return new Map();
  }
  const entries = new Map();
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const { proposal_id, space_id, record } = item;
    if (typeof proposal_id !== "string" || typeof space_id !== "string") continue;
    if (record === null || typeof record !== "object" || Array.isArray(record)) continue;
    if (record.proposal_id !== proposal_id) continue; // key/record mismatch: skip
    entries.set(proposal_id, { space_id, record });
  }
  return entries;
}

/**
 * Persist the ledger ATOMICALLY (write a temp file in the same directory, then
 * rename over the target — a reader never sees a half-written ledger). A
 * persistence failure degrades to a warning: the in-memory ledger stays the
 * working set and the bridge keeps serving (the write path never crashes on a
 * ledger I/O failure).
 */
function persistLedger(ledgerPath, entries) {
  try {
    const dir = dirname(ledgerPath);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.${basename(ledgerPath)}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(ledgerToDisk(entries), null, 2) + "\n", "utf8");
    renameSync(tmp, ledgerPath);
  } catch (error) {
    console.warn(`workspace: could not persist the proposal ledger: ${error?.message ?? error}`);
  }
}

/**
 * The bridge proposal ledger (ADR 0005 write path): the in-memory Map is the
 * working set; every mutation (propose/decide) is persisted atomically to
 * ledgerPath, and the file is loaded on construction (missing/corrupt ->
 * empty, never a crash). The handlers keep the Map interface (get/set/values).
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
    values() {
      return entries.values();
    },
  };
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
 * `scenesDir` is the resolved scenes directory; `ledgerPath` is the resolved
 * proposal ledger file (resolveLedgerPath).
 */
export function createServer({ scenesDir, core, ledgerPath = resolveLedgerPath() }) {
  // The bridge's proposal ledger (ADR 0005 write path): pending proposals and
  // their recorded human decisions, keyed by proposal_id. DURABLE (UX
  // increment 4): loaded from ledgerPath on construction and persisted
  // atomically on every mutation, so proposals survive a bridge restart. The
  // write path never mutates the scene or the store (S2) — the ledger file is
  // the only written artifact.
  const proposalLedger = createProposalLedger(ledgerPath);

  return createHttpServer(async (req, res) => {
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

    // WRITE PATH (ADR 0005): POST /api/proposals and
    // POST /api/proposals/:id/decide are the only non-GET surface — record-
    // only proposal creation and human-decision recording; they never mutate
    // the scene or the store (S2). Every other non-GET method is rejected
    // before routing.
    const decideMatch =
      req.method === "POST" ? pathname.match(/^\/api\/proposals\/([^/]+)\/decide$/) : null;
    if (req.method === "POST" && (pathname === "/api/proposals" || decideMatch)) {
      try {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendError(res, 400, "invalid_input", body.error);
          return;
        }
        if (pathname === "/api/proposals") {
          handlePropose(res, scenesDir, core, proposalLedger, body.value);
        } else {
          handleDecide(res, scenesDir, core, proposalLedger, decideMatch[1], body.value);
        }
      } catch {
        sendError(res, 500, "internal", "internal error while handling the proposal request");
      }
      return;
    }

    // READ-ONLY v1: every other non-GET method is rejected before routing —
    // no endpoint can mutate the scene or the store.
    if (req.method !== "GET") {
      sendError(res, 405, "method_not_allowed", `'${req.method}' is not allowed on this route`);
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
    if (pathname === "/api/proposals") {
      // READ-ONLY ledger listing (ADR 0005): the viewer's ghost overlays read
      // the pending proposals through here; decisions stay POST-only.
      handleProposalList(res, core, proposalLedger, url.searchParams);
      return;
    }
    if (pathname === "/api/sessions") {
      // READ-ONLY collaboration visibility (UX increment 4 slice 2): the
      // space's agent work sessions through the core board reader.
      handleSessionList(res, scenesDir, core, url.searchParams);
      return;
    }
    if (pathname === "/api/inbox") {
      // READ-ONLY collaboration visibility (UX increment 4 slice 2): the
      // space's decision queue through the core listInbox aggregation.
      handleInboxList(res, scenesDir, core, url.searchParams);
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
  const ledgerPath = resolveLedgerPath();
  const port = Number(process.env.FATHOM_WORKSPACE_PORT ?? 4173);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error(`workspace: invalid FATHOM_WORKSPACE_PORT '${process.env.FATHOM_WORKSPACE_PORT}'`);
    process.exit(2);
  }
  const server = createServer({ scenesDir, core, ledgerPath });
  // 127.0.0.1 only: the bridge is a local dev surface, never a network service.
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `FATHOM workspace bridge on http://127.0.0.1:${port} — scenes dir: ${scenesDir} — ledger: ${ledgerPath}`,
    );
  });
  server.on("error", (error) => {
    console.error(`workspace: server error: ${error.message}`);
    process.exit(1);
  });
}