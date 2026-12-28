/**
 * v0.36 contract: Windows-safe atomic document writes
 * (odd/tasks/fathom-core-stability.md, T1 — S3, Risk: item 3 shared write path).
 *
 * `writeAtomic` (core/src/store.ts) writes a temp file and renames it onto the
 * document. On Windows the rename fails transiently with EPERM/EBUSY/EACCES
 * while another handle is still open on the target (an antivirus scanner, an
 * indexer, a concurrent reader) and succeeds milliseconds later. S3 pins the
 * same bounded retry policy the lock layer already uses (`retryTransientSync`,
 * core/src/lock.ts:158-176): same transient code set, bounded attempts with
 * backoff.
 *
 * The fault is injected at the filesystem boundary (`vi.mock("node:fs")` on
 * `renameSync`, keyed by the destination document path, the v020-lock-stress
 * convention) — never through production code — and every assertion goes
 * through the public library surface (`saveScene` / `getScene` / raw file
 * bytes).
 *
 * Pinned behavior:
 * - a transient EPERM/EBUSY/EACCES that clears within the bound succeeds and
 *   writes the correct target content, leaving no temp file behind;
 * - a persistent transient error still surfaces the typed `write_error`
 *   (same error shape as before), leaves the target byte-identical and cleans
 *   up the temp file;
 * - the POSIX first-attempt success makes exactly one rename call and does not
 *   pay the retry delay;
 * - a non-transient error is never retried.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FathomStoreError, createScene, getScene, saveScene, sceneFilePath } from "../../src/index.js";

/** Test-only fault probe for the atomic write's rename (hoisted for vi.mock). */
const probe = vi.hoisted(() => ({
  armed: false,
  target: "",
  failuresRemaining: 0,
  code: "EPERM",
  renameCalls: 0,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync(src: unknown, dest: unknown) {
      if (probe.armed && String(dest) === probe.target) {
        probe.renameCalls += 1;
        if (probe.failuresRemaining > 0) {
          probe.failuresRemaining -= 1;
          throw Object.assign(new Error(`injected ${probe.code}`), { code: probe.code });
        }
      }
      return (actual.renameSync as (s: unknown, d: unknown) => void)(src, dest);
    },
  } as typeof actual;
});

/** Arm the rename fault for `target`: fail its next `failures` renames with `code`. */
function armRenameFailures(target: string, code: string, failures: number): void {
  probe.armed = true;
  probe.target = target;
  probe.code = code;
  probe.failuresRemaining = failures;
  probe.renameCalls = 0;
}

function disarm(): void {
  probe.armed = false;
  probe.target = "";
  probe.failuresRemaining = 0;
  probe.renameCalls = 0;
}

/** Leftover atomic-write temp files in the store directory. */
function tempFilesIn(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith(".tmp"));
}

describe("v0.36 writeAtomic transient Windows retry (S3)", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fathom-v036-write-retry-"));
    disarm();
  });

  afterEach(() => {
    disarm();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const code of ["EPERM", "EBUSY", "EACCES"] as const) {
    it(`retries a transient ${code} on rename and succeeds when it clears`, () => {
      const spaceId = "page:v036-transient";
      const target = sceneFilePath(dir, spaceId);
      const scene = createScene(spaceId);
      armRenameFailures(target, code, 1);

      saveScene(dir, scene);

      expect(getScene(dir, spaceId)).toEqual(scene);
      expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(scene);
      expect(probe.renameCalls).toBe(2);
      expect(tempFilesIn(dir)).toEqual([]);
    });
  }

  it("surfaces the typed write_error, leaves the target untouched and cleans the temp on a persistent EPERM", () => {
    const spaceId = "page:v036-persistent";
    const target = sceneFilePath(dir, spaceId);
    const initial = createScene(spaceId);
    saveScene(dir, initial);
    const before = readFileSync(target, "utf8");
    const next = createScene(spaceId);
    expect(next.scene_id).not.toBe(initial.scene_id);

    armRenameFailures(target, "EPERM", 100);
    const started = Date.now();
    let caught: unknown;
    try {
      saveScene(dir, next);
    } catch (error) {
      caught = error;
    }
    const elapsed = Date.now() - started;

    expect(caught).toBeInstanceOf(FathomStoreError);
    const error = caught as FathomStoreError;
    expect(error.code).toBe("write_error");
    expect(error.message).toBe("atomic write failed: injected EPERM");
    expect(readFileSync(target, "utf8")).toBe(before);
    expect(tempFilesIn(dir)).toEqual([]);
    // Bounded: the first attempt plus the shared policy's three retries.
    expect(probe.renameCalls).toBe(4);
    expect(elapsed).toBeLessThan(2000);
  });

  it("makes exactly one rename call and pays no retry delay on first-attempt success", () => {
    const spaceId = "page:v036-first-attempt";
    const target = sceneFilePath(dir, spaceId);
    const scene = createScene(spaceId);
    // Armed with zero pending failures: counts the calls, injects nothing.
    armRenameFailures(target, "EPERM", 0);
    const started = Date.now();

    saveScene(dir, scene);
    const elapsed = Date.now() - started;

    expect(getScene(dir, spaceId)).toEqual(scene);
    expect(probe.renameCalls).toBe(1);
    expect(tempFilesIn(dir)).toEqual([]);
    expect(elapsed).toBeLessThan(500);
  });

  it("does not retry a non-transient rename failure", () => {
    const spaceId = "page:v036-non-transient";
    const target = sceneFilePath(dir, spaceId);
    const initial = createScene(spaceId);
    saveScene(dir, initial);
    const before = readFileSync(target, "utf8");

    armRenameFailures(target, "ENOENT", 5);
    let caught: unknown;
    try {
      saveScene(dir, createScene(spaceId));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(FathomStoreError);
    expect((caught as FathomStoreError).code).toBe("write_error");
    expect(readFileSync(target, "utf8")).toBe(before);
    expect(tempFilesIn(dir)).toEqual([]);
    expect(probe.renameCalls).toBe(1);
  });
});
