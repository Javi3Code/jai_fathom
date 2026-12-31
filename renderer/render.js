/**
 * FATHOM reference renderer — pure layout + Canvas 2D painting.
 *
 * The swappable boundary (v0.13 decoupling invariant): the semantic core
 * produces a JSON Scene; `layoutScene(scene)` is a PURE function that turns
 * it into a RenderModel (deterministic positions + edge paths, no DOM, no
 * Math.random); any renderer consumes a RenderModel and paints it. Two
 * renderers over the same model see the same node/edge sets — the model,
 * not the scene, is the coupling point between core and renderer.
 *
 * Visual language (design/fathom-workspace/DESIGN.md, Navy HUD Glass `n`
 * family): navy base #0A1628, cyan #22D3EE for data (nodes, draft edges),
 * amber #F59E0B RESERVED for action / the human gate (pending proposals) /
 * crystallized relations.
 *
 * Why a classic script instead of an ES module: demo.html must render when
 * opened directly from disk (file://), where browsers block ES module
 * imports (CORS). This file is dual-loadable with zero build step:
 *   - browser: <script src="./render.js"> attaches globalThis.FathomRender
 *   - Node:    require("./render.js") returns the same API (module.exports)
 * The pure half (layoutScene) never touches the DOM; drawScene takes a
 * CanvasRenderingContext2D and only calls 2D-context methods on it.
 * modelToSvg serialises a RenderModel to a standalone SVG string (pure,
 * deterministic) — see renderer/interact.js for the pure interaction model
 * (pan/zoom, hit testing, selection, filter, history) that drives demo.html.
 *
 * Types: the RenderModel contract is documented with JSDoc typedefs below
 * (the contract any renderer consumes); see renderer/README.md.
 */
(function () {
"use strict";

/* ------------------------------------------------------------------------ */
/* RenderModel contract (the swappable boundary)                             */
/* ------------------------------------------------------------------------ */

/**
 * A laid-out visual item.
 *
 * @typedef {Object} RenderModelNode
 * @property {string} id        Scene element id (`el:...`) or relation-independent record id.
 * @property {string} kind      One of "node" | "container" | "document" | "media" | "comment" | "proposal".
 * @property {string} title     Human-readable title (truncated by the renderer).
 * @property {string} key       Short stable key (ADR 0010) or "" when the element has none.
 * @property {"card"|"ellipse"|"diamond"|"frame"} shape  Visual shape hint (from the scene visual layer).
 * @property {"cyan"|"amber"|"muted"} tone  Semantic tone: cyan = data, amber = action / human gate / crystallized, muted = decided/historical.
 * @property {number} x         Left edge, model space.
 * @property {number} y         Top edge, model space.
 * @property {number} w         Width, model space.
 * @property {number} h         Height, model space.
 * @property {string[]} tags    Provenance/semantic tags (category, semantic_type, state).
 */

/**
 * A laid-out path between two nodes.
 *
 * @typedef {Object} RenderModelEdge
 * @property {string} id        Element id (`el:...`) or relation record id (`relrec:...`).
 * @property {string} kind      "edge" (free-form edge element) | "relation" (typed relation record).
 * @property {string} source    Source node id (must be a RenderModelNode id).
 * @property {string} target    Target node id (must be a RenderModelNode id).
 * @property {string} label     Relation label / rel_type / edge relation label.
 * @property {"cyan"|"amber"|"muted"} tone  cyan = data/draft, amber = crystallized relation.
 * @property {"solid"|"dashed"} stroke      Draft relations are dashed; crystals and edges solid.
 * @property {number[][]} points  Polyline path in model space (>= 2 points, source -> target).
 */

/**
 * The RenderModel: the renderer-agnostic output of layoutScene. Any renderer
 * consumes this; two renderers over the same model produce equivalent output
 * (same node/edge sets — pinned by renderer/test/render.test.mjs).
 *
 * @typedef {Object} RenderModel
 * @property {string} sceneId   The scene_id the model was laid out from.
 * @property {number} width     Model space width.
 * @property {number} height    Model space height.
 * @property {RenderModelNode[]} nodes  Laid-out items (deterministic order: sorted by id).
 * @property {RenderModelEdge[]} edges  Laid-out paths (deterministic order: sorted by id).
 */

/** FATHOM Navy HUD Glass palette (DESIGN.md `n` tokens). */
const PALETTE = {
  base: "#0A1628",
  surface: "#0D1B2E",
  well: "#16213E",
  ink: "#E8F1F8",
  muted: "#9FB3C8",
  key: "#C6D7E6",
  cyan: "#22D3EE",
  cyanDim: "#67E8F9",
  glowCyan: "#0E3A46",
  amber: "#F59E0B",
  amberInk: "#FCD34D",
  amberSoft: "#2B1D07",
  grid: "#13253D",
  vignette: "#050B16",
};

/** Model space (the layout canvas; the demo scales it to the viewport). */
const MODEL_WIDTH = 1200;
const MODEL_HEIGHT = 800;

/** Golden angle (rad) — the deterministic spiral step (no Math.random). */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Box sizes per node kind (model space). */
const BOX_SIZE = {
  node: [156, 56],
  container: [170, 60],
  document: [164, 50],
  media: [150, 50],
  comment: [140, 44],
  proposal: [184, 64],
};

/** Scene visual shape -> RenderModel shape hint. */
const SHAPE_HINT = {
  rectangle: "card",
  sticky: "card",
  text: "card",
  image: "card",
  group: "card",
  frame: "frame",
  ellipse: "ellipse",
  diamond: "diamond",
};

/* ------------------------------------------------------------------------ */
/* Pure layout (DOM-free, deterministic)                                     */
/* ------------------------------------------------------------------------ */

/** Deterministic 32-bit string hash (djb2) — curve offsets, never random. */
function hashString(text) {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/** Point where the ray from a box center in direction (dx, dy) exits the box. */
function rectExitPoint(cx, cy, hw, hh, dx, dy) {
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  if (adx < 1e-9 && ady < 1e-9) return [cx, cy];
  const tx = adx > 1e-9 ? hw / adx : Infinity;
  const ty = ady > 1e-9 ? hh / ady : Infinity;
  const t = Math.min(tx, ty);
  return [cx + dx * t, cy + dy * t];
}

/** Quadratic Bézier sampled into a polyline (deterministic point count). */
function sampleQuad(p0, p1, p2, steps) {
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    points.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return points;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * layoutScene — PURE: computes deterministic node positions and edge paths
 * from a scene JSON. Never touches the DOM, never uses Math.random, never
 * mutates the scene: the same scene always yields a byte-identical model
 * (pinned by the test suite).
 *
 * Layout: a golden-angle spiral around the model-space center (deterministic,
 * force-free), items sorted by element id; edges are quadratic Béziers with a
 * deterministic perpendicular bow (djb2 hash of the endpoint pair), trimmed
 * to the source/target box boundaries.
 *
 * Tone mapping (the FATHOM language):
 *   - pending proposal (agent_action, state "pending") -> amber node (human gate)
 *   - decided proposal (accepted/modified/rejected)    -> muted node
 *   - crystallized relation (crystallization.state "crystal") -> amber edge
 *   - draft relation / free-form edge                  -> cyan edge
 *
 * @param {import("../core/src/types.js").Scene} scene
 * @returns {RenderModel}
 */
function layoutScene(scene) {
  if (!scene || typeof scene !== "object" || !scene.semantic_layer) {
    throw new TypeError("layoutScene expects a scene JSON with a semantic_layer");
  }
  const semantic = scene.semantic_layer;
  const visual = (scene.visual_layer && scene.visual_layer.elements) || {};

  /** @type {RenderModelNode[]} */
  const nodes = [];
  /** @type {RenderModelEdge[]} */
  const edges = [];

  // --- Collect laid-out items (deterministic order: sorted by id). --------
  /** @type {Array<{el: object, kind: string}>} */
  const placeables = [];
  const categoryKinds = [
    ["nodes", "node"],
    ["containers", "container"],
    ["documents", "document"],
    ["media", "media"],
    ["comments", "comment"],
    ["agent_actions", "proposal"],
  ];
  for (const [category, kind] of categoryKinds) {
    for (const el of semantic[category] || []) {
      placeables.push({ el, kind });
    }
  }
  placeables.sort((a, b) => (a.el.id < b.el.id ? -1 : a.el.id > b.el.id ? 1 : 0));

  const cx = MODEL_WIDTH / 2;
  const cy = MODEL_HEIGHT / 2;
  /** @type {Map<string, {x: number, y: number, w: number, h: number}>} */
  const boxes = new Map();

  placeables.forEach(({ el, kind }, index) => {
    const [w, h] = BOX_SIZE[kind] || BOX_SIZE.node;
    // Golden-angle spiral: radius grows with sqrt(index), angle by the golden
    // angle — deterministic, force-free, no randomness.
    const radius = 95 * Math.sqrt(index + 1);
    const theta = index * GOLDEN_ANGLE;
    const x = clamp(cx + radius * Math.cos(theta) - w / 2, 8, MODEL_WIDTH - w - 8);
    const y = clamp(cy + radius * Math.sin(theta) - h / 2, 8, MODEL_HEIGHT - h - 8);
    boxes.set(el.id, { x, y, w, h });

    const visualEl = visual[el.id];
    const shape = SHAPE_HINT[(visualEl && visualEl.shape) || "rectangle"] || "card";

    let tone = "cyan";
    if (kind === "proposal") {
      tone = el.state === "pending" ? "amber" : "muted";
    }
    const tags = [el.category, el.semantic_type];
    if (kind === "proposal") tags.push(el.state);

    nodes.push({
      id: el.id,
      kind,
      title: el.title,
      key: el.key || "",
      shape,
      tone,
      x,
      y,
      w,
      h,
      tags,
    });
  });

  // --- Edges: free-form edge elements (cyan, solid). ----------------------
  for (const el of [...(semantic.edges || [])].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    edges.push({
      id: el.id,
      kind: "edge",
      source: el.source,
      target: el.target,
      label: el.relation || "edge",
      tone: "cyan",
      stroke: "solid",
      points: [],
    });
  }

  // --- Typed relations: draft = cyan dashed, crystal = amber solid. -------
  for (const rel of [...(semantic.relations || [])].sort((a, b) =>
    a.relation_id < b.relation_id ? -1 : 1,
  )) {
    const crystallized =
      rel.crystallization && rel.crystallization.state === "crystal";
    edges.push({
      id: rel.relation_id,
      kind: "relation",
      source: rel.source,
      target: rel.target,
      label: rel.label || rel.rel_type,
      tone: crystallized ? "amber" : "cyan",
      stroke: crystallized ? "solid" : "dashed",
      points: [],
    });
  }
  edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // --- Edge paths (after every box exists; deterministic bow per pair). ---
  for (const edge of edges) {
    const sourceBox = boxes.get(edge.source);
    const targetBox = boxes.get(edge.target);
    if (!sourceBox || !targetBox) continue; // dangling endpoint: skip (integrity is the core's job)
    const scx = sourceBox.x + sourceBox.w / 2;
    const scy = sourceBox.y + sourceBox.h / 2;
    const tcx = targetBox.x + targetBox.w / 2;
    const tcy = targetBox.y + targetBox.h / 2;

    const dx = tcx - scx;
    const dy = tcy - scy;
    const p0 = rectExitPoint(scx, scy, sourceBox.w / 2, sourceBox.h / 2, dx, dy);
    const p2 = rectExitPoint(tcx, tcy, targetBox.w / 2, targetBox.h / 2, -dx, -dy);

    // Deterministic perpendicular bow: hash of the endpoint pair picks the
    // side and the magnitude (never random, never stateful).
    const hash = hashString(`${edge.source}->${edge.target}`);
    const side = hash % 2 === 0 ? 1 : -1;
    const bow = side * (18 + (hash % 28));
    const mx = (p0[0] + p2[0]) / 2;
    const my = (p0[1] + p2[1]) / 2;
    const len = Math.hypot(dx, dy) || 1;
    const p1 = [mx + (-dy / len) * bow, my + (dx / len) * bow];

    edge.points = sampleQuad(p0, p1, p2, 20);
  }

  return {
    sceneId: scene.scene_id || "",
    width: MODEL_WIDTH,
    height: MODEL_HEIGHT,
    nodes,
    edges,
  };
}

/* ------------------------------------------------------------------------ */
/* Canvas 2D painting (FATHOM Navy HUD Glass language)                       */
/* ------------------------------------------------------------------------ */

function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function truncate(text, max) {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

function toneColor(tone) {
  if (tone === "amber") return PALETTE.amber;
  if (tone === "muted") return PALETTE.muted;
  return PALETTE.cyan;
}

function drawGrid(ctx, model) {
  ctx.strokeStyle = PALETTE.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= model.width; x += 48) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, model.height);
  }
  for (let y = 0; y <= model.height; y += 48) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(model.width, y + 0.5);
  }
  ctx.stroke();
}

function drawEdge(ctx, edge) {
  if (edge.points.length < 2) return;
  const color = toneColor(edge.tone);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = edge.tone === "amber" ? 2 : 1.5;
  ctx.shadowColor = edge.tone === "amber" ? PALETTE.amberSoft : PALETTE.glowCyan;
  ctx.shadowBlur = 10;
  if (edge.stroke === "dashed") ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(edge.points[0][0], edge.points[0][1]);
  for (let i = 1; i < edge.points.length; i += 1) {
    ctx.lineTo(edge.points[i][0], edge.points[i][1]);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  // Arrowhead at the target end.
  const [px, py] = edge.points[edge.points.length - 2];
  const [tx, ty] = edge.points[edge.points.length - 1];
  const angle = Math.atan2(ty - py, tx - px);
  const size = 8;
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(tx - size * Math.cos(angle - 0.42), ty - size * Math.sin(angle - 0.42));
  ctx.lineTo(tx - size * Math.cos(angle + 0.42), ty - size * Math.sin(angle + 0.42));
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();

  // Edge label at the path midpoint.
  const mid = edge.points[Math.floor(edge.points.length / 2)];
  ctx.save();
  ctx.font = "10px ui-monospace, monospace";
  ctx.fillStyle = edge.tone === "amber" ? PALETTE.amberInk : PALETTE.cyanDim;
  ctx.textAlign = "center";
  ctx.fillText(truncate(edge.label, 24), mid[0], mid[1] - 6);
  ctx.restore();
}

function drawNode(ctx, node) {
  const color = toneColor(node.tone);
  const isPendingGate = node.kind === "proposal" && node.tone === "amber";
  ctx.save();

  // Body.
  roundedRectPath(ctx, node.x, node.y, node.w, node.h, node.shape === "ellipse" ? node.h / 2 : 10);
  ctx.fillStyle = node.tone === "amber" ? PALETTE.amberSoft : PALETTE.surface;
  ctx.shadowColor = node.tone === "amber" ? PALETTE.amber : PALETTE.glowCyan;
  ctx.shadowBlur = 14;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  if (isPendingGate) ctx.setLineDash([5, 4]); // the human gate reads as a dashed amber door
  ctx.stroke();
  ctx.setLineDash([]);

  // Key chip (mono, top-left) — identity, never accent.
  if (node.key) {
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillStyle = node.tone === "amber" ? PALETTE.amberInk : PALETTE.key;
    ctx.textAlign = "left";
    ctx.fillText(node.key, node.x + 10, node.y + 16);
  }

  // Title (centered).
  ctx.font = "13px system-ui, sans-serif";
  ctx.fillStyle = node.tone === "muted" ? PALETTE.muted : PALETTE.ink;
  ctx.textAlign = "center";
  ctx.fillText(truncate(node.title, 20), node.x + node.w / 2, node.y + node.h / 2 + 5);

  // State chip for proposals.
  if (node.kind === "proposal") {
    const state = (node.tags.find((t) => t === "pending" || t === "accepted" || t === "modified" || t === "rejected") || "pending");
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillStyle = node.tone === "amber" ? PALETTE.amberInk : PALETTE.muted;
    ctx.textAlign = "right";
    ctx.fillText(state.toUpperCase(), node.x + node.w - 10, node.y + 16);
  }
  ctx.restore();
}

function drawLegend(ctx, model) {
  ctx.save();
  ctx.font = "600 11px ui-monospace, monospace";
  ctx.fillStyle = PALETTE.cyan;
  ctx.textAlign = "left";
  ctx.fillText("FATHOM · reference renderer", 16, 24);
  ctx.font = "10px ui-monospace, monospace";
  ctx.fillStyle = PALETTE.muted;
  ctx.fillText("cyan — data · amber — action / crystallized · dashed — draft / pending gate", 16, 40);
  ctx.fillStyle = PALETTE.key;
  ctx.fillText(truncate(model.sceneId, 48), 16, model.height - 14);
  ctx.restore();
}

/**
 * drawScene — paints a RenderModel with Canvas 2D in the FATHOM language
 * (navy base, cyan data, amber for crystallized relations and pending
 * proposals). The ONLY DOM-facing half of this file; it never reads the
 * scene and never computes layout — it consumes the model only, which is
 * what makes the renderer swappable behind the RenderModel contract.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {RenderModel} model
 */
function drawScene(ctx, model) {
  if (!ctx || !model) throw new TypeError("drawScene(ctx, model) requires both arguments");
  ctx.save();
  ctx.fillStyle = PALETTE.base;
  ctx.fillRect(0, 0, model.width, model.height);
  drawGrid(ctx, model);
  for (const edge of model.edges) drawEdge(ctx, edge);
  for (const node of model.nodes) drawNode(ctx, node);
  drawLegend(ctx, model);
  ctx.restore();
}

/* ------------------------------------------------------------------------ */
/* SVG export (pure serialisation of the RenderModel)                         */
/* ------------------------------------------------------------------------ */

/** Escape text for XML character data / attributes. */
function escapeXml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * modelToSvg — serialise a RenderModel to a standalone SVG document string.
 *
 * PURE and DETERMINISTIC: the same model (and the same options) always
 * produces byte-identical output — no DOM, no timestamps, no randomness;
 * nodes/edges are emitted in the model's own sorted order. It mirrors the
 * Canvas 2D painting of drawScene in the FATHOM language (navy base, grid,
 * cyan data, amber crystallized relations / pending gates, dashed drafts,
 * mono key chips) so an exported SVG reads like the canvas. `options.selected`
 * (node ids) adds selection rings.
 *
 * @param {RenderModel} model
 * @param {{selected?: string[]}} [options]
 * @returns {string} SVG document
 */
function modelToSvg(model, options) {
  if (!model || typeof model !== "object" || !Array.isArray(model.nodes) || !Array.isArray(model.edges)) {
    throw new TypeError("modelToSvg expects a RenderModel");
  }
  const selected = new Set((options && options.selected) || []);
  const L = [];
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${model.width} ${model.height}" width="${model.width}" height="${model.height}">`,
  );

  // Arrowheads per tone (edge targets).
  L.push("<defs>");
  L.push(
    `<marker id="fathom-arrow-cyan" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="${PALETTE.cyan}"/></marker>`,
  );
  L.push(
    `<marker id="fathom-arrow-amber" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="${PALETTE.amber}"/></marker>`,
  );
  L.push("</defs>");

  // Base + grid (same 48px pitch as drawGrid).
  L.push(`<rect x="0" y="0" width="${model.width}" height="${model.height}" fill="${PALETTE.base}"/>`);
  const grid = [];
  for (let x = 0; x <= model.width; x += 48) grid.push(`M${x} 0V${model.height}`);
  for (let y = 0; y <= model.height; y += 48) grid.push(`M0 ${y}H${model.width}`);
  L.push(`<path d="${grid.join("")}" stroke="${PALETTE.grid}" stroke-width="1" fill="none"/>`);

  // Edges: polyline + arrowhead + midpoint label.
  for (const edge of model.edges) {
    if (!edge.points || edge.points.length < 2) continue;
    const color = toneColor(edge.tone);
    const points = edge.points.map((p) => `${p[0]},${p[1]}`).join(" ");
    const dash = edge.stroke === "dashed" ? ' stroke-dasharray="6 6"' : "";
    const marker = edge.tone === "amber" ? "fathom-arrow-amber" : "fathom-arrow-cyan";
    L.push(
      `<polyline points="${points}" fill="none" stroke="${color}" stroke-width="${edge.tone === "amber" ? 2 : 1.5}"${dash} marker-end="url(#${marker})"/>`,
    );
    const mid = edge.points[Math.floor(edge.points.length / 2)];
    L.push(
      `<text x="${mid[0]}" y="${mid[1] - 6}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="10" fill="${edge.tone === "amber" ? PALETTE.amberInk : PALETTE.cyanDim}">${escapeXml(truncate(edge.label, 24))}</text>`,
    );
  }

  // Nodes: body, key chip, title, proposal state chip, selection ring.
  for (const node of model.nodes) {
    const color = toneColor(node.tone);
    const isPendingGate = node.kind === "proposal" && node.tone === "amber";
    const rx = node.shape === "ellipse" ? node.h / 2 : 10;
    const fill = node.tone === "amber" ? PALETTE.amberSoft : PALETTE.surface;
    const dash = isPendingGate ? ' stroke-dasharray="5 4"' : "";
    L.push(
      `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="${rx}" fill="${fill}" stroke="${color}" stroke-width="1.5"${dash}/>`,
    );
    if (node.key) {
      L.push(
        `<text x="${node.x + 10}" y="${node.y + 16}" font-family="ui-monospace, monospace" font-size="10" font-weight="600" fill="${node.tone === "amber" ? PALETTE.amberInk : PALETTE.key}">${escapeXml(node.key)}</text>`,
      );
    }
    L.push(
      `<text x="${node.x + node.w / 2}" y="${node.y + node.h / 2 + 5}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" fill="${node.tone === "muted" ? PALETTE.muted : PALETTE.ink}">${escapeXml(truncate(node.title, 20))}</text>`,
    );
    if (node.kind === "proposal") {
      const state = node.tags.find((t) => t === "pending" || t === "accepted" || t === "modified" || t === "rejected") || "pending";
      L.push(
        `<text x="${node.x + node.w - 10}" y="${node.y + 16}" text-anchor="end" font-family="ui-monospace, monospace" font-size="10" font-weight="600" fill="${node.tone === "amber" ? PALETTE.amberInk : PALETTE.muted}">${escapeXml(state.toUpperCase())}</text>`,
      );
    }
    if (selected.has(node.id)) {
      L.push(
        `<rect x="${node.x - 4}" y="${node.y - 4}" width="${node.w + 8}" height="${node.h + 8}" rx="${rx + 4}" fill="none" stroke="${PALETTE.cyan}" stroke-width="2"/>`,
      );
    }
  }

  // Legend (mirrors drawLegend).
  L.push(`<text x="16" y="24" font-family="ui-monospace, monospace" font-size="11" font-weight="600" fill="${PALETTE.cyan}">FATHOM · reference renderer</text>`);
  L.push(`<text x="16" y="40" font-family="ui-monospace, monospace" font-size="10" fill="${PALETTE.muted}">cyan — data · amber — action / crystallized · dashed — draft / pending gate</text>`);
  L.push(`<text x="16" y="${model.height - 14}" font-family="ui-monospace, monospace" font-size="10" fill="${PALETTE.key}">${escapeXml(truncate(model.sceneId, 48))}</text>`);

  L.push("</svg>");
  return L.join("\n");
}

/* ------------------------------------------------------------------------ */
/* UI skeleton layout + SVG (0.7.0 semantic_layer.ui_surfaces) — pure        */
/* ------------------------------------------------------------------------ */

/** Wireframe visual defaults (skeleton mode, and fallback in styled mode). */
const UI_DEFAULTS = {
  fill: PALETTE.surface,
  stroke: PALETTE.cyan,
  textColor: PALETTE.ink,
};

const UI_SURFACE_MARGIN = 16;
const UI_SURFACE_GAP = 16;
const UI_BOX_PADDING = 12;
const UI_BOX_GAP = 6;

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isStyleObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPositiveNumber(value) {
  return isFiniteNumber(value) && value > 0;
}

/** CSS Color 4 named colors + `transparent` (lowercase), accepted as paint tokens. */
const CSS_NAMED_COLORS = new Set([
  "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige",
  "bisque", "black", "blanchedalmond", "blue", "blueviolet", "brown",
  "burlywood", "cadetblue", "chartreuse", "chocolate", "coral",
  "cornflowerblue", "cornsilk", "crimson", "cyan", "darkblue", "darkcyan",
  "darkgoldenrod", "darkgray", "darkgreen", "darkgrey", "darkkhaki",
  "darkmagenta", "darkolivegreen", "darkorange", "darkorchid", "darkred",
  "darksalmon", "darkseagreen", "darkslateblue", "darkslategray",
  "darkslategrey", "darkturquoise", "darkviolet", "deeppink", "deepskyblue",
  "dimgray", "dimgrey", "dodgerblue", "firebrick", "floralwhite",
  "forestgreen", "fuchsia", "gainsboro", "ghostwhite", "gold", "goldenrod",
  "gray", "green", "greenyellow", "grey", "honeydew", "hotpink",
  "indianred", "indigo", "ivory", "khaki", "lavender", "lavenderblush",
  "lawngreen", "lemonchiffon", "lightblue", "lightcoral", "lightcyan",
  "lightgoldenrodyellow", "lightgray", "lightgreen", "lightgrey",
  "lightpink", "lightsalmon", "lightseagreen", "lightskyblue",
  "lightslategray", "lightslategrey", "lightsteelblue", "lightyellow", "lime",
  "limegreen", "linen", "magenta", "maroon", "mediumaquamarine",
  "mediumblue", "mediumorchid", "mediumpurple", "mediumseagreen",
  "mediumslateblue", "mediumspringgreen", "mediumturquoise",
  "mediumvioletred", "midnightblue", "mintcream", "mistyrose", "moccasin",
  "navajowhite", "navy", "oldlace", "olive", "olivedrab", "orange",
  "orangered", "orchid", "palegoldenrod", "palegreen", "paleturquoise",
  "palevioletred", "papayawhip", "peachpuff", "peru", "pink", "plum",
  "powderblue", "purple", "rebeccapurple", "red", "rosybrown", "royalblue",
  "saddlebrown", "salmon", "sandybrown", "seagreen", "seashell", "sienna",
  "silver", "skyblue", "slateblue", "slategray", "slategrey", "snow",
  "springgreen", "steelblue", "tan", "teal", "thistle", "tomato",
  "transparent", "turquoise", "violet", "wheat", "white", "whitesmoke",
  "yellow", "yellowgreen",
]);

const CSS_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseCssNumber(token) {
  if (!CSS_NUMBER_RE.test(token)) return null;
  const number = Number(token);
  return Number.isFinite(number) ? number : null;
}

/**
 * Parse one CSS numeric component and clamp it into its valid range — CSS
 * Color 4 clamps out-of-range values, it never rejects them. Percent-form
 * tokens clamp against 100; plain tokens against `max` (255 for rgb,
 * 1 for alpha). Returns null when the token is not a finite number, or
 * lacks the `%` suffix when `requirePercent` (saturation/lightness).
 * In-range tokens are kept verbatim; clamped ones re-serialise as the
 * clamped number with its original `%` form.
 */
function clampCssComponent(token, max, requirePercent) {
  const isPercent = token.endsWith("%");
  if (requirePercent && !isPercent) return null;
  const number = parseCssNumber(isPercent ? token.slice(0, -1) : token);
  if (number === null) return null;
  const clamped = clamp(number, 0, isPercent ? 100 : max);
  const text = clamped === number ? token : `${clamped}${isPercent ? "%" : ""}`;
  return { text, changed: clamped !== number };
}

/** Hue is an angle and modular (360°): any finite angle is valid, kept as written. */
function hueTokenOrNull(token) {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(?:deg|rad|grad|turn)?$/i.exec(token);
  return match !== null && Number.isFinite(Number(match[1])) ? token : null;
}

/** Split CSS function arguments into 3 color components + optional alpha. */
function splitColorArgs(args) {
  const text = args.trim();
  if (text.length === 0) return null;
  if (text.includes(",")) {
    if (text.includes("/")) return null;
    const parts = text.split(",").map((part) => part.trim());
    if (parts.some((part) => part.length === 0 || /\s/.test(part))) return null;
    if (parts.length !== 3 && parts.length !== 4) return null;
    return { components: parts.slice(0, 3), alpha: parts.length === 4 ? parts[3] : null };
  }
  const slashParts = text.split("/");
  if (slashParts.length > 2) return null;
  const components = slashParts[0].trim().split(/\s+/).filter(Boolean);
  if (components.length !== 3) return null;
  if (slashParts.length === 1) return { components, alpha: null };
  const alpha = slashParts[1].trim();
  if (alpha.length === 0 || /\s/.test(alpha)) return null;
  return { components, alpha };
}

/**
 * Normalise the numeric arguments of an `rgb()`/`rgba()`/`hsl()`/`hsla()`
 * token per CSS Color 4: out-of-range components are CLAMPED (rgb 0–255 or
 * 0–100%, saturation/lightness 0–100%, alpha 0–1 or 0–100%); the hue is
 * modular, so any finite angle stays valid. Returns null for malformed
 * arguments (non-numeric, wrong count, missing `%` on saturation/lightness).
 * When nothing needs clamping the verbatim token is returned unchanged
 * (space syntax, case and decimals preserved); otherwise the components are
 * re-serialised in canonical comma form under the original function name.
 *
 * @param {string} name  the matched function name (rgb|rgba|hsl|hsla)
 * @param {string} args  the raw argument text inside the parentheses
 * @param {string} verbatim  the trimmed full token, returned when nothing clamps
 * @returns {string|null}
 */
function normalizeColorFunction(name, args, verbatim) {
  const parsed = splitColorArgs(args);
  if (!parsed) return null;
  const isRgb = name.toLowerCase() === "rgb" || name.toLowerCase() === "rgba";
  /** @type {Array<{text: string, changed: boolean}>} */
  const components = [];
  if (isRgb) {
    for (const component of parsed.components) {
      const clamped = clampCssComponent(component, 255, false);
      if (!clamped) return null;
      components.push(clamped);
    }
  } else {
    const hue = hueTokenOrNull(parsed.components[0]);
    if (hue === null) return null;
    components.push({ text: hue, changed: false });
    for (const component of parsed.components.slice(1)) {
      const clamped = clampCssComponent(component, 100, true);
      if (!clamped) return null;
      components.push(clamped);
    }
  }
  /** @type {{text: string, changed: boolean}|null} */
  let alpha = null;
  if (parsed.alpha !== null) {
    alpha = clampCssComponent(parsed.alpha, 1, false);
    if (!alpha) return null;
  }
  const changed =
    components.some((component) => component.changed) ||
    (alpha !== null && alpha.changed);
  if (!changed) return verbatim;
  const parts = components.map((component) => component.text);
  if (alpha !== null) parts.push(alpha.text);
  return `${name}(${parts.join(", ")})`;
}

/**
 * Real CSS color grammar accepted as renderer paint values (≤ 64 chars),
 * normalised per CSS Color 4: out-of-range numeric args of `rgb()`/`rgba()`/
 * `hsl()`/`hsla()` are clamped (never rejected); malformed tokens (non-
 * numeric args, wrong argument count, misspelled names/hex, empty/overlong
 * strings) return null so the caller falls back to the skeleton defaults.
 *
 * @param {unknown} value
 * @returns {string|null} the normalised token, or null when unusable
 */
function normalizeColor(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) return trimmed;
  if (CSS_NAMED_COLORS.has(trimmed.toLowerCase())) return trimmed;
  const fn = /^(rgb|rgba|hsl|hsla)\(([^()]*)\)$/i.exec(trimmed);
  if (!fn) return null;
  return normalizeColorFunction(fn[1], fn[2], trimmed);
}

/** Deterministic grid split of a rect into `count` cells (deterministic order). */
function splitRect(rect, count, gap) {
  if (count <= 0) return [];
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const safeW = Math.max(0, rect.w);
  const safeH = Math.max(0, rect.h);
  const gx = Math.min(gap, cols > 1 ? safeW / (cols * 4) : 0);
  const gy = Math.min(gap, rows > 1 ? safeH / (rows * 4) : 0);
  const cellW = Math.max(0, (safeW - (cols - 1) * gx) / cols);
  const cellH = Math.max(0, (safeH - (rows - 1) * gy) / rows);
  const cells = [];
  for (let i = 0; i < count; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    cells.push({
      x: rect.x + col * (cellW + gx),
      y: rect.y + row * (cellH + gy),
      w: cellW,
      h: cellH,
    });
  }
  return cells;
}

/** Deterministic surface slots inside the model space. */
function layoutSurfaceSlots(count) {
  if (count <= 0) return [];
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const availW = MODEL_WIDTH - 2 * UI_SURFACE_MARGIN - (cols - 1) * UI_SURFACE_GAP;
  const availH = MODEL_HEIGHT - 2 * UI_SURFACE_MARGIN - (rows - 1) * UI_SURFACE_GAP;
  const cellW = Math.max(0, availW / cols);
  const cellH = Math.max(0, availH / rows);
  const slots = [];
  for (let i = 0; i < count; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    slots.push({
      x: UI_SURFACE_MARGIN + col * (cellW + UI_SURFACE_GAP),
      y: UI_SURFACE_MARGIN + row * (cellH + UI_SURFACE_GAP),
      w: cellW,
      h: cellH,
    });
  }
  return slots;
}

/** Apply validated styled geometry overrides on top of the skeleton rect. */
function resolveBoxGeometry(base, style) {
  return {
    x: style && isFiniteNumber(style.x) ? style.x : base.x,
    y: style && isFiniteNumber(style.y) ? style.y : base.y,
    w: style && isPositiveNumber(style.w) ? style.w : base.w,
    h: style && isPositiveNumber(style.h) ? style.h : base.h,
  };
}

/** Apply validated styled visual props on top of the wireframe defaults. */
function resolveBoxVisuals(style) {
  return {
    fill: (style && normalizeColor(style.fill)) || UI_DEFAULTS.fill,
    stroke: (style && normalizeColor(style.stroke)) || UI_DEFAULTS.stroke,
    textColor: (style && normalizeColor(style.textColor)) || UI_DEFAULTS.textColor,
  };
}

/** All box ids reachable from the given roots (DFS over the sorted child map). */
function collectReachable(rootIds, childrenByParent) {
  const seen = new Set();
  const stack = [...rootIds].reverse();
  while (stack.length > 0) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const kids = childrenByParent.get(id) || [];
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
  }
  return seen;
}

/**
 * layoutUiSkeleton — PURE: turns a 0.7.0 scene's `semantic_layer.ui_surfaces`
 * into a deterministic render model of UI boxes. No DOM, no Math.random, no
 * scene mutation (the stored `visual_layer.ui_boxes` style map stays
 * untouched whichever mode is requested).
 *
 * Modes:
 *   - "skeleton" (default, unknown values fall back to it): ignores
 *     `visual_layer.ui_boxes` completely — wireframe geometry and defaults;
 *     every box carries `styled: false`.
 *   - "styled": reads the renderer-owned opaque `ui_boxes[box_id]` object —
 *     optional finite numeric `x,y,w,h` overrides (w,h must be > 0) and
 *     visual props (`fill`, `stroke`, `textColor`) validated against real
 *     CSS color grammar (hex `#rgb`/`#rrggbb`/`#rrggbbaa`, `rgb()`/`rgba()`,
 *     `hsl()`/`hsla()`, standard CSS named colors). Per CSS Color 4,
 *     out-of-range numeric args are CLAMPED, not rejected (rgb components
 *     0–255 or 0–100%, saturation/lightness 0–100%, alpha 0–1 or 0–100%;
 *     the hue is modular, so any finite angle is valid) and the clamped
 *     color lands in the model and the SVG; malformed tokens (`none`,
 *     misspelled hex/names, non-numeric or wrongly-counted args, >64 chars)
 *     fall back to the skeleton geometry/defaults in both model and SVG,
 *     never throw.
 *
 * Deterministic tree layout: surfaces are sorted by id/title, each surface's
 * root box spans the surface slot, and children are laid out as sorted
 * (`box_id`) grids inside their parent recursively; boxes are emitted in DFS
 * pre-order. Malformed trees (multiple roots, unknown parents, cycles, junk
 * box entries) are handled defensively and stay deterministic.
 *
 * @param {import("../core/src/types.js").Scene} scene
 * @param {"skeleton"|"styled"} [mode]
 * @returns {{sceneId: string, mode: string, width: number, height: number,
 *   surfaces: Array<{surface_id: string, title: string, x: number, y: number, w: number, h: number}>,
 *   boxes: Array<{box_id: string, surface_id: string, parent: string|null, role: string, label?: string,
 *     x: number, y: number, w: number, h: number, styled: boolean, fill: string, stroke: string,
 *     textColor: string, depth: number}>}}
 */
function layoutUiSkeleton(scene, mode) {
  if (!scene || typeof scene !== "object" || !scene.semantic_layer) {
    throw new TypeError("layoutUiSkeleton expects a scene JSON with a semantic_layer");
  }
  const styled = mode === "styled";
  const styleMap =
    styled && scene.visual_layer && isStyleObject(scene.visual_layer.ui_boxes)
      ? scene.visual_layer.ui_boxes
      : null;

  const rawSurfaces = Array.isArray(scene.semantic_layer.ui_surfaces)
    ? scene.semantic_layer.ui_surfaces
    : [];

  // Normalise + sort surfaces so the model is independent of input array order.
  const descriptors = [];
  for (const raw of rawSurfaces) {
    if (!isStyleObject(raw)) continue;
    const surfaceId = typeof raw.surface_id === "string" ? raw.surface_id : "";
    const title = typeof raw.title === "string" ? raw.title : "";
    const rawBoxes = Array.isArray(raw.boxes) ? raw.boxes : [];
    const boxes = [];
    const seen = new Set();
    for (const rawBox of rawBoxes) {
      if (!isStyleObject(rawBox)) continue;
      const boxId = typeof rawBox.box_id === "string" && rawBox.box_id.length > 0 ? rawBox.box_id : null;
      if (!boxId || seen.has(boxId)) continue;
      seen.add(boxId);
      boxes.push({
        box_id: boxId,
        parent: typeof rawBox.parent === "string" && rawBox.parent.length > 0 ? rawBox.parent : null,
        role: typeof rawBox.role === "string" ? rawBox.role : "",
        label: typeof rawBox.label === "string" ? rawBox.label : undefined,
      });
    }
    descriptors.push({
      surfaceId,
      title,
      boxes,
      orderKey: `${surfaceId}\u0000${title}\u0000${boxes.map((b) => b.box_id).sort().join(",")}`,
    });
  }
  descriptors.sort((a, b) => compareStrings(a.orderKey, b.orderKey));

  const slots = layoutSurfaceSlots(descriptors.length);
  const surfaces = [];
  const boxes = [];
  const globallySeen = new Set();

  descriptors.forEach((descriptor, surfaceIndex) => {
    const slot = slots[surfaceIndex];
    surfaces.push({
      surface_id: descriptor.surfaceId,
      title: descriptor.title,
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
    });

    const available = descriptor.boxes.filter((box) => {
      if (globallySeen.has(box.box_id)) return false;
      globallySeen.add(box.box_id);
      return true;
    });
    const byId = new Map(available.map((box) => [box.box_id, box]));
    const childrenByParent = new Map();
    const roots = [];
    for (const box of available) {
      const parent = box.parent;
      if (parent !== null && parent !== box.box_id && byId.has(parent)) {
        if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
        childrenByParent.get(parent).push(box.box_id);
      } else {
        roots.push(box.box_id);
      }
    }
    for (const list of childrenByParent.values()) list.sort(compareStrings);
    roots.sort(compareStrings);

    // Malformed cycles/disconnected boxes become deterministic extra roots.
    const reachable = collectReachable(roots, childrenByParent);
    const cycles = available
      .map((box) => box.box_id)
      .filter((id) => !reachable.has(id))
      .sort(compareStrings);
    const topLevel = roots.concat(cycles);
    const topCells = topLevel.length === 1 ? [slot] : splitRect(slot, topLevel.length, UI_BOX_GAP);

    const visited = new Set();
    const emit = (boxId, baseRect, depth) => {
      if (visited.has(boxId)) return;
      visited.add(boxId);
      const box = byId.get(boxId);
      const style =
        styleMap && Object.prototype.hasOwnProperty.call(styleMap, boxId) && isStyleObject(styleMap[boxId])
          ? styleMap[boxId]
          : null;
      const geometry = resolveBoxGeometry(baseRect, style);
      const visuals = resolveBoxVisuals(style);
      const out = {
        box_id: box.box_id,
        surface_id: descriptor.surfaceId,
        parent: box.parent,
        role: box.role,
        ...(box.label !== undefined ? { label: box.label } : {}),
        x: geometry.x,
        y: geometry.y,
        w: geometry.w,
        h: geometry.h,
        styled: style !== null,
        fill: visuals.fill,
        stroke: visuals.stroke,
        textColor: visuals.textColor,
        depth,
      };
      boxes.push(out);

      const kids = (childrenByParent.get(boxId) || []).filter((id) => !visited.has(id));
      if (kids.length > 0) {
        const pad = Math.min(UI_BOX_PADDING, out.w / 8, out.h / 8);
        const inner = {
          x: out.x + pad,
          y: out.y + pad,
          w: Math.max(0, out.w - 2 * pad),
          h: Math.max(0, out.h - 2 * pad),
        };
        const cells = splitRect(inner, kids.length, UI_BOX_GAP);
        kids.forEach((kid, index) => emit(kid, cells[index], depth + 1));
      }
    };
    topLevel.forEach((id, index) => emit(id, topCells[index], 0));
  });

  return {
    sceneId: scene.scene_id || "",
    mode: styled ? "styled" : "skeleton",
    width: MODEL_WIDTH,
    height: MODEL_HEIGHT,
    surfaces,
    boxes,
  };
}

/**
 * uiSkeletonToSvg — serialise a UI skeleton model (from layoutUiSkeleton, in
 * either mode) to a standalone, deterministic SVG document string. Pure and
 * DOM-free: surfaces are emitted as `<g class="ui-surface">` groups in the
 * model's deterministic order, boxes carry role/parent/styled data
 * attributes, and every text/attribute value is XML-escaped.
 *
 * @param {ReturnType<typeof layoutUiSkeleton>} model
 * @returns {string} SVG document
 */
function uiSkeletonToSvg(model) {
  if (
    !model ||
    typeof model !== "object" ||
    !Array.isArray(model.boxes) ||
    !Array.isArray(model.surfaces)
  ) {
    throw new TypeError("uiSkeletonToSvg expects a UI skeleton model");
  }
  const width = isFiniteNumber(model.width) ? model.width : MODEL_WIDTH;
  const height = isFiniteNumber(model.height) ? model.height : MODEL_HEIGHT;
  const L = [];
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
  );
  L.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${PALETTE.base}"/>`);

  for (const surface of model.surfaces) {
    if (!isStyleObject(surface)) continue;
    const surfaceId = typeof surface.surface_id === "string" ? surface.surface_id : "";
    const sx = isFiniteNumber(surface.x) ? surface.x : 0;
    const sy = isFiniteNumber(surface.y) ? surface.y : 0;
    const title = typeof surface.title === "string" ? surface.title : "";
    L.push(`<g class="ui-surface" data-surface-id="${escapeXml(surfaceId)}">`);
    L.push(
      `<text x="${sx + 8}" y="${sy + 18}" font-family="ui-monospace, monospace" font-size="11" font-weight="600" fill="${PALETTE.cyan}">${escapeXml(title)}</text>`,
    );
    for (const box of model.boxes) {
      if (!isStyleObject(box) || box.surface_id !== surfaceId) continue;
      const boxId = typeof box.box_id === "string" ? box.box_id : "";
      const parent = box.parent === null || box.parent === undefined ? "" : String(box.parent);
      const role = typeof box.role === "string" ? box.role : "";
      const roleSlug = role.replace(/[^A-Za-z0-9_-]+/g, "-");
      const cls = roleSlug ? `ui-box ui-role-${roleSlug}` : "ui-box";
      const x = isFiniteNumber(box.x) ? box.x : 0;
      const y = isFiniteNumber(box.y) ? box.y : 0;
      const w = isFiniteNumber(box.w) ? Math.max(0, box.w) : 0;
      const h = isFiniteNumber(box.h) ? Math.max(0, box.h) : 0;
      const fill = normalizeColor(box.fill) || UI_DEFAULTS.fill;
      const stroke = normalizeColor(box.stroke) || UI_DEFAULTS.stroke;
      const textColor = normalizeColor(box.textColor) || UI_DEFAULTS.textColor;
      L.push(
        `<g class="${cls}" data-box-id="${escapeXml(boxId)}" data-surface-id="${escapeXml(surfaceId)}" data-parent="${escapeXml(parent)}" data-role="${escapeXml(role)}" data-styled="${box.styled === true ? "true" : "false"}">`,
      );
      L.push(
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="1.5"/>`,
      );
      if (typeof box.label === "string") {
        L.push(
          `<text x="${x + w / 2}" y="${y + h / 2 + 4}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="${escapeXml(textColor)}">${escapeXml(box.label)}</text>`,
        );
      }
      L.push("</g>");
    }
    L.push("</g>");
  }
  L.push("</svg>");
  return L.join("\n");
}

/* ------------------------------------------------------------------------ */
/* Dual export: browser global (classic script) + Node (require)             */
/* ------------------------------------------------------------------------ */

const api = {
  layoutScene,
  drawScene,
  modelToSvg,
  layoutUiSkeleton,
  uiSkeletonToSvg,
  PALETTE,
  MODEL_WIDTH,
  MODEL_HEIGHT,
};

if (typeof module !== "undefined" && typeof module.exports !== "undefined") {
  module.exports = api;
} else {
  globalThis.FathomRender = api;
}
})();