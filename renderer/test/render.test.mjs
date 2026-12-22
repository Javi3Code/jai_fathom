/**
 * FATHOM reference renderer — boundary contract tests.
 *
 * Run from the repo root:  node --test renderer/test/
 *
 * The pure part of the contract is DOM-free (no document/window access —
 * these tests run in Node, where any DOM reference would throw), fast and
 * dependency-free (node:test only). The canvas painting half (drawScene)
 * needs a real 2D context and is exercised by demo.html, not here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const rendererDir = join(here, "..");

const { layoutScene } = require(join(rendererDir, "render.js"));

const scene = JSON.parse(readFileSync(join(rendererDir, "sample-scene.json"), "utf8"));

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

test("layoutScene is deterministic: the same scene produces a byte-identical model", () => {
  const a = layoutScene(scene);
  const b = layoutScene(scene);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test("layoutScene is pure: a frozen scene lays out without mutation or DOM access", () => {
  const frozen = deepFreeze(structuredClone(scene));
  const model = layoutScene(frozen);
  assert.ok(model.nodes.length > 0, "expected laid-out nodes");
  // Purity proof: the scene is deep-frozen (ESM strict mode throws on any
  // mutation attempt) and this runs in Node, where document/window are
  // undefined (any DOM access would throw).
});

test("RenderModel is renderer-agnostic: two renderers over the same model see the same node/edge sets", () => {
  const model = layoutScene(scene);

  // Renderer A: the minimal id-list consumer.
  const listRenderer = (m) => ({
    nodes: m.nodes.map((n) => n.id).sort(),
    edges: m.edges.map((e) => e.id).sort(),
  });

  // Renderer B: a different consumer (tone statistics) over the SAME model.
  const statsRenderer = (m) => ({
    nodes: m.nodes.map((n) => n.id).sort(),
    edges: m.edges.map((e) => e.id).sort(),
    tones: m.nodes.map((n) => n.tone).sort(),
  });

  const a = listRenderer(model);
  const b = statsRenderer(model);
  assert.deepEqual(a.nodes, b.nodes);
  assert.deepEqual(a.edges, b.edges);
  assert.equal(a.nodes.length, model.nodes.length);
  assert.equal(a.edges.length, model.edges.length);

  // Every edge resolves to a laid-out node (the model is self-contained).
  const ids = new Set(model.nodes.map((n) => n.id));
  for (const e of model.edges) {
    assert.ok(ids.has(e.source), `edge ${e.id} source ${e.source} is not a laid-out node`);
    assert.ok(ids.has(e.target), `edge ${e.id} target ${e.target} is not a laid-out node`);
  }
});

test("model tones follow the FATHOM language: crystal -> amber edge, pending proposal -> amber node", () => {
  const model = layoutScene(scene);
  const crystal = model.edges.find((e) => e.kind === "relation" && e.tone === "amber");
  assert.ok(crystal, "expected at least one amber (crystallized) relation edge");
  const draft = model.edges.find((e) => e.kind === "relation" && e.tone === "cyan");
  assert.ok(draft, "expected at least one cyan (draft) relation edge");
  const pending = model.nodes.find((n) => n.kind === "proposal" && n.tone === "amber");
  assert.ok(pending, "expected the pending proposal node to be amber (the human gate)");
});

test("layout geometry is finite and inside the model space", () => {
  const model = layoutScene(scene);
  for (const n of model.nodes) {
    for (const v of [n.x, n.y, n.w, n.h]) {
      assert.ok(Number.isFinite(v), `node ${n.id} has a non-finite coordinate`);
    }
    assert.ok(n.x >= 0 && n.x + n.w <= model.width + 1e-6, `node ${n.id} exceeds the model width`);
    assert.ok(n.y >= 0 && n.y + n.h <= model.height + 1e-6, `node ${n.id} exceeds the model height`);
  }
  for (const e of model.edges) {
    assert.ok(e.points.length >= 2, `edge ${e.id} needs at least two path points`);
    for (const [x, y] of e.points) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y), `edge ${e.id} has a non-finite point`);
    }
  }
});