/**
 * FATHOM workspace — pure UI skeleton view state (odd/tasks/fathom-ui-skeleton-view.md T2, S3).
 *
 * The DOM-free half of the viewer's UI skeleton view: decides whether a scene
 * has UI surfaces at all, resolves the view mode ("skeleton" | "styled") and
 * builds the view through the renderer's pure model (FathomRender.layoutUiSkeleton).
 * The view mode is a VIEW-ONLY state: nothing here mutates the scene or its
 * stored visual_layer.ui_boxes style map — toggling back and forth preserves
 * the stored styles, because the scene is only ever read.
 *
 * Dual-loadable classic script (the renderer/render.js pattern): no ES module
 * syntax, so index.html can load it with a plain <script> tag (the bridge
 * serves it read-only), and Node tests import it as a side-effect module and
 * read globalThis.FathomUiView. No DOM, no timers, no randomness.
 *
 *   var UI = window.FathomUiView;                      // browser
 *   await import("./ui-view.mjs"); UI = globalThis.FathomUiView;  // Node
 */
(function () {
  "use strict";

  /** The two view modes the toolbar toggle switches between. */
  var MODE_SKELETON = "skeleton";
  var MODE_STYLED = "styled";

  /**
   * The default view mode: skeleton-only (wireframe; ignores ui_boxes). A
   * fresh scene always starts here.
   */
  var DEFAULT_MODE = MODE_SKELETON;

  /**
   * hasUiSurfaces — PURE: true when the scene carries a non-empty
   * semantic_layer.ui_surfaces collection (the scenes that get the UI skeleton
   * canvas; scenes without surfaces keep today's element canvas untouched).
   */
  function hasUiSurfaces(scene) {
    return !!(
      scene &&
      typeof scene === "object" &&
      scene.semantic_layer &&
      typeof scene.semantic_layer === "object" &&
      Array.isArray(scene.semantic_layer.ui_surfaces) &&
      scene.semantic_layer.ui_surfaces.length > 0
    );
  }

  /** normalizeUiViewMode — PURE: unknown modes fall back to skeleton-only. */
  function normalizeUiViewMode(mode) {
    return mode === MODE_STYLED ? MODE_STYLED : MODE_SKELETON;
  }

  /**
   * toggleUiViewMode — PURE: the next view mode of the toolbar toggle
   * (skeleton <-> styled). Deterministic: an unknown mode normalises to
   * skeleton first, so the toggle always lands on "styled".
   */
  function toggleUiViewMode(mode) {
    return normalizeUiViewMode(mode) === MODE_SKELETON ? MODE_STYLED : MODE_SKELETON;
  }

  /**
   * uiSkeletonView — PURE: resolve the UI skeleton view for a scene in a view
   * mode. `layout` is the renderer's pure layout function
   * (FathomRender.layoutUiSkeleton(scene, mode)). Returns
   *   { active: false, mode, model: null }  when the scene has no ui_surfaces
   *                                         (element canvas behaviour untouched),
   *   { active: true,  mode, model }        with the renderer's model in the
   *                                         requested view mode otherwise.
   * The scene is only read — never mutated, whichever mode is requested.
   */
  function uiSkeletonView(scene, mode, layout) {
    var resolved = normalizeUiViewMode(mode);
    if (!hasUiSurfaces(scene) || typeof layout !== "function") {
      return { active: false, mode: resolved, model: null };
    }
    return { active: true, mode: resolved, model: layout(scene, resolved) };
  }

  /** uiViewModeLabel — PURE: the human label of a view mode (Esqueleto / Estilo). */
  function uiViewModeLabel(mode) {
    return normalizeUiViewMode(mode) === MODE_STYLED ? "Estilo" : "Esqueleto";
  }

  var api = {
    MODE_SKELETON: MODE_SKELETON,
    MODE_STYLED: MODE_STYLED,
    DEFAULT_MODE: DEFAULT_MODE,
    hasUiSurfaces: hasUiSurfaces,
    normalizeUiViewMode: normalizeUiViewMode,
    toggleUiViewMode: toggleUiViewMode,
    uiSkeletonView: uiSkeletonView,
    uiViewModeLabel: uiViewModeLabel,
  };

  if (typeof module !== "undefined" && typeof module.exports !== "undefined") {
    module.exports = api;
  } else {
    globalThis.FathomUiView = api;
  }
})();
