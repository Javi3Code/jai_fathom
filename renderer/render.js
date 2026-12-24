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
/* Dual export: browser global (classic script) + Node (require)             */
/* ------------------------------------------------------------------------ */

const api = { layoutScene, drawScene, modelToSvg, PALETTE, MODEL_WIDTH, MODEL_HEIGHT };

if (typeof module !== "undefined" && typeof module.exports !== "undefined") {
  module.exports = api;
} else {
  globalThis.FathomRender = api;
}
})();