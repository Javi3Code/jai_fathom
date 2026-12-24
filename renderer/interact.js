/**
 * FATHOM reference renderer — the pure interaction model.
 *
 * Companion to render.js: layoutScene/drawScene own the RENDER half of the
 * swappable boundary; this file owns the INTERACTION half. Every function is
 * PURE and DOM-free — no document, no window, no events, no timers — so the
 * whole canvas behaviour (pan/zoom, hit testing, selection, filtering, the
 * semantic-layer toggle, undo/redo history) is testable in Node without a
 * canvas, and demo.html stays a thin wiring shell over this API.
 *
 * Conventions:
 *   - A viewport is `{ x, y, scale }`: screen = model * scale + (x, y);
 *     model = (screen - (x, y)) / scale. x/y are screen-space pan offsets.
 *   - A state is `{ viewport, selection, query, showSemantic }` and every
 *     operation RETURNS A NEW STATE — inputs are never mutated. Operations
 *     that would not change anything return the INPUT STATE ITSELF
 *     (identity), which is what keeps the history free of empty entries.
 *   - Clamping rule (documented, pinned by the tests): the scale is clamped
 *     into [MIN_SCALE, MAX_SCALE]; when the scaled model FITS inside the
 *     viewport it is centered (pan is then fully determined); when it is
 *     LARGER, the model must cover the viewport (x <= 0 and x + width >=
 *     viewport width, same for y) — no empty gaps at the edges.
 *   - Hit testing uses bounding boxes (matching how drawNode paints every
 *     shape as a rounded rect). Containers sit BEHIND children: a non-
 *     container node always wins over a container containing the same point,
 *     regardless of array/draw order.
 *   - The semantic-layer toggle (`showSemantic`) hides the CONNECTION layer:
 *     typed relations and free-form edges. Nodes stay laid out (the scene's
 *     structure is the layout, not the toggle).
 *   - History records NAVIGATION and SELECTION only (view-state snapshots).
 *     Filter and layer-toggle changes are ephemeral (setEphemeral). Scene
 *     editing is deliberately absent from the reference canvas — agent
 *     actions are proposals with a human gate, never silent writes — so
 *     there is no scene-edit history to fake.
 *
 * Dual-loadable with zero build step (same as render.js):
 *   - browser: <script src="./interact.js"> attaches globalThis.FathomInteract
 *   - Node:    require("./interact.js") returns the same API (module.exports)
 */
(function () {
"use strict";

/* ------------------------------------------------------------------------ */
/* Constants                                                                 */
/* ------------------------------------------------------------------------ */

/** Zoom limits (model scale factor). */
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

/** Maximum number of undo steps kept (oldest entries are dropped). */
const MAX_HISTORY = 200;

/* ------------------------------------------------------------------------ */
/* Viewport transform math (pure)                                            */
/* ------------------------------------------------------------------------ */

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/** The default viewport: identity (scale 1, no pan). */
function createViewport() {
  return { x: 0, y: 0, scale: 1 };
}

/**
 * clampViewport — pins a viewport into the legal range:
 *   - scale clamped into [MIN_SCALE, MAX_SCALE];
 *   - model fits the viewport  -> centered (pan fully determined);
 *   - model larger than it     -> model covers the viewport (edges pinned).
 * Idempotent: clamping an already-clamped viewport is a no-op.
 *
 * @param {{x: number, y: number, scale: number}} viewport
 * @param {{width: number, height: number}} model  RenderModel dimensions
 * @param {{width: number, height: number}} viewSize  viewport dimensions (CSS px)
 */
function clampViewport(viewport, model, viewSize) {
  const scale = clamp(viewport.scale, MIN_SCALE, MAX_SCALE);
  const onW = model.width * scale;
  const onH = model.height * scale;
  const x = onW <= viewSize.width
    ? (viewSize.width - onW) / 2
    : clamp(viewport.x, viewSize.width - onW, 0);
  const y = onH <= viewSize.height
    ? (viewSize.height - onH) / 2
    : clamp(viewport.y, viewSize.height - onH, 0);
  return { x, y, scale };
}

/** Screen point -> model point. */
function screenToModel(viewport, sx, sy) {
  return [(sx - viewport.x) / viewport.scale, (sy - viewport.y) / viewport.scale];
}

/** Model point -> screen point. */
function modelToScreen(viewport, mx, my) {
  return [mx * viewport.scale + viewport.x, my * viewport.scale + viewport.y];
}

/** Pan by a screen-space delta, then clamp. */
function panViewport(viewport, dx, dy, model, viewSize) {
  return clampViewport(
    { x: viewport.x + dx, y: viewport.y + dy, scale: viewport.scale },
    model,
    viewSize,
  );
}

/**
 * zoomToCursor — zoom while keeping the model point under the screen anchor
 * fixed (the anchor survives whenever the clamp does not bind; when the
 * result would fit the viewport, the centering rule takes over).
 */
function zoomToCursor(viewport, model, viewSize, sx, sy, newScale) {
  const m = screenToModel(viewport, sx, sy);
  const scale = clamp(newScale, MIN_SCALE, MAX_SCALE);
  return clampViewport(
    { x: sx - m[0] * scale, y: sy - m[1] * scale, scale },
    model,
    viewSize,
  );
}

/** Multiplicative zoom anchored at the viewport center (keyboard/buttons). */
function zoomBy(viewport, factor, model, viewSize) {
  return zoomToCursor(
    viewport,
    model,
    viewSize,
    viewSize.width / 2,
    viewSize.height / 2,
    viewport.scale * factor,
  );
}

/** The viewport that fits the whole model inside viewSize (centered). */
function viewportToFit(model, viewSize) {
  const scale = clamp(
    Math.min(viewSize.width / model.width, viewSize.height / model.height),
    MIN_SCALE,
    MAX_SCALE,
  );
  return clampViewport({ x: 0, y: 0, scale }, model, viewSize);
}

/* ------------------------------------------------------------------------ */
/* Hit testing (pure)                                                        */
/* ------------------------------------------------------------------------ */

function containsPoint(node, x, y) {
  return x >= node.x && x <= node.x + node.w && y >= node.y && y <= node.y + node.h;
}

/**
 * hitTest — the topmost node containing a model-space point, or null.
 *
 * `nodes` is the list to search (typically the visible nodes of the current
 * state); draw order is array order, so the LAST matching non-container
 * wins. Containers stay behind children: they are only considered after no
 * non-container matched, in either array order.
 *
 * @param {import("./render.js").RenderModelNode[]} nodes
 * @param {[number, number]} point  model-space [x, y]
 * @returns {import("./render.js").RenderModelNode | null}
 */
function hitTest(nodes, point) {
  if (!Array.isArray(nodes) || !Array.isArray(point)) return null;
  const [mx, my] = point;
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const n = nodes[i];
    if (n.kind === "container") continue; // children first, always
    if (containsPoint(n, mx, my)) return n;
  }
  for (let j = nodes.length - 1; j >= 0; j -= 1) {
    const c = nodes[j];
    if (c.kind === "container" && containsPoint(c, mx, my)) return c;
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* Search / filter and visibility (pure)                                     */
/* ------------------------------------------------------------------------ */

/**
 * matchesQuery — case-insensitive substring match over the node's key,
 * title and tags (tags carry the semantic_type and category). An empty or
 * whitespace-only query matches everything.
 */
function matchesQuery(node, query) {
  const q = String(query == null ? "" : query).trim().toLowerCase();
  if (!q) return true;
  const haystack = [node.key, node.title].concat(node.tags || []);
  return haystack.some((v) => String(v == null ? "" : v).toLowerCase().includes(q));
}

/** The nodes visible under the active query, in deterministic model order. */
function visibleNodes(model, state) {
  return (model.nodes || []).filter((n) => matchesQuery(n, state.query));
}

/**
 * The edges visible under the current state: the semantic-layer toggle off
 * hides the whole connection layer; otherwise an edge is visible only when
 * BOTH endpoints are visible under the active query.
 */
function visibleEdges(model, state) {
  if (!state.showSemantic) return [];
  const visible = new Set(visibleNodes(model, state).map((n) => n.id));
  return (model.edges || []).filter((e) => visible.has(e.source) && visible.has(e.target));
}

/* ------------------------------------------------------------------------ */
/* State + operations (immutable; no-op operations return the input state)   */
/* ------------------------------------------------------------------------ */

/** The initial interaction state: identity viewport, empty selection, no query, semantic layer on. */
function createState() {
  return {
    viewport: createViewport(),
    selection: [],
    query: "",
    showSemantic: true,
  };
}

function withViewport(state, viewport) {
  return {
    viewport,
    selection: state.selection,
    query: state.query,
    showSemantic: state.showSemantic,
  };
}

function sameViewport(a, b) {
  return a.x === b.x && a.y === b.y && a.scale === b.scale;
}

/** Pan state by a screen-space delta (clamped). */
function panState(state, dx, dy, model, viewSize) {
  const vp = panViewport(state.viewport, dx, dy, model, viewSize);
  if (sameViewport(vp, state.viewport)) return state;
  return withViewport(state, vp);
}

/** Multiplicative zoom anchored at the viewport center. */
function zoomState(state, factor, model, viewSize) {
  const vp = zoomBy(state.viewport, factor, model, viewSize);
  if (sameViewport(vp, state.viewport)) return state;
  return withViewport(state, vp);
}

/** Zoom while keeping the model point under a screen anchor fixed. */
function zoomToCursorState(state, model, viewSize, sx, sy, newScale) {
  const vp = zoomToCursor(state.viewport, model, viewSize, sx, sy, newScale);
  if (sameViewport(vp, state.viewport)) return state;
  return withViewport(state, vp);
}

/** Fit the whole model into the viewport (centered). */
function fitToView(state, model, viewSize) {
  const vp = viewportToFit(model, viewSize);
  if (sameViewport(vp, state.viewport)) return state;
  return withViewport(state, vp);
}

/**
 * selectNode — plain selection REPLACES; `additive` (shift) TOGGLES the id
 * in the selection (add appends, remove drops). Re-selecting the same
 * single node is a no-op and returns the input state.
 */
function selectNode(state, id, options) {
  const additive = !!(options && options.additive);
  if (!additive) {
    if (state.selection.length === 1 && state.selection[0] === id) return state;
    return { ...state, selection: [id] };
  }
  if (state.selection.includes(id)) {
    return { ...state, selection: state.selection.filter((s) => s !== id) };
  }
  return { ...state, selection: [...state.selection, id] };
}

/** Drop the selection (identity when already empty). */
function clearSelection(state) {
  if (state.selection.length === 0) return state;
  return { ...state, selection: [] };
}

/**
 * selectAt — click at a model-space point: the topmost VISIBLE node under
 * the point is selected (replaced, or toggled with `additive`). A miss
 * clears the selection; an additive miss changes nothing.
 */
function selectAt(state, model, point, options) {
  const additive = !!(options && options.additive);
  const hit = hitTest(visibleNodes(model, state), point);
  if (!hit) {
    return additive ? state : clearSelection(state);
  }
  return selectNode(state, hit.id, { additive });
}

/** Set the search/filter query (identity when unchanged). */
function setQuery(state, query) {
  if (state.query === query) return state;
  return { ...state, query };
}

/** Flip the semantic-layer (connection layer) toggle. */
function toggleSemanticLayer(state) {
  return { ...state, showSemantic: !state.showSemantic };
}

/* ------------------------------------------------------------------------ */
/* View-state history: undo/redo over navigation and selection (pure)        */
/* ------------------------------------------------------------------------ */

/**
 * createHistory — wraps a state in `{ state, past, future }`. The invariant
 * is `history.state === the current state`; committed operations push the
 * PREVIOUS state onto `past` and clear `future`.
 */
function createHistory(state) {
  return { state, past: [], future: [] };
}

/**
 * commit — record a navigation/selection change as ONE history entry.
 * `preState` optionally overrides the pushed snapshot (gestures: the demo
 * pans/zooms ephemerally during a drag and commits the drag as a single
 * entry from its pre-gesture state). No-op (returns the input history) when
 * the previous and next states are identical. Capped at MAX_HISTORY.
 */
function commit(h, nextState, preState) {
  const prev = preState === undefined ? h.state : preState;
  if (prev === nextState) return h;
  let past = h.past.concat([prev]);
  if (past.length > MAX_HISTORY) past = past.slice(past.length - MAX_HISTORY);
  return { state: nextState, past, future: [] };
}

/** Replace the current state WITHOUT touching the history (filter, toggle). */
function setEphemeral(h, nextState) {
  return { state: nextState, past: h.past.slice(), future: h.future.slice() };
}

/** Undo one step (identity when the past is empty). The undone state is
 * pushed to the FRONT of `future` so redo restores states in reverse order. */
function undo(h) {
  if (h.past.length === 0) return h;
  const prev = h.past[h.past.length - 1];
  return {
    state: prev,
    past: h.past.slice(0, -1),
    future: [h.state].concat(h.future),
  };
}

/** Redo one step (identity when the future is empty). */
function redo(h) {
  if (h.future.length === 0) return h;
  const next = h.future[0];
  return {
    state: next,
    past: h.past.concat([h.state]),
    future: h.future.slice(1),
  };
}

/** Whether undo/redo is available (for button disabled states). */
function canUndo(h) {
  return h.past.length > 0;
}
function canRedo(h) {
  return h.future.length > 0;
}

/* ------------------------------------------------------------------------ */
/* Dual export: browser global (classic script) + Node (require)             */
/* ------------------------------------------------------------------------ */

const api = {
  MIN_SCALE,
  MAX_SCALE,
  MAX_HISTORY,
  createViewport,
  clampViewport,
  screenToModel,
  modelToScreen,
  panViewport,
  zoomToCursor,
  zoomBy,
  viewportToFit,
  hitTest,
  matchesQuery,
  visibleNodes,
  visibleEdges,
  createState,
  panState,
  zoomState,
  zoomToCursorState,
  fitToView,
  selectNode,
  clearSelection,
  selectAt,
  setQuery,
  toggleSemanticLayer,
  createHistory,
  commit,
  setEphemeral,
  undo,
  redo,
  canUndo,
  canRedo,
};

if (typeof module !== "undefined" && typeof module.exports !== "undefined") {
  module.exports = api;
} else {
  globalThis.FathomInteract = api;
}
})();