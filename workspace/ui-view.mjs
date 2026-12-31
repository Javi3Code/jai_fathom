/**
 * FATHOM workspace — pure UI skeleton view state (odd/tasks/fathom-ui-skeleton-view.md T2, S3)
 * plus the two-keystroke interaction contract (odd/tasks/fathom-all-pending-closeout.md T4, S5;
 * docs/ai/adr/0015-command-palette-and-two-keystroke-model.md).
 *
 * The DOM-free half of the viewer's UI skeleton view: decides whether a scene
 * has UI surfaces at all, resolves the view mode ("skeleton" | "styled") and
 * builds the view through the renderer's pure model (FathomRender.layoutUiSkeleton).
 * The ADR 0015 half is the DOM-free state of the ⌘K front door / two-keystroke
 * model: resolveEnterAction (Enter = primary action on the selected element),
 * commandCatalog (the palette's context-aware command list, primary first),
 * cheatsheetEntries + searchCheatsheet (the searchable `?` cheatsheet) and the
 * session-draft helpers (createSessionDraft / promoteSessionDraft — the
 * inline→session promotion).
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

  // --- ADR 0015: the two-keystroke interaction contract (pure state) ---------
  //
  // The DOM-free half of the ⌘K front door / two-keystroke model / searchable
  // `?` cheatsheet / inline→session promotion (docs/ai/adr/0015):
  // resolveEnterAction resolves what Enter does on the canvas, commandCatalog
  // is the palette's context-aware command list (primary group first — the
  // front door), cheatsheetEntries + searchCheatsheet back the `?` cheatsheet,
  // and the session-draft helpers carry the inline→session promotion state.
  // All pure and total: the scene is never read or mutated here.

  /** The Enter resolutions of the two-keystroke model. */
  var ENTER_ACTION_PRIMARY = "primary"; // launch the primary action on the selected element
  var ENTER_ACTION_SELECT = "select"; // select the focused node (previous behavior)
  var ENTER_ACTION_NONE = "none"; // nothing happens (no scene loaded)

  /** The palette command groups, in front-door order. */
  var GROUP_PRIMARY = "primary"; // Enter — the primary action on the selection
  var GROUP_SECONDARY = "secondary"; // the ⌘K secondary-actions panel
  var GROUP_VIEW = "view"; // read-only view commands

  /** The session-draft states of the inline→session promotion. */
  var SESSION_STATE_INLINE = "inline"; // the quick draft, shown inline
  var SESSION_STATE_SESSION = "session"; // promoted to the harness session panel

  /**
   * resolveEnterAction — PURE: what Enter does on the canvas under the
   * two-keystroke model. `ctx` is
   *   { sceneReady, hasSelection, focusedSelected, shiftKey }.
   * Returns { action, reason }:
   *   - no scene            -> { action: "none", reason: "no-scene" }
   *   - shift+Enter         -> { action: "select", reason: "additive" } (previous behavior)
   *   - focused node already selected -> { action: "primary", reason: "selected-element" }
   *   - otherwise           -> { action: "select", reason: "selection" } (previous behavior)
   */
  function resolveEnterAction(ctx) {
    var c = ctx || {};
    if (!c.sceneReady) return { action: ENTER_ACTION_NONE, reason: "no-scene" };
    if (c.shiftKey) return { action: ENTER_ACTION_SELECT, reason: "additive" };
    if (c.hasSelection && c.focusedSelected) {
      return { action: ENTER_ACTION_PRIMARY, reason: "selected-element" };
    }
    return { action: ENTER_ACTION_SELECT, reason: "selection" };
  }

  /**
   * commandCatalog — PURE: the ⌘K palette's command descriptors for a viewer
   * context. `ctx` is
   *   { sceneReady, hasSelection, pendingCandidate, inlineDraft }.
   * Returns an ordered array of { id, group, label, shortcut?, keywords,
   * enabled } — the PRIMARY group first (the front door: Enter launches the
   * harness session on the selection), then the SECONDARY group (the ⌘K
   * secondary-actions panel), then the read-only VIEW commands. `enabled`
   * tracks the context (the app.js runner guards the disabled ones with a
   * guiding status). Deterministic and total: a missing context enables only
   * the cheatsheet.
   */
  function commandCatalog(ctx) {
    var c = ctx || {};
    var sceneReady = !!c.sceneReady;
    var hasSelection = !!c.hasSelection;
    var pending = !!c.pendingCandidate;
    var inline = !!c.inlineDraft;
    return [
      // primary — the front door (Enter on the selection).
      { id: "session", group: GROUP_PRIMARY,
        label: "Lanzar sesión de harness sobre la selección", shortcut: "⏎",
        keywords: "sesión harness primaria acción lanzar sesión",
        enabled: sceneReady && hasSelection },
      // secondary — the ⌘K secondary-actions panel.
      { id: "promote", group: GROUP_SECONDARY,
        label: "Promover el borrador inline a sesión de harness", shortcut: "P",
        keywords: "promover borrador inline sesión draft",
        enabled: inline },
      { id: "prompt", group: GROUP_SECONDARY,
        label: "Escribir un prompt (barra embebida)",
        keywords: "prompt proponer agente voz mano alternativas candidatas",
        enabled: sceneReady },
      { id: "context", group: GROUP_SECONDARY,
        label: "Copiar contexto de la selección",
        keywords: "copiar contexto selección portapapeles",
        enabled: sceneReady && hasSelection },
      { id: "accept", group: GROUP_SECONDARY,
        label: "Aceptar la propuesta pendiente", shortcut: "⌘⏎",
        keywords: "aceptar decidir propuesta variante candidata",
        enabled: pending },
      { id: "modify", group: GROUP_SECONDARY,
        label: "Modificar la propuesta pendiente (patch JSON)", shortcut: "M",
        keywords: "modificar patch decidir propuesta variante",
        enabled: pending },
      { id: "reject", group: GROUP_SECONDARY,
        label: "Rechazar la propuesta pendiente", shortcut: "R",
        keywords: "rechazar decidir propuesta",
        enabled: pending },
      { id: "dismiss", group: GROUP_SECONDARY,
        label: "Deshacer el preview pendiente", shortcut: "U",
        keywords: "deshacer preview descartar",
        enabled: pending },
      // view — the read-only view commands.
      { id: "fit", group: GROUP_VIEW,
        label: "Ajustar la escena a la vista",
        keywords: "fit ajustar vista zoom",
        enabled: sceneReady },
      { id: "semantic", group: GROUP_VIEW,
        label: "Alternar la capa semántica",
        keywords: "semantic capa relaciones",
        enabled: sceneReady },
      { id: "clear", group: GROUP_VIEW,
        label: "Limpiar la selección",
        keywords: "clear limpiar selección",
        enabled: sceneReady },
      { id: "cheatsheet", group: GROUP_VIEW,
        label: "Abrir el cheatsheet de atajos", shortcut: "?",
        keywords: "cheatsheet atajos ayuda teclado",
        enabled: true },
    ];
  }

  /**
   * cheatsheetEntries — PURE: the `?` cheatsheet listing (the discoverability
   * half of the keyboard-first UI). Each entry is { keys, label, group };
   * the keys are unique so the listing is searchable without duplicates.
   */
  function cheatsheetEntries() {
    return [
      { keys: "⏎", group: "lienzo",
        label: "Seleccionar el nodo enfocado — o lanzar la acción primaria (sesión de harness) si ya está seleccionado" },
      { keys: "⇧⏎", group: "lienzo",
        label: "Añadir o quitar el nodo enfocado de la selección" },
      { keys: "⌘K", group: "teclado",
        label: "Paleta de comandos — puerta de entrada y acciones secundarias" },
      { keys: "?", group: "teclado",
        label: "Abrir este cheatsheet buscable" },
      { keys: "Esc", group: "teclado",
        label: "Cerrar el panel abierto — o limpiar la selección en el lienzo" },
      { keys: "← ↑ → ↓", group: "lienzo",
        label: "Mover el foco entre nodos visibles" },
      { keys: "+ / −", group: "lienzo",
        label: "Zoom in / zoom out" },
      { keys: "⌘Z / ⇧⌘Z", group: "lienzo",
        label: "Deshacer / rehacer la navegación o la selección" },
      { keys: "⌘⏎", group: "propuestas",
        label: "Aceptar la propuesta pendiente" },
      { keys: "R / U / M", group: "propuestas",
        label: "Rechazar / deshacer el preview / modificar la propuesta pendiente" },
      { keys: "P", group: "propuestas",
        label: "Promover el borrador inline a sesión de harness" },
    ];
  }

  /**
   * searchCheatsheet — PURE: the cheatsheet filtered by a query (case-
   * insensitive substring over keys + label + group). Empty/blank/non-string
   * queries return the full listing (total); no match returns [].
   */
  function searchCheatsheet(query) {
    var entries = cheatsheetEntries();
    if (typeof query !== "string") return entries;
    var q = query.trim().toLowerCase();
    if (q === "") return entries;
    return entries.filter(function (entry) {
      return (entry.keys + " " + entry.label + " " + entry.group).toLowerCase().indexOf(q) !== -1;
    });
  }

  /**
   * createSessionDraft — PURE: append a session draft to the listing and
   * return a NEW array (the input is never mutated). `entry` is
   * { scope, source, prompt? }; `state` is "inline" (the quick draft shown
   * inline) or "session" (promoted / launched) — unknown states normalize to
   * "session". The draft_id is deterministic by position ("sdraft:N"); a
   * non-array listing is treated as empty (total).
   */
  function createSessionDraft(drafts, entry, state) {
    var list = Array.isArray(drafts) ? drafts : [];
    var e = entry && typeof entry === "object" ? entry : {};
    var draft = {
      draft_id: "sdraft:" + (list.length + 1),
      scope: typeof e.scope === "string" ? e.scope : "",
      source: typeof e.source === "string" ? e.source : "viewer",
      state: state === SESSION_STATE_INLINE ? SESSION_STATE_INLINE : SESSION_STATE_SESSION,
    };
    if (typeof e.prompt === "string") draft.prompt = e.prompt;
    return list.concat([draft]);
  }

  /**
   * promoteSessionDraft — PURE: flip the inline draft `draftId` to the
   * "session" state and return a NEW array (the input is never mutated).
   * Unknown ids and non-array listings are total (the listing comes back
   * unchanged); promoting an already-promoted draft is idempotent.
   */
  function promoteSessionDraft(drafts, draftId) {
    var list = Array.isArray(drafts) ? drafts : [];
    return list.map(function (draft) {
      if (draft && draft.draft_id === draftId && draft.state === SESSION_STATE_INLINE) {
        return Object.assign({}, draft, { state: SESSION_STATE_SESSION });
      }
      return draft;
    });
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
    // ADR 0015 — the two-keystroke interaction contract (pure state).
    ENTER_ACTION_PRIMARY: ENTER_ACTION_PRIMARY,
    ENTER_ACTION_SELECT: ENTER_ACTION_SELECT,
    ENTER_ACTION_NONE: ENTER_ACTION_NONE,
    GROUP_PRIMARY: GROUP_PRIMARY,
    GROUP_SECONDARY: GROUP_SECONDARY,
    GROUP_VIEW: GROUP_VIEW,
    SESSION_STATE_INLINE: SESSION_STATE_INLINE,
    SESSION_STATE_SESSION: SESSION_STATE_SESSION,
    resolveEnterAction: resolveEnterAction,
    commandCatalog: commandCatalog,
    cheatsheetEntries: cheatsheetEntries,
    searchCheatsheet: searchCheatsheet,
    createSessionDraft: createSessionDraft,
    promoteSessionDraft: promoteSessionDraft,
  };

  globalThis.FathomUiView = api;
})();
