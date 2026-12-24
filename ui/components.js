/* ==========================================================================
   FATHOM — Fathom Glass: core embeddable web-components (T2)
   Native custom elements, light DOM, consuming tokens.css + glass.css.
   Components: <fg-panel>, <fg-button>, <fg-palette>, <fg-review-bar>.
   No framework, no external resources. UI copy in Spanish; comments in English.
   ========================================================================== */

(function () {
  "use strict";

  /* ------------------------------------------------------------------
     Component styles (scoped by fg-* classes; colors/spacing/type come
     from tokens.css, material from glass.css). Injected once per document.
     ------------------------------------------------------------------ */
  var STYLE_ID = "fg-components-style";
  var STYLE_TEXT = [
    /* ---- fg-button variants ---- */
    ".fg-btn {",
    "  font: var(--type-label);",
    "  display: inline-flex; align-items: center; justify-content: center; gap: var(--space-2);",
    "  border-radius: var(--radius-sm);",
    "  padding: var(--space-2) var(--space-4);",
    "  cursor: pointer;",
    "  border: 1px solid transparent;",
    "  transition: background var(--motion-fast) var(--ease-standard),",
    "              box-shadow var(--motion-fast) var(--ease-standard),",
    "              border-color var(--motion-fast) var(--ease-standard);",
    "}",
    ".fg-btn:disabled { opacity: 0.5; cursor: not-allowed; }",
    /* primary: accent fill; fg-surface text keeps AA contrast in both themes */
    ".fg-btn--primary { background: var(--fg-accent); border-color: var(--fg-accent); color: var(--fg-surface); }",
    ".fg-btn--primary:hover:not(:disabled) { box-shadow: var(--elev-1); }",
    /* secondary: glass tint over the surface */
    ".fg-btn--secondary { background: var(--glass-tint); border-color: var(--fg-hairline); color: var(--fg-ink); }",
    ".fg-btn--secondary:hover:not(:disabled) { background: var(--glass-tint-strong); box-shadow: var(--elev-1); }",
    /* ghost: transparent until hover */
    ".fg-btn--ghost { background: transparent; border-color: transparent; color: var(--fg-ink); }",
    ".fg-btn--ghost:hover:not(:disabled) { background: var(--glass-tint); }",

    /* ---- fg-panel ---- */
    "fg-panel { display: block; }",
    "fg-panel > .fg-panel, fg-panel > .fg-glass { width: 100%; }",

    /* ---- fg-palette ---- */
    "fg-palette { display: inline-block; }",
    ".fg-palette__trigger {",
    "  display: inline-flex; align-items: center; gap: var(--space-2);",
    "  font: var(--type-label); color: var(--fg-muted);",
    "  background: var(--glass-tint); border: 1px solid var(--fg-hairline);",
    "  border-radius: 999px; padding: var(--space-2) var(--space-4);",
    "  cursor: pointer;",
    "}",
    ".fg-palette__trigger:hover { color: var(--fg-ink); }",
    ".fg-palette__overlay {",
    "  position: fixed; inset: 0; z-index: 50;",
    "  display: flex; align-items: flex-start; justify-content: center;",
    "  padding: 12vh var(--space-4) var(--space-4);",
    "  background: rgb(15 23 42 / 0.28);",
    "}",
    ".fg-palette__overlay[hidden] { display: none; }",
    ".fg-palette__dialog {",
    "  width: min(560px, 100%); padding: var(--space-3);",
    "  display: grid; gap: var(--space-2);",
    "}",
    ".fg-palette__head { display: flex; align-items: center; gap: var(--space-2); }",
    ".fg-palette__input {",
    "  flex: 1; font: var(--type-body); color: var(--fg-ink);",
    "  background: var(--glass-tint); border: 1px solid var(--fg-hairline);",
    "  border-radius: var(--radius-sm); padding: var(--space-2) var(--space-3);",
    "}",
    ".fg-palette__input::placeholder { color: var(--fg-faint); }",
    ".fg-palette__list {",
    "  list-style: none; margin: 0; padding: 0;",
    "  display: grid; gap: 2px; max-height: 320px; overflow-y: auto;",
    "}",
    ".fg-palette__option {",
    "  display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);",
    "  font: var(--type-label); color: var(--fg-ink);",
    "  border-radius: var(--radius-sm); padding: var(--space-2) var(--space-3);",
    "  cursor: pointer; text-align: left;",
    "}",
    ".fg-palette__option:hover, .fg-palette__option.is-active { background: var(--glass-tint-strong); }",
    ".fg-palette__kbd {",
    "  font-family: var(--font-mono); font-size: 11px; color: var(--fg-muted);",
    "  border: 1px solid var(--fg-hairline); border-bottom-width: 2px;",
    "  border-radius: 6px; padding: 1px 6px; background: var(--glass-tint);",
    "  white-space: nowrap;",
    "}",
    ".fg-palette__empty { font: var(--type-meta); color: var(--fg-muted); padding: var(--space-3); text-align: center; }",

    /* ---- fg-review-bar ---- */
    "fg-review-bar { display: block; }",
    ".fg-review {",
    "  display: flex; align-items: center; gap: var(--space-4);",
    "  padding: var(--space-2) var(--space-3); border-radius: 999px;",
    "}",
    ".fg-review__meta { font: var(--type-meta); color: var(--fg-muted); padding-left: var(--space-2); }",
    ".fg-review__actions { display: flex; gap: var(--space-2); }",
    ".fg-review .fg-btn { border-radius: 999px; }"
  ].join("\n");

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLE_TEXT;
    document.head.appendChild(style);
  }

  /* Guard against double-definition (script loaded twice, HMR, etc.). */
  function defineTag(name, ctor) {
    if (!customElements.get(name)) customElements.define(name, ctor);
  }

  /* Forward aria-* attributes (and role) from the host onto the inner surface. */
  function forwardAria(host, target) {
    if (host.hasAttribute("role")) target.setAttribute("role", host.getAttribute("role"));
    var i = 0;
    for (; i < host.attributes.length; i++) {
      var n = host.attributes[i].name;
      if (n.indexOf("aria-") === 0) target.setAttribute(n, host.getAttribute(n));
    }
  }

  /* ------------------------------------------------------------------
     <fg-panel> — clean floating panel (fg-panel) or glass surface
     (fg-glass fg-glass--adaptive) with slot-based content.
     Attributes: glass (use glass material), soft (softer blur, with glass).
     ------------------------------------------------------------------ */
  function FgPanel() { return Reflect.construct(HTMLElement, [], FgPanel); }
  FgPanel.prototype = Object.create(HTMLElement.prototype);
  FgPanel.prototype.constructor = FgPanel;
  FgPanel.prototype.connectedCallback = function () {
    if (this._rendered) return;
    this._rendered = true;
    ensureStyle();
    var surface = document.createElement("div");
    var cls = "fg-panel";
    if (this.hasAttribute("glass")) {
      cls = "fg-glass fg-glass--adaptive";
      if (this.hasAttribute("soft")) cls += " fg-glass--soft";
    }
    surface.className = cls;
    forwardAria(this, surface);
    surface.appendChild(document.createElement("slot"));
    this.appendChild(surface);
  };

  /* ------------------------------------------------------------------
     <fg-button> — accessible glass button wrapping a real <button>.
     Attributes: variant (primary|secondary|ghost), type, label, disabled.
     Native click passes through; call .focus() on the host to focus it.
     ------------------------------------------------------------------ */
  var BUTTON_VARIANTS = { primary: 1, secondary: 1, ghost: 1 };
  function FgButton() { return Reflect.construct(HTMLElement, [], FgButton); }
  FgButton.prototype = Object.create(HTMLElement.prototype);
  FgButton.prototype.constructor = FgButton;
  FgButton.prototype.connectedCallback = function () {
    if (this._rendered) return;
    this._rendered = true;
    ensureStyle();
    var self = this;
    var btn = document.createElement("button");
    var variant = this.getAttribute("variant");
    btn.className = "fg-btn fg-btn--" + (BUTTON_VARIANTS[variant] ? variant : "secondary");
    btn.classList.add("fg-focus");
    btn.type = this.getAttribute("type") || "button";
    if (this.hasAttribute("disabled")) btn.disabled = true;
    var label = this.getAttribute("label");
    if (label !== null) btn.textContent = label;
    else if (this.textContent.trim()) btn.textContent = this.textContent.trim();
    forwardAria(this, btn);
    this.textContent = "";
    this.appendChild(btn);
    this._btn = btn;
    /* Keep host `disabled` and `label` in sync with the inner button. */
    this._observer = new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        if (m.attributeName === "disabled") btn.disabled = self.hasAttribute("disabled");
        if (m.attributeName === "label") btn.textContent = self.getAttribute("label") || "";
      });
    });
    this._observer.observe(this, { attributes: true, attributeFilter: ["disabled", "label"] });
  };
  FgButton.prototype.disconnectedCallback = function () {
    if (this._observer) this._observer.disconnect();
  };
  FgButton.prototype.focus = function () {
    if (this._btn) this._btn.focus();
  };

  /* ------------------------------------------------------------------
     <fg-palette> — ⌘K command palette rendered as a glass surface.
     Opens on ⌘K/Ctrl+K or the trigger; Esc closes; ArrowUp/Down navigate;
     Enter runs; focus is trapped while open and restored on close.
     Commands: set via the `commands` property or the `commands` JSON
     attribute: [{ id, label, shortcut?, keywords?, run? }].
     Events: fg-open, fg-close, fg-command (detail: { id, label, command }).
     ------------------------------------------------------------------ */
  var PALETTE_UID = 0;
  function FgPalette() { return Reflect.construct(HTMLElement, [], FgPalette); }
  FgPalette.prototype = Object.create(HTMLElement.prototype);
  FgPalette.prototype.constructor = FgPalette;

  FgPalette.prototype.connectedCallback = function () {
    if (this._rendered) return;
    this._rendered = true;
    ensureStyle();
    var self = this;
    this._uid = "fg-palette-" + (++PALETTE_UID);
    this._commands = [];
    this._filtered = [];
    this._activeIndex = -1;
    this._opener = null;

    var attr = this.getAttribute("commands");
    if (attr) {
      try { this._commands = JSON.parse(attr); }
      catch (err) { console.warn("fg-palette: atributo `commands` no es JSON válido.", err); }
    }

    /* Trigger button (glass pill). */
    this._trigger = document.createElement("button");
    this._trigger.type = "button";
    this._trigger.className = "fg-palette__trigger fg-glass fg-focus";
    this._trigger.setAttribute("aria-haspopup", "dialog");
    this._trigger.setAttribute("aria-keyshortcuts", "Meta+k Control+k");
    var kbd = document.createElement("kbd");
    kbd.className = "fg-palette__kbd";
    kbd.textContent = "⌘K";
    var triggerLabel = document.createElement("span");
    triggerLabel.textContent = this.getAttribute("label") || "Buscar comando…";
    this._trigger.appendChild(kbd);
    this._trigger.appendChild(triggerLabel);
    this._trigger.addEventListener("click", function () { self.toggle(); });
    this.appendChild(this._trigger);

    /* Overlay + dialog. */
    this._overlay = document.createElement("div");
    this._overlay.className = "fg-palette__overlay";
    this._overlay.hidden = true;
    this._overlay.addEventListener("mousedown", function (e) {
      if (e.target === self._overlay) self.close(); /* backdrop click closes */
    });

    this._dialog = document.createElement("div");
    this._dialog.className = "fg-palette__dialog fg-glass fg-glass--adaptive";
    this._dialog.setAttribute("role", "dialog");
    this._dialog.setAttribute("aria-modal", "true");
    this._dialog.setAttribute("aria-label", this.getAttribute("dialog-label") || "Paleta de comandos");

    var head = document.createElement("div");
    head.className = "fg-palette__head";
    this._input = document.createElement("input");
    this._input.type = "text";
    this._input.className = "fg-palette__input fg-focus";
    this._input.placeholder = "Buscar herramienta, nodo o comando…";
    this._input.setAttribute("aria-label", "Filtrar comandos");
    this._input.setAttribute("aria-controls", this._uid + "-list");
    this._input.setAttribute("autocomplete", "off");
    this._input.setAttribute("spellcheck", "false");
    var closeBtn = document.createElement("fg-button");
    closeBtn.setAttribute("variant", "ghost");
    closeBtn.setAttribute("label", "Cerrar");
    closeBtn.addEventListener("click", function () { self.close(); });
    head.appendChild(this._input);
    head.appendChild(closeBtn);

    this._list = document.createElement("ul");
    this._list.className = "fg-palette__list";
    this._list.id = this._uid + "-list";
    this._list.setAttribute("role", "listbox");
    this._list.setAttribute("aria-label", "Comandos disponibles");

    this._dialog.appendChild(head);
    this._dialog.appendChild(this._list);
    this._overlay.appendChild(this._dialog);
    this.appendChild(this._overlay);

    /* Keyboard handling while open: Esc, Tab trap, arrows, Enter. */
    this._dialog.addEventListener("keydown", function (e) { self._onDialogKey(e); });

    /* Global ⌘K / Ctrl+K toggle. */
    this._onGlobalKey = function (e) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        self.toggle();
      }
    };
    document.addEventListener("keydown", this._onGlobalKey);
  };

  FgPalette.prototype.disconnectedCallback = function () {
    if (this._onGlobalKey) document.removeEventListener("keydown", this._onGlobalKey);
  };

  Object.defineProperty(FgPalette.prototype, "commands", {
    get: function () { return this._commands; },
    set: function (list) {
      this._commands = Array.isArray(list) ? list.slice() : [];
      if (this._rendered && this._list) this._renderList(this._input ? this._input.value : "");
    }
  });

  FgPalette.prototype._onDialogKey = function (e) {
    if (e.key === "Escape") {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key === "Tab") {
      /* Focus trap: cycle between the input and the close button. */
      var focusables = [this._input, this._dialog.querySelector("fg-button button")];
      var idx = focusables.indexOf(document.activeElement);
      e.preventDefault();
      var next = e.shiftKey ? idx - 1 : idx + 1;
      if (next < 0) next = focusables.length - 1;
      if (next >= focusables.length) next = 0;
      if (focusables[next]) focusables[next].focus();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      var dir = e.key === "ArrowDown" ? 1 : -1;
      var count = this._filtered.length;
      if (!count) return;
      var nextIndex = this._activeIndex + dir;
      if (nextIndex < 0) nextIndex = count - 1;
      if (nextIndex >= count) nextIndex = 0;
      this._setActive(nextIndex);
      return;
    }
    if (e.key === "Enter" && e.target === this._input) {
      e.preventDefault();
      this._runActive();
    }
  };

  FgPalette.prototype._renderList = function (query) {
    var self = this;
    var q = (query || "").trim().toLowerCase();
    this._filtered = this._commands.filter(function (c) {
      if (!q) return true;
      var hay = ((c.label || "") + " " + (c.keywords || "")).toLowerCase();
      return hay.indexOf(q) !== -1;
    });
    this._list.textContent = "";
    this._activeIndex = this._filtered.length ? 0 : -1;

    if (!this._filtered.length) {
      var empty = document.createElement("li");
      empty.className = "fg-palette__empty";
      empty.textContent = "Sin resultados";
      this._list.appendChild(empty);
      this._input.removeAttribute("aria-activedescendant");
      return;
    }

    this._filtered.forEach(function (cmd, i) {
      var li = document.createElement("li");
      li.className = "fg-palette__option";
      li.id = self._uid + "-opt-" + i;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", i === 0 ? "true" : "false");
      var label = document.createElement("span");
      label.textContent = cmd.label || cmd.id || "";
      li.appendChild(label);
      if (cmd.shortcut) {
        var kbd = document.createElement("kbd");
        kbd.className = "fg-palette__kbd";
        kbd.textContent = cmd.shortcut;
        li.appendChild(kbd);
      }
      li.addEventListener("click", function () { self._setActive(i); self._runActive(); });
      self._list.appendChild(li);
    });
    this._setActive(0);
  };

  FgPalette.prototype._setActive = function (index) {
    this._activeIndex = index;
    var options = this._list.querySelectorAll('[role="option"]');
    for (var i = 0; i < options.length; i++) {
      var active = i === index;
      options[i].classList.toggle("is-active", active);
      options[i].setAttribute("aria-selected", active ? "true" : "false");
    }
    if (options[index]) {
      this._input.setAttribute("aria-activedescendant", options[index].id);
      options[index].scrollIntoView({ block: "nearest" });
    } else {
      this._input.removeAttribute("aria-activedescendant");
    }
  };

  FgPalette.prototype._runActive = function () {
    var cmd = this._filtered[this._activeIndex];
    if (!cmd) return;
    this.dispatchEvent(new CustomEvent("fg-command", {
      bubbles: true,
      composed: true,
      detail: { id: cmd.id, label: cmd.label, command: cmd }
    }));
    if (typeof cmd.run === "function") cmd.run();
    this.close();
  };

  FgPalette.prototype.open = function () {
    if (!this._overlay || !this._overlay.hidden) return;
    this._opener = document.activeElement;
    this._overlay.hidden = false;
    this._input.value = "";
    this._renderList("");
    this._input.focus();
    this.setAttribute("open", "");
    this.dispatchEvent(new CustomEvent("fg-open", { bubbles: true, composed: true }));
  };

  FgPalette.prototype.close = function () {
    if (!this._overlay || this._overlay.hidden) return;
    this._overlay.hidden = true;
    this.removeAttribute("open");
    if (this._opener && typeof this._opener.focus === "function") this._opener.focus();
    this._opener = null;
    this.dispatchEvent(new CustomEvent("fg-close", { bubbles: true, composed: true }));
  };

  FgPalette.prototype.toggle = function () {
    if (this._overlay.hidden) this.open(); else this.close();
  };

  /* ------------------------------------------------------------------
     <fg-review-bar> — glass review bar (Deshacer / Conservar / Revisar).
     Attributes: meta (status text), label (nav aria-label).
     Events: fg-undo, fg-keep, fg-review (bubbling, composed).
     ------------------------------------------------------------------ */
  var REVIEW_ACTIONS = [
    { event: "fg-undo", label: "Deshacer", variant: "secondary" },
    { event: "fg-keep", label: "Conservar", variant: "secondary" },
    { event: "fg-review", label: "Revisar", variant: "primary" }
  ];
  function FgReviewBar() { return Reflect.construct(HTMLElement, [], FgReviewBar); }
  FgReviewBar.prototype = Object.create(HTMLElement.prototype);
  FgReviewBar.prototype.constructor = FgReviewBar;
  FgReviewBar.prototype.connectedCallback = function () {
    if (this._rendered) return;
    this._rendered = true;
    ensureStyle();
    var self = this;
    var nav = document.createElement("nav");
    nav.className = "fg-review fg-glass";
    nav.setAttribute("aria-label", this.getAttribute("label") || "Barra de revisión de cambios del agente");

    this._meta = document.createElement("span");
    this._meta.className = "fg-review__meta";
    this._meta.textContent = this.getAttribute("meta") || "";

    var actions = document.createElement("div");
    actions.className = "fg-review__actions";
    REVIEW_ACTIONS.forEach(function (def) {
      var btn = document.createElement("fg-button");
      btn.setAttribute("variant", def.variant);
      btn.setAttribute("label", def.label);
      btn.addEventListener("click", function () {
        self.dispatchEvent(new CustomEvent(def.event, { bubbles: true, composed: true }));
      });
      actions.appendChild(btn);
    });

    nav.appendChild(this._meta);
    nav.appendChild(actions);
    this.appendChild(nav);
  };
  Object.defineProperty(FgReviewBar.prototype, "meta", {
    get: function () { return this._meta ? this._meta.textContent : ""; },
    set: function (text) { if (this._meta) this._meta.textContent = text || ""; }
  });

  /* ---- Registration (guarded against double-definition) ---- */
  defineTag("fg-panel", FgPanel);
  defineTag("fg-button", FgButton);
  defineTag("fg-palette", FgPalette);
  defineTag("fg-review-bar", FgReviewBar);

  /* Debug/inspection hook (no module exports; script-tag usage). */
  window.FathomGlass = window.FathomGlass || {};
  window.FathomGlass.components = ["fg-panel", "fg-button", "fg-palette", "fg-review-bar"];
})();