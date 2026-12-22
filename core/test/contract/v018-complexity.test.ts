/**
 * v0.18 complexity pins (O-notation pass over the semantic core): the
 * deterministic proof that a fixed hotspot's internal work scales linearly,
 * not quadratically, in the size of the collection it processes.
 *
 * THE HOTSPOT (provenance.ts buildSceneHistory): the command-log spine-link
 * step used to re-scan the WHOLE command window once per history record —
 * `page.map(record => { for (const entry of commandEntries) … })`, i.e.
 * O(page × C) for R records and C command entries. The fix indexes the window
 * ONCE (payload reference -> record id, trace reference -> command id / kind)
 * and merges each record's matches in log order: O(C + Σ k·log k), where k is
 * the number of matches per record (the sort is over the matched candidates,
 * never over the whole window).
 *
 * THE PIN (operation-count, NOT wall-clock): the command window is passed as
 * a Proxy that counts every index dereference the function performs. The old
 * per-record rescan dereferences the window once per record (R × C reads);
 * the indexed build dereferences it once (C reads). The bound is a generous
 * multiple of C (a few passes + slack) — deterministic, no ms thresholds, no
 * flakiness. A per-record rescan (R × C) blows the bound by two orders of
 * magnitude at this scale; the indexed build stays under it.
 *
 * Behavior preservation at scale is pinned alongside the count: the links are
 * still correct (each record links exactly the entries that reference it), and
 * the log-order + dedup merge is preserved when payload and trace references
 * interleave (the v09-provenance spine-matcher contract, re-proven at scale).
 * The small-scale ordering/dedup/trace pins live in v09-provenance.test.ts and
 * v017-consistency.test.ts and stay green unchanged.
 */
import { describe, expect, it } from "vitest";

import {
  buildSceneBulk,
  buildSceneHistory,
  type CommandLogEntry,
} from "../../src/index.js";
import { HUMAN } from "./helpers.js";

/**
 * Wrap an array in a Proxy that counts every numeric-index dereference (the
 * "spy" for the function's internal work over the collection). `length` and
 * symbol reads are not counted (they are not per-entry work).
 */
function countingArray<T>(arr: T[]): { proxied: T[]; reads: () => number } {
  let reads = 0;
  const proxied = new Proxy(arr, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^(0|[1-9][0-9]*)$/.test(prop)) {
        reads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxied, reads: () => reads };
}

/** A command-log entry of the fixture (link-only shape, fixed timestamp). */
function entry(
  commandId: string,
  kind: string,
  payload: Record<string, unknown>,
): CommandLogEntry {
  return {
    command_id: commandId,
    kind,
    actor: "operator",
    payload,
    recorded_at: "2026-01-01T00:00:00.000Z",
  };
}

describe("v0.18 complexity: buildSceneHistory indexes the command window once (operation-count pin)", () => {
  it("the command window is dereferenced O(C) times, not O(records × C)", () => {
    const RECORDS = 400;
    const COMMANDS = 400;

    // A scene with explicit element ids (the bulk path assembles it in O(N)).
    const elements = [];
    for (let i = 0; i < RECORDS; i += 1) {
      elements.push({
        id: `el:cx-${i}`,
        category: "nodes" as const,
        semantic_type: "concept",
        title: `node ${i}`,
        provenance: HUMAN,
        key: `A${i + 1}`,
      });
    }
    const scene = buildSceneBulk({ space_id: "page:cx", elements });

    // Command entries: entry i references element (i % RECORDS) by payload.
    // Each element is referenced by exactly one entry (RECORDS === COMMANDS).
    const entries: CommandLogEntry[] = [];
    for (let i = 0; i < COMMANDS; i += 1) {
      entries.push(entry(`clog:cx-${i}`, "cmd:cx-op", { source: `el:cx-${i % RECORDS}` }));
    }

    const { proxied, reads } = countingArray(entries);
    const history = buildSceneHistory(scene, proxied, { limit: 500 });

    // Correctness at scale: every record links exactly its referencing entry.
    expect(history.total).toBe(RECORDS);
    const byId = new Map(history.entries.map((e) => [e.record_id, e]));
    for (let i = 0; i < RECORDS; i += 1) {
      const rec = byId.get(`el:cx-${i}`);
      expect(rec?.commands.map((c) => c.command_id)).toEqual([`clog:cx-${i}`]);
    }

    // THE COMPLEXITY PIN: the window is dereferenced O(COMMANDS) times (a few
    // passes + slack), NOT O(RECORDS × COMMANDS). The old per-record rescan
    // would read RECORDS × COMMANDS = 160,000 indices here; the indexed build
    // reads ~COMMANDS. Generous deterministic bound — no ms, no flakiness.
    expect(reads()).toBeLessThanOrEqual(4 * COMMANDS + 200);
  });

  it("preserves log order and dedup when payload and trace references interleave (merge contract at scale)", () => {
    // Two records; a command window where payload references and trace
    // references interleave in log order, plus a duplicate command_id (the
    // first occurrence in log order wins — the dedup contract).
    const elements = [
      {
        id: "el:m-a",
        category: "nodes" as const,
        semantic_type: "concept",
        title: "a",
        provenance: HUMAN,
        key: "A1",
      },
      {
        id: "el:m-b",
        category: "nodes" as const,
        semantic_type: "concept",
        title: "b",
        provenance: HUMAN,
        key: "A2",
      },
    ];
    const scene = buildSceneBulk({ space_id: "page:cx-merge", elements });
    // el:m-b carries a command-sourced trace pointing at kind cmd:trace-kind.
    scene.semantic_layer.nodes[1].provenance_trace = {
      source_kind: "command",
      source_id: "cmd:trace-kind",
      created_at: "2026-01-01T00:00:00.000Z",
    };

    const entries: CommandLogEntry[] = [
      // pos 0: payload reference to el:m-a
      entry("clog:m-0", "cmd:payload-op", { source: "el:m-a" }),
      // pos 1: trace reference (kind) to el:m-b
      entry("clog:m-1", "cmd:trace-kind", { unrelated: true }),
      // pos 2: payload reference to el:m-a AND a duplicate command_id of pos 0
      // (the first occurrence in log order wins — dedup keeps clog:m-0 only).
      entry("clog:m-0", "cmd:payload-op", { source: "el:m-a" }),
      // pos 3: payload reference to el:m-b
      entry("clog:m-3", "cmd:payload-op", { target: "el:m-b" }),
    ];

    const history = buildSceneHistory(scene, entries, { limit: 500 });
    const a = history.entries.find((e) => e.record_id === "el:m-a");
    const b = history.entries.find((e) => e.record_id === "el:m-b");

    // el:m-a: pos 0 (payload) then the pos-2 duplicate is dropped (dedup by
    // command_id, first occurrence in log order wins).
    expect(a?.commands.map((c) => c.command_id)).toEqual(["clog:m-0"]);
    // el:m-b: pos 1 (trace kind) then pos 3 (payload) — log order preserved
    // across the two reference kinds.
    expect(b?.commands.map((c) => c.command_id)).toEqual(["clog:m-1", "clog:m-3"]);
  });
});