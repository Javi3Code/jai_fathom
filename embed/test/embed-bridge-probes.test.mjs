/**
 * FATHOM embed bridge — durable verifier probes (odd/tasks/fathom-embed-bridge-advisories.md T1, S3).
 *
 * The independent verifier's durable probes, adopted from the review handoff
 * (review-0b50d8207af324a3, approved on 1ee5d26). Four probes pin the
 * bridge's load-bearing invariants end-to-end:
 *
 *   1. the MAIN ENTRY binds 127.0.0.1 only (lsof when available; the
 *      child's self-reported listen address otherwise) — the loopback-only
 *      bind is a contract, not an implementation detail;
 *   2. malformed request bodies are 400 invalid_input and the scene stays
 *      BYTE-IDENTICAL (sha256) — the record-only discipline holds even on
 *      the failure paths;
 *   3. the SSE feed emits EXACTLY ONCE per scene change — no duplicates, no
 *      spurious emissions;
 *   4. a REJECTED decision is durable across a bridge restart (the ledger
 *      reloads it; a duplicate decide is 409) and the scene stays
 *      byte-identical throughout.
 *
 * Run under tsx (repo root):
 *
 *   core/node_modules/.bin/tsx --test embed/test/embed-bridge-probes.test.mjs
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { request as nodeHttpRequest } from "node:http";

import { loadCore, createServer, EMBED_PROTOCOL_VERSION } from "../server.mjs";

/** sha256 of a file's bytes — the byte-identity check helper. */
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tsxBin = join(repoRoot, "core", "node_modules", ".bin", "tsx");

/** Temp dirs created by this suite (removed in after()). */
const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "fathom-embed-probe-"));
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
  } = options;
  const server = createServer({ scenesDir, core, ledgerPath, feedPollMs, heartbeatMs });
  await new Promise((res, rej) => {
    server.once("error", rej);
    server.listen(0, "127.0.0.1", res);
  });
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    port,
    close: () => new Promise((res) => server.close(res)),
  };
}

/** Raw HTTP POST with a (possibly malformed) string body. Returns { status, body }. */
function rawPost(port, path, body) {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  return new Promise((res, rej) => {
    const req = nodeHttpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(data),
        },
      },
      (response) => {
        let out = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          out += chunk;
        });
        response.on("end", () => res({ status: response.statusCode, body: out }));
      },
    );
    req.on("error", rej);
    req.end(data);
  });
}

/** Raw HTTP GET. Returns { status, body }. */
function rawGet(port, path, headers = {}) {
  return new Promise((res, rej) => {
    const req = nodeHttpRequest(
      { host: "127.0.0.1", port, path, method: "GET", headers },
      (response) => {
        let out = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          out += chunk;
        });
        response.on("end", () => res({ status: response.statusCode, body: out }));
      },
    );
    req.on("error", rej);
    req.end();
  });
}

/** Open an SSE stream and collect its events. Returns { res, events, waitFor, close }. */
function openSse(port, path, headers = {}) {
  const events = [];
  const waiters = new Set();
  let buffer = "";
  const resPromise = new Promise((res, rej) => {
    const req = nodeHttpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "GET",
        headers: { accept: "text/event-stream", ...headers },
      },
      (response) => {
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          buffer += chunk;
          let sep;
          while ((sep = buffer.indexOf("\n\n")) !== -1) {
            const raw = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            if (!raw.startsWith(":")) {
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
        response.on("error", rej);
        res(response);
      },
    );
    req.on("error", rej);
    req.end();
  });
  return resPromise.then((response) => ({
    res: response,
    events,
    waitFor: (match, timeoutMs = 5_000) =>
      new Promise((res, rej) => {
        const waiter = {
          match,
          resolve: () => {
            clearTimeout(timer);
            res();
          },
        };
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          rej(new Error("timed out waiting for the SSE event"));
        }, timeoutMs);
        if (match()) {
          clearTimeout(timer);
          res();
          return;
        }
        waiters.add(waiter);
      }),
    close: () => response.destroy(),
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

/** Ask the OS for a currently-free loopback port. */
function freePort() {
  return new Promise((res, rej) => {
    const server = createNetServer();
    server.once("error", rej);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => res(port));
    });
  });
}

/**
 * Stop a spawned child with a deadline: SIGTERM first, then SIGKILL if the
 * child ignores it — a hung child can never hang the suite
 * (R4-probe1-sigterm-hang). The post-SIGKILL await is BOUNDED too
 * (R4-stopchild-kill-await-unbounded): a second deadline after the SIGKILL —
 * a child stuck past SIGKILL is reported with its pid instead of hanging the
 * suite forever.
 */
async function stopChild(child, graceMs = 5_000, killGraceMs = 5_000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((res) => child.once("exit", res));
  child.kill("SIGTERM");
  let timer;
  const deadline = new Promise((res) => {
    timer = setTimeout(() => res("deadline"), graceMs);
  });
  const outcome = await Promise.race([exited.then(() => "exited"), deadline]);
  clearTimeout(timer);
  if (outcome === "exited") return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGKILL");
  let killTimer;
  const killDeadline = new Promise((res) => {
    killTimer = setTimeout(() => res("kill-deadline"), killGraceMs);
  });
  const killOutcome = await Promise.race([exited.then(() => "exited"), killDeadline]);
  clearTimeout(killTimer);
  if (killOutcome !== "exited") {
    // FORCE-RELEASE (R4-stopchild-throw-after-kill-deadline): the child is
    // stuck past SIGKILL — detach it so no zombie keeps the suite's event
    // loop alive (remove the exit listeners, unref the child handle), then
    // report the stuck pid.
    child.removeAllListeners("exit");
    child.unref();
    throw new Error(
      `the embed bridge child (pid ${child.pid}) did not exit within ${killGraceMs}ms after SIGKILL; force-released (exit listeners removed, unref'd)`,
    );
  }
}

/**
 * Ask lsof for the LISTEN sockets on a port. Returns { status: "ok", out },
 * or { status: "absent" } when lsof is not installed
 * (R4-probe1-lsof-dependency: probe 1 must not hard-require lsof). Any other
 * lsof failure is a real error.
 */
function tryLsof(port) {
  return new Promise((res, rej) => {
    execFile("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], { timeout: 10_000 }, (err, out, stderr) => {
      if (err) {
        if (err.code === "ENOENT") res({ status: "absent" });
        else rej(new Error(`lsof failed: ${err.message} ${stderr}`));
      } else {
        res({ status: "ok", out });
      }
    });
  });
}

/**
 * Spawn the main entry on a fresh free port and wait for it to report its
 * listen address. On a bind failure (EADDRINUSE — the freePort release-before-
 * bind race, R4-probe1-port-reuse-race) retry with a fresh port, up to
 * `attempts` times. Returns { child, port, stdout, stderr, listenLine }.
 */
async function spawnMainEntry(dir, attempts = 3) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const port = await freePort();
    const child = spawn(tsxBin, [join(repoRoot, "embed", "server.mjs")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        FATHOM_EMBED_PORT: String(port),
        FATHOM_SCENES_DIR: dir,
        FATHOM_EMBED_LEDGER_PATH: join(dir, "embed-ledger.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    try {
      // Wait for the main entry to report it is listening (tsx cold start).
      // The poll chain is CANCELLED on every failure path
      // (R4-probe1-poll-chain-uncancelled): a failed probe leaves no live
      // timers hanging the suite at exit.
      const listenLine = await new Promise((res, rej) => {
        let pollTimer = null;
        let settled = false;
        const cancel = () => {
          settled = true;
          clearTimeout(deadlineTimer);
          if (pollTimer !== null) {
            clearTimeout(pollTimer);
            pollTimer = null;
          }
        };
        const deadlineTimer = setTimeout(() => {
          if (settled) return;
          cancel();
          rej(new Error(`the embed bridge did not start within 30s (stdout: ${stdout})`));
        }, 30_000);
        const check = () => {
          if (settled) return;
          const line = stdout.split("\n").find((l) => l.includes("FATHOM embed bridge on"));
          if (line) {
            cancel();
            res(line);
            return;
          }
          pollTimer = setTimeout(check, 100);
        };
        child.once("exit", (code) => {
          if (settled) return;
          cancel();
          rej(new Error(`the embed bridge exited early (code ${code}): ${stdout}${stderr}`));
        });
        check();
      });
      return { child, port, stdout, stderr, listenLine };
    } catch (error) {
      await stopChild(child);
      // Bind race: the freePort probe released the port before the child
      // bound it and something else took it in between — retry with a fresh
      // port. Any other early exit is a real failure.
      const combined = `${stdout}${stderr}`;
      if (!/EADDRINUSE|server error/.test(combined) || attempt === attempts) throw error;
    }
  }
  throw new Error("spawnMainEntry: unreachable");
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

// --- probe 1: the main entry binds 127.0.0.1 only and serves the handshake ------------

test("probe 1: the main entry binds 127.0.0.1 only and serves the handshake", async () => {
  const dir = makeTempDir();
  const { child, port, listenLine } = await spawnMainEntry(dir);
  try {
    // Bind-address verification: lsof when available (the OS-level check —
    // the LISTEN socket must be 127.0.0.1:<port>, never a wildcard
    // (0.0.0.0 / * / [::1]): the loopback-only bind is the local-first
    // contract (spec §5), not an implementation detail). When lsof is ABSENT,
    // fall back to the child's OWN logged listen address — clearly labeled
    // self-reported (weaker than an OS-level check, but the probe still runs
    // instead of hard-requiring lsof).
    const lsof = await tryLsof(port);
    if (lsof.status === "ok") {
      assert.match(
        lsof.out,
        new RegExp(`127\\.0\\.0\\.1:${port}\\b`),
        `expected a 127.0.0.1:${port} LISTEN socket, got:\n${lsof.out}`,
      );
      assert.doesNotMatch(
        lsof.out,
        /(\*|0\.0\.0\.0|\[::1\]):/,
        `the bridge must not bind a wildcard address, got:\n${lsof.out}`,
      );
    } else {
      // lsof absent: self-reported fallback (R4-probe1-lsof-dependency).
      // DEGRADED CHECK — labeled loudly in the assertion message: the child's
      // self-reported listen address (the ACTUAL bound address from
      // server.address(), R1-lsof-absent-bind-probe-degrades /
      // R3-probe1-selfreport-fallback) is weaker than an OS-level lsof check,
      // but the probe still runs instead of hard-requiring lsof.
      assert.match(
        listenLine,
        new RegExp(`FATHOM embed bridge on http://127\\.0\\.0\\.1:${port}\\b`),
        `DEGRADED CHECK (lsof absent — self-reported listen address, weaker than an OS-level check): the self-reported bind must be loopback on the requested port, got: ${listenLine}`,
      );
    }

    // And it actually serves the negotiated handshake over loopback.
    const res = await rawGet(port, "/embed/handshake", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    assert.equal(res.status, 200, `expected 200, got ${res.status}: ${res.body}`);
    assert.equal(JSON.parse(res.body).embed_protocol_version, EMBED_PROTOCOL_VERSION);
  } finally {
    // Deadline + SIGKILL escalation: a hung child cannot hang the suite
    // (R4-probe1-sigterm-hang).
    await stopChild(child);
  }
});

// --- probe 2: malformed bodies are 400 and the scene stays byte-identical ------------

test("probe 2: malformed request bodies are 400 invalid_input and the scene stays byte-identical (sha256)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const shaBefore = sha(sceneFile);
  const dirBefore = readdirSync(dir).sort();
  const bridge = await startBridge(dir, core);
  try {
    // Every malformed-body shape is a typed invalid_input failure — never a
    // crash, never a write: the record-only discipline holds on the failure
    // paths too (the scene file and the dir are byte-identical afterwards).
    for (const malformed of ["{not json", "[1,2,3]", '"a string"', "42", "null", ""]) {
      const res = await rawPost(bridge.port, "/embed/proposals", malformed);
      assert.equal(
        res.status,
        400,
        `expected 400 for body '${malformed}', got ${res.status}: ${res.body}`,
      );
      assert.equal(JSON.parse(res.body).error.code, "invalid_input");
    }
    assert.equal(sha(sceneFile), shaBefore, "the scene file must be byte-identical after malformed bodies");
    assert.deepEqual(readdirSync(dir).sort(), dirBefore, "no new document may appear after malformed bodies");
  } finally {
    await bridge.close();
  }
});

// --- probe 3: the feed emits exactly once per scene change ----------------------------

test("probe 3: the SSE feed emits exactly one scene-updated per scene change (no duplicates, no spurious events)", async () => {
  const dir = makeTempDir();
  storeScene(core, dir, "page:alpha", "first node");
  const bridge = await startBridge(dir, core, { feedPollMs: 25 });
  try {
    const feed = await openSse(bridge.port, "/embed/feed?space_id=page%3Aalpha", {
      "x-fathom-embed": EMBED_PROTOCOL_VERSION,
    });
    try {
      await feed.waitFor(() => feed.events.some((event) => event.event === "ready"));

      // No spurious emission while the scene is untouched.
      await new Promise((res) => setTimeout(res, 150));
      assert.equal(
        feed.events.filter((event) => event.event === "scene-updated").length,
        0,
        "an unchanged scene must not emit scene-updated",
      );

      // Exactly ONE change -> exactly ONE notification (several more poll
      // ticks run afterwards to prove there are no duplicates).
      storeScene(core, dir, "page:alpha", "second node");
      await feed.waitFor(() => feed.events.some((event) => event.event === "scene-updated"));
      await new Promise((res) => setTimeout(res, 150));
      const updated = feed.events.filter((event) => event.event === "scene-updated");
      assert.equal(updated.length, 1, `expected exactly one scene-updated, got ${updated.length}`);
      assert.equal(updated[0].data.space_id, "page:alpha");
      assert.equal(updated[0].data.schema_version, core.SCHEMA_VERSION);
      assert.equal(typeof updated[0].data.changed_at, "string");
    } finally {
      feed.close();
    }
  } finally {
    await bridge.close();
  }
});

// --- probe 4: a rejected decision is durable across a restart --------------------------

test("probe 4: a rejected decision is durable across a bridge restart (duplicate decide is 409) and the scene stays byte-identical", async () => {
  const dir = makeTempDir();
  const ledgerPath = join(makeTempDir(), "embed-ledger.json");
  storeScene(core, dir, "page:alpha", "node");
  const sceneFile = join(dir, `${encodeURIComponent("page:alpha")}.json`);
  const shaBefore = sha(sceneFile);

  // First life: create a proposal and record a REJECTED decision.
  const bridgeA = await startBridge(dir, core, { ledgerPath });
  let proposalId;
  try {
    const created = await rawPost(bridgeA.port, "/embed/proposals", {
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

    const decided = await rawPost(
      bridgeA.port,
      `/embed/proposals/${encodeURIComponent(proposalId)}/decide`,
      { outcome: "rejected", actor: "human:operator" },
    );
    assert.equal(decided.status, 200, `expected 200, got ${decided.status}: ${decided.body}`);
    assert.equal(JSON.parse(decided.body).state, "rejected");
  } finally {
    await bridgeA.close();
  }

  // The decision is on disk before the restart.
  const onDisk = JSON.parse(readFileSync(ledgerPath, "utf8"));
  const entry = onDisk.entries.find((item) => item.proposal_id === proposalId);
  assert.ok(entry, "the decided proposal must be in the ledger file");
  assert.equal(entry.record.state, "rejected");
  assert.equal(entry.record.decision.outcome, "rejected");

  // Second life (restart): the reloaded ledger still knows the proposal is
  // decided — a duplicate decision is 409 already_decided.
  const bridgeB = await startBridge(dir, core, { ledgerPath });
  try {
    const duplicate = await rawPost(
      bridgeB.port,
      `/embed/proposals/${encodeURIComponent(proposalId)}/decide`,
      { outcome: "accepted", actor: "human:operator" },
    );
    assert.equal(duplicate.status, 409, `expected 409, got ${duplicate.status}: ${duplicate.body}`);
    assert.equal(JSON.parse(duplicate.body).error.code, "already_decided");
  } finally {
    await bridgeB.close();
  }

  // The record-only discipline held throughout: the scene never moved.
  assert.equal(sha(sceneFile), shaBefore, "the scene file must be byte-identical across the whole flow");
});

// --- review-f6e3dbd8392ae9b4: stopChild force-releases a child stuck past SIGKILL -----

test("stopChild force-releases a child stuck past the SIGKILL deadline: exit listeners removed, unref'd, stuck pid reported (R4-stopchild-throw-after-kill-deadline)", async () => {
  // A fake child that ignores every signal and never exits: the post-SIGKILL
  // deadline fires, and the helper must FORCE-RELEASE the child (remove the
  // exit listeners, unref it) so no zombie keeps the suite's event loop
  // alive, then report the stuck pid.
  class StuckChild extends EventEmitter {
    constructor(pid) {
      super();
      this.pid = pid;
      this.exitCode = null;
      this.signalCode = null;
      this.signals = [];
      this.unrefCount = 0;
    }
    kill(signal) {
      this.signals.push(signal);
      return true;
    }
    unref() {
      this.unrefCount += 1;
    }
  }
  const child = new StuckChild(4242);
  await assert.rejects(
    () => stopChild(child, 10, 10),
    (error) => {
      assert.match(error.message, /pid 4242/, "the stuck pid must be reported");
      return true;
    },
  );
  assert.deepEqual(child.signals, ["SIGTERM", "SIGKILL"], "the escalation order is unchanged");
  assert.equal(
    child.unrefCount,
    1,
    "the stuck child must be unref'd so it cannot keep the event loop alive",
  );
  assert.equal(
    child.listenerCount("exit"),
    0,
    "the exit listener must be removed (force-release), not left dangling",
  );
});