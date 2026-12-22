/**
 * v0.21 contract: the log-scene transaction — compaction re-validates its
 * removal set at rewrite time (external review finding: `compactCommandLog`
 * and scene writes are NOT one global transaction; there is a window between
 * the anchor scan and the log rewrite in which a concurrent scene write could
 * commit a NEW reference to a log entry the scan saw as un-referenced, and
 * the compaction would then remove it — orphaning the provenance).
 *
 * The fix (v0.21): compaction re-validates its removal set UNDER the log
 * lock immediately before the rewrite — a second anchor scan re-checks the
 * CURRENT scenes, and an entry that gained a reference during the window is
 * restored instead of removed. The anchor-preserving (S4) rule and the
 * bounded retention are unchanged; the residual window (a writer committing
 * between the re-validation scan and the atomic rename) is inherent to the
 * two-lock design and documented in command-log.ts.
 *
 * Pinned here:
 * 1. A concurrent scene write that commits a reference to an old log entry
 *    DURING compaction (injected through the `onAfterAnchorScan` seam, which
 *    fires between the anchor scan and the rewrite-time re-validation) does
 *    NOT orphan the entry: the entry survives the compaction, the new
 *    reference resolves against the compacted log, and the scene + log both
 *    pass integrity afterwards.
 * 2. Normal compaction still removes un-referenced old entries (the bounded
 *    retention is unchanged) and is idempotent (a second pass is a no-op,
 *    byte-identical).
 *
 * The unit-level pins of the anchor sources live in v09-routines.test.ts
 * (compactCommandLog) and v017-consistency.test.ts (the full-interaction
 * suite); this file pins the CONCURRENT-write behavior only.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  addElement,
  assertSceneIntegrity,
  commandLogFilePath,
  compactCommandLog,
  getCommand,
  getScene,
  listCommands,
  recordCommand,
  saveScene,
  updateElement,
  validateScene,
  commandProvenanceTrace,
} from "../../src/index.js";
import type { CompactCommandLogHooks } from "../../src/command-log.js";
import { HUMAN, makeScene, nodeIdByKey } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v021-log-scene-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

const SPACE = "page:v021";
/** The old, un-referenced log entry the concurrent write will reference. */
const OLD = "clog:v021-old";

interface Fixture {
  nodeId: string;
  /** The filler entries recorded AFTER OLD (the recency window targets them). */
  fillerIds: string[];
  totalBefore: number;
}

/**
 * One node in the scene (no reference to OLD), the old entry OLD recorded
 * first, then four filler entries after it: with keep=2 the window covers
 * only the last two fillers, so OLD is a genuine removal candidate.
 */
function buildFixture(): Fixture {
  let scene = makeScene(SPACE);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Anchor target",
    provenance: HUMAN,
    key: "A1",
  });
  const nodeId = nodeIdByKey(scene, "A1");

  recordCommand(scenesDir, { kind: "cmd:filler", actor: "operator", command_id: OLD, payload: {} });
  const fillerIds: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    fillerIds.push(
      recordCommand(scenesDir, {
        kind: "cmd:filler",
        actor: "operator",
        payload: { index: i },
      }).command_id,
    );
  }

  saveScene(scenesDir, scene);
  return { nodeId, fillerIds, totalBefore: listCommands(scenesDir, { limit: 500 }).total };
}

/** Read the stored command ids through the public read surface. */
function storedIds(): Set<string> {
  return new Set(listCommands(scenesDir, { limit: 500 }).entries.map((entry) => entry.command_id));
}

describe("v0.21 log-scene transaction: compaction re-validates its removal set at rewrite time", () => {
  it("a concurrent scene write committing a reference DURING compaction does not orphan the entry", () => {
    const fixture = buildFixture();
    expect(fixture.totalBefore).toBe(5);

    // The concurrent writer: commits a scene write that stamps a
    // command-sourced trace on the node, referencing the OLD entry — the
    // exact reference the anchor scan would have missed (it ran before this
    // write committed). The seam fires between the anchor scan and the
    // rewrite-time re-validation, i.e. INSIDE the window the review flags.
    let hookCalls = 0;
    const hooks: CompactCommandLogHooks = {
      onAfterAnchorScan: () => {
        hookCalls += 1;
        const scene = getScene(scenesDir, SPACE);
        const updated = updateElement(
          scene,
          fixture.nodeId,
          { title: "Anchor target (concurrent)" },
          commandProvenanceTrace(OLD),
        );
        saveScene(scenesDir, updated);
      },
    };

    const result = compactCommandLog(scenesDir, { keep: 2 }, hooks);
    expect(hookCalls).toBe(1);
    expect(result.total_before).toBe(5);
    // OLD was a removal candidate (outside the keep=2 window, un-referenced
    // at scan time) — the re-validation restored it: only the two old
    // fillers are removed.
    expect(result.removed).toBe(2);
    expect(result.total_after).toBe(3);
    expect(result.preserved_anchors).toBe(1);

    // THE GUARANTEE: the entry the concurrent write referenced is NOT
    // orphaned — it survives the compaction and the new reference resolves.
    const remaining = storedIds();
    expect(getCommand(scenesDir, OLD), "the concurrently referenced entry must survive").toBeDefined();
    expect(remaining.has(OLD), "OLD must remain in the compacted log").toBe(true);
    for (const fillerId of fixture.fillerIds.slice(0, 2)) {
      expect(remaining.has(fillerId), `old filler ${fillerId} must be removed`).toBe(false);
    }

    // The scene carries the new reference and passes integrity; the log
    // reads clean after the compaction (both documents intact).
    const scene = getScene(scenesDir, SPACE);
    const node = scene.semantic_layer.nodes.find((n) => n.id === fixture.nodeId);
    expect(node?.provenance_trace?.source_kind).toBe("command");
    expect(node?.provenance_trace?.source_id).toBe(OLD);
    const validation = validateScene(scene);
    expect(validation.valid, `scene must stay valid: ${JSON.stringify(validation.errors)}`).toBe(true);
    expect(() => assertSceneIntegrity(scene)).not.toThrow();
    expect(() => listCommands(scenesDir, { limit: 500 })).not.toThrow();
    expect(() => JSON.parse(readFileSync(commandLogFilePath(scenesDir), "utf8"))).not.toThrow();
  });

  it("normal compaction still removes un-referenced old entries and is idempotent", () => {
    const fixture = buildFixture();

    // No concurrent writer: OLD is un-referenced and outside the keep=2
    // window — the bounded retention removes it (the S4 rule is unchanged:
    // only CURRENT references are anchors).
    const first = compactCommandLog(scenesDir, { keep: 2 });
    expect(first.total_before).toBe(5);
    expect(first.removed).toBe(3); // OLD + the two old fillers
    expect(first.total_after).toBe(2); // the two recent fillers
    expect(first.preserved_anchors).toBe(0);

    const remaining = storedIds();
    expect(remaining.has(OLD), "un-referenced OLD must be removed").toBe(false);
    for (const fillerId of fixture.fillerIds.slice(0, 2)) {
      expect(remaining.has(fillerId), `old filler ${fillerId} must be removed`).toBe(false);
    }
    for (const fillerId of fixture.fillerIds.slice(2)) {
      expect(remaining.has(fillerId), `recent-window filler ${fillerId} must survive`).toBe(true);
    }

    // Idempotent: a second pass removes nothing and never rewrites the file.
    const logFile = commandLogFilePath(scenesDir);
    const bytesAfterFirst = readFileSync(logFile, "utf8");
    const second = compactCommandLog(scenesDir, { keep: 2 });
    expect(second.removed).toBe(0);
    expect(second.total_before).toBe(2);
    expect(second.total_after).toBe(2);
    expect(readFileSync(logFile, "utf8")).toBe(bytesAfterFirst);
  });
});