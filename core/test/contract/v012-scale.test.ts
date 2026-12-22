/**
 * v0.12 scale/consistency smoke (external audit item C): the Semantic Core
 * resists real situations at scale — correctness AND reasonable efficiency as
 * the scene grows. This is a demonstration pin at a MODERATE, CI-friendly
 * scale (~1k elements, 2k typed relations, 601 command-log entries); the
 * audit's 10k/100k target is NOT attempted here (the pure builders are
 * O(scene) per operation BY DESIGN — see the honesty note below — so bulk
 * construction at 100k would be quadratic-total and is out of CI scope).
 *
 * What this suite pins:
 *
 * 1. Referential integrity holds at scale: the built scene is schema-valid,
 *    passes assertSceneIntegrity, and round-trips through the store
 *    (getScene deep-equals the written scene); the relation query surface
 *    (listRelations filters) agrees with the collection at scale.
 * 2. updateScene at scale is consistent: two full updates neither lose nor
 *    duplicate writes (exact counts, unique ids, patched vs untouched
 *    elements, stored round-trip), and the second update is not
 *    catastrophically quadratic (generous multiple of the first + absolute
 *    ceilings — no tight ms thresholds, so no wall-clock flakiness).
 * 3. The command log grows LINEARLY with recorded operations (exact totals,
 *    unique ids — the operation-count linearity pin) and stays BOUNDED:
 *    REM compaction (compactCommandLog) bounds it to the keep window plus
 *    provenance anchors, the anchor survives, and a second compaction is a
 *    no-op (idempotent — no unbounded growth beyond the design).
 * 4. The relation collection stays exact and bounded across remove/add at
 *    scale, and removeElement completes at scale.
 *
 * HONESTY NOTES (what is design, what is fixed):
 *
 * - The pure builders (addElement/addRelation/...) are O(scene) per operation
 *   BY DESIGN: every builder returns a NEW scene (the frozen purity contract,
 *   pinned by the deepFreeze helpers) and finalize() validates the WHOLE
 *   scene before returning (the INV-13 validate-before-write discipline).
 *   Bulk construction is therefore O(N^2) total. This suite builds 1002
 *   elements + 300 relations through the builders, and the remaining 1700
 *   relations through the REAL mutation path (updateScene: lock -> load ->
 *   mutate -> validate -> integrity -> atomic write — the same gate the
 *   builders' finalize applies, plus the store's schema/integrity checks).
 *   A bulk/mutation API for 10k/100k scenes is a design decision, not a
 *   defect fix — recorded as a risk, not silently papered over.
 * - removeElement carried a REAL quadratic inefficiency (found while writing
 *   this suite): the typed-relation dangling check ran INSIDE the per-element
 *   reference loop, re-scanning the whole relations collection once per
 *   element — O(elements × relations) for constant work (~17ms at 1k×2k,
 *   ~quadratic-unfriendly at the audit's 10k×100k). Fixed minimally in
 *   scene.ts: the scan is hoisted out of the loop (O(N+R)), the first
 *   referencing relation is found once, and the throw keeps its original
 *   position in the loop, so the error precedence is byte-identical.
 *   No behavioral RED exists for a perf refactor (the v010-growth E1
 *   precedent): the pin here is structural (the operation completes and
 *   stays correct at scale); behavior preservation is proven by the existing
 *   v08-relations / store-integrity pins in the full suite.
 * - recordCommand rewrites the whole log document per append (atomic
 *   temp+rename under the log lock) and checks command_id uniqueness with a
 *   linear scan: O(log) per append, O(log^2) total. This is the DOCUMENTED
 *   design (whole-document atomic writes; compactCommandLog is the bounded
 *   retention), not a hidden defect — pinned here at 601 entries.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  addElement,
  addRelation,
  assertSceneIntegrity,
  commandProvenanceTrace,
  compactCommandLog,
  createScene,
  getCommand,
  getScene,
  listCommands,
  listRelations,
  recordCommand,
  removeElement,
  removeRelation,
  saveScene,
  updateScene,
  validateScene,
  type Scene,
} from "../../src/index.js";
// v0.12: the additive whole-log id-set getter is imported straight from its
// module (the barrel is untouched — the same direct-import pattern the
// v010-growth suite uses for command-log internals).
import { listCommandIds } from "../../src/command-log.js";
import { HUMAN } from "./helpers.js";

const AGENT_ATLAS = { kind: "agent", origin: "agent:atlas" } as const;
const AGENT_NYX = { kind: "agent", origin: "agent:nyx" } as const;
/** Many agents: the command-log actors rotate across operators and agents. */
const ACTORS = ["operator", "agent:atlas", "agent:nyx"] as const;

const SPACE = "page:scale";
const ELEMENT_COUNT = 1000; // scale nodes A1..A1000 (the relation endpoints)
const ANCHOR_KEY = "A1001"; // element with a command-sourced provenance trace
const REMOVABLE_KEY = "A1002"; // unreferenced element for the scale removeElement op
const BUILDER_RELATIONS = 300; // added through the addRelation builder path
const BULK_RELATIONS = 1700; // added through the updateScene mutation path
const RELATION_COUNT = BUILDER_RELATIONS + BULK_RELATIONS; // 2000
const ANCHOR_COMMAND_ID = "clog:scale-anchor";
const COMMAND_COUNT = 601; // 1 anchor command + 600 scale-op commands
const PATCHED_COUNT = 100; // elements patched by the updateScene consistency run

let scenesDir: string;
/** The scene after the bulk relation load — the integrity/round-trip subject. */
let built: Scene;
/** Ids of the ELEMENT_COUNT scale nodes (the relation endpoints). */
let nodeIds: string[];
let anchorId: string;
let removableId: string;

beforeAll(async () => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v012-scale-"));

  // The anchor command first: the anchor element's provenance trace points at
  // it, and compaction must preserve it (the S4 anchor guarantee).
  recordCommand(scenesDir, {
    kind: "cmd:scale-anchor",
    actor: "operator",
    payload: { note: "compaction anchor" },
    space_id: SPACE,
    command_id: ANCHOR_COMMAND_ID,
  });

  // 1. Elements through the real builder path (many agents: provenance
  //    alternates human/agent; keys A1..A1000).
  let scene = createScene(SPACE);
  for (let i = 0; i < ELEMENT_COUNT; i += 1) {
    scene = addElement(scene, "nodes", {
      semantic_type: "concept",
      title: `node ${i}`,
      provenance: i % 2 === 0 ? HUMAN : AGENT_ATLAS,
      key: `A${i + 1}`,
    });
  }
  nodeIds = scene.semantic_layer.nodes.map((n) => n.id);

  // The anchor element: command-sourced provenance trace (survives compaction).
  scene = addElement(
    scene,
    "nodes",
    {
      semantic_type: "decision",
      title: "anchor",
      provenance: HUMAN,
      key: ANCHOR_KEY,
    },
    commandProvenanceTrace(ANCHOR_COMMAND_ID),
  );
  anchorId = scene.semantic_layer.nodes[scene.semantic_layer.nodes.length - 1].id;

  // The removable element: unreferenced (no edge/comment/container/derives/
  // relation points at it), so removeElement can complete at scale.
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "removable",
    provenance: AGENT_NYX,
    key: REMOVABLE_KEY,
  });
  removableId = scene.semantic_layer.nodes[scene.semantic_layer.nodes.length - 1].id;

  // 2. Typed relations through the builder path (300).
  for (let i = 0; i < BUILDER_RELATIONS; i += 1) {
    scene = addRelation(scene, {
      rel_type: "rel:evidence-for",
      source: nodeIds[i % ELEMENT_COUNT],
      target: nodeIds[(i + 1) % ELEMENT_COUNT],
      provenance: HUMAN,
    });
  }

  // 3. The command log: 600 scale-op commands (many agents rotate as actors).
  for (let i = 0; i < COMMAND_COUNT - 1; i += 1) {
    recordCommand(scenesDir, {
      kind: "cmd:scale-op",
      actor: ACTORS[i % ACTORS.length],
      payload: { i },
      space_id: SPACE,
    });
  }

  // 4. The remaining 1700 relations through the REAL mutation path:
  //    updateScene (lock -> load -> mutate -> validate -> integrity ->
  //    atomic write). The records are well-formed by construction and fully
  //    gated by the store's schema + referential-integrity validation — the
  //    same gate the builders' finalize applies. (The builder path is
  //    O(scene) per call by design; see the honesty note in the header.)
  saveScene(scenesDir, scene);
  built = await updateScene(scenesDir, SPACE, (s) => {
    const now = new Date().toISOString();
    for (let i = BUILDER_RELATIONS; i < RELATION_COUNT; i += 1) {
      s.semantic_layer.relations.push({
        relation_id: `relrec:${randomUUID()}`,
        rel_type: "rel:evidence-for",
        source: nodeIds[i % ELEMENT_COUNT],
        target: nodeIds[(i + 1) % ELEMENT_COUNT],
        provenance: i % 2 === 0 ? HUMAN : AGENT_NYX,
        created_at: now,
      });
    }
    return s;
  });
}, 60_000);

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Referential integrity holds at scale.
// ---------------------------------------------------------------------------
describe("v0.12 scale: referential integrity holds at scale", () => {
  it("the built scene is schema-valid, integral, and round-trips through the store", () => {
    expect(validateScene(built).valid).toBe(true);
    expect(() => assertSceneIntegrity(built)).not.toThrow();
    expect(built.semantic_layer.nodes).toHaveLength(ELEMENT_COUNT + 2);
    expect(built.semantic_layer.relations).toHaveLength(RELATION_COUNT);

    // Round-trip: the stored document reads back deep-equal (getScene runs
    // the schema upgrade + integrity gate on read).
    const stored = getScene(scenesDir, SPACE);
    expect(stored).toEqual(built);

    // The relation query surface agrees with the collection at scale.
    expect(listRelations(built, { rel_type: "rel:evidence-for" })).toHaveLength(RELATION_COUNT);
    // Every scale node carries exactly 4 incident relations (2 as source,
    // 2 as target — the endpoint pattern i -> i+1 over 2000 relations).
    expect(listRelations(built, { element_id: nodeIds[0] })).toHaveLength(4);
    expect(listRelations(built, { element_id: anchorId })).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 2. updateScene at scale: consistency + no catastrophic quadratic blowup.
// ---------------------------------------------------------------------------
describe("v0.12 scale: updateScene at scale is consistent and not catastrophically quadratic", () => {
  it("two updates neither lose nor duplicate writes; the second is within a generous multiple of the first", async () => {
    /** Patch the first PATCHED_COUNT node titles to `pass-<n>` (in place on the freshly loaded scene). */
    const patch = (pass: number) => (s: Scene): Scene => {
      for (let i = 0; i < PATCHED_COUNT; i += 1) {
        s.semantic_layer.nodes[i].title = `pass-${pass}`;
      }
      return s;
    };

    // Warm-up: the measured pair does identical work on identical-size scenes.
    await updateScene(scenesDir, SPACE, patch(0));
    const t0 = performance.now();
    const first = await updateScene(scenesDir, SPACE, patch(1));
    const t1 = performance.now() - t0;
    const t2Start = performance.now();
    const second = await updateScene(scenesDir, SPACE, patch(2));
    const t2 = performance.now() - t2Start;

    // Consistency: no lost writes, no duplicated writes.
    for (const scene of [first, second]) {
      expect(scene.semantic_layer.nodes).toHaveLength(ELEMENT_COUNT + 2);
      expect(scene.semantic_layer.relations).toHaveLength(RELATION_COUNT);
      const ids = new Set(scene.semantic_layer.nodes.map((n) => n.id));
      expect(ids.size).toBe(ELEMENT_COUNT + 2); // no duplicate element ids
    }
    for (let i = 0; i < PATCHED_COUNT; i += 1) {
      expect(second.semantic_layer.nodes[i].title).toBe("pass-2");
    }
    for (let i = PATCHED_COUNT; i < ELEMENT_COUNT; i += 1) {
      expect(second.semantic_layer.nodes[i].title).toBe(`node ${i}`); // untouched
    }
    // The stored document reflects the last update (no lost write).
    const stored = getScene(scenesDir, SPACE);
    expect(stored.semantic_layer.nodes[0].title).toBe("pass-2");
    expect(stored.semantic_layer.nodes[PATCHED_COUNT].title).toBe(`node ${PATCHED_COUNT}`);

    // Not catastrophically quadratic: generous multiple of the first update
    // (with a floor so a fast machine's tiny t1 cannot flake) + absolute
    // ceilings. Deterministic bounds — no tight ms thresholds.
    expect(t2).toBeLessThanOrEqual(Math.max(6 * t1, 500));
    expect(t1).toBeLessThan(3000);
    expect(t2).toBeLessThan(3000);
  }, 30_000);

  it("the command log grows linearly with recorded operations (exact totals, unique ids)", () => {
    // Operation-count linearity: 601 recorded commands -> total 601, no
    // lost and no duplicated entries (the deterministic linearity pin).
    const page = listCommands(scenesDir, { limit: 500 });
    expect(page.total).toBe(COMMAND_COUNT);
    expect(page.truncated).toBe(true);
    expect(page.entries).toHaveLength(500);
    const ops = listCommands(scenesDir, { kind: "cmd:scale-op", limit: 500 });
    expect(ops.total).toBe(COMMAND_COUNT - 1);
    // Every command_id is unique across the whole log (no duplicates).
    expect(listCommandIds(scenesDir).size).toBe(COMMAND_COUNT);
  });
});

// ---------------------------------------------------------------------------
// 3. The command log stays bounded (REM compaction) and anchors survive.
// ---------------------------------------------------------------------------
describe("v0.12 scale: the command log stays bounded (REM compaction) and anchors survive", () => {
  it("compaction bounds the log to the keep window plus provenance anchors, and is idempotent", () => {
    expect(listCommands(scenesDir).total).toBe(COMMAND_COUNT);

    const result = compactCommandLog(scenesDir, { keep: 100 });
    expect(result.total_before).toBe(COMMAND_COUNT);
    // Bounded: the last 100 entries PLUS the anchor entry outside the window.
    expect(result.total_after).toBe(101);
    expect(result.removed).toBe(COMMAND_COUNT - 101);
    // The S4 anchor guarantee made visible: the command-sourced trace's entry
    // survives regardless of age/position.
    expect(result.preserved_anchors).toBe(1);
    expect(getCommand(scenesDir, ANCHOR_COMMAND_ID)).toBeDefined();

    // Bounded and idempotent: a second compaction removes nothing (no
    // unbounded growth beyond what the design allows).
    const again = compactCommandLog(scenesDir, { keep: 100 });
    expect(again.removed).toBe(0);
    expect(again.total_after).toBe(101);
    expect(listCommands(scenesDir).total).toBe(101);
  });
});

// ---------------------------------------------------------------------------
// 4. The relation collection stays exact and bounded; removeElement at scale.
// ---------------------------------------------------------------------------
describe("v0.12 scale: the relation collection stays exact and bounded; removeElement at scale", () => {
  it("removeElement completes at scale, tombstones the key, and the relation collection stays exact across remove/add", () => {
    // removeElement at scale (1002 elements × 2000 relations): the
    // typed-relation dangling scan is hoisted out of the per-element loop
    // (O(N+R), not O(N×R)) — structural pin: the operation completes and
    // stays correct at scale (no behavioral RED exists for a perf refactor;
    // the existing v08-relations / store-integrity pins prove preservation).
    const removed = removeElement(built, removableId);
    expect(removed.semantic_layer.nodes).toHaveLength(ELEMENT_COUNT + 1);
    expect(removed.semantic_layer.keys.tombstones[REMOVABLE_KEY]).toBe(removableId);
    expect(() => assertSceneIntegrity(removed)).not.toThrow();

    // The relation collection: exact counts, unique ids, no leakage.
    const shrunk = removeRelation(removed, removed.semantic_layer.relations[0].relation_id);
    expect(shrunk.semantic_layer.relations).toHaveLength(RELATION_COUNT - 1);
    const idSet = new Set(shrunk.semantic_layer.relations.map((r) => r.relation_id));
    expect(idSet.size).toBe(RELATION_COUNT - 1);

    // Re-add through the builder: the collection is consistent and bounded
    // by the operations (no unbounded growth).
    const readded = addRelation(shrunk, {
      rel_type: "rel:evidence-for",
      source: nodeIds[0],
      target: nodeIds[1],
      provenance: AGENT_NYX,
    });
    expect(readded.semantic_layer.relations).toHaveLength(RELATION_COUNT);
    expect(() => assertSceneIntegrity(readded)).not.toThrow();
  });
});