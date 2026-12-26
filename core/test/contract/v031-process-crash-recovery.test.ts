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
  createBoard,
  getBoard,
  getScene,
  saveBoard,
  saveScene,
  sceneFilePath,
  updateBoard,
  updateScene,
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