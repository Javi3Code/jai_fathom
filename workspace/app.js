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
  var btnZoomIn = document.getElementById("btn-zoom-in");
  var btnZoomOut = document.getElementById("btn-zoom-out");
  var btnFit = document.getElementById("btn-fit");
  var btnUndo = document.getElementById("btn-undo");
  var btnRedo = document.getElementById("btn-redo");
  var btnClear = document.getElementById("btn-clear");

  if (!window.FathomRender) {
    showError("render.js did not load (open the viewer through the workspace bridge).");
    return;
  }
  if (!window.FathomInteract) {
    showError("interact.js did not load (open the viewer through the workspace bridge).");
    return;
  }
  var R = window.FathomRender;
  var I = window.FathomInteract;
  var ctx = canvas.getContext("2d");

  // --- shell state ----------------------------------------------------------
  var model = null; // the RenderModel of the selected scene (null until loaded)
  var history = I.createHistory(I.createState()); // navigation + selection history
  var viewSize = { width: 1, height: 1 };
  var focusIndex = -1; // index into the visible node list (keyboard nav)
  var drag = null; // { pre, moved, lastX, lastY, additive }
  var zoomPre = null; // pre-state of the in-flight wheel-zoom gesture
  var zoomTimer = null;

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
    btnZoomIn.disabled = !enabled;
    btnZoomOut.disabled = !enabled;
    btnFit.disabled = !enabled;
    btnClear.disabled = !enabled;
    btnUndo.disabled = !enabled || !I.canUndo(history);
    btnRedo.disabled = !enabled || !I.canRedo(history);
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
    var vis = viewModel();
    R.drawScene(ctx, vis); // the pure renderer paints the view model
    drawOverlays(ctx, vis.nodes, 2 / vp.scale); // selection + focus rings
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

  function renderInspector() {
    var s = state();
    inspectorBody.textContent = "";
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

  function renderButtons() {
    btnSemantic.setAttribute("aria-pressed", state().showSemantic ? "true" : "false");
    var enabled = !!model;
    btnUndo.disabled = !enabled || !I.canUndo(history);
    btnRedo.disabled = !enabled || !I.canRedo(history);
  }

  function sync() {
    clampFocus();
    draw();
    renderInspector();
    renderButtons();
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
      // Click: select the topmost visible node under the pointer
      // (shift toggles add/remove; a miss clears the selection).
      var rect = canvas.getBoundingClientRect();
      var point = I.screenToModel(state().viewport,
        e.clientX - rect.left, e.clientY - rect.top);
      var next = I.selectAt(state(), model, point, { additive: drag.additive });
      history = I.commit(history, next);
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
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault(); focusStep(1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault(); focusStep(-1);
    } else if (e.key === "Enter") {
      var focused = focusNode();
      if (!focused) return;
      e.preventDefault();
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
          showError(code + ": " + message);
          return;
        }
        clearError();
        // The contract: scene JSON -> pure layout -> RenderModel -> paint.
        model = R.layoutScene(result.body);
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
          (fits
            ? "scene fitted — scroll to zoom in, then drag to pan; click to select."
            : "drag to pan, scroll to zoom, click to select."));
        canvas.focus();
      })
      .catch(function (e) {
        model = null;
        setControlsEnabled(false);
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

  setControlsEnabled(false);
  loadSpaces();
})();