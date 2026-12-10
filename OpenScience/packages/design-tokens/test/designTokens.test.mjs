/**
 * The token table's own promises.
 *
 * Not a snapshot of every value — that test would only assert that the file
 * equals itself. These are the invariants the design language claims out loud
 * and that a well-meant edit can quietly break.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readFileSync } from 'node:fs'

import { artifacts, artifactDigests, readRelease, releaseProblems } from '../src/generate.mjs'
import {
  CHART_COLORS,
  CHART_OWN,
  CJK_PUNCT_FACES,
  CJK_PUNCT_RANGE,
  COLOR_RAMPS,
  COLOR_ROLES,
  CONTAINERS,
  CONTROL_HEIGHTS,
  DESIGN_TOKENS_VERSION,
  FONT_STACKS,
  FONT_STACKS_EN,
  HOME_COLOR_ROLES,
  MOTION,
  RADII,
  STUDY_TYPE_BADGES,
  TOAST_DURATIONS,
  TYPE_SCALE,
  TYPE_SIZES,
  Z_INDEX,
  colorRole,
  resolveColor,
} from '../src/index.mjs'
import {
  CONTRAST_RULES,
  cie76,
  contrastFailures,
  contrastRatio,
  measureContrast,
  quotedContrast,
  roleColor,
  sharedWithGraphic,
  staleNotes,
} from '../src/contrast.mjs'
import { designTokensCss } from '../src/css.mjs'
import { dtcgColor, tailwindPreset } from '../src/artifacts.mjs'
import { kernelThemeTokens } from '../src/kernel.mjs'
import { astryxThemeTokens } from '../src/astryx.mjs'

test('every contrast promise in the table is measured and kept', () => {
  assert.deepEqual(contrastFailures(), [])
})

test('a run-state dot is a graphic at 3:1 on the canvas, a card and the sidebar, in both schemes (R13 V-3)', () => {
  const dots = Object.keys(COLOR_ROLES).filter((role) => role.startsWith('dot-'))
  // Five dots, and every one is listed on all three grounds: the walk is
  // proved to have walked before anything it did not find is trusted.
  assert.deepEqual(dots.sort(), ['dot-canceled', 'dot-done', 'dot-failed', 'dot-review', 'dot-running'])
  for (const dot of dots) {
    for (const ground of ['bg', 'surface', 'surface-1']) {
      assert.ok(CONTRAST_RULES.some((rule) => rule.fg === dot && rule.bg === ground && rule.min === 3), `${dot} on ${ground} is not a rule`)
      for (const scheme of /** @type {const} */ (['light', 'dark'])) {
        const ratio = contrastRatio(roleColor(dot, scheme), roleColor(ground, scheme))
        assert.ok(ratio >= 3, `${dot} on ${ground} (${scheme}) is ${ratio.toFixed(2)}:1`)
      }
    }
  }
  // The stopped dot uses a meaningful boundary colour, never decoration.
  assert.equal(roleColor('dot-canceled', 'light'), colorRole('border-control', 'light'))
  assert.equal(roleColor('dot-canceled', 'dark'), colorRole('border-control', 'dark'))
})

test('text-graphic is decorative: it keeps a floor, a status mark may not wear it, and its figure is the documented one', () => {
  assert.ok(CONTRAST_RULES.some((rule) => rule.fg === 'text-graphic' && rule.bg === 'bg' && rule.min === 2.5))
  assert.ok(contrastRatio(roleColor('text-graphic', 'light'), roleColor('bg', 'light')) >= 2.5)
  assert.deepEqual(sharedWithGraphic(), [])
  // The check finds what it is for: the old table, where 已停止 borrowed the grey.
  const old = { 'text-graphic': { light: '#939ca6', dark: '#535b64' }, 'dot-canceled': { light: '#939ca6', dark: '#535b64' }, 'dot-done': { light: '#1c7347', dark: '#7cc0a0' } }
  assert.equal(sharedWithGraphic(old).length, 2, 'light and dark; the more-contrast layer moves the decoration away from the dot')
  assert.match(sharedWithGraphic(old)[0], /--dot-canceled is the same colour as --text-graphic/)
})

test('the note check sees a stale figure when there is one (R13 V-4)', () => {
  // The notes that were fiction before the check read all four phrases.
  const stale = {
    bg: { light: '#fafbfc', dark: '#0f1318' },
    'surface-1': { light: '#f5f7f9', dark: '#161b21' },
    'accent-soft': { light: '#eef4fc', dark: '#0a1f3e' },
    accent: { light: '#0a5dc1', dark: '#5f97e0', note: '6.05 on the page; white on it 6.24' },
    'accent-strong': { light: '#0c3e7f', dark: '#8fb5ea', note: 'on accent-soft: 9.93' },
    'text-graphic': { light: '#939ca6', dark: '#535b64', note: 'graphics only, 2.90 on the page' },
  }
  assert.deepEqual(staleNotes(stale).map((line) => line.split(':')[0]), ['--accent', '--accent-strong', '--text-graphic'])
  assert.match(staleNotes(stale)[0], /measures 6\.27/)
  assert.match(staleNotes(stale)[1], /measures 9\.44/)
  assert.match(staleNotes(stale)[2], /measures 2\.69/)
})

test('the type scale is closed: no rung invents a size', () => {
  const used = [...new Set(Object.values(TYPE_SCALE).map((rung) => rung.size))].sort((a, b) => a - b)
  assert.deepEqual(used, [...TYPE_SIZES].filter((size) => used.includes(size)))
  for (const [name, rung] of Object.entries(TYPE_SCALE)) {
    assert.ok(TYPE_SIZES.includes(rung.size), `rung "${name}" is ${rung.size}px, which is outside the scale`)
  }
})

test('the original logo blue and cool chrome keep clinical status and scientific categories independent from actions', () => {
  assert.equal(colorRole('bg', 'light'), '#fcfcfc')
  assert.equal(colorRole('surface', 'light'), '#ffffff')
  assert.equal(colorRole('surface-1', 'light'), '#f9f9f9')
  assert.equal(colorRole('accent', 'light'), '#0a5dc1')
  assert.equal(colorRole('brand-ink', 'light'), '#0a5dc1')
  const brandSteps = Object.values(COLOR_RAMPS.brand).map((color) => contrastRatio(color, '#ffffff'))
  for (let index = 1; index < brandSteps.length; index++) assert.ok(brandSteps[index] > brandSteps[index - 1], 'the blue ramp is strictly darker at each step')
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    assert.ok(contrastRatio(colorRole('brand-ink', scheme), colorRole('bg', scheme)) >= 4.5)
    assert.notEqual(colorRole('danger', scheme), colorRole('accent', scheme))
    assert.notEqual(colorRole('info', scheme), colorRole('accent', scheme))
  }
  assert.equal(colorRole('verify-ok', 'light'), '#1a6f44')
  assert.equal(colorRole('verify-pending', 'light'), '#925100')
  assert.equal(CHART_COLORS.series[0], '#0a5dc1')
  assert.equal(CHART_COLORS.series[1], '#e07b39')
})

test('Astryx and the kernel receive the same roles without owning a second palette or geometry', () => {
  const tokens = astryxThemeTokens()
  const kernel = kernelThemeTokens()
  assert.deepEqual(JSON.parse(artifacts()['astryx-theme.json']), tokens)
  for (const [name, role] of Object.entries({ '--color-background-body': 'bg', '--color-accent': 'accent', '--color-text-primary': 'text', '--color-text-secondary': 'text-2' })) {
    assert.deepEqual(tokens[name], [colorRole(role, 'light'), colorRole(role, 'dark')])
  }
  assert.deepEqual(tokens['--color-background-body'], [kernel['--dsw-alias-bg-base'].light, kernel['--dsw-alias-bg-base'].dark])
  for (const [status, role] of Object.entries({ error: 'danger', warning: 'warn', success: 'ok', info: 'info' })) {
    assert.deepEqual(tokens[`--color-${status}`], [colorRole(role, 'light'), colorRole(role, 'dark')])
    const foregrounds = /** @type {[string, string]} */ (tokens[`--color-on-${status}`])
    const backgrounds = /** @type {[string, string]} */ (tokens[`--color-${status}`])
    for (const index of [0, 1]) assert.ok(contrastRatio(foregrounds[index], backgrounds[index]) >= 4.5, `${status} on-fill label`)
  }
  assert.equal(tokens['--size-element-md'], `${CONTROL_HEIGHTS.control}px`)
  assert.equal(tokens['--radius-element'], `${RADII.control}px`)
  assert.equal(tokens['--font-family-body'], FONT_STACKS.sans)
  assert.ok(Object.keys(tokens).length > 70, 'the complete token projection was checked')
  assert.ok(Object.entries(tokens).every(([name, value]) => name.startsWith('--') && !JSON.stringify(value).includes('undefined')))
})

test('every role resolves in both schemes', () => {
  for (const role of Object.keys(COLOR_ROLES)) {
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      const value = resolveColor(colorRole(role, scheme))
      assert.match(value, /^(#[0-9a-f]{6}|rgba?\()/, `--${role} (${scheme}) is "${value}"`)
    }
  }
})

test('a comparison chart puts us in the brand and every rival in grey', () => {
  assert.equal(CHART_COLORS.own, COLOR_RAMPS.brand[600])
  for (const rival of CHART_COLORS.rivals) {
    const [r, g, b] = [1, 3, 5].map((offset) => parseInt(rival.slice(offset, offset + 2), 16))
    const spread = Math.max(r, g, b) - Math.min(r, g, b)
    assert.ok(spread <= 20, `rival colour ${rival} is not a grey (channel spread ${spread})`)
  }
})

test('every rival is a visible graphic on paper, darkest for the highest rank (appendix E #22)', () => {
  const white = colorRole('surface', 'light')
  const ratios = CHART_COLORS.rivals.map((rival) => contrastRatio(rival, white))
  for (const [index, ratio] of ratios.entries()) {
    // Compare the exact ratio with the threshold, never a rounded quotation.
    assert.ok(ratio >= 3, `rival ${index + 1} is ${ratio}:1 on white`)
  }
  for (let index = 1; index < ratios.length; index += 1) {
    assert.ok(ratios[index] < ratios[index - 1], `rival ${index + 1} is not lighter than rival ${index}`)
  }
})

test('contrast is compared unrounded — a pair just over a floor is not rounded onto it', () => {
  // A rounded ratio must never replace the full value used for the threshold.
  const exact = contrastRatio(CHART_COLORS.rivals[2], colorRole('bg', 'light'))
  assert.notEqual(exact, quotedContrast(CHART_COLORS.rivals[2], colorRole('bg', 'light')))
  assert.ok(exact >= 3)
})

test('the diverging scale is blue to a grey middle to orange, its arms matched in lightness', () => {
  const steps = CHART_COLORS.diverging
  assert.equal(steps.length, 7)
  assert.equal(steps[0], '#0a5dc1', 'scientific direction is independent from the action accent')
  const luminance = (/** @type {string} */ hex) => contrastRatio(hex, '#000000')
  // Each arm lightens towards the middle, and the two arms mirror each other.
  for (let index = 0; index < 3; index += 1) {
    assert.ok(luminance(steps[index]) < luminance(steps[index + 1]), `blue step ${index} is not darker than ${index + 1}`)
    assert.ok(luminance(steps[6 - index]) < luminance(steps[5 - index]), `orange step ${6 - index} is not darker than ${5 - index}`)
    const ratio = luminance(steps[index]) / luminance(steps[6 - index])
    assert.ok(ratio > 0.9 && ratio < 1.1, `step ${index} and ${6 - index} differ in lightness (${ratio.toFixed(2)})`)
  }
  // The middle and the missing-data colour are neutral, and not the same.
  for (const grey of [steps[3], CHART_COLORS.missing]) {
    const [r, g, b] = [1, 3, 5].map((offset) => parseInt(grey.slice(offset, offset + 2), 16))
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 20, `${grey} is not a grey`)
  }
  assert.notEqual(CHART_COLORS.missing, steps[3])
})

test('the version moves with the artifacts (fusion audit F-G3)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.version, DESIGN_TOKENS_VERSION)
  assert.equal(readRelease().version, DESIGN_TOKENS_VERSION)
  assert.deepEqual(releaseProblems(), [])
  // And the check goes red when a value changes under the same version —
  // proved, not assumed: a check that cannot fail is not a check.
  const tuned = { ...artifacts(), 'tokens.css': artifacts()['tokens.css'].replace(COLOR_RAMPS.brand[600], '#a44427') }
  const problems = releaseProblems(tuned)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /changed but the version is still/)
  assert.match(problems[0], /tokens\.css/)
  assert.deepEqual(Object.keys(readRelease().artifacts).sort(), Object.keys(artifactDigests()).sort())
})

test('type sizes reach the browser in rem, so its default font size is honoured', () => {
  const css = designTokensCss()
  assert.match(css, /--text-ui: 0\.875rem;/)
  assert.match(css, /--leading-ui: 1\.375rem;/)
  assert.match(css, /--leading-body: 1\.75;/)
  assert.doesNotMatch(css, /--text-[a-z-]+: \d+px;/)
  const fontSize = /** @type {any} */ (tailwindPreset().theme).extend.fontSize
  assert.deepEqual(fontSize.ui, ['0.875rem', '1.375rem'])
  assert.deepEqual(fontSize['doc-title'], ['1.5rem', '2.125rem'])
})

test('the 2.1 font stacks: punctuation face first, system-ui last, no desktop-only faces', () => {
  assert.match(FONT_STACKS.sans, /^"EviMed CJK Punct", Inter,/)
  assert.match(FONT_STACKS.sans, /system-ui, sans-serif$/)
  assert.match(FONT_STACKS.serif, /^"EviMed CJK Punct Serif", "Source Serif 4",/)
  // Windows has no bold 宋体: the serif's Chinese part ends in a sans.
  assert.ok(FONT_STACKS.serif.indexOf('"Microsoft YaHei"') > FONT_STACKS.serif.indexOf('"Source Han Serif SC"'))
  for (const stack of Object.values(FONT_STACKS)) assert.doesNotMatch(stack, /HarmonyOS|MiSans/)
  for (const stack of Object.values(FONT_STACKS_EN)) assert.doesNotMatch(stack, /CJK Punct/)
  const css = designTokensCss()
  for (const face of CJK_PUNCT_FACES) {
    assert.ok(css.includes(`font-family: "${face.family}";\n  font-weight: ${face.weight};`), `${face.family} ${face.weight}`)
    assert.ok(face.local.length > 0)
  }
  assert.equal((css.match(new RegExp(`unicode-range: ${CJK_PUNCT_RANGE.replace(/[+]/g, '\\+')};`, 'g')) ?? []).length, CJK_PUNCT_FACES.length)
  // No face is fetched: every source is a font already on the machine.
  assert.doesNotMatch(css, /url\(/)
})

test('the serif rungs carry their family; English text leaves the punctuation face out', () => {
  const css = designTokensCss()
  const serif = Object.entries(TYPE_SCALE).filter(([, rung]) => rung.family === 'serif').map(([name]) => `.text-${name}`)
  assert.ok(css.includes(`${serif.join(',\n')} {\n  font-family: var(--font-serif);\n}`))
  assert.match(css, /:where\(\[lang\|="en"\]\) \{\n {2}font-family: var\(--font-sans-en\);/)
})

test('layers, toasts and motion are tokens now (spec §11.6)', () => {
  const tiers = Object.values(Z_INDEX)
  assert.deepEqual(tiers, [...tiers].sort((a, b) => a - b))
  assert.ok(Z_INDEX.popover > Z_INDEX.modal, 'a menu opened in a dialog must show above it')
  assert.ok(Z_INDEX.skip > Z_INDEX.tooltip, 'the skip link is above everything')
  assert.equal(TOAST_DURATIONS.error, 0, 'an error toast has no timer')
  assert.ok(TOAST_DURATIONS.action > TOAST_DURATIONS.success)
  assert.equal(MOTION.easeExit, 'cubic-bezier(0.3, 0, 1, 1)')
  const css = designTokensCss()
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\n {2}:root \{\n {4}--dur-base: var\(--dur-fast\);/)
  assert.match(css, /--motion-drawer: 0px;/)
})

test('the forced-colours and more-contrast layer ships in the tokens (spec §10.9, appendix E #2)', () => {
  const css = artifacts()['tokens.css']
  assert.match(css, /@media \(forced-colors: active\) \{/)
  assert.match(css, /outline: var\(--focus-ring-width\) solid Highlight;/)
  assert.match(css, /\.el-input__wrapper,\n {2}\.el-textarea__inner,\n {2}\.el-select__wrapper \{\n {4}border: 1px solid ButtonBorder;/)
  assert.match(css, /@media \(prefers-contrast: more\) \{/)
  // "More" is measured like the table itself, in both schemes.
  const more = measureContrast().filter((result) => result.variant === 'more')
  assert.ok(more.length > 0)
  assert.ok(more.every((result) => result.ok))
})

test('the DTCG 2025.10 export is well formed and stands alone per mode', () => {
  const files = Object.fromEntries(
    Object.entries(artifacts())
      .filter(([name]) => name.startsWith('dtcg/'))
      .map(([name, content]) => [name.slice('dtcg/'.length), JSON.parse(content)]),
  )
  const resolver = files['evimed.resolver.json']
  assert.equal(resolver.version, '2025.10')
  assert.deepEqual(Object.keys(resolver.modifiers).sort(), ['motion', 'theme'])
  assert.deepEqual(Object.keys(resolver.modifiers.theme.contexts).sort(), ['dark', 'light'])
  assert.deepEqual(Object.keys(resolver.modifiers.motion.contexts).sort(), ['full', 'reduced'])
  const refs = [
    ...resolver.sets.base.sources,
    ...Object.values(resolver.modifiers).flatMap((modifier) => Object.values(modifier.contexts).flat()),
  ].map((source) => source.$ref)
  for (const ref of refs) assert.ok(files[ref], `the resolver names ${ref}, which is not exported`)
  for (const ref of resolver.resolutionOrder.map((/** @type {any} */ entry) => entry.$ref)) {
    const [, kind, name] = ref.split('/')
    assert.ok(resolver[kind]?.[name], `resolutionOrder points at ${ref}`)
  }

  /** @type {string[]} */
  const problems = []
  let leaves = 0
  /** @param {any} node @param {string} path */
  const walk = (node, path) => {
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith('$')) continue
      if (/[{}.]/.test(key)) problems.push(`${path}${key}: a name may not contain { } or .`)
      if (value && typeof value === 'object' && '$value' in value) {
        leaves += 1
        const where = `${path}${key}`
        const v = value.$value
        if (value.$type === 'color') {
          if (v.colorSpace !== 'srgb' || v.components.length !== 3 || !/^#[0-9a-f]{6}$/.test(v.hex)) problems.push(`${where}: colour shape`)
          else if (v.components.some((/** @type {number} */ c, /** @type {number} */ i) => Math.round(c * 255) !== parseInt(v.hex.slice(1 + i * 2, 3 + i * 2), 16))) problems.push(`${where}: components disagree with hex`)
          if (!(v.alpha >= 0 && v.alpha <= 1)) problems.push(`${where}: alpha`)
        } else if (value.$type === 'dimension') {
          if (v.unit !== 'px' || typeof v.value !== 'number') problems.push(`${where}: dimension shape`)
        } else if (value.$type === 'duration') {
          if (v.unit !== 's' || typeof v.value !== 'number') problems.push(`${where}: duration shape`)
        } else if (value.$type === 'number') {
          if (typeof v !== 'number') problems.push(`${where}: number shape`)
        } else {
          // Composite types (shadow, typography, cubicBezier) are not a subset
          // Figma imports; they stay with the component library.
          problems.push(`${where}: type ${value.$type} is outside the exported subset`)
        }
      } else if (value && typeof value === 'object') {
        walk(value, `${path}${key}.`)
      }
    }
  }
  for (const [name, file] of Object.entries(files)) if (name.endsWith('.tokens.json')) walk(file, `${name}:`)
  assert.deepEqual(problems, [])
  assert.ok(leaves > 200, `only ${leaves} tokens were walked`)

  // One theme file per Figma mode: the same names in both.
  const names = (/** @type {any} */ file) => Object.keys(file.role).sort()
  assert.deepEqual(names(files['light.tokens.json']), names(files['dark.tokens.json']))
  assert.equal(files['light.tokens.json'].role.accent.$value.hex, colorRole('accent', 'light'))
  // Reduced motion: nothing travels, no fade is longer than the fast step.
  const reduced = files['motion-reduced.tokens.json']
  for (const token of Object.values(reduced.distance)) assert.equal(/** @type {any} */ (token).$value.value, 0)
  for (const token of Object.values(reduced.duration)) assert.ok(/** @type {any} */ (token).$value.value <= 0.12)
  // An rgba scrim keeps its alpha and still carries a six-digit hex.
  assert.deepEqual(dtcgColor('rgba(15, 19, 24, 0.32)'), { colorSpace: 'srgb', components: [0.0588, 0.0745, 0.0941], alpha: 0.32, hex: '#0f1318' })
})

test('the heat ramp is one hue, monotonically darker — never red to green', () => {
  const luminances = CHART_COLORS.heat.map((hex) =>
    [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)).reduce((a, b) => a + b, 0),
  )
  for (let index = 1; index < luminances.length; index += 1) {
    assert.ok(luminances[index] < luminances[index - 1], `heat step ${index} is not darker than ${index - 1}`)
  }
})

test('the number in a heat cell reads at 4.5:1: the body colour on the four light steps, white on the two dark ones', () => {
  // HeatGrid's STEP_TEXT: `text-text` on steps 0–3, `text-accent-fg` (white) on 4–5. Step 4 failed both (r19-guards2, axe).
  const body = '#1a1f25'
  CHART_COLORS.heat.forEach((step, index) => {
    const ratio = contrastRatio(index >= 4 ? '#ffffff' : body, step)
    assert.ok(ratio >= 4.5, `heat step ${index} ${step}: ${ratio.toFixed(2)}:1`)
  })
})

test('the three containers are the three the language names', () => {
  assert.equal(CONTAINERS.read, 720)
  assert.equal(CONTAINERS.page, 1040)
  assert.equal(CONTAINERS.wide, 1200)
})

test('geometry stays on the closed sets', () => {
  assert.deepEqual(Object.values(RADII).sort((a, b) => a - b), [6, 8, 12, 16, 24, 999])
  assert.deepEqual([...new Set(Object.values(CONTROL_HEIGHTS))].sort((a, b) => a - b), [22, 28, 36, 44])
})

test('each study type has its own pair and a Chinese label', () => {
  const grounds = new Set()
  for (const [kind, badge] of Object.entries(STUDY_TYPE_BADGES)) {
    assert.match(badge.fg, /^#[0-9a-f]{6}$/, kind)
    assert.match(badge.bg, /^#[0-9a-f]{6}$/, kind)
    assert.ok(badge.label.length > 0, kind)
    assert.ok(!grounds.has(badge.bg), `study type "${kind}" reuses another type's ground`)
    grounds.add(badge.bg)
  }
})

test('the blank conversation and workbench share a canvas and rail on both surfaces', () => {
  const kernel = kernelThemeTokens()
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    assert.equal(colorRole('home-canvas', scheme), colorRole('bg', scheme))
    assert.equal(colorRole('home-rail', scheme), colorRole('surface-1', scheme))
    for (const name of Object.keys(HOME_COLOR_ROLES)) {
      assert.equal(kernel[`--evimed-${name}`][scheme], colorRole(name, scheme))
    }
    assert.ok(contrastRatio(roleColor('home-muted', scheme, 'more'), colorRole('home-canvas', scheme)) >= 7)
    assert.ok(contrastRatio(roleColor('home-edge', scheme, 'more'), colorRole('home-control', scheme)) >= 3)
  }
})

test('the kernel override names upstream tokens or explicitly owned category and home roles', () => {
  const tokens = kernelThemeTokens()
  // `overrideTokens` validates shape, not names: a misspelt token is silently
  // ignored. Keep upstream's namespace distinct from the consumer-owned
  // roles, checking each home role against the host's shared table.
  for (const [name, value] of Object.entries(tokens)) {
    if (name.startsWith('--evimed-home-')) {
      const role = name.slice('--evimed-'.length)
      assert.ok(Object.hasOwn(HOME_COLOR_ROLES, role), name)
      assert.deepEqual(value, { light: colorRole(role, 'light'), dark: colorRole(role, 'dark') })
    } else assert.match(name, /^(?:--dsw-(static|alias|specific|font)-|--evimed-category-(research|resources|work)-soft$)/, name)
    assert.equal(typeof value.light, 'string', name)
    assert.equal(typeof value.dark, 'string', name)
  }
  // The send button's glyph is a hard-coded #fff on this fill, in both schemes.
  assert.equal(tokens['--dsw-alias-button-info-fill'].light, tokens['--dsw-alias-button-info-fill'].dark)
  assert.deepEqual(Object.keys(tokens).filter((name) => name.startsWith('--evimed-')).sort(), [
    '--evimed-category-research-soft', '--evimed-category-resources-soft', '--evimed-category-work-soft',
    ...Object.keys(HOME_COLOR_ROLES).map(role => `--evimed-${role}`),
  ].sort())
  for (const category of ['research', 'resources', 'work']) {
    const role = `category-${category}-soft`
    assert.deepEqual(tokens[`--evimed-${role}`], { light: colorRole(role, 'light'), dark: colorRole(role, 'dark') })
  }
})

test('category identities remain distinct from statuses and meet their text contrast contracts', () => {
  for (const category of ['research', 'resources', 'work']) {
    const fg = `category-${category}`
    for (const ground of ['bg', 'surface', 'surface-1', `${fg}-soft`]) {
      assert.ok(CONTRAST_RULES.some((rule) => rule.fg === fg && rule.bg === ground && rule.min === 4.5), `${fg} on ${ground} is measured`)
    }
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      for (const state of ['danger', 'warn', 'ok', 'info', 'accent']) assert.notEqual(colorRole(fg, scheme), colorRole(state, scheme))
    }
  }
})

test('favorite and AI annotations are legible on their own surfaces and a hovered neutral row', () => {
  for (const fg of ['favorite', 'ai']) {
    for (const ground of ['bg', 'surface', 'surface-1', 'surface-2', `${fg}-soft`]) {
      assert.ok(CONTRAST_RULES.some((rule) => rule.fg === fg && rule.bg === ground && rule.min === 4.5), `${fg} on ${ground} is measured`)
    }
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      for (const state of ['danger', 'warn', 'ok', 'info', 'accent']) assert.notEqual(colorRole(fg, scheme), colorRole(state, scheme))
    }
  }
  // A filled star's visible boundary uses the annotation role. The fill is
  // decoration, never a text foreground that inherits the 4.5:1 promise.
  assert.ok(contrastRatio(colorRole('favorite', 'light'), colorRole('favorite-fill', 'light')) >= 3)
  assert.equal(CONTRAST_RULES.some((rule) => rule.fg === 'favorite-fill'), false)
  assert.match(COLOR_ROLES['favorite-fill'].light, /^#[0-9a-f]{6}$/)
  assert.match(COLOR_ROLES['favorite-fill'].dark, /^#[0-9a-f]{6}$/)
})

test('popularity heat has its own role and legible text on every standard ground and its soft surface', () => {
  const grounds = ['bg', 'surface', 'surface-1', 'surface-2', 'surface-3', 'heat-soft']
  for (const ground of grounds) {
    assert.ok(CONTRAST_RULES.some((rule) => rule.fg === 'heat' && rule.bg === ground && rule.min === 4.5), `heat on ${ground} is measured`)
    for (const scheme of /** @type {const} */ (['light', 'dark'])) {
      for (const variant of /** @type {const} */ (['standard', 'more'])) {
        assert.ok(contrastRatio(roleColor('heat', scheme, variant), roleColor(ground, scheme, variant)) >= 4.5, `${scheme} ${variant}: heat on ${ground}`)
      }
    }
  }
  for (const scheme of /** @type {const} */ (['light', 'dark'])) assert.notEqual(colorRole('heat', scheme), colorRole('accent', scheme))
})

test('Tailwind exposes popularity heat and every scientific heatmap step in the same color family', () => {
  const colors = /** @type {any} */ (tailwindPreset().theme).extend.colors
  assert.equal(colors.heat.DEFAULT, 'var(--heat)', 'text-heat needs a DEFAULT foreground alongside the numbered ramp')
  assert.equal(colors['heat-soft'], 'var(--heat-soft)')
  for (const index of CHART_COLORS.heat.keys()) assert.equal(colors.heat[String(index)], `var(--heat-${index})`, `heatmap step ${index} remains available`)
})

test('generation is deterministic — the same table gives the same bytes', () => {
  assert.equal(designTokensCss(), designTokensCss())
  assert.deepEqual(artifacts(), artifacts())
})

test('the artifacts carry the values, not a copy of them', () => {
  const files = artifacts()
  assert.match(files['tokens.css'], /--accent: var\(--brand-600\)/)
  assert.ok(files['element-plus.css'].includes(`--el-color-primary: ${colorRole('accent', 'light')};`))
  assert.match(files['tailwind-preset.js'], /"accent": "var\(--accent\)"/)
  assert.equal(JSON.parse(files['echarts-theme.json']).light.color[0], CHART_COLORS.series[0])
  assert.equal(JSON.parse(files['dsh-theme.json'])['--dsw-alias-link'].light, colorRole('accent', 'light'))
  assert.ok(JSON.parse(files['figma-tokens.json']).global.ramp.brand['600'])
})

test('every contrast figure the table quotes is the figure it measures', () => {
  // The `note` fields were prose until 2026-09-26 and two of them were already
  // fiction; by 2026-10-08 six more were. A number a reader can quote has to be
  // one the code can reproduce, or the table is documentation of itself. All
  // four phrases a note may use are read back (`staleNotes`), not only "on the
  // page".
  assert.deepEqual(staleNotes(), [])
})

test('verification and information keep their meaning while titles and field focus follow their shared roles', () => {
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    assert.equal(colorRole('title-ink', scheme), colorRole('text', scheme))
    assert.equal(colorRole('verify-ok', scheme), colorRole('ok', scheme))
    assert.equal(colorRole('dot-running', scheme), colorRole('info', scheme))
    assert.equal(colorRole('dot-done', scheme), colorRole('ok', scheme))
    assert.equal(colorRole('focus-input', scheme), colorRole('brand-ink', scheme))
    assert.notEqual(colorRole('verify-ok', scheme), colorRole('accent', scheme))
    assert.equal(kernelThemeTokens()['--dsw-static-deepseek-450'][scheme], colorRole('info', scheme))
  }
  assert.equal(colorRole('info', 'light'), '#18324d')
  assert.equal(colorRole('info-soft', 'light'), '#eaf0f5')
  assert.equal(colorRole('info', 'dark'), '#9bbbd5')
  assert.equal(colorRole('info-soft', 'dark'), '#142330')
})


test('comparison identity clears CIE76 15 against every rival in both themes', () => {
  assert.equal(cie76('#ffffff', '#ffffff'), 0)
  assert.ok(Math.abs(cie76('#ffffff', '#000000') - 100) < 0.001)
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    for (const rival of CHART_COLORS.rivals) {
      assert.ok(cie76(CHART_OWN[scheme], rival) >= 15, `${scheme} own versus ${rival}`)
      for (const ground of ['bg', 'surface']) {
        assert.ok(contrastRatio(CHART_OWN[scheme], colorRole(ground, scheme)) >= 3)
        assert.ok(contrastRatio(rival, colorRole(ground, scheme)) >= 3)
      }
    }
  }
})
