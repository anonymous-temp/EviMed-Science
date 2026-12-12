/**
 * The frame's EviMed blue palette, brand field focus and the shell's font stack, laid
 * over the kernel's own theme through its documented override.
 *
 * Hidden knowledge, read off the pinned 0.1.5-rc.2 client (`dsh-client-ui-theme`
 * and every stylesheet that reads a `--dsw-*` token):
 *
 *  - `ctx.theme.overrideTokens(source, tokens)` stacks one layer per source and
 *    validates shape only (`{ light, dark }` strings), not names. `ui-layout`'s
 *    presenter writes the composed tokens as inline custom properties on
 *    `body`, so the layer beats every author rule of the token sheets, and the
 *    sheets' own derived tokens (`--dsw-specific-menu: var(--dsw-alias-bg-layer-3)`,
 *    `--dsw-font-markdown-*-font-family: var(--dsw-font-family)`) follow it.
 *  - The `--dsw-static-deepseek-*` ramp is the same in both schemes upstream; the
 *    alias layer picks different steps per scheme. Every alias that reads the
 *    ramp is set directly below, so what each ramp step still decides is only
 *    what reads it directly:
 *      500 — the 「思考中」 line (`ui-chat` turnStatus: base colour of a
 *            text-clipped gradient) and the code / HTML / Markdown file icons;
 *      200 — the moving band of that same gradient;
 *      450 — the "running" state dot and the Word file icon;
 *      50, 100, 400 — no direct reader left.
 *    (`--dsw-linear-gradient-think` is declared upstream and read by nothing.)
 *  - `--dsw-alias-brand-primary` is NOT an accent: it is the high-contrast
 *    neutral behind primary buttons and several focus rings (`#0f1115` light).
 *    Pointing it at a hue puts white text on a mid tone; it is left alone.
 *  - The send button's glyph is a hard-coded `#fff` on
 *    `--dsw-alias-button-info-fill`, so that fill must carry white in BOTH
 *    schemes — upstream's blue carried it at 4.23:1 (light) and 2.7:1 (dark).
 *    It is the brand's 600 step in both; the token build measures its contrast.
 *  - The layer is memory-only: the presenter re-applies the composed snapshot on
 *    every `theme/change`, and a layer lives exactly as long as the theme
 *    runtime that holds it. So the body registers it in an effect (released on
 *    unload), and puts it back if a change ever arrives without it.
 *  - The embedding page has no channel into the theme (no listener, no query,
 *    no storage key). The shell's light/dark/system choice therefore arrives as
 *    a bridge message (`evimed.runtime-ui.theme`) and is applied with
 *    a registered, page-local theme for the shell's resolved color scheme.
 *    The kernel persists its built-in theme ids through Host settings.
 *
 * Values are appendix D §7 of the 2026-09-18 review (§7.1 ramps, §7.3/§7.4 the
 * semantic layer, §7.5 the status dots, §7.6 the frame mapping, §6.3 the
 * working line), the same table the shell's tokens come from (C10). Where a
 * row is read differently from §7.6, the reason is beside it. Geometry (radii,
 * spacing) has no token family in the kernel; the little of it the shell body
 * touches lives in its stylesheet, pinned to the kernel version.
 *
 * @module @evimed/harness-port/runtime-ui-theme
 */

/**
 * Optional services only: `theme` is reached through `ctx.inject`.
 * @type {string[]}
 */
export const inject = [];

/** The override layer's identity: one layer per source. */
export const THEME_LAYER_SOURCE = '@evimed/dsh-socket';

/**
 * The override layer's table, as the build inlined it.
 *
 * The values are `@evimed/design-tokens` (`kernelThemeTokens`) — the one table the
 * shell's stylesheet and Tailwind theme are generated from — carried here as
 * data in the frame's vocabulary, because a body may import nothing. This
 * function is the read, not the decision: it used to be a second copy of the
 * ramp, and the shell and the frame drifted apart on three of its sixty rows.
 *
 * @param {any} [vocabulary] the frame kit's build-time table
 * @returns {Record<string, { light: string, dark: string }>}
 */
export function evimedThemeTokens(vocabulary) {
  const tokens = vocabulary && vocabulary.themeTokens;
  return tokens && typeof tokens === 'object' ? tokens : {};
}

/**
 * The `@font-face` rules the layer's font stack depends on, as the build
 * inlined them (tokens 2.1: "EviMed CJK Punct", Chinese quotes and ellipses
 * from the reader's own Chinese face). `--dsw-font-family` names the face
 * first; a document without the rule skips the name, and the frame is its own
 * document. Only `@font-face` rules over `local()` sources are accepted — the
 * frame fetches nothing on the vocabulary's say-so.
 *
 * @param {any} [vocabulary] the frame kit's build-time table
 * @returns {string}
 */
export function evimedFontFaces(vocabulary) {
  const css = vocabulary && vocabulary.fontFaces;
  if (typeof css !== 'string' || !css.trim()) return '';
  const rules = css.match(/@font-face\s*\{[^{}]*\}/g) ?? [];
  return rules.filter((rule) => !/url\(/i.test(rule)).join('\n');
}


/**
 * Owned field-only focus decoration in the optional theme body. The native
 * field's border and shadow remain its own, including validation errors. The
 * focus colour is the identity colour; with the theme body off or a kernel that does not
 * define it, the native primary text colour, and `Highlight` last, so the ring
 * is never an invalid (and so invisible) declaration.
 * Buttons and non-text input controls retain their native action focus.
 * @returns {string}
 */
export function fieldFocusStylesheet() {
  const fields = 'body :is(input:not([type]), input[type="text"], input[type="number"], input[type="date"], input[type="datetime-local"], input[type="month"], input[type="week"], input[type="time"], input[type="email"], input[type="search"], input[type="url"], input[type="tel"], input[type="password"], select, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]):focus-visible';
  return `${fields} {
  outline: 2px solid var(--dsw-specific-brand-ink, var(--dsw-alias-label-primary, Highlight)) !important;
  outline-offset: 2px !important;
}
@media (forced-colors: active) {
  ${fields} { outline-color: Highlight !important; }
}`;
}


/**
 * @param {any} ctx Native Cordis client context.
 * @param {any} [_config]
 * @param {any} target Browser global.
 * @param {(id: string) => any} [_require]
 * @param {any} [kit] The frame kit.
 */
export function apply(ctx, _config, target = globalThis, _require = undefined, kit = undefined) {
  if (!kit || !kit.ours) return;
  const tokens = evimedThemeTokens(kit.vocabulary);
  // The punctuation face first, so the stack the layer below names resolves
  // from the first paint. A `<style>` in the frame's head, the way the shell
  // body carries its stylesheet, removed with the body.
  const faces = evimedFontFaces(kit.vocabulary);
  const doc = target.document;
  if (faces && doc && typeof doc.createElement === 'function' && doc.head) {
    const style = doc.createElement('style');
    style.setAttribute('data-evimed-fonts', '');
    style.textContent = faces;
    doc.head.appendChild(style);
    ctx.effect(() => () => { style.remove(); }, 'evimed-theme: font faces');
  }
  const source = '@evimed/dsh-socket';
  const probe = '--dsw-static-deepseek-500';
  kit.withServices(['theme'], (/** @type {any} */ scope) => {
    const theme = scope.theme;
    scope.effect(() => {
      if (!doc?.head || typeof doc.createElement !== 'function') return;
      const style = doc.createElement('style');
      style.setAttribute('data-evimed-field-focus', '');
      style.textContent = fieldFocusStylesheet();
      doc.head.appendChild(style);
      return () => { style.remove(); };
    }, 'evimed-theme: field focus');
    /** @type {(() => void) | null} */
    let release = null;
    let live = true;
    let restored = 0;
    const layer = () => { release = theme.overrideTokens(source, tokens); };
    scope.effect(() => {
      layer();
      // Not live first: releasing the layer emits a change the watch below
      // must not answer by putting it back.
      return () => { live = false; release?.(); release = null; };
    }, 'evimed-theme: token layer');
    // A change that arrives without the layer — anything else overriding under
    // this source, or a restack that dropped it — gets it back. A bounded
    // number of times, so two layers that both insist cannot become a loop.
    scope.effect(() => scope.on('theme/change', (/** @type {any} */ snapshot) => {
      if (!live) return;
      const scheme = snapshot?.active?.colorScheme === 'dark' ? 'dark' : 'light';
      if (!tokens[probe] || snapshot?.active?.tokens?.[probe] === tokens[probe][scheme]) return;
      if (restored >= 5) return;
      restored++;
      layer();
    }), 'evimed-theme: layer watch');
    scope.effect(() => {
      /** @type {Map<string, () => void>} */
      const definitions = new Map();
      const follow = (/** @type {any} */ value) => {
        if (!['light', 'dark', 'system'].includes(value?.preference) || !['light', 'dark'].includes(value?.resolved)) return;
        const id = `evimed-shell-${value.resolved}`;
        try {
          if (!definitions.has(id)) definitions.set(id, theme.register({ id, colorScheme: value.resolved, tokens: {} }));
          theme.setTheme(id);
        } catch (error) { target.console?.warn?.('[evimed-theme] preference not applied:', error); }
      };
      const unsubscribe = kit.hub.on('theme', follow);
      follow(kit.hub.getState().theme);
      return () => {
        unsubscribe();
        for (const unregister of definitions.values()) unregister();
      };
    }, 'evimed-theme: shell preference');
  });
}

/** The body as the socket's build composes it. */
export const BODY = Object.freeze({ name: 'theme', inject, parts: Object.freeze([evimedThemeTokens, evimedFontFaces, fieldFocusStylesheet, apply]) });
