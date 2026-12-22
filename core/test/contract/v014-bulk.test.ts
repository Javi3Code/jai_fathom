/**
 * v0.14 bulk scene assembly (additive bulk path for the v0.12 scale audit
 * item C): the pure builders are O(scene) per operation BY the frozen
 * contract (structuredClone purity + whole-scene finalize), so bulk
 * construction through addElement/addRelation is O(N^2) total and the
 * audit's 10k/100k target is unreachable through them (the v012 honesty
 * note). `buildSceneBulk` closes that gap ADDITIVELY: it assembles a valid
 * Scene from descriptor arrays in a single O(N) pass — no per-element
 * structuredClone of the whole scene, no per-element whole-scene validation —
 * while validate-before-write still holds at the write boundary: the
 * assembled scene is validated ONCE (finalize: assertSceneIntegrity +
 * validateScene) before it is returned.
 *
 * What this suite pins:
 *
 * 1. Scale + validity: ~5,000 elements (all six appendable categories) and
 *    ~10,000 typed relations assemble schema-valid and referentially
 *    integral (unique ids, unique keys, every reference resolving).
 * 2. Store round-trip: the assembled scene saves, reads back deep-equal
 *    (getScene), and survives an updateScene mutation with exact counts.
 * 3. Near-linearity: doubling the batch stays within a generous multiple of
 *    the half-size build (generous deterministic bounds — no tight ms).
 * 4. Per-item guards: invalid items are rejected with the SAME typed error
 *    codes the pure builders use (invalid_space_id, unknown_category,
 *    immutable_category, key_required, invalid_key, duplicate_id,
 *    dangling_reference, invalid_relation_type, invalid_provenance,
 *    invalid_input); a requested key that collides allocates a new key and
 *    records the origin in derives_from (the addElement convention); frozen
 *    input descriptors are never mutated; references resolve against the
 *    elements assembled so far (single pass).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  assertSceneIntegrity,
  buildSceneBulk,
  getScene,
  saveScene,
  updateScene,
  validateScene,
  type BulkElementInput,
  type BulkRelationInput,
  type FathomError,
  type Scene,
} from "../../src/index.js";
import { HUMAN, deepFreeze } from "./helpers.js";

const AGENT = { kind: "agent", origin: "agent:atlas" } as const;

const SPACE = "page:bulk";
/** Full-scale composition: 5,000 elements across the six appendable categories. */
const NODE_COUNT = 4700;
const EDGE_COUNT = 100;
const CONTAINER_COUNT = 50;
const DOCUMENT_COUNT = 50;
const MEDIA_COUNT = 50;
const COMMENT_COUNT = 50;
const ELEMENT_COUNT =
  NODE_COUNT + EDGE_COUNT + CONTAINER_COUNT + DOCUMENT_COUNT + MEDIA_COUNT + COMMENT_COUNT; // 5000
const RELATION_COUNT = 10000;

function nodeId(i: number): string {
  return `el:bulk-${i}`;
}

/**
 * Descriptor batch at the given scale (1 = full 5k/10k, 0.5 = half 2.5k/5k).
 * Nodes carry explicit ids (`el:bulk-<i>`) and keys (A1..A<n>); edges,
 * containers and comments reference node ids; relations cycle the node ids.
 */
function makeDescriptors(scale: number): {
  elements: BulkElementInput[];
  relations: BulkRelationInput[];
} {
  const nodes = Math.round(NODE_COUNT * scale);
  const edges = Math.round(EDGE_COUNT * scale);
  const containers = Math.round(CONTAINER_COUNT * scale);
  const documents = Math.round(DOCUMENT_COUNT * scale);
  const media = Math.round(MEDIA_COUNT * scale);
  const comments = Math.round(COMMENT_COUNT * scale);
  const relations = Math.round(RELATION_COUNT * scale);

  const elements: BulkElementInput[] = [];
  for (let i = 0; i < nodes; i += 1) {
    elements.push({
      id: nodeId(i),
      category: "nodes",
      semantic_type: "concept",
      title: `node ${i}`,
      provenance: i % 2 === 0 ? HUMAN : AGENT,
      key: `A${i + 1}`,
    });
  }
  for (let i = 0; i < edges; i += 1) {
    elements.push({
      id: `el:bulk-e-${i}`,
      category: "edges",
      semantic_type: "link",
      title: `edge ${i}`,
      provenance: HUMAN,
      source: nodeId(i % nodes),
      target: nodeId((i + 1) % nodes),
      relation: "connects",
    });
  }
  for (let i = 0; i < containers; i += 1) {
    elements.push({
      id: `el:bulk-c-${i}`,
      category: "containers",
      semantic_type: "group",
      title: `container ${i}`,
      provenance: AGENT,
      contains: [nodeId(i % nodes), nodeId((i + 1) % nodes)],
    });
  }
  for (let i = 0; i < documents; i += 1) {
    elements.push({
      id: `el:bulk-d-${i}`,
      category: "documents",
      semantic_type: "spec",
      title: `document ${i}`,
      provenance: HUMAN,
    });
  }
  for (let i = 0; i < media; i += 1) {
    elements.push({
      id: `el:bulk-m-${i}`,
      category: "media",
      semantic_type: "asset",
      title: `media ${i}`,
      provenance: AGENT,
    });
  }
  for (let i = 0; i < comments; i += 1) {
    elements.push({
      id: `el:bulk-k-${i}`,
      category: "comments",
      semantic_type: "note",
      title: `comment ${i}`,
      provenance: HUMAN,
      anchor: nodeId(i % nodes),
      body: `body ${i}`,
    });
  }
  const relationDescriptors: BulkRelationInput[] = [];
  for (let i = 0; i < relations; i += 1) {
    relationDescriptors.push({
      rel_type: "rel:evidence-for",
      source: nodeId(i % nodes),
      target: nodeId((i + 1) % nodes),
      provenance: i % 2 === 0 ? HUMAN : AGENT,
    });
  }
  return { elements, relations: relationDescriptors };
}

/** Assert a thrown FathomError carries the expected typed code. */
function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    expect.unreachable();
  } catch (error) {
    expect((error as FathomError).code).toBe(code);
  }
}

let scenesDir: string;
/** The full-scale assembled scene (5k elements / 10k relations). */
let full: Scene;
/** Wall-clock of the half-size build and the full build (near-linearity pin). */
let tHalf: number;
let tFull: number;

beforeAll(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-v014-bulk-"));

  const half = makeDescriptors(0.5);
  const t0 = performance.now();
  buildSceneBulk({ space_id: SPACE, elements: half.elements, relations: half.relations });
  tHalf = performance.now() - t0;

  const fullDescriptors = makeDescriptors(1);
  const t1 = performance.now();
  full = buildSceneBulk({
    space_id: SPACE,
    elements: fullDescriptors.elements,
    relations: fullDescriptors.relations,
  });
  tFull = performance.now() - t1;
}, 60_000);

afterAll(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. Scale + validity: the bulk path assembles a valid, integral scene.
// ---------------------------------------------------------------------------
describe("v0.14 bulk: buildSceneBulk assembles a valid scene at scale", () => {
  it("assembles 5,000 elements + 10,000 relations schema-valid and referentially integral", () => {
    expect(validateScene(full).valid).toBe(true);
    expect(() => assertSceneIntegrity(full)).not.toThrow();

    const sl = full.semantic_layer;
    expect(sl.nodes).toHaveLength(NODE_COUNT);
    expect(sl.edges).toHaveLength(EDGE_COUNT);
    expect(sl.containers).toHaveLength(CONTAINER_COUNT);
    expect(sl.documents).toHaveLength(DOCUMENT_COUNT);
    expect(sl.media).toHaveLength(MEDIA_COUNT);
    expect(sl.comments).toHaveLength(COMMENT_COUNT);
    expect(sl.relations).toHaveLength(RELATION_COUNT);

    // Unique ids across every collection; unique living keys.
    const ids = new Set<string>();
    for (const collection of [
      sl.nodes,
      sl.edges,
      sl.containers,
      sl.documents,
      sl.media,
      sl.comments,
    ]) {
      for (const el of collection) {
        expect(ids.has(el.id)).toBe(false);
        ids.add(el.id);
        // Direct writes stamp the manual provenance trace (the addElement default).
        expect(el.provenance_trace?.source_kind).toBe("manual");
      }
    }
    expect(ids.size).toBe(ELEMENT_COUNT);
    const keys = new Set(sl.nodes.map((n) => n.key));
    expect(keys.size).toBe(NODE_COUNT);
    // Every relation endpoint resolves to a living element.
    for (const relation of sl.relations) {
      expect(ids.has(relation.source)).toBe(true);
      expect(ids.has(relation.target)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Store round-trip: save -> get (deep-equal) -> updateScene.
// ---------------------------------------------------------------------------
describe("v0.14 bulk: the assembled scene round-trips through the store", () => {
  it("saves, reads back deep-equal, and survives an updateScene mutation", async () => {
    saveScene(scenesDir, full);
    expect(getScene(scenesDir, SPACE)).toEqual(full);

    const patched = await updateScene(scenesDir, SPACE, (s) => {
      s.semantic_layer.nodes[0].title = "patched";
      return s;
    });
    expect(patched.semantic_layer.nodes[0].title).toBe("patched");
    expect(patched.semantic_layer.nodes).toHaveLength(NODE_COUNT);
    expect(patched.semantic_layer.relations).toHaveLength(RELATION_COUNT);
    expect(() => assertSceneIntegrity(patched)).not.toThrow();

    const stored = getScene(scenesDir, SPACE);
    expect(stored.semantic_layer.nodes[0].title).toBe("patched");
    expect(stored.semantic_layer.nodes[1].title).toBe("node 1");
  }, 30_000);
});

// ---------------------------------------------------------------------------
// 3. Near-linearity: doubling the batch stays within a generous multiple.
// ---------------------------------------------------------------------------
describe("v0.14 bulk: the build is near-linear", () => {
  it("the full (2x) build stays within a generous multiple of the half build", () => {
    // Generous deterministic bounds — no tight ms thresholds (the v012
    // convention): the floor absorbs a fast machine's tiny tHalf, the
    // ceilings catch a catastrophic quadratic blowup.
    expect(tFull).toBeLessThanOrEqual(Math.max(6 * tHalf, 3000));
    expect(tHalf).toBeLessThan(20000);
    expect(tFull).toBeLessThan(40000);
  });
});

// ---------------------------------------------------------------------------
// 4. Per-item guards: the same typed error codes as the pure builders.
// ---------------------------------------------------------------------------
describe("v0.14 bulk: per-item guards reject invalid items with the builder error codes", () => {
  it("rejects an invalid space_id (invalid_space_id) and a non-object input (invalid_input)", () => {
    expectCode(() => buildSceneBulk({ space_id: "nope" }), "invalid_space_id");
    expectCode(() => buildSceneBulk(null as unknown as { space_id: string }), "invalid_input");
  });

  it("rejects an unknown category (unknown_category) and agent_actions (immutable_category)", () => {
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              category: "widgets" as unknown as BulkElementInput["category"],
              semantic_type: "concept",
              title: "x",
              provenance: HUMAN,
            },
          ],
        }),
      "unknown_category",
    );
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              category: "agent_actions",
              semantic_type: "proposal",
              title: "x",
              provenance: HUMAN,
            },
          ],
        }),
      "immutable_category",
    );
  });

  it("rejects a node without a key (key_required) and a bad key grammar (invalid_key)", () => {
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            { category: "nodes", semantic_type: "concept", title: "x", provenance: HUMAN },
          ],
        }),
      "key_required",
    );
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              category: "nodes",
              semantic_type: "concept",
              title: "x",
              provenance: HUMAN,
              key: "lowercase1",
            },
          ],
        }),
      "invalid_key",
    );
  });

  it("rejects a duplicate explicit id (duplicate_id) and an invalid explicit id (invalid_input)", () => {
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              id: "el:bulk-dup",
              category: "nodes",
              semantic_type: "concept",
              title: "a",
              provenance: HUMAN,
              key: "A1",
            },
            {
              id: "el:bulk-dup",
              category: "nodes",
              semantic_type: "concept",
              title: "b",
              provenance: HUMAN,
              key: "A2",
            },
          ],
        }),
      "duplicate_id",
    );
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              id: "not-an-element-id",
              category: "nodes",
              semantic_type: "concept",
              title: "a",
              provenance: HUMAN,
              key: "A1",
            },
          ],
        }),
      "invalid_input",
    );
  });

  it("rejects dangling references with the builder code (dangling_reference)", () => {
    // Edge endpoint that does not exist.
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              id: "el:bulk-ok",
              category: "nodes",
              semantic_type: "concept",
              title: "ok",
              provenance: HUMAN,
              key: "A1",
            },
            {
              category: "edges",
              semantic_type: "link",
              title: "dangling",
              provenance: HUMAN,
              source: "el:bulk-ok",
              target: "el:bulk-ghost",
            },
          ],
        }),
      "dangling_reference",
    );
    // Relation endpoint that does not exist.
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              id: "el:bulk-ok",
              category: "nodes",
              semantic_type: "concept",
              title: "ok",
              provenance: HUMAN,
              key: "A1",
            },
          ],
          relations: [
            {
              rel_type: "rel:evidence-for",
              source: "el:bulk-ok",
              target: "el:bulk-ghost",
              provenance: HUMAN,
            },
          ],
        }),
      "dangling_reference",
    );
  });

  it("resolves references against the elements assembled so far (single pass)", () => {
    // An edge pointing at an element defined LATER in the batch is dangling:
    // the single pass only knows the elements assembled before it.
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              category: "edges",
              semantic_type: "link",
              title: "forward",
              provenance: HUMAN,
              source: "el:bulk-later",
              target: "el:bulk-first",
            },
            {
              id: "el:bulk-first",
              category: "nodes",
              semantic_type: "concept",
              title: "first",
              provenance: HUMAN,
              key: "A1",
            },
            {
              id: "el:bulk-later",
              category: "nodes",
              semantic_type: "concept",
              title: "later",
              provenance: HUMAN,
              key: "A2",
            },
          ],
        }),
      "dangling_reference",
    );
  });

  it("rejects an invalid rel_type (invalid_relation_type) and bad provenance (invalid_provenance)", () => {
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              id: "el:bulk-a",
              category: "nodes",
              semantic_type: "concept",
              title: "a",
              provenance: HUMAN,
              key: "A1",
            },
            {
              id: "el:bulk-b",
              category: "nodes",
              semantic_type: "concept",
              title: "b",
              provenance: HUMAN,
              key: "A2",
            },
          ],
          relations: [
            {
              rel_type: "evidence-for",
              source: "el:bulk-a",
              target: "el:bulk-b",
              provenance: HUMAN,
            },
          ],
        }),
      "invalid_relation_type",
    );
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            {
              category: "nodes",
              semantic_type: "concept",
              title: "a",
              provenance: { kind: "robot", origin: "x" } as unknown as BulkElementInput["provenance"],
              key: "A1",
            },
          ],
        }),
      "invalid_provenance",
    );
  });

  it("rejects a blank title (invalid_input)", () => {
    expectCode(
      () =>
        buildSceneBulk({
          space_id: SPACE,
          elements: [
            { category: "nodes", semantic_type: "concept", title: "  ", provenance: HUMAN, key: "A1" },
          ],
        }),
      "invalid_input",
    );
  });

  it("a requested key that collides allocates a new key and records the origin in derives_from (the addElement convention)", () => {
    const scene = buildSceneBulk({
      space_id: SPACE,
      elements: [
        {
          id: "el:bulk-c1",
          category: "nodes",
          semantic_type: "concept",
          title: "first",
          provenance: HUMAN,
          key: "A1",
        },
        {
          id: "el:bulk-c2",
          category: "nodes",
          semantic_type: "concept",
          title: "second",
          provenance: HUMAN,
          key: "A1",
        },
      ],
    });
    expect(scene.semantic_layer.nodes[0].key).toBe("A1");
    const second = scene.semantic_layer.nodes[1];
    expect(second.key).toBe("A2");
    expect(second.derives_from).toEqual(["el:bulk-c1"]);
    expect(scene.semantic_layer.keys.counters.A).toBe(2);
    expect(() => assertSceneIntegrity(scene)).not.toThrow();
  });

  it("never mutates the input descriptors (frozen descriptors assemble cleanly)", () => {
    const elements = deepFreeze([
      {
        id: "el:bulk-f1",
        category: "nodes" as const,
        semantic_type: "concept",
        title: "frozen node",
        provenance: HUMAN,
        key: "A1",
      },
      {
        id: "el:bulk-f2",
        category: "nodes" as const,
        semantic_type: "concept",
        title: "frozen node 2",
        provenance: HUMAN,
        key: "A2",
        derives_from: ["el:bulk-f1"],
      },
      {
        category: "comments" as const,
        semantic_type: "note",
        title: "frozen comment",
        provenance: HUMAN,
        anchor: "el:bulk-f1",
        body: "frozen body",
      },
    ]);
    const relations = deepFreeze([
      {
        rel_type: "rel:evidence-for",
        source: "el:bulk-f1",
        target: "el:bulk-f2",
        provenance: HUMAN,
      },
    ]);
    const scene = buildSceneBulk({ space_id: SPACE, elements, relations });
    expect(scene.semantic_layer.nodes).toHaveLength(2);
    expect(scene.semantic_layer.comments).toHaveLength(1);
    expect(scene.semantic_layer.relations).toHaveLength(1);
    expect(scene.semantic_layer.nodes[1].derives_from).toEqual(["el:bulk-f1"]);
    expect(() => assertSceneIntegrity(scene)).not.toThrow();
    // The returned scene is a new object, never the frozen input.
    expect(scene).not.toBe(elements);
  });
});