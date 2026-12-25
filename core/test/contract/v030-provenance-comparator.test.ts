/**
 * v0.30 performance dimension — comparator equivalence pin (perf hotpath).
 *
 * `buildSceneHistory` sorts with `compareCodePoints`; the perf pass adds a
 * surrogate-free fast path (UTF-16 code-unit relational operators, which
 * equal code-point order when no surrogate code units are present) and a
 * shallow spread instead of `structuredClone` for the schema-pinned flat
 * provenance traces. These tests PIN the equivalence: every assertion here
 * passes against the pre-optimization comparator AND against the optimized
 * one — they prove the fast path is behavior-preserving, not that it is
 * faster (the bench measures that).
 *
 * The reference order is an INDEPENDENT code-point comparator written here
 * (Array.from + codePointAt, the pre-optimization algorithm), so the pin is
 * against the semantics (code-point order), never against the implementation.
 */
import { describe, expect, it } from "vitest";
import { compareCodePoints, buildSceneHistory } from "../../src/provenance.js";
import { createScene } from "../../src/index.js";
import type { Scene, ProvenanceTrace } from "../../src/index.js";

/**
 * Independent reference: lexicographic order by code point (the algorithm the
 * comparator must preserve — deliberately the Array.from/codePointAt shape).
 */
function codePointOrder(a: string, b: string): number {
  const aPoints = Array.from(a, (ch) => ch.codePointAt(0) as number);
  const bPoints = Array.from(b, (ch) => ch.codePointAt(0) as number);
  const shared = Math.min(aPoints.length, bPoints.length);
  for (let i = 0; i < shared; i += 1) {
    if (aPoints[i] !== bPoints[i]) {
      return aPoints[i] < bPoints[i] ? -1 : 1;
    }
  }
  if (aPoints.length === bPoints.length) {
    return 0;
  }
  return aPoints.length < bPoints.length ? -1 : 1;
}

/**
 * Representative corpus: digits, ASCII upper/lowercase, punctuation,
 * accents/BMP symbols, astral emoji (surrogate pairs), lone-BMP private-use
 * (a code unit that orders DIFFERENTLY under UTF-16 vs code-point order
 * against an astral pair), and the real history keys (timestamps, ids).
 */
const CORPUS = [
  "",
  "a",
  "z",
  "A",
  "Z",
  "0",
  "9",
  " ",
  "!",
  "~",
  "-",
  "_",
  "aa",
  "ab",
  "aA",
  "a0",
  "a!",
  "a ",
  "é",
  "ñ",
  "ü",
  "ß",
  "Ω",
  "€",
  "☺",
  "￿",
  "éa",
  "aé",
  "é!",
  "é0",
  "😀",
  "🚀",
  "😀a",
  "a😀",
  "😀z",
  "z😀",
  "\uE000",
  "\uE000😀",
  "😀\uE000",
  "\u{1F600}",
  "2026-01-01T00:00:00.000Z",
  "2026-02-01T00:00:00.000Z",
  "el:bench-1",
  "el:bench-10",
  "relrec:r1",
];

describe("compareCodePoints equivalence (perf fast-path pin)", () => {
  it("matches the independent code-point order for every corpus pair (ASCII/BMP/astral/mixed)", () => {
    for (const a of CORPUS) {
      for (const b of CORPUS) {
        expect(compareCodePoints(a, b), `compareCodePoints(${JSON.stringify(a)}, ${JSON.stringify(b)})`).toBe(
          codePointOrder(a, b),
        );
      }
    }
  });

  it("is a total order: reflexive zero, antisymmetric sign, transitive on the corpus", () => {
    for (const a of CORPUS) {
      expect(compareCodePoints(a, a)).toBe(0);
      for (const b of CORPUS) {
        const forward = compareCodePoints(a, b);
        const backward = compareCodePoints(b, a);
        if (forward === 0) {
          expect(backward).toBe(0);
        } else {
          expect(backward).toBe(-forward);
        }
        for (const c of CORPUS) {
          const ac = compareCodePoints(a, c);
          const cb = compareCodePoints(c, b);
          if (ac <= 0 && cb <= 0) {
            expect(compareCodePoints(a, b)).toBeLessThanOrEqual(0);
          }
        }
      }
    }
  });

  it("astral strings fall through to the code-point loop (NOT UTF-16 order)", () => {
    // U+1F600 (astral) vs 'z' (U+007A): code-point order puts 'z' first;
    // naive UTF-16 order would put the surrogate lead 0xD83D first.
    expect(compareCodePoints("z", "😀")).toBe(-1);
    expect(compareCodePoints("😀", "z")).toBe(1);
    // U+E000 (BMP private use) vs U+1F600: code-point order puts U+E000
    // first; UTF-16 order would put 0xD83D (the emoji lead) first.
    expect(compareCodePoints("\uE000", "😀")).toBe(-1);
    // Mixed: surrogates inside a mostly-BMP string.
    expect(compareCodePoints("a😀b", "ab")).toBe(codePointOrder("a😀b", "ab"));
    expect(compareCodePoints("a😀b", "a￿b")).toBe(codePointOrder("a😀b", "a￿b"));
  });

  it("sorts a shuffled corpus into the reference code-point order (stable permutation)", () => {
    const shuffled = [...CORPUS].sort(() => Math.random() - 0.5);
    const byFast = [...shuffled].sort(compareCodePoints);
    const byReference = [...shuffled].sort(codePointOrder);
    expect(byFast).toEqual(byReference);
  });
});

describe("buildSceneHistory behavior preservation (perf pass pin)", () => {
  const MANUAL: ProvenanceTrace = { source_kind: "manual", created_at: "2026-01-01T00:00:00.000Z" };
  const PROPOSAL: ProvenanceTrace = {
    source_kind: "proposal",
    source_id: "prp:abc",
    created_at: "2026-02-01T00:00:00.000Z",
  };

  /** Hand-built scene: chronological order, one tie (record_id decides), traces on two records. */
  function historyScene(): Scene {
    const scene = createScene("page:perf");
    scene.semantic_layer.nodes = [
      {
        id: "el:old",
        category: "nodes",
        semantic_type: "concept",
        title: "Old node",
        provenance: { kind: "human", origin: "operator" },
        key: "A1",
        created_at: "2026-01-01T00:00:00.000Z",
        provenance_trace: MANUAL,
      },
      {
        id: "el:tie-b",
        category: "nodes",
        semantic_type: "concept",
        title: "Tie B",
        provenance: { kind: "human", origin: "operator" },
        key: "A2",
        created_at: "2026-02-01T00:00:00.000Z",
      },
      {
        id: "el:tie-a",
        category: "nodes",
        semantic_type: "concept",
        title: "Tie A",
        provenance: { kind: "human", origin: "operator" },
        key: "A3",
        created_at: "2026-02-01T00:00:00.000Z",
      },
      {
        id: "el:new",
        category: "nodes",
        semantic_type: "concept",
        title: "New node",
        provenance: { kind: "human", origin: "operator" },
        key: "A4",
        created_at: "2026-03-01T00:00:00.000Z",
      },
    ];
    scene.semantic_layer.relations = [
      {
        relation_id: "relrec:r1",
        rel_type: "rel:claims",
        source: "el:old",
        target: "el:new",
        provenance: { kind: "agent", origin: "agent:architect" },
        created_at: "2026-02-15T00:00:00.000Z",
        provenance_trace: PROPOSAL,
      },
    ];
    return scene;
  }

  it("returns the same chronological order, tie-break and total as the pre-optimization behavior", () => {
    const history = buildSceneHistory(historyScene(), []);
    expect(history.total).toBe(5);
    expect(history.truncated).toBeUndefined();
    expect(history.entries.map((entry) => entry.record_id)).toEqual([
      "el:old",
      "el:tie-a",
      "el:tie-b",
      "relrec:r1",
      "el:new",
    ]);
    // Traces survive the clone: value-equal to the stored trace.
    expect(history.entries[0].provenance_trace).toEqual(MANUAL);
    expect(history.entries[3].provenance_trace).toEqual(PROPOSAL);
    expect(history.entries[1].provenance_trace).toBeNull();
  });

  it("reports a NEW trace object per entry (clone, not alias) and never mutates the scene", () => {
    const scene = historyScene();
    const frozen = structuredClone(scene);
    const history = buildSceneHistory(scene, []);
    // The reported trace is a fresh object (the shallow-spread clone contract).
    expect(history.entries[0].provenance_trace).not.toBe(
      scene.semantic_layer.nodes[0].provenance_trace,
    );
    expect(history.entries[3].provenance_trace).not.toBe(
      scene.semantic_layer.relations[0].provenance_trace,
    );
    // Purity: the input scene is untouched.
    expect(scene).toEqual(frozen);
  });

  it("pages oldest-first with the limit bound (truncated flag and total unchanged)", () => {
    const paged = buildSceneHistory(historyScene(), [], { limit: 2 });
    expect(paged.total).toBe(5);
    expect(paged.truncated).toBe(true);
    expect(paged.entries.map((entry) => entry.record_id)).toEqual(["el:old", "el:tie-a"]);
  });
});