/**
 * FATHOM workspace — the read-only viewer shell (odd/tasks/fathom-visual-workspace-v1.md T2, S1).
 *
 * A thin shell over the pure renderer pipeline: the bridge serves the live
 * scenes (/api/spaces, /api/scenes/:id); this shell fetches them, lays the
 * selected scene out through the EXISTING pure pipeline —
 * FathomRender.layoutScene(scene) -> RenderModel -> FathomRender.drawScene(ctx,
 * model) — and wires FathomInteract for pan/zoom/hit-test/selection/search and
 * the semantic inspector (the same patterns renderer/demo.html uses; demo.html
 * is NOT modified). No layout/render/interaction logic is duplicated here.
 *
 * READ-ONLY v1: every control is a view-state operation (navigation,
 * selection, filter, layer toggle). Nothing mutates the scene or the store —
 * the only write path in the product stays the proposal -> human-decision
 * discipline (ADR 0005) through the MCP server.
 *
 * T3 (fathom-probabilistic-workflows, S1-S2): the prompt -> candidates ->
 * decision loop is the ONE explicit write surface of the viewer. Submitting
 * the embedded prompt POSTs /api/proposals (a PENDING candidate through the
 * core proposeAction — record-only); the review bar's Aceptar/Rechazar POST
 * /api/proposals/:id/decide (the human decision through the core
 * decideProposal). Neither ever mutates the scene or the store: everything
 * outside this loop stays read-only.
 *
 * Classic script on purpose (like demo.html): the page works when served by
 * the bridge; render.js/interact.js attach window.FathomRender /
 * window.FathomInteract as dual-loadable globals.
 */
(function () {
  "use strict";

  var canvas = document.getElementById("stage");
  var wrap = document.getElementById("stage-wrap");
  var statusEl = document.getElementById("status");
  var inspectorBody = document.getElementById("inspector-body");
  var err = document.getElementById("err");
  var picker = document.getElementById("space-picker");
  var filterInput = document.getElementById("filter");
  var btnSemantic = document.getElementById("btn-semantic");
  // T2 (fathom-ui-skeleton-view): the UI skeleton view-mode toggle (Esqueleto <-> Estilo).
  var btnUiMode = document.getElementById("btn-ui-mode");
  var btnZoomIn = document.getElementById("btn-zoom-in");
  var btnZoomOut = document.getElementById("btn-zoom-out");
  var btnFit = document.getElementById("btn-fit");
  var btnUndo = document.getElementById("btn-undo");
  var btnRedo = document.getElementById("btn-redo");
  var btnClear = document.getElementById("btn-clear");
  // T3 proposal-flow controls (the only write surface of the viewer).
  var pbInput = document.getElementById("pb-input");
  var pbSend = document.getElementById("pb-send");
  var pbHand = document.getElementById("pb-hand");
  var pbScope = document.getElementById("pb-scope");
  var reviewBar = document.getElementById("review-bar");
  var rbMeta = document.getElementById("rb-meta");
  var rbVariants = document.getElementById("rb-variants");
  var rbAccept = document.getElementById("rb-accept");
  var rbModify = document.getElementById("rb-modify");
  var rbUndo = document.getElementById("rb-undo");
  var rbReject = document.getElementById("rb-reject");
  var palette = document.getElementById("palette");
  // ADR 0015 (T4/S5): the two-keystroke interaction surfaces — the inline
  // draft chip above the prompt bar, the harness session panel in the aside,
  // and the searchable `?` cheatsheet.
  var pbDraft = document.getElementById("pb-draft");
  var harnessBody = document.getElementById("harness-body");
  var cheatsheet = document.getElementById("cheatsheet");
  var csInput = document.getElementById("cs-input");
  var csList = document.getElementById("cs-list");
  var csClose = document.getElementById("cs-close");
  // UX increment 1 (fathom-ux-workspace T1): the DOM-only ghost overlay layer
  // over the canvas — pending ledger proposals rendered as ghosts (the
  // renderer contract is untouched; ghosts are shell DOM, not scene nodes).
  var ghostLayer = document.getElementById("ghost-layer");
  // UX increment 4 slice 2 (fathom-ux-workspace T1): the read-only
  // collaboration panel — the loaded space's agent sessions + decision-queue
  // items (GET /api/sessions + GET /api/inbox), rendered in the inspector
  // aside's second section.
  var collabBody = document.getElementById("collab-body");

  if (!window.FathomRender) {
    showError("render.js did not load (open the viewer through the workspace bridge).");
    return;
  }
  if (!window.FathomInteract) {
    showError("interact.js did not load (open the viewer through the workspace bridge).");
    return;
  }
  if (!window.FathomUiView) {
    showError("ui-view.mjs did not load (open the viewer through the workspace bridge).");
    return;
  }
  var R = window.FathomRender;
  var I = window.FathomInteract;
  var UI = window.FathomUiView;
  var ctx = canvas.getContext("2d");

  // --- shell state ----------------------------------------------------------
  var model = null; // the RenderModel of the selected scene (null until loaded)
  var history = I.createHistory(I.createState()); // navigation + selection history
  var viewSize = { width: 1, height: 1 };
  var focusIndex = -1; // index into the visible node list (keyboard nav)
  var drag = null; // { pre, moved, lastX, lastY, additive }
  var zoomPre = null; // pre-state of the in-flight wheel-zoom gesture
  var zoomTimer = null;

  // --- T3 proposal-flow state (the ONLY write surface of the viewer) --------
  // The prompt -> candidates -> decision loop talks exclusively to the bridge
  // write path (ADR 0005): POST /api/proposals creates a PENDING candidate and
  // POST /api/proposals/:id/decide records the human decision. Nothing here
  // mutates the scene or the store; the viewer stays read-only outside this
  // explicit flow.
  var currentSpaceId = null; // the loaded space — the proposal target
  var pendingCandidate = null; // { proposal_id, preview, record?, selectedVariantId? } — the candidate under review
  var proposalBusy = false; // a propose/decide request is in flight
  var scopePinned = null; // { id, title } — hand-anchored prompt scope (or null)
  // UX increment 3 (human-authored editing): the raw loaded scene JSON (the
  // inspector edit form pre-fills the comment body from it) and the node id
  // the open edit form belongs to (null = the form is closed).
  var loadedScene = null;
  var editFormFor = null;
  // T2 (fathom-ui-skeleton-view): the raw scene the UI skeleton canvas lays
  // out (read-only) and the UI view mode — a VIEW-ONLY state. "skeleton"
  // (default: wireframe, ignores visual_layer.ui_boxes) <-> "styled" (uses
  // the stored ui_boxes styles). Toggling only re-renders: the scene is never
  // written, so toggling back preserves the stored styles.
  var uiScene = null;
  var uiViewMode = UI.DEFAULT_MODE;
  // UX increment 1: the pending ledger records of the loaded space (GET
  // /api/proposals — read-only listing) and the ghost whose preview the
  // inspector shows (null when no ghost is selected).
  var pendingProposals = [];
  var ghostSelectedId = null;
  // UX increment 4 slice 2: the collaboration listing of the loaded space
  // ({ sessions, inbox } — null until fetched; the panel degrades to a hint
  // on error or when empty). Read-only: nothing here writes the board.
  var collabData = null;
  // ADR 0015: the session drafts of the inline→session promotion — view-only
  // state owned by the pure helpers in ui-view.mjs (createSessionDraft /
  // promoteSessionDraft). Nothing here writes the scene or the store.
  var sessionDrafts = [];
  // S4 (R4-unbounded-session-drafts): the session drafts are BOUNDED — an
  // explicit cap with deterministic eviction (the oldest drafts go first), so
  // a long keyboard session grows neither the array nor the harness panel
  // without bound. After an eviction the ids are re-indexed by position so
  // they stay unique and deterministic (createSessionDraft derives them by
  // position; a stale position would collide with a surviving draft's id).
  // S9 (R4-silent-draft-eviction): the eviction is NEVER silent —
  // boundedSessionDrafts reports how many oldest drafts it dropped and both
  // call sites surface it in the status line (draftEvictionNote).
  var SESSION_DRAFTS_MAX = 20;

  function boundedSessionDrafts(drafts) {
    if (drafts.length <= SESSION_DRAFTS_MAX) return { drafts: drafts, evicted: 0 };
    return {
      drafts: drafts.slice(drafts.length - SESSION_DRAFTS_MAX).map(function (d, i) {
        return Object.assign({}, d, { draft_id: "sdraft:" + (i + 1) });
      }),
      evicted: drafts.length - SESSION_DRAFTS_MAX,
    };
  }

  // The eviction note appended to the status line when drafts are dropped.
  function draftEvictionNote(evicted) {
    return evicted === 1
      ? "1 borrador más antiguo evictado (límite de " + SESSION_DRAFTS_MAX + " drafts)."
      : evicted + " borradores más antiguos evictados (límite de " + SESSION_DRAFTS_MAX + " drafts).";
  }

  function state() { return history.state; }
  function setStatus(text) { statusEl.textContent = text; }

  function showError(message) {
    err.style.display = "block";
    err.textContent = "FATHOM workspace error: " + message;
    setStatus("Error — see the message below the canvas.");
  }
  function clearError() {
    err.style.display = "none";
    err.textContent = "";
  }

  function setControlsEnabled(enabled) {
    filterInput.disabled = !enabled;
    btnSemantic.disabled = !enabled;
    // The UI view toggle only applies to scenes with ui_surfaces; the pure
    // helper applies the observable state (disabled, label, aria-pressed).
    UI.applyUiViewControls(btnUiMode, uiScene, uiViewMode, enabled);
    btnZoomIn.disabled = !enabled;
    btnZoomOut.disabled = !enabled;
    btnFit.disabled = !enabled;
    btnClear.disabled = !enabled;
    btnUndo.disabled = !enabled || !I.canUndo(history);
    btnRedo.disabled = !enabled || !I.canRedo(history);
    // T3: the prompt bar follows the scene-readiness of the other controls
    // (the voice entry stays disabled forever — voice is not wired here).
    pbInput.disabled = !enabled;
    pbSend.disabled = !enabled;
    pbHand.disabled = !enabled;
  }

  // --- history plumbing (view-state only; never scene state) ------------------

  // Wheel zooms coalesce into ONE history entry (350 ms idle window);
  // any other gesture flushes the pending zoom first.
  function flushZoom() {
    if (zoomTimer) { clearTimeout(zoomTimer); zoomTimer = null; }
    if (zoomPre && zoomPre !== history.state) {
      history = I.commit(history, history.state, zoomPre);
    }
    zoomPre = null;
  }

  function commitState(next) {
    flushZoom();
    history = I.commit(history, next);
    sync();
  }
  function ephemeralState(next) {
    history = I.setEphemeral(history, next);
    sync();
  }

  function currentVisible() { return model ? I.visibleNodes(model, state()) : []; }

  function clampFocus() {
    var vis = currentVisible();
    if (focusIndex >= vis.length) focusIndex = vis.length - 1;
  }

  function focusNode() {
    var vis = currentVisible();
    if (focusIndex < 0 || focusIndex >= vis.length) return null;
    return vis[focusIndex];
  }

  // The total fallback object for an id that is not in the model (or when no
  // model is loaded). Shared by byIdSafe() and the inspector's per-render map
  // so both keep the identical readout for a missing id.
  function fallbackNode(id) {
    return { id: id, kind: "node", title: id, key: "", tags: [] };
  }

  // The node-by-id lookup helper (S8), used by the status line and other
  // single-shot lookups; renderInspector() builds its own per-render Map for
  // O(nodes + edges). Total by design — when the id is not in the model (or
  // no model is loaded) it returns a fallback object instead of undefined.
  function byIdSafe(id) {
    if (!model) return fallbackNode(id);
    for (var i = 0; i < model.nodes.length; i += 1) {
      if (model.nodes[i].id === id) return model.nodes[i];
    }
    return fallbackNode(id);
  }

  function describe(node) {
    var type = node.tags && node.tags.length > 1 ? node.tags[1] : node.kind;
    return (node.key ? node.key + " — " : "") + node.title + " (" + type + ")";
  }

  // --- painting: view model -> drawScene -> overlays (DOM layer only) ---------

  function roundedRect(c, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  function ringFor(c, node, color, lineWidth, dashed) {
    c.save();
    c.strokeStyle = color;
    c.lineWidth = lineWidth;
    if (dashed) c.setLineDash([6, 5]);
    roundedRect(c, node.x - 4, node.y - 4, node.w + 8, node.h + 8,
      (node.shape === "ellipse" ? node.h / 2 : 10) + 4);
    c.stroke();
    c.restore();
  }

  function drawOverlays(c, visNodes, lineWidth) {
    var s = state();
    var focused = focusNode();
    for (var i = 0; i < visNodes.length; i += 1) {
      var n = visNodes[i];
      if (s.selection.indexOf(n.id) >= 0) {
        ringFor(c, n, R.PALETTE.cyan, lineWidth, false);
      }
      if (focused && focused.id === n.id) {
        ringFor(c, n, R.PALETTE.ink, lineWidth, true);
      }
    }
  }

  function viewModel() {
    var s = state();
    return {
      sceneId: model.sceneId,
      width: model.width,
      height: model.height,
      nodes: I.visibleNodes(model, s),
      edges: I.visibleEdges(model, s),
    };
  }

  // --- T2: the UI skeleton canvas (scenes with semantic_layer.ui_surfaces) ---
  //
  // The view state is pure (window.FathomUiView): hasUiSurfaces(scene) picks
  // the canvas, uiSkeletonView(scene, mode, layoutUiSkeleton) resolves the
  // model in the current view mode. The view mode is view-only — the renderer
  // reads the scene and never mutates it (stored ui_boxes styles survive the
  // toggle). Scenes without surfaces keep today's element canvas untouched.

  function uiSkeletonActive() {
    return UI.hasUiSurfaces(uiScene);
  }

  // Deterministic text fit for the skeleton rect: truncate by available
  // width (no DOM measuring — the canvas text stays deterministic).
  function skeletonText(text, width) {
    var value = typeof text === "string" ? text : "";
    var max = Math.max(1, Math.floor(width / 7));
    if (value.length <= max) return value;
    return value.slice(0, Math.max(0, max - 1)) + "…";
  }

  function drawUiSkeleton(c) {
    var view = UI.uiSkeletonView(uiScene, uiViewMode, R.layoutUiSkeleton);
    if (!view.active || !view.model) return false;
    var m = view.model;
    c.save();
    c.fillStyle = R.PALETTE.base;
    c.fillRect(0, 0, m.width, m.height);

    // Surface slots: dashed well + title header.
    for (var i = 0; i < m.surfaces.length; i += 1) {
      var s = m.surfaces[i];
      c.save();
      c.strokeStyle = R.PALETTE.grid;
      c.lineWidth = 1;
      c.setLineDash([6, 5]);
      roundedRect(c, s.x, s.y, s.w, s.h, 8);
      c.stroke();
      c.setLineDash([]);
      c.font = "600 11px ui-monospace, monospace";
      c.fillStyle = R.PALETTE.cyanDim;
      c.textAlign = "left";
      c.fillText(skeletonText(s.title || s.surface_id, s.w - 16), s.x + 8, s.y + 16);
      c.restore();
    }

    // Boxes: geometry + resolved visuals straight from the pure model
    // (wireframe defaults in skeleton mode, ui_boxes overrides in styled).
    for (var j = 0; j < m.boxes.length; j += 1) {
      var b = m.boxes[j];
      c.save();
      roundedRect(c, b.x, b.y, b.w, b.h, 6);
      c.fillStyle = b.fill;
      c.fill();
      c.strokeStyle = b.stroke;
      c.lineWidth = 1.5;
      c.stroke();
      if (b.role) {
        c.font = "600 9px ui-monospace, monospace";
        c.fillStyle = b.textColor;
        c.textAlign = "left";
        c.fillText(skeletonText(b.role, b.w - 12), b.x + 6, b.y + 13);
      }
      if (typeof b.label === "string" && b.label !== "") {
        c.font = "12px system-ui, sans-serif";
        c.fillStyle = b.textColor;
        c.textAlign = "center";
        c.fillText(skeletonText(b.label, b.w - 12), b.x + b.w / 2, b.y + b.h / 2 + 4);
      }
      c.restore();
    }

    // Legend: the active view mode (view state only, nothing stored).
    c.save();
    c.font = "600 11px ui-monospace, monospace";
    c.fillStyle = R.PALETTE.cyan;
    c.textAlign = "left";
    c.fillText("FATHOM · UI skeleton — " + UI.uiViewModeLabel(view.mode).toLowerCase(), 16, 24);
    c.font = "10px ui-monospace, monospace";
    c.fillStyle = R.PALETTE.muted;
    c.fillText(view.mode === UI.MODE_STYLED
      ? "estilo — visual_layer.ui_boxes (solo lectura; nada se escribe)"
      : "esqueleto — wireframe (ignora visual_layer.ui_boxes)", 16, 40);
    c.fillStyle = R.PALETTE.key;
    c.fillText(skeletonText(m.sceneId || "", 48 * 7), 16, m.height - 14);
    c.restore();

    c.restore();
    return true;
  }

  function draw() {
    if (!model) return;
    var dpr = window.devicePixelRatio || 1;
    var w = Math.max(1, wrap.clientWidth);
    var h = Math.max(1, wrap.clientHeight);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    viewSize = { width: w, height: h };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var vp = state().viewport;
    ctx.save();
    ctx.translate(vp.x, vp.y);
    ctx.scale(vp.scale, vp.scale);
    if (uiSkeletonActive()) {
      // Scenes with ui_surfaces render the UI skeleton model of the current
      // view mode (skeleton-only <-> styled); deterministic, never touches
      // the scene.
      drawUiSkeleton(ctx);
    } else {
      var vis = viewModel();
      R.drawScene(ctx, vis); // the pure renderer paints the view model
      drawOverlays(ctx, vis.nodes, 2 / vp.scale); // selection + focus rings
    }
    ctx.restore();
  }

  // --- inspector: semantic readout straight from the RenderModel ---------------

  function el(tag, className, text) {
    var e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  }

  function row(dl, label, value) {
    dl.appendChild(el("dt", null, label));
    dl.appendChild(el("dd", null, value));
  }

  // --- UX increment 1: pending ghosts + the inspector preview panel ------------
  //
  // The bridge ledger listing (GET /api/proposals?space_id=…) is READ-ONLY
  // (ADR 0005): ghosts render pending proposals on the canvas, clicking one
  // populates the review bar (pendingCandidate) and shows the record preview
  // in the inspector. Nothing here mutates the scene — decisions still flow
  // exclusively through decidePending/dismissPending (POST /decide).

  function pendingRecordById(id) {
    for (var i = 0; i < pendingProposals.length; i += 1) {
      if (pendingProposals[i].proposal_id === id) return pendingProposals[i];
    }
    return null;
  }

  function refreshPendingProposals() {
    if (!currentSpaceId) {
      pendingProposals = [];
      renderGhosts();
      return;
    }
    var spaceAtCall = currentSpaceId;
    fetch("/api/proposals?space_id=" + encodeURIComponent(spaceAtCall))
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (result) {
        if (spaceAtCall !== currentSpaceId) return; // the scene switched meanwhile
        if (!result.ok) {
          pendingProposals = [];
          renderGhosts();
          return;
        }
        var all = (result.body && result.body.proposals) || [];
        pendingProposals = all.filter(function (p) { return p.state === "pending"; });
        // Enrich the candidate under review with its ledger record (the
        // inspector preview panel reads payload/variants from it) and keep
        // the selected candidate in sync with the record's candidate set.
        if (pendingCandidate) {
          var rec = pendingRecordById(pendingCandidate.proposal_id);
          if (rec) pendingCandidate.record = rec;
          syncSelectedVariant();
        }
        if (ghostSelectedId && !pendingRecordById(ghostSelectedId)) ghostSelectedId = null;
        renderGhosts();
        renderInspector();
        renderVariantPicker();
      })
      .catch(function () {
        if (spaceAtCall !== currentSpaceId) return;
        pendingProposals = [];
        renderGhosts();
      });
  }

  function selectGhost(proposalId) {
    var rec = pendingRecordById(proposalId);
    if (!rec) return;
    pendingCandidate = { proposal_id: rec.proposal_id, preview: rec.preview, record: rec };
    syncSelectedVariant();
    ghostSelectedId = rec.proposal_id;
    renderReviewBar();
    renderGhosts();
    renderInspector();
    setStatus("Propuesta pendiente " + rec.proposal_id +
      " seleccionada — preview en el inspector; ⏎/⌘⏎ acepta, R rechaza, U descarta (ADR 0005).");
    refreshPaletteCommands();
  }

  function renderGhosts() {
    if (!ghostLayer) return;
    ghostLayer.textContent = "";
    for (var i = 0; i < pendingProposals.length; i += 1) {
      var rec = pendingProposals[i];
      var ghost = el("div", "ghost" + (rec.proposal_id === ghostSelectedId ? " selected" : ""));
      ghost.setAttribute("role", "button");
      ghost.setAttribute("tabindex", "0");
      ghost.setAttribute("aria-label", "Propuesta pendiente: " + rec.preview);
      ghost.appendChild(el("span", "chip gate", "PENDIENTE"));
      ghost.appendChild(el("span", "ghost-preview", rec.preview));
      ghost.addEventListener("click", (function (id) {
        return function () { selectGhost(id); };
      })(rec.proposal_id));
      ghost.addEventListener("keydown", (function (id) {
        return function (e) {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            selectGhost(id);
          }
        };
      })(rec.proposal_id));
      ghostLayer.appendChild(ghost);
    }
  }

  // The inspector preview panel: the ledger RECORD only (preview text +
  // payload summary + variant labels) — never a written scene (ADR 0005).
  function renderProposalPreview(rec) {
    inspectorBody.appendChild(el("h3", null, "Propuesta pendiente"));
    var dl = el("dl");
    row(dl, "proposal", rec.proposal_id);
    row(dl, "change_kind", rec.change_kind);
    row(dl, "origin", rec.origin);
    row(dl, "state", String(rec.state).toUpperCase());
    inspectorBody.appendChild(dl);
    inspectorBody.appendChild(el("p", "count", "preview"));
    inspectorBody.appendChild(el("p", "hint", rec.preview));
    if (rec.payload !== undefined) {
      inspectorBody.appendChild(el("p", "count", "payload"));
      var text = JSON.stringify(rec.payload);
      if (text.length > 240) text = text.slice(0, 240) + "…";
      inspectorBody.appendChild(el("p", "rel", text));
    }
    if (rec.variants && rec.variants.length > 0) {
      inspectorBody.appendChild(el("p", "count", "variantes"));
      var chips = el("div", "chips");
      for (var v = 0; v < rec.variants.length; v += 1) {
        chips.appendChild(el("span", "chip", rec.variants[v].label + " · " + rec.variants[v].variant_id));
      }
      inspectorBody.appendChild(chips);
    }
    inspectorBody.appendChild(el("p", "hint",
      "Preview de solo lectura (ADR 0005): la escena no se escribe. " +
      "Aceptar/Rechazar registran la decisión en el bridge; Deshacer descarta el preview."));
  }

  function renderInspector() {
    var s = state();
    inspectorBody.textContent = "";
    // UX increment 1: a selected ghost owns the inspector until it is
    // dismissed, decided, or a canvas node is selected.
    if (ghostSelectedId) {
      var ghostRec = pendingRecordById(ghostSelectedId);
      if (ghostRec) {
        renderProposalPreview(ghostRec);
        return;
      }
    }
    if (!model) {
      inspectorBody.appendChild(el("p", "hint",
        "Pick a space to load a live scene. The viewer is read-only: " +
        "nothing here mutates the scene or the store."));
      return;
    }
    if (s.selection.length === 0) {
      inspectorBody.appendChild(el("p", "hint",
        "Click a node, or focus the canvas and use arrow keys + Enter. " +
        "Shift-click adds to the selection."));
      return;
    }
    if (s.selection.length > 1) {
      inspectorBody.appendChild(el("p", "count", s.selection.length + " nodes selected"));
    }
    // S8/R3-INSPECTOR-LOOKUP-COMPLEXITY: build ONE id->node Map per render
    // (O(nodes)) and use it for the selected node and every rendered edge,
    // restoring O(nodes + edges) instead of a linear byIdSafe() scan per edge.
    // The fallback object keeps the readout total and is identical to what
    // byIdSafe() returns for a missing id (selection ids always come from
    // model nodes, so the fallback is the unreachable-but-safe branch).
    // R3-NULL-MODEL: derive the lists null-safely (missing model -> empty
    // lists) so a null model renders the fallback readout instead of throwing.
    // R3-DUPLICATE-ID-ORDER: first-wins on duplicate ids, matching the
    // baseline byIdSafe() linear scan.
    var nodes = (model && model.nodes) || [];
    var edges = (model && model.edges) || [];
    var nodeById = new Map();
    for (var m = 0; m < nodes.length; m += 1) {
      if (!nodeById.has(nodes[m].id)) nodeById.set(nodes[m].id, nodes[m]);
    }
    var node = nodeById.get(s.selection[s.selection.length - 1]) ||
      fallbackNode(s.selection[s.selection.length - 1]);

    inspectorBody.appendChild(el("h3", null, node.title));
    var dl = el("dl");
    row(dl, "key", node.key || "—");
    row(dl, "category", node.kind + (node.tags && node.tags[0] ? " · " + node.tags[0] : ""));
    row(dl, "semantic type", (node.tags && node.tags[1]) || "—");
    row(dl, "tone", node.tone === "amber" ? "amber — action / gate / crystal" :
      node.tone === "muted" ? "muted — decided / historical" : "cyan — data");
    if (node.kind === "proposal") {
      var st = "pending";
      for (var t = 0; t < node.tags.length; t += 1) {
        if (node.tags[t] === "pending" || node.tags[t] === "accepted" ||
            node.tags[t] === "modified" || node.tags[t] === "rejected") st = node.tags[t];
      }
      row(dl, "proposal state", st.toUpperCase());
    }
    inspectorBody.appendChild(dl);

    var chips = el("div", "chips");
    for (var c = 0; c < (node.tags || []).length; c += 1) {
      var isGate = node.kind === "proposal" && node.tags[c] === "pending";
      chips.appendChild(el("span", isGate ? "chip gate" : "chip", node.tags[c]));
    }
    inspectorBody.appendChild(chips);

    // UX increment 3 (human-authored editing): the selected element's edit
    // actions — propose an edit (change_kind `modify`: update label/type/
    // content) or a removal (change_kind `discard`) through the EXISTING
    // propose path. Never a direct scene write (ADR 0005): the action creates
    // a PENDING proposal the review bar previews and the human decides.
    // Proposal records are immutable (the core refuses patches on
    // agent_actions), so they get no edit actions.
    if (s.selection.length === 1 && node.kind !== "proposal" && currentSpaceId) {
      renderEditActions(node);
    }

    // Relations / edges touching this node, straight from the model.
    inspectorBody.appendChild(el("p", "count", "relations"));
    var touched = 0;
    for (var e2 = 0; e2 < edges.length; e2 += 1) {
      var edge = edges[e2];
      if (edge.source !== node.id && edge.target !== node.id) continue;
      touched += 1;
      var otherId = edge.source === node.id ? edge.target : edge.source;
      var other = nodeById.get(otherId) || fallbackNode(otherId);
      var dir = edge.source === node.id ? "→" : "←";
      var div = el("div", edge.tone === "amber" ? "rel crystal" : "rel");
      div.appendChild(el("span", "kind",
        edge.label + " · " + (edge.kind === "relation" ? "typed relation" : "edge") +
        " · " + (edge.tone === "amber" ? "crystallized" : edge.stroke === "dashed" ? "draft" : "free-form")));
      div.appendChild(document.createTextNode(
        dir + " " + other.title));
      inspectorBody.appendChild(div);
    }
    if (touched === 0) {
      inspectorBody.appendChild(el("p", "hint", "No relations touch this element."));
    }
  }

  // --- UX increment 3: the inspector edit/remove actions (human-authored
  // editing as proposals) ------------------------------------------------------
  //
  // "Editar" opens a small form (label / type / content — the content field
  // only for comments, the one category whose elements carry a body) and
  // proposes a `modify` change with the matching payload; "Eliminar" proposes
  // a `discard` change. Both submit through the existing POST /api/proposals
  // path and land in the review bar for preview + human approval (ADR 0005):
  // nothing here ever writes the scene directly.

  // The loaded scene element by id (the edit form pre-fills the comment body);
  // null when the raw scene is not loaded or the element is not in it.
  function findLoadedElement(id) {
    if (!loadedScene) return null;
    var layer = loadedScene.semantic_layer || {};
    var collections = ["nodes", "containers", "documents", "media", "comments"];
    for (var i = 0; i < collections.length; i += 1) {
      var list = layer[collections[i]] || [];
      for (var j = 0; j < list.length; j += 1) {
        if (list[j].id === id) return list[j];
      }
    }
    return null;
  }

  function renderEditActions(node) {
    var actions = el("div", "inspector-actions");
    var btnEdit = el("button", "btn-edit", "Editar");
    btnEdit.type = "button";
    btnEdit.disabled = proposalBusy;
    btnEdit.addEventListener("click", function () {
      editFormFor = node.id;
      renderInspector();
    });
    var btnRemove = el("button", "btn-remove", "Eliminar");
    btnRemove.type = "button";
    btnRemove.disabled = proposalBusy;
    btnRemove.addEventListener("click", function () {
      proposeRemove(node);
    });
    actions.appendChild(btnEdit);
    actions.appendChild(btnRemove);
    inspectorBody.appendChild(actions);
    if (editFormFor === node.id) {
      renderEditForm(node);
    }
  }

  function renderEditForm(node) {
    var category = (node.tags && node.tags[0]) || "";
    var currentType = (node.tags && node.tags[1]) || "";
    var existing = findLoadedElement(node.id);
    var existingBody = existing && typeof existing.body === "string" ? existing.body : "";
    var form = el("form", "edit-form");
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      submitEditForm(node, category, currentType, existingBody, titleInput, typeInput, bodyInput);
    });
    form.appendChild(el("label", null, "Etiqueta"));
    var titleInput = el("input");
    titleInput.type = "text";
    titleInput.value = node.title;
    form.appendChild(titleInput);
    form.appendChild(el("label", null, "Tipo"));
    var typeInput = el("input");
    typeInput.type = "text";
    typeInput.value = currentType;
    form.appendChild(typeInput);
    var bodyInput = null;
    if (category === "comments") {
      form.appendChild(el("label", null, "Contenido"));
      bodyInput = el("textarea");
      bodyInput.rows = 3;
      bodyInput.value = existingBody;
      form.appendChild(bodyInput);
    }
    var buttons = el("div", "edit-form-buttons");
    var submit = el("button", "btn-edit", "Proponer edición");
    submit.type = "submit";
    var cancel = el("button", null, "Cancelar");
    cancel.type = "button";
    cancel.addEventListener("click", function () {
      editFormFor = null;
      renderInspector();
    });
    buttons.appendChild(submit);
    buttons.appendChild(cancel);
    form.appendChild(buttons);
    inspectorBody.appendChild(form);
    titleInput.focus();
  }

  // Build the modify patch from the form fields: only the fields that changed
  // (and are non-empty) travel; an all-unchanged form proposes nothing.
  function submitEditForm(node, category, currentType, existingBody, titleInput, typeInput, bodyInput) {
    if (!model || !currentSpaceId || proposalBusy) return;
    var patch = {};
    var title = titleInput.value.trim();
    var type = typeInput.value.trim();
    if (title !== "" && title !== node.title) patch.title = title;
    if (type !== "" && type !== currentType) patch.semantic_type = type;
    if (category === "comments" && bodyInput !== null) {
      var body = bodyInput.value;
      if (body !== existingBody) patch.body = body;
    }
    if (Object.keys(patch).length === 0) {
      setStatus("Sin cambios — no se propone ninguna edición.");
      return;
    }
    proposeEdit(node, patch);
  }

  // The human-authored editing proposals (UX increment 3): the matching
  // change_kind (modify = update label/type/content, discard = remove) + the
  // target element id + payload, submitted through the existing propose path.
  // Preview + approval stay with the review bar (ADR 0005): the scene is
  // never written directly.
  function proposeEdit(node, patch) {
    if (!model || !currentSpaceId || proposalBusy) return;
    setProposalBusy(true);
    var preview = "Editar «" + node.title + "»";
    postJson("/api/proposals", {
      space_id: currentSpaceId,
      actor: "human:viewer",
      change_kind: "modify",
      target: node.id,
      payload: { element_id: node.id, patch: patch },
      preview: preview,
    })
      .then(function (result) {
        setProposalBusy(false);
        if (!result.ok) {
          setStatus("Propuesta de edición fallida — " + errorInfo(result) + ". La escena no se ha tocado.");
          return;
        }
        editFormFor = null;
        pendingCandidate = { proposal_id: result.body.proposal_id, preview: preview };
        renderReviewBar();
        // The new pending proposal appears as a ghost on the canvas (the
        // ledger listing is read-only; nothing is written).
        refreshPendingProposals();
        setStatus("Edición propuesta " + result.body.proposal_id +
          " — revisa y decide en la barra (⏎ acepta); nada se escribe en la escena (ADR 0005).");
        rbAccept.focus();
      })
      .catch(function (e) {
        setProposalBusy(false);
        setStatus("Propuesta de edición fallida — " + e.message + ".");
      });
  }

  function proposeRemove(node) {
    if (!model || !currentSpaceId || proposalBusy) return;
    setProposalBusy(true);
    var preview = "Eliminar «" + node.title + "»";
    postJson("/api/proposals", {
      space_id: currentSpaceId,
      actor: "human:viewer",
      change_kind: "discard",
      target: node.id,
      payload: { element_id: node.id },
      preview: preview,
    })
      .then(function (result) {
        setProposalBusy(false);
        if (!result.ok) {
          setStatus("Propuesta de eliminación fallida — " + errorInfo(result) + ". La escena no se ha tocado.");
          return;
        }
        editFormFor = null;
        pendingCandidate = { proposal_id: result.body.proposal_id, preview: preview };
        renderReviewBar();
        refreshPendingProposals();
        setStatus("Eliminación propuesta " + result.body.proposal_id +
          " — revisa y decide en la barra (⏎ acepta); nada se escribe en la escena (ADR 0005).");
        rbAccept.focus();
      })
      .catch(function (e) {
        setProposalBusy(false);
        setStatus("Propuesta de eliminación fallida — " + e.message + ".");
      });
  }

  function renderButtons() {
    btnSemantic.setAttribute("aria-pressed", state().showSemantic ? "true" : "false");
    // The UI skeleton view toggle: the pure helper applies the observable
    // control state (disabled, label, aria-pressed) from the view mode —
    // view-only state, never scene state.
    UI.applyUiViewControls(btnUiMode, uiScene, uiViewMode, !!model);
    var enabled = !!model;
    btnUndo.disabled = !enabled || !I.canUndo(history);
    btnRedo.disabled = !enabled || !I.canRedo(history);
  }

  function sync() {
    clampFocus();
    draw();
    renderInspector();
    renderButtons();
    updateScopeChip();
    refreshPaletteCommands();
  }

  // --- pointer: pan (drag background) + click select ---------------------------

  canvas.addEventListener("pointerdown", function (e) {
    if (!model || e.button !== 0) return;
    flushZoom();
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add("grabbing");
    drag = {
      pre: history.state,
      moved: false,
      lastX: e.clientX,
      lastY: e.clientY,
      additive: e.shiftKey,
    };
  });

  canvas.addEventListener("pointermove", function (e) {
    if (!drag || !model) return;
    if (!drag.moved) {
      var dx0 = e.clientX - drag.lastX;
      var dy0 = e.clientY - drag.lastY;
      if (Math.hypot(dx0, dy0) > 3) drag.moved = true;
    }
    if (drag.moved) {
      var dx = e.clientX - drag.lastX;
      var dy = e.clientY - drag.lastY;
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      history = I.setEphemeral(history,
        I.panState(history.state, dx, dy, model, viewSize));
      draw();
    }
  });

  function endDrag(e) {
    if (!drag || !model) return;
    canvas.classList.remove("grabbing");
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (!drag.moved) {
      if (uiSkeletonActive()) {
        // The UI skeleton canvas has no element nodes to hit-test: the click
        // only reports the view state (the scene is never written).
        setStatus("Vista de esqueleto UI (" + UI.uiViewModeLabel(uiViewMode) +
          ") — la selección de nodos pertenece al lienzo de elementos.");
        drag = null;
        sync();
        return;
      }
      // Click: select the topmost visible node under the pointer
      // (shift toggles add/remove; a miss clears the selection).
      var rect = canvas.getBoundingClientRect();
      var point = I.screenToModel(state().viewport,
        e.clientX - rect.left, e.clientY - rect.top);
      var next = I.selectAt(state(), model, point, { additive: drag.additive });
      history = I.commit(history, next);
      // UX increment 1: selecting a node hands the inspector back to the node
      // readout (the ghost preview stays one click away; the review bar keeps
      // the pending candidate until it is decided or dismissed).
      if (next.selection.length > 0) ghostSelectedId = null;
      if (next.selection.length > 0) {
        var vis = currentVisible();
        focusIndex = vis.map(function (n) { return n.id; })
          .indexOf(next.selection[next.selection.length - 1]);
        setStatus("Selected: " + describe(byIdSafe(next.selection[next.selection.length - 1])));
      } else {
        setStatus("Selection cleared.");
      }
    } else {
      // Pan gesture: one history entry from the pre-drag state.
      history = I.commit(history, history.state, drag.pre);
    }
    drag = null;
    sync();
  }
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  // --- wheel: zoom to cursor (coalesced into one history entry) ----------------

  canvas.addEventListener("wheel", function (e) {
    if (!model) return;
    e.preventDefault();
    var rect = canvas.getBoundingClientRect();
    var factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    var next = I.zoomToCursorState(state(), model, viewSize,
      e.clientX - rect.left, e.clientY - rect.top,
      state().viewport.scale * factor);
    if (!zoomPre) zoomPre = history.state;
    history = I.setEphemeral(history, next);
    if (zoomTimer) clearTimeout(zoomTimer);
    zoomTimer = setTimeout(function () { flushZoom(); sync(); }, 350);
    draw();
  }, { passive: false });

  // --- keyboard: focusable canvas, arrows over nodes, Enter/Escape --------------

  function focusStep(dir) {
    var vis = currentVisible();
    if (vis.length === 0) { focusIndex = -1; return; }
    if (focusIndex < 0) focusIndex = dir > 0 ? 0 : vis.length - 1;
    else focusIndex = (focusIndex + dir + vis.length) % vis.length;
    setStatus("Focused: " + describe(focusNode()) + " — Enter to select.");
    draw();
  }

  canvas.addEventListener("keydown", function (e) {
    if (!model) return;
    var s = state();
    // The UI skeleton canvas has no element nodes to focus/select: the
    // selection keys belong to the element canvas (zoom + undo still work).
    if (uiSkeletonActive() &&
        (e.key === "ArrowRight" || e.key === "ArrowDown" ||
         e.key === "ArrowLeft" || e.key === "ArrowUp" ||
         e.key === "Enter" || e.key === "Escape")) {
      return;
    }
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault(); focusStep(1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault(); focusStep(-1);
    } else if (e.key === "Enter") {
      var focused = focusNode();
      if (!focused) return;
      e.preventDefault();
      // ADR 0015 two-keystroke model: Enter on an ALREADY-SELECTED element
      // launches the primary action (a harness session draft); otherwise
      // Enter selects (shift+Enter stays additive — the previous behavior).
      var enterAction = UI.resolveEnterAction({
        sceneReady: !!model,
        hasSelection: s.selection.length > 0,
        focusedSelected: s.selection.indexOf(focused.id) >= 0,
        shiftKey: e.shiftKey,
      });
      if (enterAction.action === UI.ENTER_ACTION_PRIMARY) {
        launchSessionDraft(focused);
        return;
      }
      commitState(I.selectNode(s, focused.id, { additive: e.shiftKey }));
      setStatus(history.state.selection.indexOf(focused.id) >= 0
        ? "Selected: " + describe(focused)
        : "Removed from selection: " + describe(focused));
    } else if (e.key === "Escape") {
      e.preventDefault();
      commitState(I.clearSelection(s));
      setStatus("Selection cleared.");
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      commitState(I.zoomState(s, 1.2, model, viewSize));
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      commitState(I.zoomState(s, 1 / 1.2, model, viewSize));
    } else if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z" || e.key === "y" || e.key === "Y")) {
      e.preventDefault();
      var redo = e.key === "y" || e.key === "Y" || e.shiftKey;
      flushZoom();
      history = redo ? I.redo(history) : I.undo(history);
      setStatus(redo ? "Redone." : "Undone.");
      sync();
    }
    // Tab is NOT trapped: it leaves the canvas for the controls, as
    // standard keyboard access requires.
  });

  // --- toolbar controls (all view-state; none mutate the scene or store) --------

  filterInput.addEventListener("input", function () {
    if (!model) return;
    ephemeralState(I.setQuery(state(), filterInput.value));
    var vis = currentVisible();
    setStatus(vis.length === model.nodes.length
      ? "All " + vis.length + " nodes visible."
      : vis.length + " of " + model.nodes.length + " nodes match \u201C" + filterInput.value + "\u201D.");
  });

  btnSemantic.addEventListener("click", function () {
    if (!model) return;
    ephemeralState(I.toggleSemanticLayer(state()));
    setStatus(state().showSemantic
      ? "Semantic layer on — relations and edges visible."
      : "Semantic layer off — connections hidden.");
  });

  // T2: the UI skeleton view-mode toggle (Esqueleto <-> Estilo). View-only:
  // it changes uiViewMode and re-renders; the scene and its stored
  // visual_layer.ui_boxes styles are never written, so toggling back restores
  // the exact styled render.
  btnUiMode.addEventListener("click", function () {
    if (!model || !UI.uiViewControls(uiScene, uiViewMode).enabled) return;
    uiViewMode = UI.toggleUiViewMode(uiViewMode);
    sync();
    setStatus(UI.uiViewControls(uiScene, uiViewMode).status);
  });

  btnZoomIn.addEventListener("click", function () {
    if (model) commitState(I.zoomState(state(), 1.2, model, viewSize));
  });
  btnZoomOut.addEventListener("click", function () {
    if (model) commitState(I.zoomState(state(), 1 / 1.2, model, viewSize));
  });
  btnFit.addEventListener("click", function () {
    if (!model) return;
    commitState(I.fitToView(state(), model, viewSize));
    setStatus("Scene fitted to view.");
  });
  btnUndo.addEventListener("click", function () {
    flushZoom();
    history = I.undo(history);
    setStatus("Undone.");
    sync();
  });
  btnRedo.addEventListener("click", function () {
    flushZoom();
    history = I.redo(history);
    setStatus("Redone.");
    sync();
  });
  btnClear.addEventListener("click", function () {
    if (!model) return;
    commitState(I.clearSelection(state()));
    setStatus("Selection cleared.");
  });

  // --- T3: the prompt -> candidates -> decision loop (the write path) --------
  //
  // The ONLY write surface of the viewer (ADR 0005): submitting the embedded
  // prompt POSTs /api/proposals — the bridge creates a PENDING candidate
  // through the core proposeAction (record-only; the scene file is never
  // written) — and the review bar's Aceptar/Rechazar POST
  // /api/proposals/:id/decide to record the human decision through the core
  // decideProposal. Deshacer dismisses the preview without deciding (the
  // proposal stays pending in the bridge ledger). Two-keystroke accept: ⏎
  // proposes (the Aceptar button takes focus), ⏎/⌘⏎ accepts; R rejects and U
  // dismisses from anywhere outside a text field.

  function setFgButtonDisabled(btn, disabled) {
    // fg-button syncs its inner <button> from the host `disabled` attribute
    // (ui/components.js); the attribute is the component's public surface.
    if (disabled) btn.setAttribute("disabled", "");
    else btn.removeAttribute("disabled");
  }

  function setProposalBusy(busy) {
    proposalBusy = busy;
    var sceneReady = !!model;
    pbInput.disabled = busy || !sceneReady;
    pbSend.disabled = busy || !sceneReady;
    setFgButtonDisabled(rbAccept, busy || !pendingCandidate);
    setFgButtonDisabled(rbModify, busy || !pendingCandidate);
    setFgButtonDisabled(rbUndo, busy || !pendingCandidate);
    setFgButtonDisabled(rbReject, busy || !pendingCandidate);
  }

  function postJson(url, body) {
    return fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().then(function (parsed) {
        return { ok: res.ok, status: res.status, body: parsed };
      });
    });
  }

  function errorInfo(result) {
    var code = (result.body && result.body.error && result.body.error.code) || ("http_" + result.status);
    var message = (result.body && result.body.error && result.body.error.message) || "request failed";
    return code + ": " + message;
  }

  // The next stable key for a proposed node: the highest existing
  // <letters><digits> key + 1 (the core KEY_PATTERN is /^[A-Z]{1,2}[0-9]{1,4}$/),
  // or A1 when the scene carries none. Proposal payloads are record-only here,
  // so uniqueness against the loaded scene is the only constraint that matters.
  function nextKey() {
    var best = 0;
    var prefix = "A";
    var nodes = (model && model.nodes) || [];
    for (var i = 0; i < nodes.length; i += 1) {
      var m = /^[A-Z]{1,2}([0-9]{1,4})$/.exec(nodes[i].key || "");
      if (m) {
        var n = parseInt(m[1], 10);
        if (n > best) {
          best = n;
          prefix = m[0].slice(0, m[0].length - m[1].length);
        }
      }
    }
    return prefix + (best + 1);
  }

  // UX increment 3 (real create payload): the prompt text may carry an
  // optional `tipo:` prefix that selects the semantic_type (the rest is the
  // label); without the prefix the type stays `concept` (the increment 2
  // behavior). The full prompt text travels as the element's embedded prompt
  // (the schema's content carrier). The convention is documented in the
  // prompt-bar placeholder.
  function parsePrompt(text) {
    var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.+)$/.exec(text);
    if (m && m[2].trim() !== "") {
      return { type: m[1], label: m[2].trim() };
    }
    return { type: "concept", label: text };
  }

  // UX increment 2 (candidate sets): the prompt proposes WITH a candidate set
  // (2-5 variants, the core's grammar) so a proposal carries alternatives for
  // the human to pick from. Three deterministic candidates derived from the
  // prompt text; each variant carries its own create payload (a distinct
  // stable key, so the applied candidate never collides with the scene).
  // UX increment 3: the payload is a REAL create payload — the parsed label
  // (title), the parsed type (semantic_type) and the full prompt text as the
  // element's embedded prompt (content) — not just the hardcoded concept.
  function buildCandidateVariants(text, parsed) {
    var base = nextKey();
    var m = /^([A-Z]{1,2})([0-9]{1,4})$/.exec(base);
    var prefix = m[1];
    var num = parseInt(m[2], 10);
    var titles = [parsed.label, parsed.label + " — resumen", parsed.label + " — extendida"];
    var labels = ["A · concisa", "B · estándar", "C · extendida"];
    var variants = [];
    for (var i = 0; i < titles.length; i += 1) {
      variants.push({
        variant_id: "var:" + String.fromCharCode(97 + i),
        label: labels[i],
        payload: {
          category: "nodes",
          input: {
            semantic_type: parsed.type,
            title: titles[i],
            provenance: { kind: "agent", origin: "workspace-viewer" },
            key: prefix + (num + i),
            prompt: text,
          },
        },
      });
    }
    return variants;
  }

  // Keep the selected candidate in sync with the record's candidate set:
  // the first variant by default, the previous selection when it still exists.
  function syncSelectedVariant() {
    if (!pendingCandidate) return;
    var rec = pendingCandidate.record;
    var variants = rec && rec.variants;
    if (!variants || variants.length === 0) {
      pendingCandidate.selectedVariantId = null;
      return;
    }
    var known = false;
    for (var i = 0; i < variants.length; i += 1) {
      if (variants[i].variant_id === pendingCandidate.selectedVariantId) known = true;
    }
    if (!known) pendingCandidate.selectedVariantId = variants[0].variant_id;
  }

  // The CANDIDATE PICKER (UX increment 2): the review bar lists the proposal's
  // variants and selects one — the decision (⏎/⌘⏎, Modificar, Aceptar) carries
  // the selected variant_id. Read-only until decided: nothing is written to
  // the scene (ADR 0005).
  function renderVariantPicker() {
    if (!rbVariants) return;
    rbVariants.textContent = "";
    var rec = pendingCandidate && pendingCandidate.record;
    var variants = rec && rec.variants;
    if (!variants || variants.length === 0) {
      rbVariants.hidden = true;
      return;
    }
    rbVariants.hidden = false;
    for (var i = 0; i < variants.length; i += 1) {
      var variant = variants[i];
      var selected = variant.variant_id === pendingCandidate.selectedVariantId;
      var chip = el("button", "variant-chip" + (selected ? " selected" : ""), variant.label);
      chip.type = "button";
      chip.setAttribute("role", "radio");
      chip.setAttribute("aria-pressed", selected ? "true" : "false");
      chip.setAttribute("aria-label", "Candidata " + variant.label + " (" + variant.variant_id + ")");
      chip.disabled = proposalBusy;
      chip.addEventListener("click", (function (id) {
        return function () { selectVariant(id); };
      })(variant.variant_id));
      rbVariants.appendChild(chip);
    }
  }

  function selectVariant(variantId) {
    if (!pendingCandidate || proposalBusy) return;
    pendingCandidate.selectedVariantId = variantId;
    renderVariantPicker();
    var rec = pendingCandidate.record;
    var label = variantId;
    if (rec && rec.variants) {
      for (var i = 0; i < rec.variants.length; i += 1) {
        if (rec.variants[i].variant_id === variantId) label = rec.variants[i].label;
      }
    }
    setStatus("Candidata seleccionada: " + label +
      " — ⏎/⌘⏎ acepta con esta variante; nada se escribe en la escena (ADR 0005).");
  }

  function renderReviewBar() {
    if (!pendingCandidate) {
      reviewBar.hidden = true;
      rbMeta.textContent = "";
      renderVariantPicker();
      return;
    }
    reviewBar.hidden = false;
    rbMeta.textContent = "pendiente · " + pendingCandidate.preview;
    renderVariantPicker();
  }

  function clearPendingCandidate() {
    pendingCandidate = null;
    ghostSelectedId = null;
    renderReviewBar();
    renderInspector();
    refreshPaletteCommands();
  }

  // A scene load (success or failure) resets the proposal flow: the pending
  // candidate and the hand-anchored scope belong to the previous scene.
  function resetProposalFlow() {
    currentSpaceId = null;
    pendingCandidate = null;
    scopePinned = null;
    pendingProposals = [];
    ghostSelectedId = null;
    loadedScene = null;
    editFormFor = null;
    // T2: the UI skeleton scene + view mode belong to the previous scene; a
    // fresh scene always starts in the default skeleton-only mode.
    uiScene = null;
    uiViewMode = UI.DEFAULT_MODE;
    // ADR 0015: the session drafts belong to the previous scene.
    sessionDrafts = [];
    // UX increment 4 slice 2: the collaboration listing belongs to the
    // previous space — clear it with the rest of the flow state.
    collabData = null;
    renderReviewBar();
    renderGhosts();
    renderDrafts();
    renderCollaboration();
    setProposalBusy(false);
    updateScopeChip();
  }

  function submitPrompt() {
    if (!model || !currentSpaceId || proposalBusy) return;
    var text = pbInput.value.trim();
    if (text === "") {
      setStatus("Escribe un prompt primero — ⏎ propone una variante candidata.");
      pbInput.focus();
      return;
    }
    setProposalBusy(true);
    setStatus("Prompt enviado al write path — creando el conjunto de candidatas pendiente…");
    // UX increment 3: the create payload is real — the optional `tipo:`
    // prefix selects the semantic_type, the rest is the label, and the full
    // prompt text travels as the element's embedded prompt (content).
    var parsed = parsePrompt(text);
    postJson("/api/proposals", {
      space_id: currentSpaceId,
      actor: "agent:workspace-viewer",
      change_kind: "create",
      preview: text,
      // UX increment 2: the proposal carries a candidate set (2-5 variants,
      // the core's grammar) — the review bar becomes a candidate picker and
      // the decision selects one (selected_variant).
      variants: buildCandidateVariants(text, parsed),
    })
      .then(function (result) {
        if (!result.ok) {
          setProposalBusy(false);
          setStatus("Propuesta fallida — " + errorInfo(result) + ". La escena no se ha tocado.");
          return;
        }
        pendingCandidate = { proposal_id: result.body.proposal_id, preview: text };
        pbInput.value = "";
        setProposalBusy(false);
        renderReviewBar();
        // ADR 0015: the submitted prompt lands as an INLINE draft (the quick
        // draft above the prompt bar); P (or the ⌘K palette) promotes it to
        // the harness session panel. View-only — nothing is written.
        // S8 (R3-scope-null-draft-side-effect): draftScope() keeps the
        // baseline «sin alcance» text for the no-scope case — the structural
        // null of scopeTitle() stays strictly for the scope chip.
        var bounded = boundedSessionDrafts(UI.createSessionDraft(sessionDrafts, {
          scope: draftScope(),
          prompt: text,
          source: "prompt",
        }, UI.SESSION_STATE_INLINE));
        sessionDrafts = bounded.drafts;
        renderDrafts();
        // UX increment 1: the new pending proposal appears as a ghost on the
        // canvas (the ledger listing is read-only; nothing is written). The
        // listing enriches the candidate with its record (the variant set the
        // picker renders).
        refreshPendingProposals();
        // Two-keystroke accept: the Aceptar button takes focus, so the next ⏎
        // (or ⌘⏎ from anywhere) records the decision. Nothing is written to
        // the scene — the decision goes through the bridge write path only.
        var submitStatus = "Candidatas pendientes " + result.body.proposal_id +
          " — elige una variante en la barra y ⏎ o ⌘⏎ registra la decisión; nada se escribe en la escena (ADR 0005).";
        // S9 (R4-silent-draft-eviction): the eviction is surfaced, never silent.
        if (bounded.evicted > 0) submitStatus += " " + draftEvictionNote(bounded.evicted);
        setStatus(submitStatus);
        rbAccept.focus();
      })
      .catch(function (e) {
        setProposalBusy(false);
        setStatus("Propuesta fallida — " + e.message + ". ¿Sigue el bridge en marcha?");
      });
  }

  function decidePending(outcome, patch) {
    if (!pendingCandidate || proposalBusy) return;
    setProposalBusy(true);
    setStatus("Registrando la decisión (" + outcome + ") en el write path…");
    var body = { outcome: outcome, actor: "human:viewer" };
    // UX increment 2: the decision carries the selected candidate (required
    // for accepted/modified on a proposal with variants) and, for a modified
    // decision, the human patch merged over the proposal payload patch.
    if (pendingCandidate.selectedVariantId) body.selected_variant = pendingCandidate.selectedVariantId;
    if (patch !== undefined) body.patch = patch;
    postJson("/api/proposals/" + encodeURIComponent(pendingCandidate.proposal_id) + "/decide", body)
      .then(function (result) {
        if (!result.ok) {
          setProposalBusy(false);
          setStatus("Decisión fallida — " + errorInfo(result));
          return;
        }
        var label = outcome === "accepted" ? "aceptada" : outcome === "modified" ? "modificada" : "rechazada";
        setStatus("Propuesta " + label + " — decisión registrada en el bridge; la escena no se muta (ADR 0005).");
        clearPendingCandidate();
        // The decided proposal leaves the pending list: its ghost disappears.
        refreshPendingProposals();
        setProposalBusy(false);
      })
      .catch(function (e) {
        setProposalBusy(false);
        setStatus("Decisión fallida — " + e.message + ".");
      });
  }

  // UX increment 2 (modify): record a "modified" decision with a human patch
  // (JSON object) merged over the proposal payload patch by the core. The
  // patch is asked for as JSON (the workspace is a dev surface); an invalid
  // patch never reaches the write path.
  function modifyPending() {
    if (!pendingCandidate || proposalBusy) return;
    var raw = window.prompt(
      "Patch JSON para la decisión 'modified' (se fusiona sobre el payload de la propuesta):",
      '{"title": "nuevo título"}',
    );
    if (raw === null) return; // cancelled — nothing is decided
    var patch;
    try {
      patch = JSON.parse(raw);
    } catch (e) {
      setStatus("Patch inválido — " + e.message + ". No se registró ninguna decisión.");
      return;
    }
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
      setStatus("El patch debe ser un objeto JSON. No se registró ninguna decisión.");
      return;
    }
    decidePending("modified", patch);
  }

  // Deshacer: dismiss the preview WITHOUT deciding — the proposal stays
  // pending in the bridge ledger (record-only); nothing is written.
  function dismissPending() {
    if (!pendingCandidate || proposalBusy) return;
    clearPendingCandidate();
    setStatus("Preview descartado — la propuesta sigue pendiente en el ledger del bridge; nada se ha escrito (ADR 0005).");
  }

  // The prompt scope title (the hand-anchored node, the live selection, or
  // null when there is no scope) — the structural source for the scope chip;
  // the ADR 0015 session drafts consume it through draftScope() (S8), which
  // maps the null back to the baseline «sin alcance» text. The no-scope case
  // is STRUCTURAL (null), never the literal "sin alcance": a node titled
  // exactly "sin alcance" is valid scene input and must render as a selected
  // scope.
  function scopeTitle() {
    if (scopePinned) return scopePinned.title;
    var s = state();
    if (!model || s.selection.length === 0) return null;
    return s.selection.length === 1
      ? byIdSafe(s.selection[s.selection.length - 1]).title
      : s.selection.length + " nodos";
  }

  // S8 (R3-scope-null-draft-side-effect): the ADR 0015 session drafts keep
  // the BASELINE scope text — «sin alcance» when there is no scope. The
  // structural null of scopeTitle() is strictly for the scope chip
  // (updateScopeChip): it must not leak into the draft's `scope` field
  // (createSessionDraft would normalize the null to "", losing the baseline
  // text the harness row renders directly).
  function draftScope() {
    var title = scopeTitle();
    return title === null ? "sin alcance" : title;
  }

  // The prompt scope chip: the hand-anchored node when pinned, otherwise the
  // live canvas selection (the canvas-to-agent context of the artboards).
  function updateScopeChip() {
    pbHand.setAttribute("aria-pressed", scopePinned ? "true" : "false");
    var title = scopeTitle();
    if (title === null) {
      pbScope.textContent = "sin alcance";
      pbScope.className = "chip";
    } else {
      pbScope.textContent = "→ " + title;
      pbScope.className = "chip scope";
    }
  }

  pbInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      submitPrompt();
    }
  });
  pbSend.addEventListener("click", submitPrompt);

  pbHand.addEventListener("click", function () {
    if (!model) return;
    if (scopePinned) {
      scopePinned = null;
      setStatus("Alcance desanclado — el prompt sigue la selección del lienzo.");
    } else {
      var s = state();
      if (s.selection.length === 0) {
        setStatus("Selecciona un nodo en el lienzo para anclarlo como alcance del prompt.");
        return;
      }
      scopePinned = byIdSafe(s.selection[s.selection.length - 1]);
      setStatus("Alcance anclado: " + scopePinned.title + " — vuelve a pulsar la mano para desanclar.");
    }
    updateScopeChip();
  });

  rbAccept.addEventListener("click", function () { decidePending("accepted"); });
  rbModify.addEventListener("click", modifyPending);
  rbReject.addEventListener("click", function () { decidePending("rejected"); });
  rbUndo.addEventListener("click", dismissPending);

  // Two-keystroke decision shortcuts (design/fathom-prompt-flow/03). ⌘⏎/
  // Ctrl+⏎ accepts in the CAPTURE phase: the canvas handler treats a bare
  // Enter as "select the focused node", so the accept shortcut must win before
  // it reaches the canvas (plain Enter on the canvas keeps its existing
  // select behavior). R rejects / U dismisses in the bubble phase (the canvas
  // does not bind those keys). Both are guarded against typing and the palette.
  function shortcutTargetIsField(e) {
    var t = e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select" || (t && t.isContentEditable)) return true;
    return !!(palette && palette.hasAttribute("open"));
  }

  document.addEventListener("keydown", function (e) {
    if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter") return;
    if (proposalBusy || !pendingCandidate) return;
    if (shortcutTargetIsField(e)) return;
    e.preventDefault();
    e.stopPropagation();
    decidePending("accepted");
  }, true);

  document.addEventListener("keydown", function (e) {
    if (proposalBusy || !pendingCandidate) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (shortcutTargetIsField(e)) return;
    if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      decidePending("rejected");
    } else if (e.key === "u" || e.key === "U") {
      e.preventDefault();
      dismissPending();
    } else if (e.key === "m" || e.key === "M") {
      e.preventDefault();
      modifyPending();
    }
  });

  // --- ADR 0015 (T4/S5): the two-keystroke interaction contract -------------
  //
  // The ⌘K palette (fg-palette, ui/components.js) is the front door: its
  // command list comes from the pure commandCatalog (PRIMARY group first —
  // Enter launches the harness session on the selection; the SECONDARY group
  // is the ⌘K secondary-actions panel; then the read-only VIEW commands).
  // The `?` cheatsheet is the searchable discoverability surface (focus is
  // restored to the opener on close), and the session drafts carry the
  // inline→session promotion (a submitted prompt lands inline; P promotes it
  // to the harness session panel). All view-only: nothing here writes the
  // scene or the store — the only write path stays the proposal flow
  // (ADR 0005), and the harness sessions are client-side prototype drafts.

  // The most recent inline draft (the quick draft shown above the prompt
  // bar), or null when there is none.
  function latestInlineDraft() {
    for (var i = sessionDrafts.length - 1; i >= 0; i -= 1) {
      if (sessionDrafts[i].state === UI.SESSION_STATE_INLINE) return sessionDrafts[i];
    }
    return null;
  }

  // The inline draft chip (the most recent inline draft) + the harness
  // session panel (the launched/promoted drafts). View-only rendering.
  function renderDrafts() {
    var inline = latestInlineDraft();
    if (pbDraft) {
      if (inline) {
        pbDraft.hidden = false;
        pbDraft.textContent = "borrador inline · " +
          (inline.prompt || inline.scope || inline.draft_id) +
          " — P promociona a sesión";
      } else {
        pbDraft.hidden = true;
        pbDraft.textContent = "";
      }
    }
    if (harnessBody) {
      harnessBody.textContent = "";
      var sessions = sessionDrafts.filter(function (d) {
        return d.state === UI.SESSION_STATE_SESSION;
      });
      if (sessions.length === 0) {
        harnessBody.appendChild(el("p", "hint",
          "Sin sesiones de harness — ⏎ sobre una selección lanza una sesión (borrador de prototipo, ADR 0015); nada se escribe en la escena."));
      } else {
        for (var i = 0; i < sessions.length; i += 1) {
          var d = sessions[i];
          var div = el("div", "rel");
          div.appendChild(el("span", "kind",
            d.draft_id + " · " + (d.source === "enter" ? "⏎ acción primaria"
              : d.source === "prompt" ? "prompt promovible" : d.source)));
          div.appendChild(document.createTextNode(
            // S8 (R3-scope-null-draft-side-effect): the draft scope field is
            // the single source of truth — rendered directly, no masking
            // fallback (the fallback hid the structural-null leak: an empty
            // scope rendered as «sin alcance» while the field held "").
            d.scope + (d.prompt ? " — «" + d.prompt + "»" : "")));
          harnessBody.appendChild(div);
        }
      }
    }
    refreshPaletteCommands();
  }

  // The PRIMARY action of the two-keystroke model (ADR 0015): Enter on a
  // selected element launches a harness session. In this read-only viewer the
  // session is a client-side DRAFT in the harness panel — a view-state
  // operation, never a scene/store write (the only write path stays the
  // proposal flow, ADR 0005).
  function launchSessionDraft(node) {
    var bounded = boundedSessionDrafts(UI.createSessionDraft(sessionDrafts, {
      scope: describe(node),
      source: "enter",
    }, UI.SESSION_STATE_SESSION));
    sessionDrafts = bounded.drafts;
    renderDrafts();
    var launchStatus = "Sesión de harness (borrador) lanzada sobre «" + describe(node) +
      "» — prototipo de interacción (ADR 0015): nada se escribe en la escena.";
    // S9 (R4-silent-draft-eviction): the eviction is surfaced, never silent.
    if (bounded.evicted > 0) launchStatus += " " + draftEvictionNote(bounded.evicted);
    setStatus(launchStatus);
  }

  // The inline→session promotion (ADR 0015): P (or the palette) flips the
  // most recent inline draft to the harness session panel.
  function promoteInlineDraft() {
    var inline = latestInlineDraft();
    if (!inline) {
      setStatus("No hay borrador inline que promocionar — envía un prompt o lanza una sesión primero.");
      return;
    }
    sessionDrafts = UI.promoteSessionDraft(sessionDrafts, inline.draft_id);
    renderDrafts();
    setStatus("Borrador " + inline.draft_id + " promovido a sesión de harness — prototipo de interacción (ADR 0015); nada se escribe en la escena.");
  }

  // The secondary action "copiar contexto": the selection context as text —
  // the clipboard when the browser exposes it, the status line otherwise
  // (read-only either way; nothing is written).
  function copySelectionContext() {
    var s = state();
    if (!model || s.selection.length === 0) {
      setStatus("Selecciona un nodo para copiar su contexto.");
      return;
    }
    var lines = ["escena: " + (model.sceneId || currentSpaceId || "?")];
    for (var i = 0; i < s.selection.length; i += 1) {
      lines.push(describe(byIdSafe(s.selection[i])));
    }
    var text = lines.join("\n");
    var flat = text.replace(/\n/g, " · ");
    if (typeof navigator !== "undefined" && navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(function () {
        setStatus("Contexto copiado al portapapeles (" + s.selection.length + " nodo(s)).");
      }).catch(function () {
        setStatus("Contexto: " + flat + " — el portapapeles no está disponible.");
      });
    } else {
      setStatus("Contexto: " + flat + " — el portapapeles no está disponible en este entorno.");
    }
  }

  // --- ADR 0015: the searchable `?` cheatsheet -------------------------------
  //
  // The discoverability surface of the keyboard-first UI: `?` opens it, the
  // search input filters the pure cheatsheetEntries listing, Escape / the
  // close button close it and RESTORE focus to the opener (design gate), and
  // the visible focus ring comes from the shell's :focus-visible rules.

  var cheatsheetOpener = null;

  function cheatsheetOpen() {
    return !!(cheatsheet && !cheatsheet.hidden);
  }

  function renderCheatsheet(query) {
    if (!csList) return;
    csList.textContent = "";
    var entries = UI.searchCheatsheet(query);
    if (entries.length === 0) {
      csList.appendChild(el("li", "cs-empty", "Sin resultados"));
      return;
    }
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i];
      var li = el("li", "cs-entry");
      li.appendChild(el("kbd", "cs-keys", entry.keys));
      li.appendChild(el("span", "cs-label", entry.label));
      li.appendChild(el("span", "cs-group", entry.group));
      csList.appendChild(li);
    }
  }

  function openCheatsheet() {
    if (!cheatsheet || cheatsheetOpen()) return;
    cheatsheetOpener = document.activeElement;
    cheatsheet.hidden = false;
    if (csInput) {
      csInput.value = "";
      renderCheatsheet("");
      csInput.focus();
    }
  }

  function closeCheatsheet() {
    if (!cheatsheet || !cheatsheetOpen()) return;
    cheatsheet.hidden = true;
    // Design gate: focus is restored to the element that opened the cheatsheet.
    if (cheatsheetOpener && typeof cheatsheetOpener.focus === "function") {
      cheatsheetOpener.focus();
    }
    cheatsheetOpener = null;
  }

  if (csInput) {
    csInput.addEventListener("input", function () { renderCheatsheet(csInput.value); });
    csInput.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeCheatsheet();
      }
    });
  }
  if (csClose) {
    csClose.addEventListener("click", function () { closeCheatsheet(); });
  }

  // Escape closes the modal cheatsheet from ANY focus while it is open (the
  // search input is not the only focusable surface: clicking a listed row,
  // or the palette's opener-restore after running the cheatsheet command,
  // leaves the input). Capture phase so the close wins over the canvas's
  // Escape (clear selection) while the modal owns the key; closeCheatsheet
  // restores focus to the opener (design gate).
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (!cheatsheetOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    closeCheatsheet();
  }, true);

  // `?` toggles the searchable cheatsheet (outside text fields and while the
  // palette owns the keyboard).
  document.addEventListener("keydown", function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "?") return;
    if (shortcutTargetIsField(e)) return;
    e.preventDefault();
    if (cheatsheetOpen()) closeCheatsheet();
    else openCheatsheet();
  });

  // P promotes the inline draft to the harness session panel — the promotion
  // shortcut of the inline→session contract (ADR 0015).
  document.addEventListener("keydown", function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "p" && e.key !== "P") return;
    if (shortcutTargetIsField(e)) return;
    if (cheatsheetOpen()) return;
    e.preventDefault();
    promoteInlineDraft();
  });

  // --- ADR 0015: the ⌘K palette front door (catalog-driven) ------------------
  //
  // The palette commands come from the pure commandCatalog (primary first —
  // the front door), refreshed on every state change; the runners guard the
  // context-disabled commands with a guiding status (the palette component
  // has no disabled state).

  function runPaletteCommand(id) {
    var s = state();
    switch (id) {
      case "session":
        if (!model || s.selection.length === 0) {
          setStatus("Selecciona un nodo primero — la acción primaria (⏎) lanza la sesión sobre la selección.");
          return;
        }
        launchSessionDraft(byIdSafe(s.selection[s.selection.length - 1]));
        break;
      case "promote":
        promoteInlineDraft();
        break;
      case "prompt":
        if (!model) { setStatus("Carga un espacio primero — la paleta propone sobre la escena cargada."); return; }
        pbInput.focus();
        break;
      case "context":
        copySelectionContext();
        break;
      case "accept":
        if (!pendingCandidate) { setStatus("No hay propuesta pendiente que aceptar."); return; }
        decidePending("accepted");
        break;
      case "modify":
        if (!pendingCandidate) { setStatus("No hay propuesta pendiente que modificar."); return; }
        modifyPending();
        break;
      case "reject":
        if (!pendingCandidate) { setStatus("No hay propuesta pendiente que rechazar."); return; }
        decidePending("rejected");
        break;
      case "dismiss":
        if (!pendingCandidate) { setStatus("No hay preview pendiente que deshacer."); return; }
        dismissPending();
        break;
      case "fit":
        btnFit.click();
        break;
      case "semantic":
        btnSemantic.click();
        break;
      case "clear":
        btnClear.click();
        break;
      case "cheatsheet":
        openCheatsheet();
        // The fg-palette component refocuses its opener right after running
        // a command (close() restores focus — ui/components.js), which would
        // steal focus from the cheatsheet's search input; re-focus it once
        // the palette has closed (deferred past the synchronous close).
        if (csInput) {
          Promise.resolve().then(function () {
            if (cheatsheetOpen()) csInput.focus();
          });
        }
        break;
    }
  }

  function refreshPaletteCommands() {
    if (!palette) return;
    var s = state();
    var catalog = UI.commandCatalog({
      sceneReady: !!model,
      hasSelection: s.selection.length > 0,
      pendingCandidate: !!pendingCandidate,
      inlineDraft: !!latestInlineDraft(),
    });
    palette.commands = catalog.map(function (cmd) {
      return {
        id: cmd.id,
        label: cmd.label,
        shortcut: cmd.shortcut,
        keywords: cmd.keywords,
        run: function () { runPaletteCommand(cmd.id); },
      };
    });
  }

  // --- UX increment 4 slice 2: the read-only collaboration panel ---------------
  //
  // The loaded space's agent sessions (GET /api/sessions) and decision-queue
  // items (GET /api/inbox) — the core's board/inbox read surface through the
  // bridge, fetched on space load. Pure listing (ADR 0005): nothing here
  // writes the board or the scenes; an error or an empty listing degrades to
  // a hint, never a crash.

  function renderCollaboration() {
    if (!collabBody) return;
    collabBody.textContent = "";
    if (!currentSpaceId) {
      collabBody.appendChild(el("p", "hint",
        "Carga un espacio para ver el estado de colaboración: sesiones de agentes y cola de decisión (solo lectura)."));
      return;
    }
    if (!collabData) {
      collabBody.appendChild(el("p", "hint", "Cargando estado de colaboración…"));
      return;
    }
    var sessions = collabData.sessions || [];
    var inbox = collabData.inbox || { items: [], totals: null };
    var items = inbox.items || [];
    var totals = inbox.totals;
    if (sessions.length === 0 && items.length === 0) {
      collabBody.appendChild(el("p", "hint",
        "Sin sesiones de agente ni elementos pendientes en la cola de decisión para este espacio."));
      return;
    }
    collabBody.appendChild(el("p", "count", "sesiones (" + sessions.length + ")"));
    if (sessions.length === 0) {
      collabBody.appendChild(el("p", "hint", "Ninguna sesión para este espacio."));
    }
    for (var i = 0; i < sessions.length; i += 1) {
      var s = sessions[i];
      var div = el("div", "rel");
      div.appendChild(el("span", "kind",
        String(s.state).toUpperCase() + " · " + (s.harness_adapter_id || "—")));
      div.appendChild(document.createTextNode(
        (s.goal ? s.goal : s.session_id) + (s.session_id ? " · " + s.session_id : "")));
      if (s.open_question) {
        div.appendChild(el("span", "kind", "pregunta abierta"));
        div.appendChild(document.createTextNode(s.open_question.prompt));
      }
      collabBody.appendChild(div);
    }
    collabBody.appendChild(el("p", "count", "cola de decisión (" + items.length + ")"));
    if (totals) {
      collabBody.appendChild(el("p", "hint",
        "pendientes: " + totals.total + " — propuestas " + totals.proposals +
        " · preguntas " + totals.questions + " · resultados " + totals.results +
        " · eventos " + totals.events));
    }
    for (var j = 0; j < items.length; j += 1) {
      var item = items[j];
      var rowDiv = el("div", "rel");
      rowDiv.appendChild(el("span", "kind", item.kind + " · " + (item.origin || "—")));
      rowDiv.appendChild(document.createTextNode(item.preview + " · " + item.id));
      collabBody.appendChild(rowDiv);
    }
    collabBody.appendChild(el("p", "hint",
      "Visibilidad de solo lectura (ADR 0005): nada de esto escribe el board ni las escenas."));
  }

  function refreshCollaboration() {
    if (!collabBody) return;
    if (!currentSpaceId) {
      collabData = null;
      renderCollaboration();
      return;
    }
    var spaceAtCall = currentSpaceId;
    collabData = null;
    renderCollaboration();
    var spaceQuery = "/api/sessions?space_id=" + encodeURIComponent(spaceAtCall);
    var inboxQuery = "/api/inbox?space_id=" + encodeURIComponent(spaceAtCall);
    Promise.all([
      fetch(spaceQuery).then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, body: body }; });
      }),
      fetch(inboxQuery).then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, body: body }; });
      }),
    ])
      .then(function (results) {
        if (spaceAtCall !== currentSpaceId) return; // the scene switched meanwhile
        var sessionsRes = results[0];
        var inboxRes = results[1];
        collabData = {
          sessions: (sessionsRes.ok && sessionsRes.body && sessionsRes.body.sessions) || [],
          inbox: (inboxRes.ok && inboxRes.body) || { items: [], totals: null },
        };
        renderCollaboration();
      })
      .catch(function () {
        if (spaceAtCall !== currentSpaceId) return;
        // Degrade gracefully: an unreachable bridge or a failed fetch lists
        // empty (the panel's hint), never a crash.
        collabData = { sessions: [], inbox: { items: [], totals: null } };
        renderCollaboration();
      });
  }

  // --- bridge: spaces picker + scene loading (read-only fetches) ---------------

  function loadScene(spaceId) {
    fetch("/api/scenes/" + encodeURIComponent(spaceId))
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (result) {
        if (!result.ok) {
          var code = (result.body && result.body.error && result.body.error.code) || ("http_" + result.status);
          var message = (result.body && result.body.error && result.body.error.message) || "scene fetch failed";
          model = null;
          setControlsEnabled(false);
          resetProposalFlow();
          showError(code + ": " + message);
          return;
        }
        clearError();
        // The contract: scene JSON -> pure layout -> RenderModel -> paint.
        model = R.layoutScene(result.body);
        // UX increment 3: keep the raw scene JSON so the inspector edit form
        // can pre-fill the comment body (the RenderModel carries no body).
        loadedScene = result.body;
        // A fresh scene resets the proposal flow (the pending candidate and
        // the hand-anchored scope belong to the previous scene).
        resetProposalFlow();
        // T2: the raw scene JSON the UI skeleton view lays out (read-only) —
        // the default skeleton-only mode restarts per scene.
        uiScene = result.body;
        uiViewMode = UI.DEFAULT_MODE;
        currentSpaceId = spaceId;
        // UX increment 1: fetch the pending ledger listing so the space's
        // pending proposals render as ghosts on the canvas (read-only).
        refreshPendingProposals();
        // UX increment 4 slice 2: fetch the collaboration listing (sessions +
        // inbox) for the loaded space (read-only; degrades to a hint).
        refreshCollaboration();
        history = I.createHistory(I.createState());
        viewSize = { width: Math.max(1, wrap.clientWidth), height: Math.max(1, wrap.clientHeight) };
        focusIndex = -1;
        filterInput.value = "";
        // Fit the fresh scene, then announce.
        history = I.setEphemeral(history, I.fitToView(state(), model, viewSize));
        setControlsEnabled(true);
        sync();
        var vp0 = state().viewport;
        var fits = model.width * vp0.scale <= viewSize.width && model.height * vp0.scale <= viewSize.height;
        setStatus(spaceId + " — " + model.nodes.length + " nodes · " + model.edges.length + " edges · " +
          (uiSkeletonActive()
            ? "UI skeleton · vista " + UI.uiViewModeLabel(uiViewMode) +
              " (el botón Vista UI alterna Esqueleto ↔ Estilo; solo lectura)."
            : (fits
              ? "scene fitted — scroll to zoom in, then drag to pan; click to select."
              : "drag to pan, scroll to zoom, click to select.")));
        canvas.focus();
      })
      .catch(function (e) {
        model = null;
        setControlsEnabled(false);
        resetProposalFlow();
        showError("scene fetch failed for '" + spaceId + "' (" + e.message + "). Is the bridge running?");
      });
  }

  function loadSpaces() {
    fetch("/api/spaces")
      .then(function (res) {
        return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
      })
      .then(function (result) {
        if (!result.ok) {
          var code = (result.body && result.body.error && result.body.error.code) || ("http_" + result.status);
          var message = (result.body && result.body.error && result.body.error.message) || "spaces fetch failed";
          showError(code + ": " + message);
          return;
        }
        var spaces = (result.body && result.body.spaces) || [];
        picker.textContent = "";
        if (spaces.length === 0) {
          var none = document.createElement("option");
          none.value = "";
          none.textContent = "No spaces found";
          picker.appendChild(none);
          picker.disabled = true;
          setStatus("No spaces in the scenes dir — nothing to display.");
          return;
        }
        var placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.textContent = "Choose a space…";
        picker.appendChild(placeholder);
        for (var i = 0; i < spaces.length; i += 1) {
          var space = spaces[i];
          var option = document.createElement("option");
          option.value = space.space_id;
          var label = space.title || space.space_id;
          if (space.kind) label += " (" + space.kind + ")";
          option.textContent = label;
          picker.appendChild(option);
        }
        picker.disabled = false;
        clearError();
        setStatus(spaces.length + " space" + (spaces.length === 1 ? "" : "s") +
          " — pick one to load its live scene.");
        // Auto-load the first space so the canvas is never blank on a healthy bridge.
        picker.value = spaces[0].space_id;
        loadScene(spaces[0].space_id);
      })
      .catch(function (e) {
        showError("spaces fetch failed (" + e.message + "). Is the bridge running? " +
          "Start it with: core/node_modules/.bin/tsx workspace/server.mjs");
      });
  }

  picker.addEventListener("change", function () {
    if (picker.value) loadScene(picker.value);
  });

  // --- resize + boot -----------------------------------------------------------

  window.addEventListener("resize", function () {
    if (!model) return;
    // Re-clamp the viewport into the new viewport size (ephemeral;
    // a zero-delta pan is exactly clampViewport at the current state).
    ephemeralState(I.panState(state(), 0, 0, model, viewSize));
  });

  // ADR 0015: the interaction surfaces start closed/empty (the real DOM
  // carries the hidden attributes; this normalizes the boot state), and the
  // palette gets its catalog-driven commands before the first scene.
  if (cheatsheet) cheatsheet.hidden = true;
  if (pbDraft) pbDraft.hidden = true;
  refreshPaletteCommands();
  setControlsEnabled(false);
  loadSpaces();
})();