/**
 * v0.36 contract: two-writer concurrent command-log append (T4, S6 of
 * odd/tasks/fathom-core-stability.md).
 *
 * TWO REAL WRITER PROCESSES append concurrently to `<scenesDir>/command-log.json`
 * through the PUBLIC write path (`recordCommand`, never a mock, never an
 * internal helper) against the real lease lock and the real atomic
 * temp+rename write. Each writer appends `K` entries with its OWN explicit
 * `command_id`s (so a lost entry and a duplicated entry are both observable
 * by id, not only by count), synchronized through a parent-created barrier so
 * both start in the same instant.
 *
 * The invariant asserted after EVERY trial:
 *
 * - the raw on-disk bytes are a COMPLETE atomic document write (canonical
 *   serialization — never truncated, partial or unparseable);
 * - the public read path (`listCommands`) validates the whole log;
 * - the log id MULTISET equals the id multiset computed from the ATTEMPTS
 *   (never from the log itself): every attempted id is either committed or
 *   reported failed, so a silently dropped entry (missing), a silent
 *   duplicate (multiset longer/duplicated) or a phantom entry (unattempted
 *   id on disk) ALL fail the assertion regardless of how many failures were
 *   reported;
 * - each writer's failures are TYPED Fathom errors (`FathomStoreError`/
 *   `FathomValidationError`) with a deterministic lock/write code — never a
 *   raw fs error or a corruption symptom;
 * - the allowed outcome derives from LOG INVARIANT CONSISTENCY, not from a
 *   failure count: a contended run may fail several attempts of either
 *   writer (the child catches per attempt and keeps looping), and that is
 *   accepted exactly while every attempt is accounted for (committed or
 *   failed typed) and the log equals the expected id multiset. The log is
 *   never corrupt, never loses a committed entry, never duplicates an id.
 *
 * The outcome is asserted per trial: if the implementation violated the
 * invariant (an entry dropped, a duplicated id, a corrupt log, an untyped
 * failure) the assertion fails — the check is never weakened.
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

import { commandLogFilePath, listCommands } from "../../src/index.js";
import { documentLockPath } from "../../src/store.js";

/** The core package directory (test/contract -> core). */
const CORE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** tsx availability gates the multiprocess writers (tolerant in CI). */
const HAS_TSX = existsSync(join(CORE_DIR, "node_modules", "tsx"));
/** The public entry point the writer children import (file URL — Windows-safe). */
const SRC_INDEX_URL = pathToFileURL(join(CORE_DIR, "src", "index.ts")).href;

/** Entries each writer appends per trial. */
const ENTRIES_PER_WRITER = 20;

let scenesDir: string;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v036-logconc-"));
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
    await sleep(5);
  }
  throw new Error(`v036: timed out after ${timeoutMs}ms waiting for ${label}`);
}

/** One writer child's reported outcome (the result file it writes at the end). */
interface WriterResult {
  worker: number;
  committed: string[];
  failures: {
    command_id: string | null;
    typed: boolean;
    code: string | null;
    name: string;
  }[];
}

/**
 * The writer child script (tsx runs the TS source directly — the v0.15/v0.20
 * multiprocess pattern: `node --import tsx --eval 'import(<file-url>)'`, cwd
 * CORE_DIR so `--import tsx` resolves). Each child:
 *
 * 1. writes its ready marker, then spin-waits for the parent's go file (the
 *    barrier: both writers start in the same instant);
 * 2. appends `count` entries via the public `recordCommand` with its own
 *    explicit command ids (`clog:conc-w<worker>-<i>`) or generated ids;
 * 3. records every committed id and every failure (typed or not) into its
 *    result file.
 */
const WRITER_SCRIPT = [
  `import { recordCommand, FathomStoreError, FathomValidationError } from ${JSON.stringify(SRC_INDEX_URL)};`,
  `import { existsSync, writeFileSync } from "node:fs";`,
  `const [scenesDir, workerArg, readyPath, goPath, resultPath, countArg, idMode] = process.argv.slice(1).filter((a) => a !== "[eval]");`,
  `const worker = Number(workerArg);`,
  `const count = Number(countArg);`,
  `const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));`,
  `async function main() {`,
  `  writeFileSync(readyPath, "ready", "utf8");`,
  `  while (!existsSync(goPath)) await sleep(2);`,
  `  const committed = [];`,
  `  const failures = [];`,
  `  for (let i = 0; i < count; i++) {`,
  `    const commandId = idMode === "explicit" ? "clog:conc-w" + worker + "-" + i : undefined;`,
  `    try {`,
  `      const entry = recordCommand(scenesDir, {`,
  `        kind: "cmd:concurrent-append",`,
  `        actor: "agent:worker-" + worker,`,
  `        payload: { worker, index: i },`,
  `        ...(commandId !== undefined ? { command_id: commandId } : {}),`,
  `      });`,
  `      committed.push(entry.command_id);`,
  `    } catch (e) {`,
  `      failures.push({`,
  `        command_id: commandId !== undefined ? commandId : null,`,
  `        typed: e instanceof FathomStoreError || e instanceof FathomValidationError,`,
  `        code: e && typeof e.code === "string" ? e.code : null,`,
  `        name: e && e.constructor ? e.constructor.name : "Error",`,
  `      });`,
  `    }`,
  `  }`,
  `  writeFileSync(resultPath, JSON.stringify({ worker, committed, failures }), "utf8");`,
  `}`,
  `main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`,
].join("\n");

/**
 * Spawn one writer child (the same tsx entry as the v0.31 crash children) and
 * return a promise of its clean (code 0) exit; any other exit rejects with the
 * captured stderr so a failed child is never silent.
 */
function spawnWriter(
  scriptPath: string,
  args: string[],
): { child: ReturnType<typeof spawn>; exited: Promise<void> } {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--eval",
      `import(${JSON.stringify(pathToFileURL(scriptPath).href)})`,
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
      if (code === 0 && signal === null) {
        resolve();
      } else {
        reject(
          new Error(
            `v036: writer child exited unexpectedly (code=${code}, signal=${signal})${stderr ? `: ${stderr}` : ""}`,
          ),
        );
      }
    });
  });
  return { child, exited };
}

/**
 * Run one two-writer trial in `dir` and assert the S6 invariant on the log:
 * no corruption, no lost entry, no duplicated entry, typed-only failures.
 */
async function runTwoWriterTrial(
  dir: string,
  idMode: "explicit" | "generated",
): Promise<WriterResult[]> {
  const count = ENTRIES_PER_WRITER;
  const scriptPath = join(dir, "v036-writer.mts");
  writeFileSync(scriptPath, WRITER_SCRIPT, "utf8");
  const goPath = join(dir, "go.txt");
  const readyPaths = [join(dir, "ready-0.txt"), join(dir, "ready-1.txt")];
  const resultPaths = [join(dir, "result-0.json"), join(dir, "result-1.json")];

  const spawnArgs = (worker: number): string[] => [
    dir,
    String(worker),
    readyPaths[worker],
    goPath,
    resultPaths[worker],
    String(count),
    idMode,
  ];
  const writers = [spawnWriter(scriptPath, spawnArgs(0)), spawnWriter(scriptPath, spawnArgs(1))];
  try {
    await waitFor(
      () => existsSync(readyPaths[0]) && existsSync(readyPaths[1]),
      30_000,
      "both writer children to reach the barrier",
    );
    writeFileSync(goPath, "go", "utf8");
    await Promise.all(writers.map((w) => w.exited));
  } catch (error) {
    for (const w of writers) {
      w.child.kill("SIGKILL");
      await w.exited.catch(() => undefined);
    }
    throw error;
  }

  const results = resultPaths.map(
    (p) => JSON.parse(readFileSync(p, "utf8")) as WriterResult,
  );

  // (1) RAW BYTES: a complete atomic log document, never truncated/corrupt.
  const logFile = commandLogFilePath(dir);
  const raw = readFileSync(logFile, "utf8");
  let parsed: unknown;
  expect(() => {
    parsed = JSON.parse(raw);
  }, "command-log.json must be complete parseable JSON").not.toThrow();
  expect(raw, "command-log.json must be a complete atomic write").toBe(
    `${JSON.stringify(parsed, null, 2)}\n`,
  );

  // (2) PUBLIC READ validates the whole log (every entry shape).
  const listed = listCommands(dir, { limit: 500 });
  const entries = listed.entries;
  expect(listed.truncated).toBeUndefined();
  expect(listed.total).toBe(entries.length);

  const ids = entries.map((e) => e.command_id);

  // (3) ATTEMPT ACCOUNTING: every attempt a writer made (count per writer)
  // ended either committed or failed — never silently dropped from the
  // result file.
  for (const result of results) {
    expect(
      result.committed.length + result.failures.length,
      `writer ${result.worker} must account for every attempt`,
    ).toBe(count);
  }
  const committedIds = results.flatMap((r) => r.committed);
  expect(new Set(committedIds).size, "a writer cannot report the same committed id twice").toBe(
    committedIds.length,
  );
  const committedAll = new Set(committedIds);

  // (4) FAILURES ARE TYPED AND DETERMINISTIC: a lock/write code, never a raw
  // fs error, never a corruption symptom. The count is NOT capped: a
  // contended run may fail several attempts of either writer while the log
  // invariant holds (the child catches per attempt and keeps looping).
  const allFailures = results.flatMap((r) => r.failures);
  for (const failure of allFailures) {
    expect(failure.typed, `untyped failure: ${JSON.stringify(failure)}`).toBe(true);
    expect(
      ["lock_timeout", "lock_error", "write_error"],
      `unexpected failure code: ${JSON.stringify(failure)}`,
    ).toContain(failure.code);
  }

  // (5) EXPECTED ID MULTISET FROM THE ATTEMPTS (never from what landed on
  // disk): explicit ids are known exactly; generated ids are known for the
  // committed attempts only (a failed attempt never lands — recordCommand
  // fails before the atomic write).
  let expectedIds: string[];
  if (idMode === "explicit") {
    const attempted = new Set<string>();
    for (const worker of [0, 1]) {
      for (let i = 0; i < count; i++) attempted.add(`clog:conc-w${worker}-${i}`);
    }
    const failedIds = allFailures.map((f) => f.command_id);
    for (const failedId of failedIds) {
      expect(
        typeof failedId === "string" && attempted.has(failedId),
        `explicit mode: failure must name an attempted id, got ${JSON.stringify(failedId)}`,
      ).toBe(true);
    }
    expect(new Set(failedIds).size, "one attempt cannot fail twice").toBe(failedIds.length);
    for (const failedId of failedIds) {
      expect(
        committedAll.has(failedId as string),
        `id ${String(failedId)} cannot be both committed and failed`,
      ).toBe(false);
    }
    expect(
      committedIds.length + failedIds.length,
      "every attempted id is either committed or failed",
    ).toBe(attempted.size);
    const failedSet = new Set(failedIds as string[]);
    expectedIds = [...attempted].filter((id) => !failedSet.has(id));
    // Each writer reported exactly the ids it committed: every committed id
    // is an attempted non-failed id and vice versa (a bogus committed id
    // would leave the expected id unaccounted on disk).
    expect([...committedIds].sort(), "committed ids must equal the expected ids").toEqual(
      [...expectedIds].sort(),
    );
  } else {
    expectedIds = [...committedIds];
  }

  // (6) LOG ID MULTISET EQUALS THE EXPECTED ONE: no missing entry (silent
  // loss), no duplicate id, no phantom entry — regardless of how many
  // failures were reported.
  expect(ids.length, "log entry count must equal the expected id count").toBe(expectedIds.length);
  expect(new Set(ids).size, "no duplicated command_id may land").toBe(ids.length);
  expect([...ids].sort(), "log ids must exactly match the expected id multiset").toEqual(
    [...expectedIds].sort(),
  );
  if (idMode === "generated") {
    for (const id of ids) expect(id).toMatch(/^clog:[0-9a-f-]{36}$/);
  }

  // (7) Each stored entry's content is complete and belongs to its writer.
  for (const entry of entries) {
    expect(entry.kind).toBe("cmd:concurrent-append");
    expect(Number.isNaN(Date.parse(entry.recorded_at))).toBe(false);
    const payload = entry.payload as { worker?: unknown; index?: unknown };
    const worker = payload.worker;
    const index = payload.index;
    expect(worker === 0 || worker === 1, "entry worker must be 0 or 1").toBe(true);
    expect(Number.isInteger(index) && (index as number) >= 0 && (index as number) < count).toBe(true);
    expect(entry.actor).toBe(`agent:worker-${String(worker)}`);
    if (idMode === "explicit") {
      // The explicit id must match the entry's own payload: an entry stored
      // under another writer's id would mean a lost/duplicated write.
      expect(entry.command_id).toBe(`clog:conc-w${String(worker)}-${String(index)}`);
    } else {
      expect(entry.command_id).toMatch(/^clog:[0-9a-f-]{36}$/);
    }
  }

  // (8) Both writers released the lock and left no atomic-write temp remnant
  // on the success path (the completion path renames the temp into place).
  const lock = documentLockPath(logFile);
  expect(existsSync(lock)).toBe(false);
  const strays = readdirSync(dir).filter((name) => name.startsWith(".") && name.endsWith(".tmp"));
  expect(strays).toEqual([]);

  return results;
}

describe.runIf(HAS_TSX)("v0.36: two-writer concurrent command-log append", () => {
  it("two processes appending with explicit command ids: no lost or duplicated entry, no corrupt log, typed-only failures", async () => {
    const TRIALS = 3;
    for (let trial = 0; trial < TRIALS; trial++) {
      const dir = join(scenesDir, `v036-logconc-explicit-${trial}`);
      mkdirSync(dir, { recursive: true });
      const results = await runTwoWriterTrial(dir, "explicit");
      // Each writer accounts for every one of its attempts: either committed
      // or a typed failure — never a silently dropped attempt.
      for (const result of results) {
        expect(result.committed.length + result.failures.length).toBe(ENTRIES_PER_WRITER);
      }
    }
  }, 120_000);

  it("two processes appending with generated command ids: no lost or duplicated entry, no corrupt log, typed-only failures", async () => {
    const dir = join(scenesDir, "v036-logconc-generated-0");
    mkdirSync(dir, { recursive: true });
    const results = await runTwoWriterTrial(dir, "generated");
    for (const result of results) {
      expect(result.committed.length + result.failures.length).toBe(ENTRIES_PER_WRITER);
      // Generated ids are unique per append: no two committed ids collide.
      expect(new Set(result.committed).size).toBe(result.committed.length);
    }
  }, 120_000);
});
