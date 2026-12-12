/**
 * Astryx's public theme tokens, projected from the product table.
 *
 * The React consumer extends the installed Neutral theme with this map. This
 * module deliberately imports no component library: the Vue shell, the DSH
 * frame and exported artifacts must share values without acquiring React or
 * StyleX dependencies. Names were checked against Astryx Core 0.7.16's public
 * theme tokens; component-specific behavior remains upstream's.
 *
 * @module @evimed/design-tokens/astryx
 */
import { CONTROL_HEIGHTS, ELEVATION, FOCUS_RING, FONT_STACKS, FONT_WEIGHTS, MOTION, RADII, TYPE_SCALE, colorRole, rem, remLineHeight } from './index.mjs'

/**
 * @returns {Record<string, string | [string, string]>}
 */
export function astryxThemeTokens() {
  /** @param {string} name @returns {[string, string]} */
  const role = (name) => [colorRole(name, 'light'), colorRole(name, 'dark')]
  const roles = {
    '--color-background-body': 'bg',
    '--color-background-surface': 'surface',
    '--color-background-card': 'surface',
    '--color-background-popover': 'surface',
    '--color-background-muted': 'surface-1',
    '--color-neutral': 'surface-2',
    '--color-accent': 'accent',
    '--color-accent-muted': 'accent-soft',
    '--color-on-accent': 'accent-fg',
    '--color-text-accent': 'accent',
    '--color-icon-accent': 'accent',
    '--color-text-primary': 'text',
    '--color-text-secondary': 'text-2',
    '--color-text-disabled': 'text-graphic',
    '--color-icon-primary': 'text',
    '--color-icon-secondary': 'text-3',
    '--color-icon-disabled': 'text-graphic',
    '--color-border': 'border-hairline',
    '--color-border-emphasized': 'border-control',
    '--color-overlay': 'scrim',
    '--focus-outline-color': 'focus',
  }
  /** @type {Record<string, string | [string, string]>} */
  const tokens = Object.fromEntries(Object.entries(roles).map(([name, source]) => [name, role(source)]))
  // Strong status fills and their text remain clinical semantics, independent
  // from the brand action accent. Both on-fill and on-muted pairs are mapped.
  for (const [status, source] of Object.entries({ info: 'info', success: 'ok', warning: 'warn', error: 'danger' })) {
    tokens[`--color-${status}`] = role(source)
    tokens[`--color-${status}-muted`] = role(`${source}-soft`)
    tokens[`--color-on-${status}`] = role('accent-fg')
    tokens[`--color-on-${status}-muted`] = role(source)
    tokens[`--color-text-${status}`] = role(source)
    tokens[`--color-border-${status}`] = role(source)
  }
  Object.assign(tokens, {
    '--color-on-dark': colorRole('surface', 'light'),
    '--color-on-light': colorRole('text', 'light'),
    '--font-family-body': FONT_STACKS.sans,
    '--font-family-heading': FONT_STACKS.sans,
    '--font-family-code': FONT_STACKS.mono,
    '--font-weight-normal': String(FONT_WEIGHTS.regular),
    '--font-weight-medium': String(FONT_WEIGHTS.regular),
    '--font-weight-semibold': String(FONT_WEIGHTS.semibold),
    '--font-weight-bold': String(FONT_WEIGHTS.semibold),
    '--font-size-base': rem(TYPE_SCALE.ui.size),
    '--text-body-size': rem(TYPE_SCALE.ui.size),
    '--text-body-weight': String(FONT_WEIGHTS.regular),
    '--text-body-leading': remLineHeight(TYPE_SCALE.ui.lineHeight),
    '--text-label-size': rem(TYPE_SCALE.ui.size),
    '--text-label-weight': String(FONT_WEIGHTS.semibold),
    '--text-label-leading': remLineHeight(TYPE_SCALE.ui.lineHeight),
    '--text-supporting-size': rem(TYPE_SCALE.caption.size),
    '--text-supporting-weight': String(FONT_WEIGHTS.regular),
    '--text-supporting-leading': remLineHeight(TYPE_SCALE.caption.lineHeight),
    '--size-element-sm': `${CONTROL_HEIGHTS.sm}px`,
    '--size-element-md': `${CONTROL_HEIGHTS.control}px`,
    '--size-element-lg': `${CONTROL_HEIGHTS.formPrimary}px`,
    '--radius-inner': `${RADII.control / 2}px`,
    '--radius-element': `${RADII.control}px`,
    '--radius-container': `${RADII.card}px`,
    '--radius-page': `${RADII.panel}px`,
    '--radius-chat': `${RADII.composer}px`,
    '--radius-full': `${RADII.chip}px`,
    '--focus-outline-width': `${FOCUS_RING.width}px`,
    '--focus-outline-offset': `${FOCUS_RING.offset}px`,
    '--shadow-low': ELEVATION.e1,
    '--shadow-med': ELEVATION.e2,
    '--shadow-high': ELEVATION.e3,
    '--duration-fast': MOTION.fast,
    '--duration-medium': MOTION.base,
    '--duration-slow': MOTION.slow,
  })
  for (const [level, rung] of Object.entries({ 1: 'title', 2: 'heading', 3: 'section', 4: 'body', 5: 'ui', 6: 'caption' })) {
    tokens[`--text-heading-${level}-size`] = rem(TYPE_SCALE[rung].size)
    tokens[`--text-heading-${level}-leading`] = remLineHeight(TYPE_SCALE[rung].lineHeight)
    tokens[`--text-heading-${level}-weight`] = String(FONT_WEIGHTS.semibold)
  }
  return tokens
}
