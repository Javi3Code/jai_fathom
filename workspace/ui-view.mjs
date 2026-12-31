/**
 * FATHOM workspace — pure UI skeleton view state (odd/tasks/fathom-ui-skeleton-view.md T2, S3).
 *
 * The DOM-free half of the viewer's UI skeleton view: decides whether a scene
 * has UI surfaces at all, resolves the view mode ("skeleton" | "styled") and
 * builds the view through the renderer's pure model (FathomRender.layoutUiSkeleton).
 * The view mode is a VIEW-ONLY state: nothing here mutates the scene or its
 * stored visual_layer.ui_boxes style map — toggling back and forth preserves
 * the stored styles, because the scene is only ever read. The one function
 * that mutates anything is applyUiViewControls, and it mutates only the
 * received button's minimal interface (disabled, textContent, aria-pressed)
 * — never the scene.
 *
 * Classic browser script exposing the global `FathomUiView`: no CommonJS or
 * ES module export syntax, so index.html can load it with a plain <script>
 * tag (the bridge serves it read-only); Node tests execute the same classic
 * script with a side-effect import and read globalThis.FathomUiView. No DOM,
 * no timers, no randomness.
 *
 *   var UI = window.FathomUiView;                                  // browser
 *   await import("./ui-view.mjs"); var UI = globalThis.FathomUiView; // Node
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

  /**
   * uiViewControls — PURE: the user-facing state of the toolbar view-mode
   * control for a scene in a view mode. `enabled` is true only for scenes
   * with ui_surfaces; `label` is the button text; `pressed` is the
   * aria-pressed string; `status` is the toggle status line. The scene is
   * only read — never mutated.
   */
  function uiViewControls(scene, mode) {
    var resolved = normalizeUiViewMode(mode);
    var name = uiViewModeLabel(resolved);
    var styled = resolved === MODE_STYLED;
    return {
      enabled: hasUiSurfaces(scene),
      mode: resolved,
      label: "Vista UI: " + name,
      pressed: styled ? "true" : "false",
      status: "Vista UI: " + name +
        (styled
          ? " — usa visual_layer.ui_boxes (solo lectura; los estilos guardados no se tocan)."
          : " — esqueleto sin estilos (ignora visual_layer.ui_boxes)."),
    };
  }

  /**
   * applyUiViewControls — applies the observable view-control state to the
   * toolbar toggle through a MINIMAL element interface (`disabled`,
   * `textContent`, `setAttribute` — no DOM here: the browser passes the real
   * button, the tests pass a fake object). `sceneReady` is false until a
   * scene is loaded. Returns the controls state applied (uiViewControls), so
   * callers can read `status` without recomputing.
   *
   * NOT pure: this function MUTATES the received button's minimal interface
   * (`disabled`, `textContent`, `aria-pressed`) — that is its only job. The
   * scene argument is only read — never mutated. The button must carry
   * `setAttribute`: a missing button or one without a `setAttribute` method
   * fails loudly with an explicit TypeError BEFORE any mutation — no silent
   * no-op, no partial state (all-or-nothing).
   */
  function applyUiViewControls(button, scene, mode, sceneReady) {
    if (!button || typeof button.setAttribute !== "function") {
      throw new TypeError(
        "applyUiViewControls requires a button with a setAttribute method " +
        "(got " + (button === null ? "null" : typeof button) + ")"
      );
    }
    var controls = uiViewControls(scene, mode);
    button.disabled = !sceneReady || !controls.enabled;
    button.textContent = controls.label;
    button.setAttribute("aria-pressed", controls.pressed);
    return controls;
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
    uiViewControls: uiViewControls,
    applyUiViewControls: applyUiViewControls,
  };

  globalThis.FathomUiView = api;
})();
