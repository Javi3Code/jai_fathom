/**
 * v0.8 contract: the append-only typed command log (odd/tasks/fathom-core-v0.8.md
 * T1, S1-S4).
 *
 * Covers the pure domain module `core/src/command-log.ts`: `recordCommand`
 * appends a typed command `{ command_id, kind, space_id?, actor, payload,
 * recorded_at }` to the append-only log stored in its OWN file
 * (`<scenesDir>/command-log.json` — never inside board.json, so log growth
 * cannot bloat the locked board write), and `listCommands` is the read-only
 * replay-as-read query (filters by kind / space_id, limit 1..500 default
 * 100, oldest-first) that RENDERS the command sequence without ever
 * re-applying it (S4: cheap telemetry, no destructive re-execution).
 *
 * The log is new: a missing log file reads as an empty list, never an error
 * (stored boards predate it). The log is append-only: this task ships no
 * update/delete API (pinned structurally below); the v0.8 mutators (T2-T4)
 * will call `recordCommand`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMMAND_KIND_PATTERN,
  COMMAND_LOG_FILE,
  COMMAND_LOG_LIMIT_DEFAULT,
  COMMAND_LOG_LIMIT_MAX,
  COMMAND_LOG_LIMIT_MIN,
  FathomStoreError,
  FathomValidationError,
  commandLogFilePath,
  listCommands,
  recordCommand,
  type CommandLogEntry,
} from "../../src/index.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v08-cmdlog-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** The stored log document as JSON. */
function storedLog(): { schema_version: string; entries: CommandLogEntry[] } {
  return JSON.parse(readFileSync(commandLogFilePath(scenesDir), "utf8")) as {
    schema_version: string;
    entries: CommandLogEntry[];
  };
}

function expectInvalidInput(action: () => unknown, label: string): void {
  let thrown: unknown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }
  expect(thrown, `${label} must be rejected`).toBeInstanceOf(FathomValidationError);
  expect((thrown as { code: string }).code, `${label} must carry invalid_input`).toBe("invalid_input");
}

describe("recordCommand: append-only typed command log", () => {
  it("appends an entry with a generated clog: command_id, the exact entry shape and an ISO recorded_at", () => {
    const before = Date.now();
    const entry = recordCommand(scenesDir, {
      kind: "cmd:event-published",
      actor: "agent:architect",
      payload: { severity: "high", event_id: "evt:1" },
    });
    const after = Date.now();

    // The exact entry shape (S1: the frozen per-entry contract).
    expect(Object.keys(entry).sort()).toEqual([
      "actor",
      "command_id",
      "kind",
      "payload",
      "recorded_at",
    ]);
    expect(entry.command_id).toMatch(/^clog:/);
    expect(entry.kind).toBe("cmd:event-published");
    expect(entry.actor).toBe("agent:architect");
    expect(entry.payload).toEqual({ severity: "high", event_id: "evt:1" });
    expect(entry.space_id).toBeUndefined();
    const recordedAt = Date.parse(entry.recorded_at);
    expect(Number.isNaN(recordedAt)).toBe(false);
    expect(recordedAt).toBeGreaterThanOrEqual(before);
    expect(recordedAt).toBeLessThanOrEqual(after);

    // The stored document carries the entry verbatim under the log envelope.
    const log = storedLog();
    expect(log.schema_version).toBe("0.1.0");
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toEqual(entry);
  });

  it("stores the log in its own file and never creates or touches board.json (the storage decision)", () => {
    recordCommand(scenesDir, { kind: "cmd:event-published", actor: "operator", payload: {} });
    // The log lives at the frozen separate-file location...
    expect(commandLogFilePath(scenesDir)).toBe(join(scenesDir, COMMAND_LOG_FILE));
    expect(existsSync(commandLogFilePath(scenesDir))).toBe(true);
    // ...and board.json is never created by a command-log write: log growth
    // cannot bloat the locked board document.
    expect(existsSync(join(scenesDir, "board.json"))).toBe(false);
  });

  it("creates the scenes directory when missing", () => {
    const nested = join(scenesDir, "nested", "deeper");
    const entry = recordCommand(nested, { kind: "cmd:relation-added", actor: "operator", payload: {} });
    expect(existsSync(join(nested, COMMAND_LOG_FILE))).toBe(true);
    expect(storedLogFrom(nested).entries).toEqual([entry]);
  });

  it("stores a deep copy of the payload (later input mutation cannot rewrite history)", () => {
    const payload: Record<string, unknown> = { nested: { value: 1 } };
    recordCommand(scenesDir, { kind: "cmd:event-published", actor: "operator", payload });
    payload.nested = { value: 2 }; // mutate the caller's object after the append
    expect(storedLog().entries[0].payload).toEqual({ nested: { value: 1 } });
  });

  it("honors a caller-provided command_id and rejects a duplicate with duplicate_command_id", () => {
    const entry = recordCommand(scenesDir, {
      kind: "cmd:handoff-proposed",
      actor: "agent:planner",
      payload: {},
      command_id: "clog:custom-one",
    });
    expect(entry.command_id).toBe("clog:custom-one");
    // A duplicate command_id is rejected with its own typed code (the
    // duplicate_version_id convention), leaving the log untouched.
    let duplicateThrown: unknown;
    try {
      recordCommand(scenesDir, {
        kind: "cmd:handoff-proposed",
        actor: "agent:planner",
        payload: {},
        command_id: "clog:custom-one",
      });
    } catch (error) {
      duplicateThrown = error;
    }
    expect(duplicateThrown).toBeInstanceOf(FathomValidationError);
    expect((duplicateThrown as { code: string }).code).toBe("duplicate_command_id");
    expect(storedLog().entries).toHaveLength(1);
    expectInvalidInput(
      () => recordCommand(scenesDir, { kind: "cmd:x", actor: "operator", payload: {}, command_id: "  " }),
      "a blank command_id",
    );
  });

  it("rejects invalid input with invalid_input before writing anything", () => {
    // Kind grammar (the batch_id convention): cmd:<slug>, 1..64 chars after
    // the prefix. A trailing hyphen is valid (the grammar's slug body allows
    // [a-z0-9-], exactly like BATCH_ID_PATTERN); a leading hyphen is not.
    for (const badKind of [
      "event",
      "cmd:",
      "CMD:event",
      "cmd:Event",
      "cmd:-lead",
      `cmd:${"a".repeat(65)}`,
      42,
      null,
      undefined,
    ]) {
      expectInvalidInput(
        () => recordCommand(scenesDir, { kind: badKind as string, actor: "operator", payload: {} }),
        `kind ${String(badKind)}`,
      );
    }
    // The grammar boundaries themselves are valid (a trailing hyphen is a
    // legal slug body, the batch_id convention) — checked AFTER the rejected
    // calls, so the "nothing was written" assertion below stays honest.

    // Payload is an opaque JSON record validated by shape: a plain object only.
    for (const badPayload of [[], null, "str", 42, true]) {
      expectInvalidInput(
        () => recordCommand(scenesDir, { kind: "cmd:x", actor: "operator", payload: badPayload as never }),
        `payload ${JSON.stringify(badPayload)}`,
      );
    }

    // Actor: non-empty string.
    for (const badActor of ["", "   ", 42, null]) {
      expectInvalidInput(
        () => recordCommand(scenesDir, { kind: "cmd:x", actor: badActor as never, payload: {} }),
        `actor ${String(badActor)}`,
      );
    }

    // space_id: optional, but when present it must match the frozen grammar.
    for (const badSpaceId of ["not-a-space", "page:", "xspace:"]) {
      expectInvalidInput(
        () =>
          recordCommand(scenesDir, {
            kind: "cmd:x",
            actor: "operator",
            payload: {},
            space_id: badSpaceId,
          }),
        `space_id ${badSpaceId}`,
      );
    }

    // Nothing was written by any rejected call: the log file does not exist.
    expect(existsSync(commandLogFilePath(scenesDir))).toBe(false);
    // The valid grammar-boundary calls write: three entries, in order.
    expect(() => recordCommand(scenesDir, { kind: "cmd:a", actor: "operator", payload: {} })).not.toThrow();
    expect(() => recordCommand(scenesDir, { kind: "cmd:trail-", actor: "operator", payload: {} })).not.toThrow();
    expect(() =>
      recordCommand(scenesDir, { kind: `cmd:${"a".repeat(64)}`, actor: "operator", payload: {} }),
    ).not.toThrow();
    expect(storedLog().entries.map((e) => e.kind)).toEqual([
      "cmd:a",
      "cmd:trail-",
      `cmd:${"a".repeat(64)}`,
    ]);
  });

  it("exposes no general update/delete API (append-only mutations; the v0.9 T4 REM compaction is the single bounded, anchor-preserving rewrite)", async () => {
    const module = await import("../../src/command-log.js");
    // The surface is append-only by construction for every mutation path:
    // recordCommand (append) and the read-only queries (listCommands,
    // getCommand — the v0.9 T3 audit lookup behind the crystallization
    // evidence check, listCommandIds — the v0.10 T5 single-read whole-log
    // id-set behind the evidence existence check). No general update/delete.
    // The v0.9 T4 REM compaction (compactCommandLog + its keep-window bounds)
    // is the single bounded rewrite — anchor-preserving (S4: never destroys a
    // provenance anchor), never an arbitrary delete (the v0.8 design deferred
    // compaction to T4).
    expect(Object.keys(module).sort()).toEqual([
      "COMMAND_KIND_PATTERN",
      "COMMAND_LOG_COMPACT_KEEP_DEFAULT",
      "COMMAND_LOG_COMPACT_KEEP_MAX",
      "COMMAND_LOG_COMPACT_KEEP_MIN",
      "COMMAND_LOG_FILE",
      "COMMAND_LOG_LIMIT_DEFAULT",
      "COMMAND_LOG_LIMIT_MAX",
      "COMMAND_LOG_LIMIT_MIN",
      "commandLogFilePath",
      "compactCommandLog",
      "getCommand",
      "listCommandIds",
      "listCommands",
      "recordCommand",
    ]);
  });
});

describe("listCommands: read-only replay-as-read", () => {
  it("reads a missing log as an empty list, never an error, and never creates the file", () => {
    const result = listCommands(scenesDir, {});
    expect(result.entries).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.truncated).toBeUndefined();
    // A missing log file means "empty log" (stored boards predate it): the
    // read never creates the file, not even an empty envelope.
    expect(existsSync(commandLogFilePath(scenesDir))).toBe(false);
    // A scenes directory that does not exist at all reads the same way.
    const absent = join(scenesDir, "does-not-exist");
    expect(listCommands(absent, {}).entries).toEqual([]);
  });

  it("returns entries oldest-first (append order) with the full filtered total", () => {
    recordCommand(scenesDir, { kind: "cmd:event-published", actor: "a1", payload: { n: 1 } });
    recordCommand(scenesDir, { kind: "cmd:handoff-proposed", actor: "a2", payload: { n: 2 } });
    recordCommand(scenesDir, { kind: "cmd:event-published", actor: "a1", payload: { n: 3 } });

    const result = listCommands(scenesDir, {});
    expect(result.total).toBe(3);
    expect(result.truncated).toBeUndefined();
    expect(result.entries.map((e) => e.payload)).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(result.entries.map((e) => e.command_id)).toEqual([
      result.entries[0].command_id,
      result.entries[1].command_id,
      result.entries[2].command_id,
    ]);
  });

  it("filters by kind (exact) and by space_id, individually and combined", () => {
    recordCommand(scenesDir, {
      kind: "cmd:event-published",
      actor: "a1",
      space_id: "page:log-a",
      payload: { n: 1 },
    });
    recordCommand(scenesDir, {
      kind: "cmd:handoff-proposed",
      actor: "a2",
      space_id: "page:log-b",
      payload: { n: 2 },
    });
    recordCommand(scenesDir, { kind: "cmd:event-published", actor: "a1", payload: { n: 3 } });

    const byKind = listCommands(scenesDir, { kind: "cmd:event-published" });
    expect(byKind.total).toBe(2);
    expect(byKind.entries.every((e) => e.kind === "cmd:event-published")).toBe(true);

    const bySpace = listCommands(scenesDir, { space_id: "page:log-a" });
    expect(bySpace.total).toBe(1);
    expect(bySpace.entries[0].payload).toEqual({ n: 1 });

    const combined = listCommands(scenesDir, {
      kind: "cmd:event-published",
      space_id: "page:log-a",
    });
    expect(combined.total).toBe(1);
    expect(combined.entries[0].payload).toEqual({ n: 1 });

    // A space_id filter never matches an entry without space_id.
    expect(listCommands(scenesDir, { space_id: "page:log-b" }).total).toBe(1);
    // An unknown kind matches nothing (empty, never an error).
    const unknown = listCommands(scenesDir, { kind: "cmd:never-recorded" });
    expect(unknown.total).toBe(0);
    expect(unknown.entries).toEqual([]);
  });

  it("defaults to a 100-entry page and truncates at the limit with the full total", () => {
    for (let i = 0; i < 101; i += 1) {
      recordCommand(scenesDir, { kind: "cmd:event-published", actor: "a1", payload: { i } });
    }
    expect(COMMAND_LOG_LIMIT_DEFAULT).toBe(100);
    expect(COMMAND_LOG_LIMIT_MIN).toBe(1);
    expect(COMMAND_LOG_LIMIT_MAX).toBe(500);

    const defaulted = listCommands(scenesDir, {});
    expect(defaulted.entries).toHaveLength(100);
    expect(defaulted.truncated).toBe(true);
    expect(defaulted.total).toBe(101);
    // Oldest-first: the first page holds the first 100 appends.
    expect(defaulted.entries[0].payload).toEqual({ i: 0 });
    expect(defaulted.entries[99].payload).toEqual({ i: 99 });

    const one = listCommands(scenesDir, { limit: 1 });
    expect(one.entries).toHaveLength(1);
    expect(one.truncated).toBe(true);
    expect(one.total).toBe(101);

    const all = listCommands(scenesDir, { limit: 500 });
    expect(all.entries).toHaveLength(101);
    expect(all.truncated).toBeUndefined();
    expect(all.total).toBe(101);
  });

  it("rejects invalid limits with invalid_input before any filesystem access", () => {
    // The _scene_search/_inbox_list convention: an invalid limit is a domain
    // invalid_input error, never a silently empty page — and validation runs
    // BEFORE any filesystem access (a non-existent scenes directory still
    // errors on the invalid limit, never on the missing file).
    for (const bad of [0, -1, 501, 2.5, 1.5, Number.NaN, null]) {
      expectInvalidInput(
        () => listCommands(join(scenesDir, "does-not-exist"), { limit: bad as never }),
        `limit ${String(bad)}`,
      );
    }
    // The frozen bounds themselves are valid.
    expect(() => listCommands(scenesDir, { limit: 1 })).not.toThrow();
    expect(() => listCommands(scenesDir, { limit: 500 })).not.toThrow();
  });

  it("rejects an invalid kind filter and an invalid space_id filter with invalid_input", () => {
    for (const badKind of ["event", "cmd:", "CMD:x", "cmd:X", 42]) {
      expectInvalidInput(
        () => listCommands(scenesDir, { kind: badKind as never }),
        `kind filter ${String(badKind)}`,
      );
    }
    for (const badSpaceId of ["not-a-space", "page:", "xspace:"]) {
      expectInvalidInput(
        () => listCommands(scenesDir, { space_id: badSpaceId }),
        `space_id filter ${badSpaceId}`,
      );
    }
  });

  it("surfaces a corrupt log file as invalid_json and a malformed entry as invalid_command_log", () => {
    // Unparsable JSON: a typed store error on BOTH the read and the append
    // (the append must never clobber a corrupt audit log).
    writeFileSync(commandLogFilePath(scenesDir), "{ not json", "utf8");
    let thrown: unknown;
    try {
      listCommands(scenesDir, {});
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(FathomStoreError);
    expect((thrown as { code: string }).code).toBe("invalid_json");
    expect(() => recordCommand(scenesDir, { kind: "cmd:x", actor: "operator", payload: {} })).toThrow(
      FathomStoreError,
    );

    // A document without an entries array is a malformed log: the typed
    // invalid_command_log code (not invalid_input — the document, not the
    // caller's input, is malformed).
    writeFileSync(commandLogFilePath(scenesDir), JSON.stringify({ schema_version: "0.1.0" }), "utf8");
    let malformedDocThrown: unknown;
    try {
      listCommands(scenesDir, {});
    } catch (error) {
      malformedDocThrown = error;
    }
    expect(malformedDocThrown).toBeInstanceOf(FathomValidationError);
    expect((malformedDocThrown as { code: string }).code).toBe("invalid_command_log");

    // A malformed entry breaks the read: an audit log never silently skips
    // corruption.
    const malformedEntries = [
      { command_id: "clog:x", kind: "not-a-kind", actor: "a", payload: {}, recorded_at: "2026-01-01T00:00:00.000Z" },
      { kind: "cmd:x", actor: "a", payload: {}, recorded_at: "2026-01-01T00:00:00.000Z" }, // no command_id
      { command_id: "clog:x", kind: "cmd:x", payload: {}, recorded_at: "2026-01-01T00:00:00.000Z" }, // no actor
      { command_id: "clog:x", kind: "cmd:x", actor: "a", payload: [], recorded_at: "2026-01-01T00:00:00.000Z" }, // payload not an object
      { command_id: "clog:x", kind: "cmd:x", actor: "a", payload: {}, recorded_at: "" }, // empty recorded_at
      { command_id: "clog:x", kind: "cmd:x", actor: "a", payload: {}, recorded_at: "2026-01-01T00:00:00.000Z", space_id: "not-a-space" },
    ];
    for (const entry of malformedEntries) {
      writeFileSync(
        commandLogFilePath(scenesDir),
        JSON.stringify({ schema_version: "0.1.0", entries: [entry] }),
        "utf8",
      );
      // A malformed stored entry is the typed invalid_command_log code (the
      // document, not the caller's input, is malformed) on both the read and
      // the append.
      let malformedThrown: unknown;
      try {
        listCommands(scenesDir, {});
      } catch (error) {
        malformedThrown = error;
      }
      expect(
        malformedThrown,
        `malformed entry ${JSON.stringify(entry)} must be rejected`,
      ).toBeInstanceOf(FathomValidationError);
      expect((malformedThrown as { code: string }).code).toBe("invalid_command_log");
      expect(() => recordCommand(scenesDir, { kind: "cmd:x", actor: "operator", payload: {} })).toThrow(
        FathomValidationError,
      );
    }
  });

  it("is read-only: repeated reads leave the log byte-identical and never touch board.json", () => {
    recordCommand(scenesDir, { kind: "cmd:event-published", actor: "operator", payload: { n: 1 } });
    const logBefore = readFileSync(commandLogFilePath(scenesDir), "utf8");
    listCommands(scenesDir, {});
    listCommands(scenesDir, { kind: "cmd:event-published", space_id: "page:nope", limit: 1 });
    expect(readFileSync(commandLogFilePath(scenesDir), "utf8")).toBe(logBefore);
    // The read never creates board.json either: the log is independent of it.
    expect(existsSync(join(scenesDir, "board.json"))).toBe(false);
  });
});

describe("command log constants (single source)", () => {
  it("freezes the kind grammar following the batch_id convention", () => {
    expect(COMMAND_KIND_PATTERN.source).toBe("^cmd:[a-z0-9][a-z0-9-]{0,63}$");
    expect(COMMAND_LOG_FILE).toBe("command-log.json");
  });
});

/** Read the stored log document of an arbitrary scenes directory. */
function storedLogFrom(dir: string): { schema_version: string; entries: CommandLogEntry[] } {
  return JSON.parse(readFileSync(join(dir, COMMAND_LOG_FILE), "utf8")) as {
    schema_version: string;
    entries: CommandLogEntry[];
  };
}