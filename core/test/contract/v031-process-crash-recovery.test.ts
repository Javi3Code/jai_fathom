/**
 * v0.31 contract: process-crash recovery (odd/tasks/fathom-eval-external-3.md
 * T3 — S2, eval IMPROVE verbatim): «Test real multi-agent concurrency, crash
 * recovery and filesystem edge cases.»
 *
 * The lock/lease suites pin the discipline WITHIN a process (v0.15:
 * ownership-checked release, fencing, renewal; v0.20: adversarial concurrency)
 * and v0.24 pins fault injection through the restore write order. The missing
 * case is the REAL process death: a process killed mid-write (SIGKILL — no
 * finally, no cleanup, no heartbeat) leaves remnants that userspace locking
 * cannot prevent, and the store must recover from them:
 *
 * - NO CORRUPTED SCENE JSON: the live scene is always the last committed
 *   valid version — the atomic temp+rename write means a dead writer never
 *   lands a partial file (the old or the new version, never a mix);
 * - TYPED ERRORS ON SUBSEQUENT ACCESS, NEVER A CRASH: reads stay lock-free
 *   and keep working; a write against the dead holder's live lease fails with
 *   the typed `lock_timeout` (the documented tradeoff: a live lease is never
 *   stolen, so writers wait and then fail typed);
 * - LOCK REMNANTS RECLAIMABLE: once the dead holder's lease window passes
 *   (the documented dead-lock mechanism — the owner record's `expires`
 *   elapses), the next writer reclaims the lock and the document is writable
 *   again; per-document locking isolates the crash (other documents — the
 *   board — are never blocked by it).
 *
 * The crash is REAL: a child node process mutates the scene through the
 * library (`updateScene`) and the parent SIGKILLs it while it holds the scene
 * lock inside a long mutate (the v0.15/v0.20 multiprocess pattern: tsx runs
 * the TS source directly, tsx-gated and tolerant). The lease-window passage
 * in the reclaim pin is simulated the same way the v0.15 suite simulates time
 * (the owner record's `expires` moves to the past — the documented dead-lock
 * state), never by weakening the recovery assertion.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  FathomStoreError,
  addAdapter,
  boardFilePath,
  commandLogFilePath,
  createBoard,
  getBoard,
  getScene,
  getVersionSnapshot,
  listCommands,
  recordCommand,
  saveBoard,
  saveScene,
  saveVersionSnapshot,
  sceneFilePath,
  updateBoard,
  updateScene,
  versionSnapshotsFilePath,
} from "../../src/index.js";
import { documentLockPath } from "../../src/store.js";
import { readLease } from "../../src/lock.js";
import { addNode, makeScene } from "./helpers.js";

/** The core package directory (test/contract -> core). */
const CORE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** tsx availability gates the real-process crash tests (tolerant in CI). */
const HAS_TSX = existsSync(join(CORE_DIR, "node_modules", "tsx"));

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v031-"));
});

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Poll `predicate` until true or the timeout (typed failure — never a hang). */
async function waitFor(
  predicate: () => boolean,
  timeoutMs: number,
  label: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(25);
  }
  throw new Error(`v031: timed out after ${timeoutMs}ms waiting for ${label}`);
}

/**
 * Spawn the crash child (the v0.15/v0.20 multiprocess pattern: tsx runs the
 * TS source directly; `--import tsx --eval` with a dynamic import of the
 * file URL is the cross-platform ESM entry). The child:
 *
 * 1. commits ONE write through the library (`updateScene` — node C1);
 * 2. writes the marker file (the parent's signal that phase 1 committed);
 * 3. enters a SECOND `updateScene` whose mutate sleeps 60s — the child holds
 *    the scene lock (with the renewal heartbeat) inside the mutate, which is
 *    exactly where the parent SIGKILLs it.
 *
 * The child script lives in the temp scenesDir at runtime (never a repo file).
 */
function spawnCrashChild(
  spaceId: string,
  markerPath: string,
): { child: ReturnType<typeof spawn>; exited: Promise<void> } {
  const childScript = [
    `import { updateScene, addElement } from ${JSON.stringify(pathToFileURL(join(CORE_DIR, "src", "index.ts")).href)};`,
    `import { writeFileSync } from "node:fs";`,
    `const HUMAN = { kind: "human", origin: "operator" };`,
    // With --eval argv[1] is the first user arg (no entry path); filter
    // "[eval]" for node versions that insert it as a placeholder.
    `const [scenesDir, spaceId, markerPath] = process.argv.slice(1).filter((a) => a !== "[eval]");`,
    `async function main() {`,
    `  await updateScene(scenesDir, spaceId, (s) =>`,
    `    addElement(s, "nodes", {`,
    `      semantic_type: "concept",`,
    `      title: "committed-before-crash",`,
    `      provenance: HUMAN,`,
    `      key: "C1",`,
    `    }),`,
    `  );`,
    `  writeFileSync(markerPath, "phase1", "utf8");`,
    `  await updateScene(scenesDir, spaceId, async (s) => {`,
    `    await new Promise((resolve) => setTimeout(resolve, 60_000));`,
    `    return addElement(s, "nodes", {`,
    `      semantic_type: "concept",`,
    `      title: "never-committed",`,
    `      provenance: HUMAN,`,
    `      key: "D1",`,
    `    });`,
    `  });`,
    `}`,
    `main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`,
  ].join("\n");
  const childScriptPath = join(scenesDir, "v031-crash-child.mts");
  writeFileSync(childScriptPath, childScript, "utf8");

  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--eval",
      `import(${JSON.stringify(pathToFileURL(childScriptPath).href)})`,
      scenesDir,
      spaceId,
      markerPath,
    ],
    { cwd: CORE_DIR, stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      // SIGKILL is the expected death; a clean exit would mean the child
      // outran the kill (the test's wait loops would then fail loudly).
      if (signal === "SIGKILL") {
        resolve();
      } else {
        reject(
          new Error(
            `v031: crash child exited unexpectedly (code=${code}, signal=${signal})${stderr ? `: ${stderr}` : ""}`,
          ),
        );
      }
    });
  });
  return { child, exited };
}

/**
 * Spawn the crash child, wait until phase 1 committed (the marker) AND the
 * child holds the scene lock (its owner record inside the lock directory —
 * phase 1's lock is already released by then, so the observed holder can only
 * be the phase-2 mutate), then SIGKILL it. Returns the dead child's pid and
 * the scene lock path.
 */
async function crashChildMidWrite(spaceId: string): Promise<{ pid: number; lock: string }> {
  const markerPath = join(scenesDir, `v031-marker-${encodeURIComponent(spaceId)}.txt`);
  const { child, exited } = spawnCrashChild(spaceId, markerPath);
  const lock = documentLockPath(sceneFilePath(scenesDir, spaceId));
  try {
    await waitFor(() => existsSync(markerPath), 30_000, "phase 1 to commit");
    await waitFor(
      () => readLease(lock)?.owner.startsWith(`${child.pid}:`) ?? false,
      30_000,
      `the child (pid ${child.pid}) to hold the scene lock`,
    );
    child.kill("SIGKILL");
    await exited;
  } catch (error) {
    // Never leave a 60s-sleeping child behind on a failed wait.
    child.kill("SIGKILL");
    await exited.catch(() => undefined);
    throw error;
  }
  return { pid: child.pid as number, lock };
}

describe.runIf(HAS_TSX)("v0.31: SIGKILL mid-write — the store recovers", () => {
  it("the live scene is the last committed valid version (never partial), reads stay typed, and the dead holder's lock remnant is reclaimable once its lease window passes", async () => {
    const space = "page:v031-crash-recovery";
    saveScene(scenesDir, makeScene(space));
    const sceneFile = sceneFilePath(scenesDir, space);

    const { pid, lock } = await crashChildMidWrite(space);

    // (1) NO CORRUPTED SCENE JSON: the raw file parses and the live scene is
    // exactly the phase-1 committed version — the never-committed phase-2
    // write (D1) never landed. The atomic temp+rename write means a dead
    // writer leaves the old version intact, never a partial file.
    const raw = readFileSync(sceneFile, "utf8");
    expect(() => JSON.parse(raw)).not.toThrow();
    const scene = getScene(scenesDir, space);
    expect(scene.semantic_layer.nodes.map((n) => n.key)).toEqual(["C1"]);
    expect(scene.semantic_layer.nodes[0].title).toBe("committed-before-crash");

    // (2) READS STAY TYPED, NEVER A CRASH: reads are lock-free, so the dead
    // holder's lock remnant never blocks them (repeated read: stable).
    expect(getScene(scenesDir, space)).toEqual(scene);

    // (3) THE LOCK REMNANT: the dead child's owner record is still there and
    // its lease is still live (expires in the future) — the documented
    // tradeoff: a live lease is NEVER stolen, so writers wait and fail typed
    // until the window passes. The remnant holds only lock-owned entries
    // (the owner record — reclaimable content, no foreign files).
    expect(existsSync(lock)).toBe(true);
    const lease = readLease(lock);
    expect(lease).not.toBeNull();
    expect(lease!.owner.startsWith(`${pid}:`)).toBe(true);
    expect(lease!.expires).toBeGreaterThan(Date.now());
    const entries = readdirSync(lock);
    expect(
      entries.every((name) =>
        /^owner\.json(\.[0-9]+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp)?$/.test(
          name,
        ),
      ),
    ).toBe(true);

    // (4) TYPED ERROR ON SUBSEQUENT WRITES, NEVER A CRASH AND NEVER A
    // PARTIAL WRITE: the writer waits the lock window and fails the typed
    // `lock_timeout` (the FathomStoreError convention); the scene file stays
    // byte-identical.
    let writeError: unknown;
    try {
      await updateScene(scenesDir, space, (s) => addNode(s, "X1", "blocked"));
      expect.unreachable();
    } catch (e) {
      writeError = e;
    }
    expect(writeError).toBeInstanceOf(FathomStoreError);
    expect((writeError as FathomStoreError).code).toBe("lock_timeout");
    expect(readFileSync(sceneFile, "utf8")).toBe(raw);

    // (5) LOCK REMNANT RECLAIMABLE: once the dead holder's lease window
    // passes (the documented dead-lock mechanism — the owner record's
    // `expires` elapses; simulated the same way the v0.15 suite simulates
    // time), the next writer reclaims the lock and the document is writable
    // again: the committed C1 survives and the new write lands.
    writeFileSync(
      join(lock, "owner.json"),
      JSON.stringify({ ...lease!, expires: Date.now() - 1000 }),
      "utf8",
    );
    const recovered = await updateScene(scenesDir, space, (s) =>
      addNode(s, "E1", "after-recovery"),
    );
    expect(recovered.semantic_layer.nodes.map((n) => n.key)).toEqual(["C1", "E1"]);
    expect(existsSync(lock)).toBe(false);
    expect(getScene(scenesDir, space).semantic_layer.nodes.map((n) => n.key)).toEqual([
      "C1",
      "E1",
    ]);
  }, 90_000);

  it("a crashed holder's scene lock does not wedge the rest of the store: the board (a different document) stays writable", async () => {
    const space = "page:v031-crash-board";
    saveScene(scenesDir, makeScene(space));
    saveBoard(scenesDir, createBoard());

    const { lock } = await crashChildMidWrite(space);

    // The crash held ONLY the scene lock: the board lock is a different
    // document, so board writes succeed immediately (per-document locking —
    // a scene crash never wedges the whole store).
    await updateBoard(scenesDir, (b) => b);
    expect(() => getBoard(scenesDir)).not.toThrow();
    // The scene is still the committed version (the crash never corrupted it).
    expect(getScene(scenesDir, space).semantic_layer.nodes.map((n) => n.key)).toEqual(["C1"]);
    // The scene lock remnant is still there (the dead holder's live lease).
    expect(existsSync(lock)).toBe(true);
  }, 90_000);
});

/**
 * The core PUBLIC entry point URL the crash children import (the same
 * file-URL entry the v0.15/v0.20/v0.31 multiprocess pattern uses: tsx runs
 * the TS source directly; a raw absolute path is not a valid ESM specifier on
 * Windows).
 */
const SRC_INDEX_URL = pathToFileURL(join(CORE_DIR, "src", "index.ts")).href;

/**
 * Spawn a looping crash child (same `node --import tsx --eval` entry as
 * `spawnCrashChild` above, same SIGKILL-only exit contract): the child writes
 * one document mutation per iteration through a real public write path until
 * the parent SIGKILLs it. The `exited` promise resolves ONLY on SIGKILL, so a
 * child that finishes its bounded loop before the kill fails the test loudly.
 */
function spawnKillableLoopChild(
  trialDir: string,
  scriptName: string,
  scriptLines: string[],
  args: string[],
): { child: ReturnType<typeof spawn>; exited: Promise<void> } {
  const childScriptPath = join(trialDir, scriptName);
  writeFileSync(childScriptPath, scriptLines.join("\n"), "utf8");
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--eval",
      `import(${JSON.stringify(pathToFileURL(childScriptPath).href)})`,
      ...args,
    ],
    { cwd: CORE_DIR, stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal === "SIGKILL") {
        resolve();
      } else {
        reject(
          new Error(
            `v031: crash child exited unexpectedly (code=${code}, signal=${signal})${stderr ? `: ${stderr}` : ""}`,
          ),
        );
      }
    });
  });
  return { child, exited };
}

/**
 * Wait until the child holds the document lock (its real lease owner record —
 * the kill then lands INSIDE that document's critical section, on the real
 * lock, never a mock) and SIGKILL it. A failed wait always kills the child
 * (never leaves a writer behind) and rethrows.
 */
async function killChildHoldingLock(
  child: ReturnType<typeof spawn>,
  exited: Promise<void>,
  lock: string,
  label: string,
): Promise<void> {
  try {
    await waitFor(
      () => readLease(lock)?.owner.startsWith(`${child.pid}:`) ?? false,
      30_000,
      `the child (pid ${child.pid}) to hold the ${label} lock`,
    );
    child.kill("SIGKILL");
    await exited;
  } catch (error) {
    child.kill("SIGKILL");
    await exited.catch(() => undefined);
    throw error;
  }
}

/**
 * The file-level crash invariant, checked on the RAW bytes on disk: the
 * document is a COMPLETE atomic write (`JSON.stringify(value, null, 2) +\n`,
 * the exact writeAtomic serialization) — never truncated, partial or a mix of
 * the previous and the next state.
 */
function expectCompleteAtomicDocument(file: string): unknown {
  const raw = readFileSync(file, "utf8");
  let parsed: unknown;
  expect(() => {
    parsed = JSON.parse(raw);
  }, `${file} must parse as complete JSON`).not.toThrow();
  expect(raw, `${file} must be a complete atomic write, never a partial tail`).toBe(
    `${JSON.stringify(parsed, null, 2)}\n`,
  );
  return parsed;
}

/**
 * Move a crashed holder's live lease into the past (the documented dead-lock
 * state the v0.15 suite simulates the same way) so the next writer reclaims
 * the remnant; a bare/ownerless remnant (killed between mkdir and the owner
 * record write) is cleared as inert residue.
 */
function expireDeadLease(lock: string): void {
  if (!existsSync(lock)) return;
  const lease = readLease(lock);
  if (lease === null) {
    rmSync(lock, { recursive: true, force: true });
    return;
  }
  writeFileSync(
    join(lock, "owner.json"),
    JSON.stringify({ ...lease, expires: Date.now() - 1000 }),
    "utf8",
  );
}

describe("v0.31: crash-mid-atomic-write remnant — the stray temp file is inert", () => {
  it("a partial temp file left next to the scene file (the state a crash between temp-write and rename leaves) never becomes visible as scene content", async () => {
    const space = "page:v031-stray-temp";
    let scene = makeScene(space);
    scene = addNode(scene, "C1", "committed");
    saveScene(scenesDir, scene);
    const sceneFile = sceneFilePath(scenesDir, space);

    // The file-level remnant a crash between the temp write and the rename
    // leaves: a truncated temp file next to the scene file (the lock-level
    // aspect of that same crash — the held lock remnant — is pinned by the
    // SIGKILL test above; this pin is the file-level guarantee: reads target
    // the exact scene file, so the stray is never parsed as scene content).
    const stray = `${sceneFile}.${process.pid}.6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f.tmp`;
    writeFileSync(stray, '{"schema_version": "0.6.0", "semantic_lay', "utf8");

    // The live scene reads as the committed version (the stray is inert).
    const read = getScene(scenesDir, space);
    expect(read.semantic_layer.nodes.map((n) => n.key)).toEqual(["C1"]);
    // Writes still work and the stray stays (inert residue, never consumed).
    const updated = await updateScene(scenesDir, space, (s) => addNode(s, "E1", "after"));
    expect(updated.semantic_layer.nodes.map((n) => n.key)).toEqual(["C1", "E1"]);
    expect(readFileSync(stray, "utf8")).toContain("semantic_lay");
  });
});

/**
 * S6 (odd/tasks/fathom-core-stability.md): the SIGKILL crash coverage extends
 * from the scene store to the other three documents — `board.json`,
 * `command-log.json` and `version-snapshots.json`.
 *
 * Each trial spawns a REAL child process (the same `node --import tsx --eval`
 * pattern as the scene crash test above) that writes the document in a loop
 * through its PUBLIC write path — `updateBoard`, `recordCommand`,
 * `saveVersionSnapshot` — i.e. through the real lease lock and the real
 * atomic temp+rename `writeAtomic` (no mocks). The parent waits until the
 * child has committed progress AND holds the document's real lock (its
 * `owner.json` lease), then SIGKILLs it (no finally, no cleanup). The
 * invariant asserted after EVERY trial:
 *
 * - the raw on-disk bytes are a COMPLETE atomic document write (canonical
 *   serialization, never truncated/partial/unparseable);
 * - the public read path validates the whole document (schema + integrity);
 * - the document is either the previous or the next valid committed state: a
 *   contiguous prefix of the child's committed sequence, every entry complete
 *   (never a half-written entry, never a lost or duplicated one);
 * - the dead holder's lock remnant is reclaimable (lease expiry) and the next
 *   real write lands on top without corrupting anything.
 *
 * The race is repeated a bounded number of times (as the existing crash test
 * does) and the invariant is asserted each trial — deterministic for CI.
 */
describe.runIf(HAS_TSX)("v0.36: SIGKILL mid-write — board.json is previous or next valid state", () => {
  it("never leaves a truncated/partial/unparseable board.json and the dead holder's lock remnant is reclaimable", async () => {
    const TRIALS = 4;
    const ITERATIONS = 400;
    for (let trial = 0; trial < TRIALS; trial++) {
      const dir = join(scenesDir, `v031-board-crash-${trial}`);
      mkdirSync(dir, { recursive: true });
      // The previous committed state: the empty board.
      saveBoard(dir, createBoard());
      const boardFile = boardFilePath(dir);
      const lock = documentLockPath(boardFile);

      const childScript = [
        `import { updateBoard, addAdapter } from ${JSON.stringify(SRC_INDEX_URL)};`,
        `const [scenesDir] = process.argv.slice(1).filter((a) => a !== "[eval]");`,
        `async function main() {`,
        `  for (let i = 1; i <= ${ITERATIONS}; i++) {`,
        `    await updateBoard(scenesDir, (b) =>`,
        `      addAdapter(b, {`,
        `        adapter_id: "adp:crash-" + i,`,
        `        kind: "http",`,
        `        endpoint: "https://example.invalid/crash-" + i,`,
        `        capabilities: ["read", "write"],`,
        `      }),`,
        `    );`,
        `  }`,
        `}`,
        `main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`,
      ];
      const { child, exited } = spawnKillableLoopChild(
        dir,
        "v031-board-crash-child.mts",
        childScript,
        [dir],
      );
      try {
        // The child has committed at least 20 real board writes.
        await waitFor(
          () => getBoard(dir).harness_adapters.length >= 20,
          30_000,
          "the board child to commit >= 20 adapters",
        );
      } catch (error) {
        child.kill("SIGKILL");
        await exited.catch(() => undefined);
        throw error;
      }
      await killChildHoldingLock(child, exited, lock, "board");

      // (1) RAW BYTES: a complete atomic board document, never truncated.
      const parsed = expectCompleteAtomicDocument(boardFile) as { harness_adapters: unknown[] };
      expect(Array.isArray(parsed.harness_adapters)).toBe(true);

      // (2) PUBLIC READ: the stored board is schema/integrity valid and is
      // exactly ONE committed state — a contiguous prefix of the child's
      // adapter sequence, every adapter's content complete.
      const board = getBoard(dir);
      const ids = board.harness_adapters.map((a) => a.adapter_id);
      expect(ids.length).toBeGreaterThanOrEqual(20);
      expect(ids.length).toBeLessThanOrEqual(ITERATIONS);
      expect(ids).toEqual(Array.from({ length: ids.length }, (_, i) => `adp:crash-${i + 1}`));
      board.harness_adapters.forEach((adapter, i) => {
        expect(adapter.endpoint).toBe(`https://example.invalid/crash-${i + 1}`);
        expect(adapter.capabilities).toEqual(["read", "write"]);
      });

      // (3) Remnant reclamation: once the dead lease expires, the next REAL
      // board write lands on top of the crashed state and the document stays
      // a complete valid board.
      expireDeadLease(lock);
      const next = await updateBoard(dir, (b) =>
        addAdapter(b, {
          adapter_id: `adp:post-crash-${trial}`,
          kind: "http",
          endpoint: "https://example.invalid/post-crash",
        }),
      );
      expect(next.harness_adapters).toHaveLength(ids.length + 1);
      expect(next.harness_adapters.at(-1)?.adapter_id).toBe(`adp:post-crash-${trial}`);
      expect(existsSync(lock)).toBe(false);
      expectCompleteAtomicDocument(boardFile);
    }
  }, 120_000);
});

describe.runIf(HAS_TSX)("v0.36: SIGKILL mid-write — command-log.json is previous or next valid state", () => {
  it("never leaves a truncated/partial/unparseable command-log.json and the dead holder's lock remnant is reclaimable", async () => {
    const TRIALS = 4;
    const ITERATIONS = 400;
    const BLOB = "x".repeat(512);
    for (let trial = 0; trial < TRIALS; trial++) {
      const dir = join(scenesDir, `v031-cmdlog-crash-${trial}`);
      mkdirSync(dir, { recursive: true });
      // The previous committed state: one seed entry in an explicit id.
      recordCommand(dir, {
        kind: "cmd:seed",
        actor: "operator:seed",
        payload: { seeded: true },
        command_id: "clog:seed",
      });
      const logFile = commandLogFilePath(dir);
      const lock = documentLockPath(logFile);

      const childScript = [
        `import { recordCommand } from ${JSON.stringify(SRC_INDEX_URL)};`,
        `const [scenesDir] = process.argv.slice(1).filter((a) => a !== "[eval]");`,
        `const BLOB = "x".repeat(${BLOB.length});`,
        `async function main() {`,
        `  for (let i = 1; i <= ${ITERATIONS}; i++) {`,
        `    recordCommand(scenesDir, {`,
        `      kind: "cmd:crash-append",`,
        `      actor: "agent:crash-writer",`,
        `      payload: { seq: i, blob: BLOB },`,
        `      command_id: "clog:crash-" + i,`,
        `    });`,
        `  }`,
        `}`,
        `main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`,
      ];
      const { child, exited } = spawnKillableLoopChild(
        dir,
        "v031-cmdlog-crash-child.mts",
        childScript,
        [dir],
      );
      try {
        // The child has committed at least 12 real appends.
        await waitFor(
          () => listCommands(dir, { limit: 500 }).total >= 12,
          30_000,
          "the command-log child to commit >= 12 appends",
        );
      } catch (error) {
        child.kill("SIGKILL");
        await exited.catch(() => undefined);
        throw error;
      }
      await killChildHoldingLock(child, exited, lock, "command log");

      // (1) RAW BYTES: a complete atomic log document, never truncated.
      const parsed = expectCompleteAtomicDocument(logFile) as { entries: unknown[] };
      expect(Array.isArray(parsed.entries)).toBe(true);

      // (2) PUBLIC READ: the log validates entry-by-entry and is exactly ONE
      // committed state — the seed plus a contiguous prefix of the child's
      // appends, every payload complete (never a half-written entry, never a
      // lost or duplicated command_id).
      const listed = listCommands(dir, { limit: 500 });
      expect(listed.truncated).toBeUndefined();
      expect(listed.total).toBe(listed.entries.length);
      const entries = listed.entries;
      expect(entries[0].command_id).toBe("clog:seed");
      expect(entries[0].kind).toBe("cmd:seed");
      const appended = entries.slice(1);
      expect(appended.length).toBeGreaterThanOrEqual(12);
      expect(appended.length).toBeLessThanOrEqual(ITERATIONS);
      expect(appended.map((e) => e.command_id)).toEqual(
        Array.from({ length: appended.length }, (_, i) => `clog:crash-${i + 1}`),
      );
      appended.forEach((entry, i) => {
        const seq = i + 1;
        expect(entry.kind).toBe("cmd:crash-append");
        expect(entry.actor).toBe("agent:crash-writer");
        expect(entry.payload).toEqual({ seq, blob: BLOB });
        expect(Number.isNaN(Date.parse(entry.recorded_at))).toBe(false);
      });

      // (3) Remnant reclamation: once the dead lease expires, the next REAL
      // append lands on top of the crashed log and stays a complete valid log.
      expireDeadLease(lock);
      const postCrash = recordCommand(dir, {
        kind: "cmd:post-crash",
        actor: "operator:post-crash",
        payload: { recovered: trial },
        command_id: `clog:post-crash-${trial}`,
      });
      expect(postCrash.command_id).toBe(`clog:post-crash-${trial}`);
      const after = listCommands(dir, { limit: 500 });
      expect(after.total).toBe(entries.length + 1);
      expect(after.entries.at(-1)?.command_id).toBe(`clog:post-crash-${trial}`);
      expect(existsSync(lock)).toBe(false);
      expectCompleteAtomicDocument(logFile);
    }
  }, 120_000);
});

describe.runIf(HAS_TSX)("v0.36: SIGKILL mid-write — version-snapshots.json is previous or next valid state", () => {
  it("never leaves a truncated/partial/unparseable version-snapshots.json and the dead holder's lock remnant is reclaimable", async () => {
    const TRIALS = 4;
    const ITERATIONS = 250;
    const space = "page:v031-snapshot-crash";
    const BASE_KEYS = ["B1", "B2", "B3", "B4", "B5"];
    for (let trial = 0; trial < TRIALS; trial++) {
      const dir = join(scenesDir, `v031-snapshot-crash-${trial}`);
      mkdirSync(dir, { recursive: true });
      // The previous committed state: the base scene snapshot (ver:seed).
      let base = makeScene(space);
      for (const key of BASE_KEYS) base = addNode(base, key, `base-${key}`);
      saveVersionSnapshot(dir, { version_id: "ver:seed", space_id: space, scene: base });
      const snapFile = versionSnapshotsFilePath(dir);
      const lock = documentLockPath(snapFile);

      const childScript = [
        `import { saveVersionSnapshot, addElement, createScene } from ${JSON.stringify(SRC_INDEX_URL)};`,
        `const HUMAN = { kind: "human", origin: "operator" };`,
        `const [scenesDir, spaceId] = process.argv.slice(1).filter((a) => a !== "[eval]");`,
        `function baseScene() {`,
        `  let scene = createScene(spaceId);`,
        `  for (const key of ${JSON.stringify(BASE_KEYS)}) {`,
        `    scene = addElement(scene, "nodes", { semantic_type: "concept", title: "base-" + key, provenance: HUMAN, key });`,
        `  }`,
        `  return scene;`,
        `}`,
        `async function main() {`,
        `  const base = baseScene();`,
        `  for (let i = 1; i <= ${ITERATIONS}; i++) {`,
        `    const scene = addElement(base, "nodes", {`,
        `      semantic_type: "concept",`,
        `      title: "iteration-" + i,`,
        `      provenance: HUMAN,`,
        `      key: "I" + i,`,
        `    });`,
        `    saveVersionSnapshot(scenesDir, { version_id: "ver:crash-" + i, space_id: spaceId, scene });`,
        `  }`,
        `}`,
        `main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`,
      ];
      const { child, exited } = spawnKillableLoopChild(
        dir,
        "v031-snapshot-crash-child.mts",
        childScript,
        [dir, space],
      );
      try {
        // The child has committed at least 6 real snapshot writes.
        await waitFor(
          () => getVersionSnapshot(dir, "ver:crash-6") !== undefined,
          30_000,
          "the snapshot child to commit >= 6 snapshots",
        );
      } catch (error) {
        child.kill("SIGKILL");
        await exited.catch(() => undefined);
        throw error;
      }
      await killChildHoldingLock(child, exited, lock, "version snapshot");

      // (1) RAW BYTES: a complete atomic snapshot document, never truncated.
      const parsed = expectCompleteAtomicDocument(snapFile) as { snapshots: unknown[] };
      expect(Array.isArray(parsed.snapshots)).toBe(true);

      // (2) The document is exactly ONE committed state — the seed plus a
      // contiguous prefix of the child's snapshot ids.
      const stored = parsed.snapshots as { version_id: string }[];
      const storedIds = stored.map((s) => s.version_id);
      expect(storedIds[0]).toBe("ver:seed");
      const appendedIds = storedIds.slice(1);
      expect(appendedIds.length).toBeGreaterThanOrEqual(6);
      expect(appendedIds.length).toBeLessThanOrEqual(ITERATIONS);
      expect(appendedIds).toEqual(
        Array.from({ length: appendedIds.length }, (_, i) => `ver:crash-${i + 1}`),
      );

      // (3) EVERY stored entry resolves through the public read path to a
      // COMPLETE scene (no dangling scene_ref, no truncated content).
      const seed = getVersionSnapshot(dir, "ver:seed");
      expect(seed?.scene?.semantic_layer.nodes.map((n) => n.key)).toEqual(BASE_KEYS);
      appendedIds.forEach((versionId, i) => {
        const seq = i + 1;
        const snapshot = getVersionSnapshot(dir, versionId);
        expect(snapshot?.version_id).toBe(versionId);
        expect(snapshot?.space_id).toBe(space);
        expect(snapshot?.scene?.semantic_layer.nodes.map((n) => n.key)).toEqual([
          ...BASE_KEYS,
          `I${seq}`,
        ]);
        expect(snapshot?.scene?.semantic_layer.nodes.at(-1)?.title).toBe(`iteration-${seq}`);
      });

      // (4) Remnant reclamation: once the dead lease expires, the next REAL
      // snapshot write lands on top of the crashed store and the document is
      // still a complete valid snapshot store.
      expireDeadLease(lock);
      saveVersionSnapshot(dir, {
        version_id: `ver:post-crash-${trial}`,
        space_id: space,
        scene: base,
      });
      expect(getVersionSnapshot(dir, `ver:post-crash-${trial}`)?.scene?.semantic_layer.nodes.map((n) => n.key)).toEqual(
        BASE_KEYS,
      );
      const finalDoc = expectCompleteAtomicDocument(snapFile) as { snapshots: unknown[] };
      expect(finalDoc.snapshots).toHaveLength(storedIds.length + 1);
      expect(existsSync(lock)).toBe(false);
    }
  }, 120_000);
});