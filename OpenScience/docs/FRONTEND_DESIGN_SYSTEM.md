# EviMed Frontend Design System

Version 5.5 · 2026-11-30 · Local mixed-color candidate; visual review, native acceptance and release status are separate.

EviMed is a general-purpose agent platform with a professional medical layer. Ordinary writing, documents, spreadsheets, slides, code, data, web research and scheduled work are first-class tasks. Medical methods, vocabulary and checks enhance relevant work; they do not become entry requirements for other work.

Following the owner's latest November 17 feedback, the current local candidate combines **neutral canvas/sidebar layers, white content surfaces, original-logo blue actions/identity, and restrained lavender, mint/teal and apricot category accents**. The latest instruction uses solid decorative colors without gradients and makes rounded UI corners a permanent product standard. The preserved source logo uses `#0A5DC1`; its assets and readable light/dark action/identity variants remain unchanged in token package 5.5.0. Preserve the molecule geometry, existing menus and destinations, project context, permissions and native conversation. Green verification, amber attention, crimson danger, navy information and scientific data keep their separate meanings and hues; red heat has separate popularity roles and explicit labels. The same-day 5.0 blue surface candidate, 4.x neutral candidate and October 26 warm-paper/terracotta palette remain dated history.

Version 5.4 applies the compact navigation rail and near-white canvas across the workbench and adds eight roles for the blank conversation. Its loading cover and native composer use the same surface colors. Version 5.3 continues the 5.2 personal-collection/AI annotations, envelope read-state cues and actual-date timeline, adding red heat roles and refinements to the rounded ranking and measured sticky-search/safety composition for local review. Keep the 5.2 release receipt with its own scope. The Astryx theme consumer and existing production conversation/navigation boundary remain. Version 3.3 introduced DS23 after the November 1 interaction audit; v3.2 introduced DS22 after the October 27 page-composition review. Those interaction and page contracts continue to apply. `DESIGN.md` is the engineering companion. The actual machine-readable values are in `packages/design-tokens`; prose does not create a competing token source. Historical reports describe their own dates, not current defects.

## 1 Authority and acceptance

**MUST** is required in the applicable implementation scope. **SHOULD** is the default with a documented exception. **MAY** is optional. Explicit owner decisions and security/domain contracts prevail. The order of design evidence is: owner intent; this current specification; generated token/component contracts; observed rendering and task results. If these disagree, record and reconcile the disagreement rather than silently choosing the easiest test.

Each change identifies its surface, mode, rule, affected states, proof and remaining gaps. Source inspection, a component probe, a screenshot, a completed browser interaction, and production acceptance are different evidence classes. A passing lint or color check does not close a keyboard, touch, scientific-result or real-user requirement.

For native homepage/theme changes, acceptance MUST inspect an authenticated conversation after its opening cover disappears and confirm the active runtime profile serves the intended client digest. Vite and control-plane refreshes alone do not replace the client built into the runtime image and sealed profile seed. Record any local presentation backport separately from the canonical kernel release; preserve the installed dependency closure and navigation behavior. The November 17 stale-home correction verified the actual local light-mode homepage and installed client, not the complete native workflow, responsive or accessibility matrix.

The October 26 audit examined 389 product TSX files through an AST inventory and focused manual inspection, exercised representative live surfaces, and recorded 48 captures. It did not execute all 60 registered walk views or every populated/failed/dark state. Its source baseline was `23c84044a`; the serving revision was not established. Findings and limits are in `../../docs/ui-ux-audit/2026-10-26-platform-visual-audit.md`.

### 1.1 Status and release identity

The current source uses **token package 5.7.0**; the evidence workbenches use generated scoped color roles and **specification 5.5**. The added home-cover glass tokens preserve the colours already authored for that cover. The memory ring reads day and night marks from the shared tokens, with at least 3:1 contrast against its ground in either theme. Version 5.0 restored original-logo blue identity/actions; 5.1 retains them, restores neutral surfaces and adds six decorative category roles. Version 5.2 added five personal-collection/AI annotation roles and read-state/date-group visual cues, without changing their underlying logic; 5.3 adds separate heat roles and refines rounded ranking and sticky composition. The 5.0 blue surface candidate and 4.0/4.0.1 neutral iteration remain dated intermediate candidates, and the 5.2 source/release receipt retains its own scope. The 4.x work introduced the Astryx consumer. The shared token table drives host CSS, Tailwind, the compiled Astryx theme and the existing native theme mapping. Local implementation and generated assets do not establish visual approval of every surface, publication, main adoption or deployment.

The 3.0.0 warm-paper implementation, 3.1 audit, 3.2 page composition and 3.3 module workspace retain their dated evidence. The route inventory, native runtime, accessibility and release acceptance identified in `../../docs/superpowers/plans/2026-10-27-page-composition-v3.2.md` remain bounded by that ledger; this revision does not close those items. Earlier 2.2.0 and 2.3.0 reads are historical provenance. Compatible added roles are minor and within-role tuning is patch; reinterpreting roles is a major change.

Historical 3.x implementation included derived color/focus/status roles, shared interaction and input primitives, typed measurements/quantities, scientific-viewer repairs, scoped GEO/VCR/module adoption, and public component contracts. See the [execution ledger](../../docs/superpowers/plans/2026-10-26-design-system-v3-execution.md) for actual proof and outstanding gates. Local implementation does not establish publication, push, main adoption or deployment.

External Vue adoption, installed production PWA cache behavior, physical touch, real assistive technology, field performance and unexecuted native workflows remain separately bounded. The prior audit is preserved unchanged as historical evidence.

### 1.2 Ownership and proof vocabulary

On 2026-11-17 the owner first authorized an independent Astryx evaluation and chose a
conversation-centered preview, then authorized applying the neutral direction to the real
application while keeping its existing menus; the subsequent requests add original-logo brand color, then neutral surfaces with mixed category color, to the homepage for local review. The [adoption boundary](../DESIGN.md#astryx-adoption-and-compatibility-boundary-2026-11-17)
and [standalone preview](../DESIGN.md#astryx-evaluation-2026-11-17) are distinct. Sample replies and
file names in that preview are never proof of AI execution, document reading or native acceptance.

**H — host-owned:** React shell/components and their control-plane integration. **K — kernel-owned:** upstream native conversation UI; EviMed accepts the behavior and reports/adapts through a supported seam, without a second composer or cross-origin DOM patch. **B — both:** each owner implements its surface; the integration acceptance crosses the boundary. Backend truth/permissions stay with their existing producer regardless of UI owner.

Proof codes: **L** lint/static contract; **T** behavioral or type test; **W** rendered route/interaction walk; **G** gallery/composition fixture; **M** manual keyboard/touch/assistive-technology check. A listed check is a required proof method, not a claim it exists or passed. New rules require an ID, owner, applicable states and proof method. Appendix A covers every DS group; DS21 and the component adoption table add rule-level detail.

DS01-DS21 identifiers are retained; DS22 adds page composition and complexity and DS23 the module workspace. AT01-AT66 are the minimum regression scenarios, not a complete WCAG checklist. No UI rule creates an additional runtime evidence veto.

## DS01 Product grammar and modes

Use **Operate** for navigation, task execution, editors, settings, lists, maps and administration; use **Read** for articles, sources, reports and evidence. A reader can have a small operational toolbar without becoming a dashboard. Promotional pages may use a different expressive mode but must not dictate the density of work screens.

The product's character comes from continuity between asking, working, inspecting and reusing. Avoid medical decoration on general work and avoid generic promotional cards inside a research workspace. Apply Huashu's concept, hierarchy and craft questions with Impeccable's task-first restraint. Poster ratios such as a title 2.5 times body size or a fixed 40% whitespace quota are not SaaS acceptance rules.

The user should know the object, current scope, next useful action, state, and available result. Research provenance is available when needed to judge or reuse a result. Internal provider routes, runtime identifiers, token counters and operational diagnostics do not substitute for this information. Operator surfaces may expose safe diagnostic detail under their own access rules.

## DS02 Brand and color semantics

### 2.1 Current mixed-color candidate palette

Selected 5.4.0 role readback, 2026-11-18. Machine-readable tokens remain authoritative; this is a source readback, not rendered-route acceptance. Section 2.3 retains the derived-role contracts introduced in 3.0.0.

| Role | Light | Dark | Meaning |
|---|---|---|---|
| `bg` | `#fcfcfc` | `#0f1318` | Application canvas |
| `surface` | `#ffffff` | `#161b21` | Reading, cards and overlays |
| `surface-1` | `#f9f9f9` | `#161b21` | Sidebar, inset track and table head |
| `surface-3` | `#e8eaf0` | `#1e242b` | Hover/pressed ground |
| `accent` | `#0a5dc1` | `#5f97e0` | Main action, link and button focus |
| `brand-ink` | `#0a5dc1` | `#8fb5ea` | Original-logo blue identity |

Neutral text, control boundaries, selected backgrounds, warnings, danger, success and data colors use their own named roles. Muted surfaces do not excuse low-contrast metadata. Danger remains distinct from brand actions through its label/icon and separate crimson ramp. Amber denotes attention, not every paused or incomplete item. Scores are neither safety grades nor confidence percentages unless their defined method establishes that meaning.

Dense lists use ink titles and neutral metadata. Actions need button/link semantics and visible focus; brand blue cannot identify clickability on its own. Do not turn every heading, tag, icon or chart into an action mark. Comparison charts retain the intended own-series/rival mapping, and scientific categorical/diverging palettes retain their actual data semantics.

### 2.2 Logo contract

The host mark, native frame mark, favicon and installation artwork share the existing molecule path. The wordmark remains readable in its identity role. The current local candidate restores the original logo blue; hover does not recolor it. Dark surfaces use the token-defined light brand blue, not literal black. A native frame with its optional theme injection disabled must retain a safe native text-color fallback.

The original [molecule logo](../../docs/superpowers/specs/2026-09-28-virtual-clinical-research-assets/mockups/img/evimed-logo.svg) uses `#0A5DC1`. On the general chat home, the named home entry, EviMed placeholder and signed-in account identify the service. The native hero slot supplies the personalized greeting. On desktop the 52px icon rail and edge-to-edge, 16px-radius canvas meet the reference composition. The home has no Chat/Work mode switch; the existing sidebar remains the entry to tools and work areas (owner, 2026-11-19). Align the 770 × 54px composer to the canvas center and place three 52px suggestion rows below. On screens up to 540px the composer leaves a 12px gutter on each side. Short screens allow scrolling. During startup, the editable cover hands its draft to the native composer. Preserve readable dark roles and the dedicated project, specialist and transcript layouts.

Do not redraw the logo from memory or approximate it with emoji. PNG installation icons are derivatives of the same SVGs and must be rerendered when their source changes. Cache revisions, generated assets and release evidence move together. A successful local build does not update an already installed PWA or another repository's pinned theme.

### 2.3 Derived-role contracts — introduced in 3.0.0, continued in 5.3.1

Owner **B** for shared themes; actual per-control consumers remain H or K as listed. The semantic contracts continue under the current mixed-color candidate. Their original 3.x/4.x receipts do not certify the 5.x rendered surfaces; required proof remains explicit below.

| Rule | Role / consumer | Adopted decision | How to verify |
|---|---|---|---|
| DS02.a | `verify-ok` | Use `ok` green in each theme. A check means the named verification passed; it is not a general medical safety guarantee. | T: equality to `ok`; G/M: check, pending and danger adjacent; AT31 |
| DS02.b | `title-ink` | Alias the full `text` role, including the dark value; read-state muting remains separate. The local light title is already neutral. | T: light/dark equality; G/W: feed and reader title; AT31 |
| DS02.c | `info`, `info-soft` | Navy information family: light ink `#18324d`, light soft `#eaf0f5`; dark ink `#9bbbd5`, dark soft `#142330`. Encode in the central ramp; never duplicate in components. | T: role/soft/surface contrast; G/M: information versus action/error; AT31 |
| DS02.d | `dot-running` and independently styled run/step dots | Use the information role with shape and words; completed uses `ok`, attention uses `warn`, failure uses danger. Audit `Tabs`/step classes as well as token aliases. | T: actual caller mappings; G: all states together; AT31 |
| DS02.e | Text-field focus | Add `focus-input`, referencing `brand-ink`. Input, Textarea, Select, SearchInput and editable field widgets use it. Buttons/links keep existing accent `focus`; error boundary and focus remain simultaneously recognizable. Native fields require a supported kernel theme mapping or an explicit upstream gap. | T: generated mappings; G/W/M: error+focus and forced colors; AT31/47 |
| DS02.f | Comparison versus scientific charts | `CHART_OWN` / `CHART_COLORS.own` follow the current brand-blue action role and rivals keep greys. `CHART_SERIES` is a scientific categorical palette and does not become the action palette. | T: computed CIE76 own-versus-each-rival distance >=15 in both themes plus relevant contrast; G/M: labeled marks; AT32 |
| DS02.g | `STUDY_TYPE_BADGES` | Retain the closed study-type categorical colors as a documented data exception, including synthesis blue. They identify study type, not info/safety/strength; keep visible labels and measured foreground/background pairs. | T: allowed set and contrast; G: all types beside safety and information; AT31 |
| DS02.h | Frontier new/rising tags | Neutral surface/text with explicit new/rising text and a supporting glyph. Do not spend accent, warning or safety tones on popularity. | T: caller tone; G/W: hot-list states together; AT31 |
| DS02.i | Personal collection | Saved Star uses `favorite` outline/text, `favorite-fill` and `favorite-soft`; unsaved is neutral. Preserve actual saved state/actions; gold never means warning. | Owner H/B; T saved/unsaved/filter behavior; G/W/M themes, hover and keyboard; AT31/35 |
| DS02.j | AI importance | Every tier uses violet `ai` ink, with `ai-soft` for high and neutral ground for medium/low; decorative Sparkles and existing exact numbers/tiers remain. Preserve model, explanations and activation; never clinical confidence or evidence certainty. | Owner H/B; T numbers/tiers/parts; G/W/M themes, hover/focus/touch; AT31 |

`chartPalette.test.ts` now checks categorical identity/order and computes the own-versus-rival CIE76 distance. Blue scientific palettes and study types remain intentional exceptions; the single-action-accent rule never meant removing every blue data encoding.

### 2.4 Decorative category roles — introduced in 5.1.0

Category color distinguishes entry icons and solid tiles, never clinical status, evidence quality, verification, priority or a second action palette. Sidebar icons use blue for Workbench, lavender for Research, teal for Resources and ochre for Automation. Capability icon tiles use blue for evidence, teal for pharmacy, lavender for data and ochre for writing. Menu links, selected destinations, primary actions and focus keep their existing blue contract. Text labels, icon shape and location remain sufficient without color. Scientific palettes retain their data meanings.

Current-hotspot Flame, leading-rank and heat decoration uses the semantic heat family under
DS12.h. Its explicit heat label carries no clinical warning or evidence-quality implication.
This scoped decoration changes no supplied data or clinical priority and leaves new/rising tags neutral.

| Role | Light | Dark | Decorative use |
|---|---|---|---|
| `category-research` | `#7356b7` | `#bca5eb` | Research/category icon |
| `category-research-soft` | `#f0ebfa` | `#29213d` | Lavender category tile |
| `category-resources` | `#19786f` | `#82c8bc` | Resources/category icon |
| `category-resources-soft` | `#e7f4f0` | `#16312e` | Mint/teal category tile/soft ground |
| `category-work` | `#9a602d` | `#e1b184` | Work/automation/writing category icon |
| `category-work-soft` | `#fbeee3` | `#36271d` | Apricot category tile/soft ground |

The existing safety strip stays borderless with its content and semantics intact. Keep current menus, navigation, project/session identity, permissions and the single native composer. The general chat home uses the solid canvas and compact controls described in §2.2. Category color never becomes a status indicator or a new module welcome banner. The current category role values are read back from the shared source; do not copy them into component-specific palettes.

### 2.5 Personal collection and AI annotations — introduced in 5.2.0

Owner H for host controls and B for shared tokens. These roles describe personal interaction or
AI importance, never clinical status, safety, evidence certainty or a second action palette.
Current source readback:

| Role | Light | Dark | Use |
|---|---|---|---|
| `favorite` | `#8f6100` | `#e8bd58` | Personal-collection outline and text |
| `favorite-soft` | `#fff4ce` | `#332b14` | Selected collection control ground |
| `favorite-fill` | `#f4c44e` | `#e8bd58` | Decorative selected-star fill with a `favorite` outline |
| `ai` | `#7c3dbd` | `#c6a0ef` | AI score, Sparkles and score parts |
| `ai-soft` | `#f3eafb` | `#30203f` | High-tier AI score ground |

Foreground text clears the unrounded 4.5:1 floor on its own soft ground, canvas, white surface,
sidebar and neutral hover ground in both themes and contrast modes. `favorite-fill` is decoration,
not text: its outline and label use `favorite`. The proposed favorite seed was darkened by one
green-channel step to pass on the hovered neutral ground. Preserve the category palette and all
clinical/scientific hues. The local annotation treatment introduces no gradient.

Use a filled gold Star only for an actually saved record; unsaved stays neutral. Existing collection
buttons and saved-only filters share this opted-in treatment. Category following is a separate
action and keeps its existing semantics. Every AI-score tier uses violet ink: high uses `ai-soft`,
while medium and low keep a quieter neutral ground; decorative Sparkles accompanies
the label and exact number. Score parts use violet. Numbers, tier thresholds, model, explanations,
popover/keyboard/touch behavior and accessible names remain unchanged. Verify DS02.i/j and AT31;
source/component evidence does not certify every rendered route or production state.

### 2.6 Popularity heat — introduced in 5.3.0

Owner H/B. Current source readback:

| Role | Light | Dark | Use |
|---|---|---|---|
| `heat` | `#ad2f45` | `#e58b9c` | Labelled heat, Flame and supplied trend |
| `heat-soft` | `#fdf0f2` | `#3b121c` | Heat identity and rank-decoration ground |

These public popularity roles reuse the measured red primitives while clinical notices retain
their own danger-role contract. Keep the actual value/unit and period scope; heat is never harm,
clinical confidence or evidence certainty. New/rising tags remain neutral. The full ranking's
third-place gold medal is a scoped reuse of the annotation family as printed rank decoration,
without asserting personal collection state. Verify source values and labelled meanings under AT31.

## DS03 Tokens and generation

`packages/design-tokens/src/index.mjs` owns primitive ramps, semantic roles, type, geometry and motion. Generate eight artifact families: CSS/host CSS, the Tailwind preset, Element Plus, ECharts, kernel and Astryx themes, Figma tokens and DTCG exports. `dist/astryx-theme.json` and the public `astryxThemeTokens()` function derive from the same table. `src/release.json` binds generated bytes to the package version. Brand identity assets derive from the same roles and shared path through the existing build pipeline.

The React source `apps/web/src/app/theme/evimed.ts` extends the official Astryx Neutral source
with `defineTheme` and the shared token map. Compile its public theme through the official CLI
into `src/app/theme/generated/evimed.*`; `theme:build` writes those artifacts and `theme:check`
checks them before the web build. `ThemeProvider` loads the built theme and Chinese locale,
while the host stylesheet imports upstream component CSS and the generated theme. Production
keeps the existing element reset in a lower CSS layer instead of importing Astryx's full reset.
Runtime theme injection or hand-maintained role copies are not a parallel styling authority.

Never edit a generated consumer to tune a color. Add a new semantic role only when it represents a real reusable purpose. Distinguish a value adjustment, an added role, and removal/reinterpretation when choosing the version increment. Keep engine/theme/version compatibility explicit at the native seam. A release, including current 5.6.0, updates the version constant, package version, generated metadata/digests, consumers and their acceptance together; do not change the upstream kernel version merely because the design-token version changes.

Theme preferences remain light/dark/system. Follow system changes only in system mode; explicit preference wins. Initial rendering should use the preference early. Test switching while a menu, dialog, table overflow cue, graph, selected row and scientific preview are present. An absolute RGB cached by a component must not outlive the surface/theme that gave it meaning.

## DS04 Typography and content density

Preserve the shared sans stack, named CJK fallbacks and punctuation handling. Serif is limited to the wordmark, home headline and document title. Controls, metadata and ordinary sections use sans. Monospace is for code or values compared character-by-character, not a decorative technical costume.

The current size vocabulary is 12/13/14/16/18/20/24/32/40px expressed in rem. Key roles are:

| Role | Size and line | Use |
|---|---|---|
| `meta`, `caption` | 12px with its token line height | Secondary metadata; not essential instructions |
| `ui` | 14px / 22px | Controls, lists and interface text |
| `body` | 16px / 1.75 | Long research prose |
| `reading`, `reading-lg`, `reading-xl` | 16/18/20px / 1.8 | Available reading roles; DS12 defines the compact frontier article |
| `section` | 18px / 26px | Reading sections |
| `heading` | 20px / 28px | Data-section/preview headings and the compact frontier article title |
| `title`, `doc-title` | 24px / 32 or 34px | Page/document identity |
| `metric` | 32px / 40px | Data-page values |
| `hero` | 40px / 50px | A single home brand moment |

Chinese hierarchy uses 400 and 600, not a medium weight that may resolve inconsistently.
Keep 12/13px metadata at 400; emphasis starts at 14px. Explicitly style Markdown emphasis
and interface table headers so browser-default `bolder`/bold never introduces 700/900.
Necessary action instructions use the 14px UI role rather than caption text.
Existing per-template type budgets remain guardrails, not a reason to erase scientific units or helpful instruction. Long reading measures use 560px for 14px UI previews and 640px for 16px prose, within a 720px reading column where appropriate; do not mistake 40 CJK characters for 40 Latin `ch` units. Named text roles supply their own line height.

Distinguish title, lead, added context and source. Each expanded block must answer a different reader question. Do not repeat the same finding in the title, lead, first fact row, quotation and interpretation without new value. Long document titles must remain fully discoverable on narrow screens; two-line truncation suitable for a list summary is not automatically suitable for the document's own title.

## DS05 Geometry and responsive composition

Preserve the shared scale: 4/8/12/16/20/24/32/40/48/64px. Use tighter spacing inside groups and more space between distinct tasks. Apply equal default padding on all four sides of the page column, 16px below 768px and 24px from there. Reserve additional clearance for a floating return control. Align a page title and its main content to the same structural edge.

In the knowledge library's split project views, the list's content block uses the
title's 16px gutter; an inner row container bleeds 8px into it for highlights while
row text keeps the title's edge. The document list and non-split layout retain
their existing gutters.

Use the established width roles: read 720px, page 1040px, wide 1200px with the existing larger-screen expansion, full for a genuinely full work surface. User-resized sidebars and panels are allowed; do not label a valid saved width as a defect because it differs from the default. Related input/configuration/progress/results can share one workbench when they serve the current task and mode under DS22.1. This does not authorize default stacking of complete overview, list, edit and analysis workbenches.

Radii remain tag 6, control/row 8, card 12, panel/dialog 16, composer 24px. Static surfaces do not acquire shadows merely because a theme changes. Keep elevation for real overlays and the composer, using existing levels.

**DS05.r Rounded UI standard (owner, 2026-11-17; H/B/K at their owned seams).** Rounded corners
are the permanent default for visible UI surfaces, cards, panels, menus, controls and their
hover/selection feedback, including future features and revisions. Use the shared per-role radius
tokens and keep state backgrounds, outlines and clipped content aligned with that shape. Preserve
scientific plot axes, data geometry and meaningful glyph silhouettes; apply rounding through owned
components rather than a global radius rule on every node. This does not turn a checkbox into a
radio or alter a chart's meaning. Verify T shared recipes and state classes; G/W/M default, hover,
selected, focus, overflow and overlay edges in both themes. Existing-source checks do not imply
every route has been migrated.

At 390px the page itself must not scroll horizontally. Necessary two-dimensional tables/canvases may scroll inside a named reachable region. At 320 CSS px reflow, preserve critical labels/actions and contain the exception to genuinely two-dimensional content. Intermediate tablet widths, zoom, soft keyboard and short-height viewports need separate acceptance.

Mobile navigation must close after a destination is selected, move focus into the destination appropriately, and preserve project identity. Long names must remain distinguishable without hover, using the DS21 identity rule. Keep frequent actions accessible; move infrequent rename controls into overflow or allow titles to wrap. A compact workflow rail needs an explicit overflow/all-steps affordance, not merely clipped off-screen steps.

## DS06 Buttons links tags and selection

| Element | Meaning | Required behavior |
|---|---|---|
| Primary button | The main executable action in a local task | One dominant action per action group; explicit verb/object |
| Secondary button | Alternative or supporting action | Visually subordinate, with consistent size and hit area |
| Text button | An action with low visual emphasis | Keyboard/focus semantics of a button |
| Link | Navigation or a resource | Destination expectation; return/context preservation |
| IconButton | Compact known action | Accessible name, focus feedback, discoverable explanation |
| Tag | Noninteractive classification/state | Never masquerade as a control |
| Filter chip | Changes a query/selection | Pressed state and clear/reset behavior |
| Tab | A related view in one context | Tab/panel association and correct keyboard activation |
| Switch | Immediate, reversible preference; also the saved choice of a setting that takes effect in a later runtime | Optimistic selection with pending lock and failure rollback; a delayed runtime activation is a labelled switch for what was saved with its effective-time status beside it (integration review 2026-10-26: 「应用启用/应用停用」 text buttons read as states and dropped the label), never an on/off promise of immediate effect |

Page, list, row and selection actions have distinct owners. Apply DS22.2 to header density and export-format menus; a dominant action in a local group does not authorize unrelated actions in the page header.

Keep existing sizes 28 small, 36 default and 44 primary, with 16/20px icons and consistent stroke. Actual pointer targets must meet WCAG 2.5.8 or a valid exception; 44px is a preferred touch target, not a blanket AA minimum. A small icon can have a larger invisible hit area. Hover-only controls must also appear on focus and have a touch path.

Loading preserves focus, the action label and width. For an otherwise enabled action use `aria-disabled`/`aria-busy` with a real activation/submission guard; ARIA alone does not prevent duplicate effects. Native `disabled` still represents a genuine unavailable prerequisite. Use a reserved spinner slot or measured width that survives text/size variants. A disabled action explains the missing prerequisite nearby. Permission denial, missing configuration and no selection are different reasons. A family row that filters, a method row that configures and a capability row that opens a conversation must state different outcomes rather than share an unexplained chevron.

## DS07 Forms and scientific input

**DS07.1 Checkbox shape.** Owner **H**; unchecked, checked, mixed and disabled states. All checkbox inputs use a 16px square glyph with corners derived from half the control-radius token, an accent surface with a contrasting check for selection and a dash for partial selection. `Checkbox`, compact `SelectionCheckbox`, remaining native inputs and selection placeholders share the shape; field padding or rounding cannot turn it into a circle. Keep the native labelled input, Tab/Space behavior, focus indicator and each host's hit area and row footprint; decorative marks neither intercept clicks nor rise above page chrome. Contrast themes use the native appearance. Radio groups remain round, switches retain their track, and square-icon checkbox buttons keep their behavior. Verify **T/W** selection, mixed/disabled behavior, themes, forced colors, geometry and keyboard focus; real assistive-technology acceptance remains separate.

Every input has a visible label and associated help/error. Place units and scale beside the number: proportion 0-1, percent, months, days, hazard ratio, or other actual quantity. Show an example where the scale could be mistaken; preserve the interpreted value/unit in configuration and results. Do not infer an ambiguous unit silently. Use the NumberField contract and the shared quantity parser/formatter specified in DESIGN.md; parse on blur and on submit, retain invalid raw input and never coerce blank to zero. Current local unit rendering and an unlabeled deployed form must be reconciled by revision evidence, not by declaring either universally fixed or broken.

Keep related fields together, progressively disclose genuinely advanced parameters, and separate prerequisites from optional choices. Show a persistent error summary linking to the fields after submission failure; retain input. Chinese IME composition must not accidentally send: H owns host field submission; K owns the native composer. The integration verifies both without implementing a host replacement composer. Allow password managers, paste and available autofill. Do not force whole-study endpoints/effect assumptions merely to start matching or construct a cohort.

Long configuration and literature-to-parameter mapping belong in the main work area. Short edits and previews may use a drawer. A form cannot claim resume/undo/autosave without actual persistence support. Reversible drafts may be local only under an explicit data policy; do not silently store sensitive document bodies long-term in browser storage.

## DS08 Dialogs focus menus and keyboard

List rows contain their internal raised controls in a local stacking context, so those controls remain clickable without covering sticky page chrome. Portalled menus and tooltips retain their own overlay layers.

Modal content has the appropriate role/name, background isolation, initial focus, tab cycling and focus return. Destructive confirmation names the object, count, consequence and recovery. Enter activates the focused control or explicit form submit, never a global destructive default. Escape closes the top eligible layer, with unsaved-content protection when needed.

Use a proven tabbability primitive or equivalent complete logic: exclude negative tabindex, hidden/inert ancestors, hidden inputs, CSS-hidden elements and native disabled semantics such as disabled fieldsets. A selector match is not proof of a Tab stop. Prefer a proven tabbability primitive; a short `tabIndex`/`closest` recipe is insufficient. In particular the first legend of a disabled fieldset has native exceptions, radio groups have one sequential stop, and `checkVisibility()` needs explicit visibility options and a supported fallback. Test nested overlays, roving tabs, unmounted triggers and disabled final elements.

Menus position within available space and scroll when content exceeds it. Test 30/100-item histories at short heights. Selection and focus remain visible. Ordinary notifications do not steal modal focus. Single-character shortcuts are scoped or disableable; commands and native editor shortcuts keep their established ownership. Current shortcut definitions come from the native surface; do not redefine Cmd/Ctrl+Enter independently in host documentation.

## DS09 State truth and recovery

DS22.5 aggregates same-cause first-use emptiness at the parent while preserving independent errors, valid partial results and history.

All lists/sections distinguish initial load, populated, first-use empty, filtered empty, partial, stale, first-read failure, refresh failure, denied and canceled as applicable. Preserve usable prior data with its timestamp after refresh failure. Initial failure leaves a persistent explanation and retry, not only a disappearing toast.

**DS09.1 Loading/content geometry.** Owner **H**; applies when an initial or replacement read needs placeholders. Use the settled component's layout and semantic slots rather than a separate decorative approximation. Medical search keeps one result-list and pagination frame across pending/content; unavailable pagination is disabled and unknown counts stay unknown. Detail readers share `ReaderFrame` for the title, actions, information rail and article. Citation loading retains the actual labelled `Textarea`, with decorative lines inside its padding, rather than replacing the field. Placeholder controls are inert, decorative content is hidden from assistive technology, and each read has one named loading status. Unknown title/body lengths are estimates: preserve real content and natural height instead of clipping titles, errors or recovery to fit a skeleton. Verify **T** shared slots, retained list/pagination/field nodes and pending activation guards; **G/W** narrow/wide layouts and long settled content.

**DS09.2 Merged status and cross-tab markers.** (2026-12-17) A status derived from several reads is shown only when all of them have answered; until then the row is loading, never a provisional status from the first read. When one read fails, keep the valid rows, name the unconfirmed status and offer a local retry; counts, exports and opened details follow the merged status. A guard carried across tabs is subscribed before it is read, so no marker can fall between the two. Verify **T** with both resolution orders and a failed second read.

**Medical-search citation typography.** Owner **H** (2026-11-12). Literature/guideline prose uses the shared `CitationMarker` for single inline positive-integer markers `[1]`–`[999]`: a rounded 20px number face in neutral surface/meta text, without visible square brackets. Original punctuation remains selectable and copyable. A zero-height anchor, explicit sup top reset and positioned face preserve the prose line box. These plain-text payloads have no citation destinations, so their markers have no focus target or invented source link. Keep ranges, statistical notation, nested/escaped brackets, link syntax and bibliography-leading labels literal; drug/trial text is unchanged. Verify **T** source preservation and conservative recognition; **G/W** line height, narrow/wide page/pane layouts and both themes.

**Medical-search original download.** Owner **H**. Read the selected file through the authenticated file endpoint using its signed offer. Preserve observed progress, cancellation and file validation before entitlement confirmation. A failed transfer requires a fresh offer and confirmation; browser handoff does not prove disk completion. Verify **T** transfer and recovery; live-provider availability requires separate evidence.

**Knowledge Base collection adoption.** Owner **H**; apply DS09, DS21.2/3/6/10 and DS22.1/2/8, with AT06/22/35/40/43/48/58. `我的收藏` is a distinct 知识库 view of the account's 文献, 指南 and 说明书. The sidebar retains one 知识库 entry; collections add no standalone sidebar destination or settings tab. Use `/app/files?view=collections&category=literature` as the canonical address, preserving `category`, `page` and `detail` when navigating or redirecting existing collection links. Its list, addressed reader and independent row/selection actions reuse the medical-search frames with collection-specific labels. Keep full natural titles and stable loading/action/error slots; routine selection, counts and feedback must not shift surrounding controls. Initial pending, measured empty, first-read error, success and retained refresh failure remain distinct. Unknown is not zero; totals follow the account response and confirmed changes, without fictitious pagination counts. Confirmed removal leaves the row available for re-adding until refresh or navigation; an older read cannot overwrite the confirmed state or count, and a successful row change cannot erase an independent refresh failure.

Private category/page/detail caches, selection and scroll exist only while the page is mounted and clear on session change; they do not enter browser storage. Scope updates by category and record, preserve safe origin-aware returns, and expire only the affected category's caches at both write start and settlement. Clear obsolete mutation flags at start: cancelling a browser request does not establish that the provider cancelled its write. Verify **T** out-of-order reads, interrupted writes, same-ID category isolation, counts and reader/page restoration. Record **W/M** real-account reads, narrow/intermediate/wide geometry, keyboard and AT evidence separately; component or route tests alone do not certify live-provider behavior or production adoption.

The collection view lives in the same knowledge-base master-detail frame, heading and navigation as 资料. Its pinned category filters belong to the list column; the selected record opens beside that list, or as a page with preserved return on narrow layouts. Pane readers use a complete h2, independent scrolling and container-width adaptation; list/detail requests and recovery are independent. Routine selection replaces the count slot with compact batch controls without adding height. Pending document-search edits cannot overwrite collection URLs.

In split layouts, the shared heading and knowledge destinations sit above both panes, separating navigation from list filters. The collection column is a quiet title/source/date index: complete titles, a shared current-row mark, no repeated abstract, and retained independent selection/actions. Selecting a reader does not change index font weight or title wrapping. Loading uses the same index slots. The reader uses the existing surface role and places `加入资料` as its primary heading action; citation, export, download, collection and original-source actions remain labelled utilities below the title. Compact source facts wrap together instead of forming a tall metadata block; wide readers retain their information rail. Narrow lists and addressed reader returns keep their existing navigation and scroll behavior.

Saved records remain separate from imported 资料 until the person chooses `加入资料`. That action saves the current readable abstract/sections and source information through existing account document intake, offers `查看资料`, and retains the existing `在对话中使用` flow. State the excerpt boundary; never claim complete original text or initiate paid downloads. Signed-reference/session checks and stable account record identity govern the write; repeat saves reuse unchanged content and preserve changed-content history. Wait for the account's medical-search offer before private collection reads; an unavailable offer performs no record read, and an offer-read failure provides retry.

Unknown is not zero. Unread resource data is not a stopped runtime. Unmeasured safety is not zero severe findings. A zero is shown only with its actual scope/denominator/time or explicitly as a ledger count. No result, source failure and no evidence are different conclusions.

Show a numerical progress percentage only with a real measured denominator. Use observed stages and last update for unbounded work. Never manufacture countdowns or stage changes. Long duration is not failure; distinguish connection state from task outcome. Action-required badges count actions the current person can take. Automatic recovery belongs in status, not an unanswerable to-do.

Conversation startup uses the cover's status for plugin application and memory maintenance. Retry these temporary refusals within a bounded wait, keep the same conversation intent and draft, and offer the reader a retry only after automatic recovery ends. During memory cleanup, both the frame document and the cover show 正在整理记忆. Allow two minutes from the first maintenance signal, including repeated refusals. If the bridge is ready but an active opening cannot be handed to it, bound that wait and offer retry; do not leave the cover spinning indefinitely. Keep intentionally suspended and off-screen frames out of that deadline.

## DS10 General conversation and long tasks

Ordinary project conversations use the same blank-home greeting, composer and three draft actions as the default new chat, including its opening cover. Keep the selected project, session and native composer intact; scoped and module conversations retain their own presentation and controls. On the blank home, a multiline draft grows the native editor up to six lines and then scrolls internally; composer actions align to the bottom and remain reachable. Preserve text, selection, attachment and keyboard/IME behavior.

In an explicitly labelled reference section, link only the identifiable title of a numbered
bibliography entry with one unambiguous external HTTP(S) source. Authors, journal details and dates
remain ordinary text; show the title's thin underline on hover or keyboard focus, without a separate
link icon. Preserve the native link, href, copying and the source identity used by inline citations.
Do not guess a title boundary in unstructured prose. Entries without a reliably identifiable title or
unique destination retain their original source links. The host bootstrap delivers this same-frame presentation without
replacing the runtime image. Scope the adapter to native assistant prose; exclude ordinary prose,
code, user/tool content, same-origin links and added source cards. End the scope at subsequent
sections or Markdown blocks, update it during streaming, and restore original presentation on teardown.
Upstream link-renderer support replaces this adapter when available; no session content is rewritten.
Keep bibliography lists within a comfortable reading width, with aligned hanging numbers, consistent
spacing and line height, and wrapping for long text on narrow screens. Preserve the source order and
the authored bibliographic information rather than splitting uncertain fields. For a reliably identified
title, show the title first and the author and publication details below it; uncertain entries keep their
original order and source link. Recognize clear dated Chinese medicine labels, safety bulletins and
dated regulatory communications as well as supported journal entries; keep revision dates with the
source details. The current same-frame presentation does not make the visible title a
native link, so native right-click link actions are unavailable. Screen readers still encounter the original
author-first text; selected visible text follows the displayed order and does not include the hidden URL.

The native conversation is the general operating entry, with one composer. Home/logo/new conversation must not inherit specialist binding, study title or GEO progress. Preserve explicit resume links, history and drafts. Simple tasks can finish as text; ordinary Office/code/data files are valid deliverables without a professional-report ceremony.

Keep the active conversation title, view tabs and header actions on one compact row, including the native nested tab container. At the top of the scroll area the first message must begin below the header at desktop and phone widths. For an assistant answer with an explicitly labelled numbered reference list, render inline single-number citations as keyboard-accessible source links only when that same answer identifies one unambiguous external source for the number. Preserve the original text for copying and leave missing or ambiguous references as text; never infer a destination. Keep the native message and composer intact.

Conversation citation links use a circular accent-soft number face: show only the number, without visible brackets, and strengthen the accent on hover or focus. Keep neighboring citations and their targets distinct in light and dark themes; retain the source brackets when copying.

The current same-frame adapter places visible citation links in a separate overlay; their Tab order follows the document rather than the prose, and offscreen links are not focusable. This is a known accessibility limitation to resolve through a supported native Markdown extension; do not count the overlay as proof of in-prose keyboard or screen-reader navigation.

Make the input's project/material scope understandable. Editable examples illustrate real tasks and do not fabricate completed work. Use task-oriented labels in the ordinary menu; raw diagnostic commands such as `loopx-init` belong behind an appropriate operator or advanced surface. Useful model selection may keep its actual model name; a blanket ban on every technical identifier must not erase an intentional user choice.

**K owns native stream scrolling, composer Enter and IME behavior; H owns its own fields and B owns routing/reconnect acceptance.** A missing upstream behavior becomes a kernel-seam/upstream issue, not an instruction to duplicate the native UI. Streaming follows only while the reader is at the end. Upward reading/selection suspends following and exposes return-to-new-content. Restore authoritative history on refresh/reconnect, without resubmitting or duplicating events. Cancel stays pending until confirmed; leaving a page does not cancel it. Retry explains whether it creates a new run or actually resumes existing work. A failed specialist binding cannot silently masquerade as a successful specialist entry.

LoopX owns its goal lifecycle. Present start, pause, state and meaningful progress through its supported controls. Unattended tasks do not wait indefinitely for a person who is not there. Clarification displays what is needed and why, accepts a real response, and does not reopen answered requests. No confirmation UI bypasses sandbox restrictions.

## DS11 Medical evidence and delivered output

Medical provenance loads where the task/content calls for it. Preserve direct/synthesized/derived distinctions and their existing domain contracts; the browser must not infer them with ad hoc text matching. Original passage, generated explanation, source availability, formal evidence quality and automatic/human checks are distinct dimensions.

A readable path connects conclusion, source, retained support and original material. Provide available title/date/identifier and location, declaring missing information. Do not label generated summaries as verbatim quotations. Retraction/update status requires reliable metadata. Publication, discovery and generation dates remain separate.

The current professional policy delivers usable work with findings and explicit verification limits; ordinary file checks are advisory. Do not revive whole-package withholding as a frontend rule. Preserve actual backend refusal boundaries for unreadable/missing/corrupted/security-relevant failures. The UI must not downgrade a completed but limited result into a generic failure or claim that accepted means all claims verified.

Keep SAFETY information and claim-linked check marks understandable without raw validator prose. A check label names its actual scope and version. Unknown verification remains unknown. Edits invalidate automatic inheritance of a check badge; downloads identify the corresponding version. Clinical limitations remain attached to the affected conclusion and survive copying/export.

## DS12 Frontier feed and reading

**Current design baseline for 精选 (owner-approved desktop view, 2026-12-02).**
At `/app/frontier`, put the seven view links in a horizontal row beneath the page
title, with 分类筛选 and search on the right at the same height. When filters are
active, show a reset action in the toolbar to clear them. Dismissing the filter dialog
returns focus to 分类筛选 and preserves the feed’s scroll position. When there are safety notices, give
them their own strip below that row. The main column is a single timeline grouped
by publication date. Page the timeline from newest to oldest, group a Beijing calendar date
under one heading across pages, and include the year for articles from earlier years. Show the date and count above its group and keep the unread
toggle on the right. Within the timeline, feature the day's headline in a large
deep-blue card, followed by light article cards with their publisher and category
visible. Beside the timeline, show the ranked 实时医学热点 with its full-ranking
link, then the current conference card when one is available. This composition
takes precedence for 精选 over earlier cover-first masonry, page-left navigation
and popover-only hotspot layouts. Use the live content for titles, counts and scores.

The daily brief places the current full Chinese date and weekday beside the 日报／周报 navigation on desktop and phone.
It opens a vertically scrollable list of published editions and updates when another issue is selected.
The issue header retains the article count, reading time and publication time. Highlight the issue
being read. Previous and next issue
links show their destination dates because publication days can have gaps.
The AI minute shows the entire published paragraph on opening the issue, at a compact reading width.

The November 26 local discovery candidate, requested against the Xiaohongshu web browsing
pattern and then extended to every Frontier page, used a full-width reading area.
The December 2 timeline order applies to Selected, All and followed article feeds.
A publisher-supplied image is displayed on its article without changing its place in the timeline.
The cover meets the card body flush. Only the card’s outer corners are rounded, and a soft
shadow deepens on hover or keyboard focus. A wide single card carries its cover down the left edge.
Within each date group the next pictured article starts below the shortest column.
Source image proportions and text determine each card’s height. Search results use the same
masonry layout in the requested order. Daily highlights with mixed image availability use
compact summaries with a thumbnail where supplied. Tracking approvals, guideline updates and
congresses, briefing sections, followed-zone updates, health-topic cards and text digests use measured
two-column masonry on wide screens and one column on phones. List thumbnails use a 4:3 crop,
160px wide on desktop and 96px on phones, while mixed daily highlights size their thumbnails to
available width. Source images appear when supplied by the article API. Personal recommendations
use source-image reading cards when media is supplied; detail routes
show an available source cover and a quieter reading canvas. The evidence-zone directory,
overview sections, article/card tabs and source introduction use rounded white surfaces.
The zone panorama and its eight workbenches share a navy cockpit. Zone headers and directory
cards present their title, scope, identity and supplied facts directly. Medical-hotspot rankings use numbered cards in two-column measured masonry,
with headlines and source facts on the left and supplied heat plus a 120px trend on the right.
On phones, cards use one column and the heat summary follows the text.

Frontier's page-level navigation stays at the top at every viewport width
(owner follow-up, November 26). Following categories, directory scope, tracking segments
and article reading modes use top rows that scroll locally on narrow screens. The zone
panorama arranges its eight module links around the current zone title on wide screens.
Information sidebars and article contents indexes retain their reading roles.
A compact spacing preset reduces the discovery header/body gaps without shrinking touch
targets. Wide follow navigation fits its view choices, scrollable categories and management
actions into one row. Personalized recommendations use the main discovery feed's maximum column density but
cap each topic at its actual article count, so sparse groups fill the row without empty
reserved columns. Their covers stop at 16rem high. Topic groups and server order remain
unchanged (November 26 density follow-up).
Article covers use only API-supplied source thumbnails or article media (November 26 owner
follow-up). Missing or failed images collapse to a text card; generated theme photographs
are no longer article fallbacks. Detail readers can try the remaining supplied images.
The knowledge plugin retains original article images through its protected media store;
an unrelated recommendation image never substitutes for an article without a picture.
Source names can display a locally cached official icon matched to the displayed publisher.
When the icon is unavailable or fails to load, the source name fills the space.

Cards keep actual titles, source identity, date precision, safety flags, AI score disclosure,
tags, collection and overflow actions. Sticky date headings retain the article count and the
unread filter. Measured masonry rows preserve keyboard order
and existing card positions when a page is appended. Surrounding controls use existing tokens, with no token
release. This is a local visual candidate; fixture screenshots are not authenticated
production acceptance.

AI-brief field titles use the existing 14px UI role at 600 weight in the accent color
(owner, 2026-11-12). Apply it consistently to the interpreted-study label, point labels and quote
caption; these are static section identifiers, not links. Keep the reading measure, separators and spacing.
The compact article typography (owner, 2026-11-13) uses existing token sizes: 20px/600 for the balanced
title, 14px with relaxed 1.625 leading for the lead, AI points, quotations, full text and recommendation prose;
section headings and AI field labels use 14px/600, while source/date/auxiliary metadata uses 12px regular. Do not enlarge prose at desktop breakpoints. Preserve source/score
controls, browser font scaling and complete titles. The article-view type budget remains six pairs.

Keep distinct visible dimensions: view, category, specialty, source, publisher province, evidence type, date and follow/read state. Group related decisions instead of treating all choices as one flat menu. Keep required destinations discoverable; do not remove them merely to lower a count.

The November 16 workbench revision makes each primary navigation row one continuous 36px surface
(44px in the mobile drawer). Current module links use an unfilled row and accent icon. GEO/VCR keep their existing guide and slim marker. Nested touch targets are 44px in the mobile drawer. Preserve existing links, resize/scroll behavior and mobile focus.

Outside the November 26 discovery candidate, Frontier navigation and classification use a sticky 12rem page-left rail beside the content
(owner, 2026-11-18). Its seven links use `aria-current` and the shared navigation recipe.
In 我的关注 the same rail holds the follow list below the primary choices. Use the searchable
page's 版面与筛选 drawer when the page is narrower than 768px. The global workbench offers one 前沿动态 link to the default feed. Put category, specialty, source, publisher province, industry kind,
evidence type, applicable time, saved-only and ordering behind one compact 分类筛选 entry.
Its count reports applied dimensions; an addressed filter does not automatically open the panel.
Opening the panel preserves query state. Use the shared MenuSelect: a soft neutral 36px trigger, 8px corners, readable field labels, a trailing chevron and checked options; menus match their trigger and scroll within 320px/the viewport. Mobile targets are 44px. Use labelled compact selectors in two columns where room
permits, full-width multi-selection groups and switches, a title/close action, a scrolling body and
a persistent clear/result footer. Choices and reset stay local until 查看结果 commits all pending conditions in one URL update and
requests the results. Close/Escape discards the draft; reopening restores applied values. Pending
specialties do not fetch related tags. The saved-only switch shares the compact two-column grid;
specialty multi-selection starts collapsed and reports its selected count/names. Search, unread
controls and actual destination navigation remain immediate. The page has
no horizontal tabs or filter rows outside the discovery candidate. Its current-view title scrolls normally; the single shared
search/navigation row belongs to PageShell's measured sticky `contextBar`, joined by safety notices
in the selected view. View-specific segments and evidence-zone scopes also belong to the page rail.

Reuse the existing typed Toolbar declarations and shared filter-panel renderer, menus and
specialty controls; do not duplicate query state. Keep view navigation outside the filter panel. Sidebar single-choice menus are capped at 320px and
the available viewport height, scrolling locally rather than stretching down the screen. Option rows
are 36px on desktop and 44px in the mobile drawer; all options remain reachable by arrow/Home/End keys. Preserve grouped specialty multi-selection, follow
actions, tag removal, clear/reset, suggestions and IME handling. Search remains mounted across
query and view transitions. Mobile uses the Frontier drawer. Category changes leave it open,
view/destination changes close it, and nested popovers own Escape before the drawer. The desktop
default is a 52px icon rail on every page, with 工作台, 研究, 资料, 自动化, search and bottom inbox/account entries. Each control retains its accessible name. The former 对话 category lives under the home entry. There is no separate desktop expand button. New Chat appears only in the logo menu, not under Workbench. The logo reveals a brand header and 新聊天 above two vertically stacked, independently collapsible groups: 我的项目, then 最近会话. Do not use horizontal tabs. My Projects opens automatically when it has visible projects, unless the person has manually collapsed it. Show the first five project entries initially; when more exist, offer 全部展开, with the expanded list internally scrollable after the height of ten project rows. Their conversations require explicit expansion rather than opening automatically for the current project. Recent history starts expanded without repeated project-name suffixes. Omit the generic default project entry here while keeping its conversations in recent history. Preserve other actual project names without a management disclosure or redundant outer heading. My Projects and Recent Conversations group headings use the existing UI role (14px/22px, 600 weight) with secondary ink (`text-text-2`); project and conversation rows use UI/400, with inset child containers. A current project uses the shared selection surface and retains 400 weight. Caption-sized metadata must not stand in for these primary headings. One search icon in the brand header replaces the pin action and opens a shared project/conversation search dialog. Remove the project search icon and inline recent-search field. Empty search shows recent conversations; a query matches project names and conversation titles, and a project result reveals its own conversations without creating or silently resuming one. The shared modal owns focus, Escape and return focus; moving the pointer away from the sidebar does not dismiss it. Restored opener focus keeps the sidebar visible until real pointer movement or keyboard exit; synthetic pointer-over events after an overlay unmount must not hide that focused opener. The create action alone shares the My Projects heading row, vertically centered, with its input opening below. Collapsed content is not rendered; mobile keeps its labelled expand entry.
The desktop rail provides the neutral base beneath the inset menu and full-height content canvas.
Every page uses the shared panel radius and soft edge shadow, with category flyouts above.
The canvas begins beside the 52px rail. Mobile and embedded shells fill the available viewport.

Hover or keyboard focus shows that category's menu to the right without changing the route or
shifting page content. The account avatar opens a 224px wide card beside the rail, aligned
8px above the bottom edge, including when the navigation column is pinned. Its height follows
the visible entries and its contents scroll when space is short. The avatar, name and membership
link sit above a divider and the account actions. Other previews and the pinned column use the
saved sidebar width (284px by default), with 4px top/bottom insets and a 4px gap beside the 52px rail.
Panels use the existing 16px radius, solid surface and single hairline edge. Long menus use one bounded internal scroll area. Leaving the rail,
menu and owned popovers closes it after a 220ms crossing grace. Category switches close old popovers
while preserving selections. There is no pin button. Cmd/Ctrl+B persists the selected category's resizable
full-height column beside the rail; hovering never changes this preference. ArrowRight enters the visible menu
and Escape returns focus after nested popups close. The mobile drawer remains full-height,
with its labelled click-operated expand control and all groups in one natural scrolling flow, so expanded sections push conversations and
account utilities downward. Narrow embedded pages also use the Frontier drawer. Existing toolbar layouts remain unchanged for other modules.

Rail captions and account-avatar initials retain regular weight; the current category is identified by its surface, ink and expanded state rather than caption-sized semibold. Filter entries use the shared accent text role on accent-soft, including while open or applied. Hot previews use the shared ordered `List`, and full rankings use an ordered masonry card list. Both retain rank semantics, tracking attributes and existing whole-item links.

Publisher province (owner, 2026-11-12) narrows the existing feed, without a new tab. Use the
plugin's explicit source-organization province, not the geographic subjects of an article.
Keep all supported provinces reachable in the shared compact, scrollable selector, with the selected
province visible in its named trigger and an unrestricted reset. URL, paging, refresh, reader return and cached pages retain
the same province. National and unclassified sources remain in unrestricted lists only. An
empty province result stays empty; do not substitute nationwide records. Preserve ordinary
newest-first feed order and the chosen keyword-search ordering.

Frontier uses the 1200px wide container, with the opted-in 1280px maximum at viewports at least
1440px; titles/summaries remain bounded by the 640px body measure.
Search uses the standard 36px field in the measured sticky context bar. On fine-pointer desktop its
width grows from 320px to 640px when stuck or while focus is within, constrained by available space, using the
200ms motion token; reduced motion removes the transition and phones/coarse pointers stay fluid. Preserve mounted search,
suggestions, IME, query state and activation behavior. The page title may scroll away while search
and selected-view safety stay visible. In standard themes, width is the only visual change to the
field on focus. Keep the resting border, background and shadow. Forced colors uses the system focus indicator.
Normal expanded safety notices scroll internally within
`min(16rem, 30dvh)`; measure the resulting chrome so date headings remain below it.
Verify G/W/M focus, typing, disclosure, resizing and physical scrolling rather than assuming a fixed
header height. Article spacing and relaxed summary leading distinguish metadata from reading;
date headings use the compact page-canvas treatment in DS12.t.

**DS12.s Measured sticky composition (5.3; owner H).** Frontier opts into the shared
`PageShell.fullWidthStickyChrome` seam. Once actually stuck, expand the bar to the actual scroll
viewport width, including sidebar-pinning/viewport changes. Keep the search's leading edge aligned
with its resting position throughout the transition so it expands only to the right. Retain the
16px phone/24px desktop trailing gutter, the same opaque `bg` canvas and 12px lower corners, with
no added separator or shadow. The band width, margins and compensating left padding transition
together. They and the safety condensation use the shared 200ms motion token and easing. Reduced
motion skips the transitions. The option defaults off and aside readers retain their column. The same mounted
search field/handlers remain while safety becomes a compact count pill beside it. Its rounded
popover shows the same supplied notices with readable titles/source links in a
`min(20rem, 60dvh)` scroll area; the real overlay retains shared border/elevation and focus behavior.
Failure has retry; absent/loading safety reserves no entry. The preserved full strip is inert and
aria-hidden when condensed, so it adds no duplicate keyboard or reading stop. Continue publishing
the actual bar height through its transition so date headings and scroll padding
remain below it. Determine the stuck threshold from a stationary flow anchor before the bar;
changing bar geometry must not move its own threshold. The opted-in scroll viewport uses
`overflow-anchor: none` to avoid native scroll correction during condensation. The scrolled view floats 回到顶部 at the lower-right corner of its own viewport. It focuses
the title and scrolls the page. The rounded button changes ground and lifts its arrow on hover.
Reduced motion removes the lift and makes scrolling immediate. Move safety focus from a disappearing full/compact branch or its
popover to the visible branch. Verify T stuck/unstuck, focus handoff, counts/absence/failure and mounted search; G/W/M actual
scroll/pinning/resize, transition/reduced motion, popover focus/Escape/return, phone and themes under
AT18/22/29/31. Source or fixture evidence does not certify every browser/assistive-technology path.

**DS12.h Current-hotspot preview (5.3, owner H).** Put 当前热点 at the trailing end of the sticky
search bar so the reading column uses the space formerly taken by the ranking rail. The flame
trigger opens a viewport-bounded rounded popover. An icon-only phone trigger retains the same
accessible name. The preview preserves the top three, including the existing surge-topic seat,
supplied heat and links. 完整热榜 opens the full board. Verify click, keyboard open and Escape,
focus return, scroll and narrow layouts.

**DS12.b Full ranking (owner H; November 27 layout update).** The period-specific
医学热点 / 本周热榜 / 本月热榜 heading and actual event count sit above an ordered masonry list.
Each event occupies a white rounded card with a subtle border. Wide screens use two columns
and phones use one. Printed rank and neutral new/rising labels precede the headline. The first
three ranks use heat ink and a soft ground. When supplied, the first three current events carry
a short latest update. Source or period metadata stays below the headline. Labelled heat and a 120px trend occupy
the right side on wide cards and follow the text on phones. Each stretched native event link retains whole-card keyboard focus and the full title.
Keep period selection, stamps, source attribution and current-only health-question topics.
Heat is shown only when supplied. The current board's trend uses the actual timestamps of
preserved readings within the last 24 hours; two measured values suffice even without the
six-hour rank comparison. Missing event readings and collection gaps longer than one hour
break the line, with no invented or recomputed historical values. Each newly recorded snapshot
refreshes heat and trend even when ranks do not change. Fewer than two readings show
「暂无走势」. This December 1 data/timing repair does not certify the November 27 card layout,
whose full visual verification remains pending.

Safety notices use a borderless `danger-soft` surface with 12px corners and 16px horizontal padding (owner,
November 17). Use `danger-strong` for the icon and 14px label, neutral article/action text, and the
same surface for retryable failures. Below 640px the newest title occupies its own full-width line.
Keep counts, source/time, article links, expansion and retry. Sidebar filter popovers use bottom placement at
the same sub-1024px breakpoint as the global drawer, retaining viewport collision handling.

**DS12.p Feed continuation and affordances (5.2; owner H).** The Frontier article feed has no
routine Load More button: a bottom sentinel in the actual content scroll container requests the
next existing page. Retain query/filter/cursor semantics, article order, date grouping and reader
return. Guard concurrent next-page reads and obsolete-query responses. The pending read has one
named loading status; failure keeps existing articles and exposes a persistent retry action.
Exhausted or empty results start no next read. This continuation rule is limited to the Frontier
article feed; other modules keep their adopted paging or ShowMore controls. Cards use a quiet
neutral hover ground and blue title on hover or keyboard focus, retaining the focus outline and
independent nested actions. A collection Star may subtly scale/tilt on fine-pointer hover; its hit
area, saved state and action do not change. Reduced motion removes its transform/motion, and touch
does not rely on hover. Keep solid surfaces without gradients. Verify T repeated intersections,
query reset, stale responses, failure/retry and exhaustion; G/W/M actual scroll-root triggering,
keyboard/nested actions, fine-pointer/touch and reduced motion under AT22/29/31/35. Source checks
alone do not establish rendered or whole-product acceptance.

A card opens its addressed reader. Source/date/title/summary have a consistent hierarchy. Clean publishing boilerplate and promotional noise through the content pipeline while preserving factual identity. List summaries end coherently; do not cut statistical expressions into misleading fragments. Dates identify publication time or clearly labeled discovery time, with the product's declared Beijing-time display where required. A score explains importance and its time/method scope, not clinical certainty.

**DS12.t Date-group timeline (5.3, owner H).** Keep the heading in a compact opaque page-canvas
row with a 48px minimum, the date and count in separate type roles, and a 16px CalendarDays in a
24px rounded information badge. Align it with the desktop timeline. Keep the native per-day sticky
containment under the measured search bar. The 1px timeline connects real nodes aligned with the
metadata controls. Phones use a narrower gutter. Keep the ListFilter control in the first group.
Use a rounded neutral surface at rest and the information ground and ink on hover or selection.
The line and glyph are decorative and add no focus target. Cards show only an actual precise
clock; date-only records leave that visual seat empty with their timeline dot, omit the repeated
same-day label and retain the actual source date as assistive text. Preserve date-only precision,
group/order logic, query filters and article counts; a timeline does not invent clock times or
evenly spaced events. Verify T date/group/order/filter and source-precision preservation, plus
G/W/M desktop/phone, sticky heading, expanded safety and theme geometry under AT22/29. This is a local visual contract, not a
whole-product or real-account acceptance claim.

Use one concise lead, distinct additional key points and genuinely additional interpretation. Keep original-source access in a predictable upper action area on desktop and a labeled accessible action bar on mobile. Avoid three competing original-source buttons in one visible region. Long readers need section navigation; ensure the fixed action bar does not obscure focus or final paragraphs. Events and evidence zones preserve source relationships, authorship and read/return paths.

The 证据专区 link in 前沿动态 opens the unified native/source directory (`scope=recommended`).
Its page-left children are 全部专区, 临床专区 (`libraryView=catalogue`) and 我的关注 (`mine`,
followed zones excluding ownership). Nest them directly under the parent using the shared
indented navigation recipe and quiet child marker; no duplicate peer group or header tabs.
Use the shared navigation-item focus and selected styles.
Expose the current Frontier destination through `aria-current` and the active zone scope through
`aria-pressed`. Evidence readers retain Frontier navigation and their directory return context.

全部专区 shows merged searchable zone cards with one footer action, 关注 or 已关注, deduplicated
only by explicit associations. In 临床专区, 分类方式 selects 临床专科, 学科,
疾病 or 平台扩展. Each curated entry shows its version, source link, code status and associated
zones. Mark pending disease codes 代码待核验. Multiple catalogue paths for a zone share its
canonical URL and follow state. An empty entry offers 检索相关动态 without creating a zone.

Catalogue associations use explicit specialties and primary title/keyword topics; scope-only background mentions do not establish a relation.

更多操作 → 目录对照与匹配. Its rows expose proposed associations
and open the selected zone's 匹配规则 or 内容匹配 tab. Keep inclusion and exclusion side by
side on desktop and stacked on phones, with aliases and terminology in a disclosure. Distinguish
API-backed zone contents, preview candidates and items requiring review. The preview applies
only to the current review.

The canonical overview offers all eight V3 core functions for every zone. Product 360° shows its
empty state when the zone has no confirmed product profile. Address each workspace by
`tab=functions&function=<key>` and show what its counts cover. Use the official editions for
directory differences, actual registry records for trial comparisons and the user's saved
selection for evidence-package downloads.
Lead the overview with available sourced progress or important updates. The 最新进展 brief
uses a single column spanning the card's inner width at every viewport size. Place the cockpit
panorama after the lead, followed by the other populated sections and the latest feed.
Use the shared folded 内容导航 for more than two entries. Rounded sections stack on narrow
screens and retain their source links.

The old `/app/frontier/zone-matching-demo` address redirects to the unified directory.
Legacy `library`, `community` and `factory` scopes resolve there. Old `owned`, `following` and square
personal links resolve to Following. Preserve search when normalizing scopes and clear retired
filters. The migrated account service's zones remain in the same grid, with their existing readers and
legacy `/app/evidence-zone` links.

At narrow widths the Frontier drawer holds the same choices. Destination changes retain
existing routing and query reset behavior and close the drawer; category changes keep it open.
Search and action hit areas remain usable without a duplicate destination or filter row in the content.
Use provider ownership flags and the account-owned list to separate destinations; never
infer ownership from a matching display name or treat a failed ownership read as empty. Display supplied
zone avatars in a reserved slot with an equal-size missing/failed-image fallback and a
matching directory skeleton. Images supplement the full title rather than replacing it;
read them through the authenticated same-origin image route so hosted content policies also
permit the image without allowing arbitrary remote sources.
All three directory destinations use the shared `新建专区` action and creation drawer. Show creation actions only after the current account's existing `create-permission` check confirms `1` or `"1"`; pending, denied and failed checks hide them. Apply the same rule to seeded links and reader creation entries, and retain server-side authorization. Preserve
AI drafting, manual setup, keyword/sample feedback and recent-match preview. Square
publication is optional and expands the original identity, avatar, description and complete
access/participation fields in the same scrolling body; the final action stays fixed.
Reading and following existing zones remain available without a creation grant. Publishing
creates and explicitly associates both records for the initiating account, retaining the
provider's access checks. Existing same-named records are never silently merged.
Switching destinations clears the previous search, ranking and platform catalogue selection.
Square ranking controls distinguish their categories with small markers using existing
series roles: amber for `活跃榜` (2), rose for `高赞榜` (5), blue for `热议榜` (1),
and violet for `同评高分` (4). Keep `推荐` neutral and retain full text and selection
indicators. The same marker follows desktop options/current selection and mobile
filter-sheet/applied states. In the square card footer, the supplied popularity tags use
matching tinted backgrounds with readable ink text. These colors identify categories;
evidence quality and unrelated metadata retain their existing roles.
Personal directory cards represent zones: use `证据专区` for their section heading and
zone names for their accessible lists; `证据卡片` names the evidence items within a zone.
Platform, Square and Following use the shared directory cards introduced on 2026-11-10.
Each compact tile has a 64px rounded-square picture on the left, the full wrapping
title beside it and a supplied description. Contain the original image without cropping,
and retain the same slot for missing or failed images. A stable footer places truthful
counts and metadata on the left and the follow action on the right. Use the shared
Card/List/Button roles, one native link across the tile and independent action targets.
Grid columns follow the available content width with a 17rem minimum capped at that width,
collapsing to one column in narrow containers. Skeletons match the picture/text and footer structure.
Zone loading reuses settled card frames and page slots (DS09.1): source entry/access gates,
introduction/background and references keep the same responsive reading composition as the
loaded page; provider reads still wait for authorization. Evidence remains usable when the
independent introduction is pending or fails. Overview previews reserve three evidence cards.
Native topic headers, overview modules and cards, association controls, follower/selection
rows and review queues each use their own content anatomy. Decorative placeholders are inert
and hidden from assistive technology. Unknown text lengths are estimates; never clip loaded
prose or retain absent sections merely to match a skeleton.
Following combines followed native topics and original evidence zones, excludes owned records
and represents a linked pair once when its native topic is visible. Keep meaningful
tracking/evidence groups, source-specific failures, full search, scoped count
labels and one genuinely empty state after all reads settle. Failed creation must preserve
known saved work and editable rejected publication fields. Unknown publication outcomes
allow readback, and a known published id allows association recovery without creating again.
On reload, recover by the attempt id; do not store avatars or publication/profile drafts in
browser storage or carry them across accounts. Mocked writes and real account publication
are separate acceptance evidence.
Zone introductions precede evidence-list controls and share one 14px/22px text rhythm for the
description and background. Preserve paragraphs and the reading measure. On wide hosts the
reference list accompanies the whole introduction, controls and evidence flow, with hanging
numbers and journal/year metadata. Folding the background lifts the following main-column
content without waiting for the reference list's height. On narrow hosts references follow
the evidence. Use actual container width for embedded lists and overview previews, and
reuse the PageShell aside for standalone detail. Keep references visible and their full
source dialogs reachable. Host width alone selects the layout (owner, 2026-11-12): wide
standalone and embedded details retain the main column's width and left edge with or without
references, including when loading resolves without references. An empty reference track
has no heading, divider or complementary landmark; narrow pages remain one column.
Distinguish the evidence list through its section heading and
cards; ranking and search sit with that list, without repeated horizontal rules. This rearranges supplied
content without shortening it, inventing a summary, or changing retrieval and interaction state.
The detail return is a secondary `返回专区` button with a back arrow. The owner's smaller-type
request scopes the browsing detail to a 20px/28px page title, 16px/24px semibold section
headings and evidence titles, and 14px/22px introduction/background prose. This overrides
the larger page/reading roles locally; shared document readers keep their own roles. Evidence
cards place caption-sized source/type/date information above the title, with a two-line
14px excerpt below; this scan preview opens the complete reading record. Keep a small
source-kind icon instead of repeated filled type tags. The unboxed evidence toolbar
keeps Latest/Score/Discussion choices visible with an accent-soft selected state, including
on phones, where search uses its own complete row. It omits manual refresh.
Inline citations use the same rounded number face as medical-search readers, without
visible square brackets. Supplied source targets use an accent-soft face, accent hover/focus
and at least a 24px button around the 20px number. Hover/focus belongs to that marker's
named group, never an enclosing disclosure or card; sibling markers stay unchanged. The zero-height anchor must not alter
line spacing or overlap adjacent text. Keep the original reference identity and restore
focus after source reading, including citations in expanded background dimensions.
Unavailable references remain literal text without invented actions.
Reading comfort uses secondary 14px/22px evidence previews within 560px, at least 16px card padding,
and one toolbar-to-evidence spacing group. Standalone references use a 288px companion
with a 32px gap only when the host has 1040px of room; narrower hosts use the centered
720px reading column and put references after evidence. On narrow headers the title has
the full row and actions follow below, with balanced wrapping that preserves the full title without shrinking it.
Reference companions reuse the secondary 16px/24px section heading and muted, unruled rows. Preview
titles in two lines and journal/year metadata in one; retain full accessible names, hover
previews through the shared `Tooltip` and complete source dialogs. Native `title`
tooltips are absent; reader timestamps and collection refresh share the same primitive,
with the exact timestamp as an accessible description and keyboard access to refresh.
A native topic offers overview, updates and evidence cards. Explicit,
account-scoped source associations preserve separate identifiers and permissions; matching
titles never constitute a link. Unassociated source zones remain reachable and old links to
associated zones resolve to the topic's cards tab, preserving card kind and return scope.
Association changes do not subscribe, publish or copy content. Source authorization failures
remain local and actionable; they never hide the cards tab or imply zero evidence.
Follow status on source zone cards and details comes from the account's following list.
Keep the content readable during status loading and failure, offer a local retry, and refresh
membership after changes. The linked source cards view offers the source follow action;
linked native views label their separate subscription `关注动态` or `已关注动态`.
Back and Forward restore cached zone records, scroll position, expanded directory rows and
the source reader's loaded pages and local search. The URL remains the directory filter
authority. Revalidate on entry and after confirmed changes. Bound these caches in memory
and clear them when the account session changes.
The migrated hub, zone and card reader use existing page,
toolbar, tab, list and dialog primitives. Preserve classification and ranking choices,
always-visible zone introductions, background leads and reference lists (including reference-only
payloads), complete knowledge/academic card details, follower discovery and authorized
participation. Creation/feedback/review failures retain drafts; writes have pending guards and
visible settlement. Initial failure and retained refresh failure are distinct. Session changes
invalidate private reads/state; credential expiry offers sign-in recovery. Acceptance must
distinguish mocked write coverage from real read-only provider validation. Scientific charts
retain supplied gauge and radar series as well as bar, line, scatter and pie data. A chart that
cannot render shows its readable data alternative without hiding the rest of the document.

Evidence-card detail uses an addressed reading dialog (owner, 2026-11-12). At `lg`, the
1040px page-width panel contains 640px prose and one sticky 192px contents rail; narrow
hosts retain one column within the read width and a footer contents Menu. Never render both
navigation controls. Keep the title in the document role, section headings and prose at 16px,
metadata at 12px, and nested headings subordinate. Only the supplied core conclusion receives
a quiet neutral surface; all sections, charts, source links, participation and discussion remain
available. Small fixed footer actions preserve count widths and the factory action extension.
Initial loading and settled content share column/header/footer geometry, and resizing retains
the article and drafts. Section navigation focuses its actual heading. Verify wide/narrow and
dark layouts, loading geometry, nested-dialog focus, dirty exits and factory actions using
isolated fixtures; do not report mocked interactions as real publication or review.

Clinical/practical feedback uses one accessible fieldset with a clear question/mode header,
vertical full-label choice rows and a separated, dimensionally stable submit/status footer.
Use native Radio for single choice, Checkbox for multiple choice and distinct group names
for separate questions. Preserve the source answer text and known counts, including zero;
never fabricate refreshed participation totals. Selection, pending and completion keep the
same row and button geometry. Failure preserves choices and leaves local retry guidance.
Verify independent questions, duplicate labels, keyboard selection, long narrow labels,
failed retries, repeat-submit guards and all state geometry with simulated writes.

The zone navigation also exposes `证据工厂`: the current account's permitted pending-review
queue, full preview, confirmed publication and suggestion-driven regeneration. Keep the
factory in the frontier shell; do not add a second sidebar destination or restore historical
unmounted workflows. Reads show loading, empty and failure distinctly. Pending writes cannot
repeat, failed suggestions keep their draft, and regeneration submission never means completion.
Queue identity and permission are verified server-side; review credentials are account-bound.
Real publication/regeneration and read-only acceptance must be reported separately.

For these migrated cards, the addressed overlay MUST retain one 720px reading column with
the 640px prose measure, a scrolling document body, and a persistent header/action footer.
Do not use dashboard width around a single narrow article. A compact shared contents menu
MUST reflect the sections actually rendered, without duplicating the article's nested Markdown
headings or the guide recommendation vote. Section navigation and discussion jumps respect
reduced-motion settings. Publication/review dates use the shared Beijing-time formatting and
retain their original semantic timestamp; date-only records must not acquire an invented clock.
Loading, local feedback and pending actions preserve the dialog frame and neighbouring controls,
using the shared layout-stability and button contracts. The scrolling body fills the available
height even for short or failed reads; narrow action rows and count slots remain fixed through
data changes. Browser history and addressed card changes MUST preserve unsubmitted discussion
through the same discard guard as local close, with cancellation restoring the draft and focus.
This is the intended interaction
contract, not a claim of universal zero movement. Chrome acceptance on 2026-11-04 covered
390px and 1024px knowledge-card reading, stable loading/content footer geometry, keyboard
section navigation, layered Escape/focus restoration and cancelling browser-back with a
discussion draft. Touch, assistive technology and real-account mutation acceptance remain
separate from those browser checks and automated component coverage.

## DS13 Knowledge library and file readers

Distinguish uploaded source, parsed readiness, compiled knowledge page, graph and generated output. Transfer completion does not imply parsing/search readiness. Sources may be uploaded, linked or authored only through supported actions, with per-item failures and retries. Scope is visible, and switching it invalidates old selections safely.

The original, supported extracts and compiled knowledge are different views of one traceable object. Preserve source/page/cell locations and unknown coverage. A quote jump has a return path. Graph selections link to readable records; do not fabricate edges for a sparse graph. Empty states describe useful inputs and outcomes without awkward internal bookkeeping phrases.

Office/PDF/code/table/scientific viewers must expose the same information hierarchy: identity/version, main content, available actions, limitations, and return to conversation/source. A successful download start is not proof of disk completion. Untrusted document content stays isolated; do not inject raw document markup into the application.

Scientific viewers need keyboard equivalents for pan/rotate/zoom and value inspection, readable instructions, and touch cancellation/lost-capture handling. Fixed scientific canvases may keep their palette, but their labels still meet contrast. Initialize size observation only when the drawing element exists; resize the actual coordinate system. No-features text cannot stand in for initial setup. Provide decoded values in a reachable structured alternative where appropriate.

## DS14 Memory and capsules

In 关于你 a safety history is labelled 安全事项 and titled by the condition or statement. A matching name and form of address occupy one row. In the forgotten drawer each confirmed original conversation has its own deletion confirmation alongside the memory's restore action.

Account settings offers external-agent keys only when `/api/me` explicitly offers
`features.agentMemoryApi: true`. Otherwise the entire group is absent and makes no
key or OpenAPI request. A key-route `503 agent_memory_disabled` while the group is
open clears credentials and controls and keeps the local disabled notice.

Make saved content, source, scope and later use understandable. Distinguish personal facts/preferences, project facts, reusable methods and imported capsules without forcing users to learn engine terminology. Enablement is separate from editing or deleting a record. Existing rights/retention govern import/export/withdrawal.

The map must reveal records, not merely display nodes. Give sparse graphs meaningful labels or a persistent selected-record summary and a linked list within reach. Label membership edges as membership, not semantic inference. One real node is sufficient; missing dimensions use honest sparse representations rather than invented links or blank decoration. On a phone, with reduced motion or without a real GPU, even one memory keeps a readable topic list; a sparse 3D sky frames every hub and memory by the farthest one. Current source/live control differences must be checked before reporting a missing button.

Source-review holds form a visible 「待核对」 group in 关于你, with the single honest status 「暂不用于回答，等待来源核对」. They stay separate from writes in progress and forget confirmations. The overview shows their count beside, never folded into, the active-memory count. Default-project people and notes are account-level content; only named-project scope is labelled 项目记忆.

Import/sharing explains what is included, recipient scope, activation and revocation limits. Capsules are context, not permission. Memory uses the native OpenViking engine; an unavailable engine is an explicit off/unavailable state, not a fallback to the retired records engine. A person has one capsule and project labels organize its entries. Failed/partial read and genuinely empty remain distinct.

## DS15 GEO product-policy boundary

Owner **B**. DS23 governs how the module's work is presented. The maintained product scope and workflow live in the [GEO iteration plan](../../docs/superpowers/plans/2026-10-23-geo-profound-pureblue-todo.md); the [2026-11-03 GEO workspace design](../../docs/superpowers/specs/2026-11-03-geo-experience-redesign.md) supersedes its persistent step-rail and bottom-dock placement for GEO only. This design system governs truthful missingness, typed metrics, navigation discoverability, shared components and task/result identity; it does not maintain a second copy of GEO product sequencing. AT07/20 plus that plan's journeys are the acceptance contract.

An error without a recorded severity is labelled as unknown in its list and detail, never as a low severity or as proof of no risk. When grouped engines include both known and unknown severities, the individual ungraded row remains distinguishable from the group's known severity.

In source history, citation counts may be compared when their sampling coverage permits it. Recorded wrong-answer counts remain individual observations until the source-history response can establish the judgment policy for each round; the citation coverage alone does not authorize a wrong-answer change.

## DS16 VCR product-policy boundary

Owner **B**. DS23 governs how the module's work is presented; the reset's six result destinations take the place of a step rail. The [October 25 AI-native reset](../../docs/superpowers/specs/2026-10-25-vcr-ai-native-product-reset.md) owns task scope, retained scientific objects, recruitment removals and conversation-first entry. Its dated UI handoff preserves the original v3 requirements. Apply shared numeric, provenance, keyboard and result-version rules here. AT08/15/25 and the reset's scientific journeys must pass; a design-document revision does not implement the reset. In synthetic-population results, a completed calculation and an estimable method are not quality verdicts: use neutral estimability, show a red-band finding as an explicit quality notice, and show an unavailable or unknown quality metric with its recorded reason and scope rather than a green mark or an omitted value. The matching destination's results pages (a patient's trials, a protocol's people, the clause table, the files) are built as `DESIGN.md` 「Patient matching results」 describes; they add no approval and no clinical veto.

### November 7 five-entrance navigation (supersedes the November 6 six-directory alignment)

Use the global sidebar's established nested navigation for VCR: 虚拟人群, 患者轨迹预测, 虚拟实验室, 合成对照臂 and independently owned 患者匹配. There is no 研究记录 row; past research lives in the lower conversation history, grouped by study, and the archive stays readable at its legacy address. Keep the shared navigation geometry and mobile overlay. The module root opens the laboratory entry and creates nothing. The main area shows only the addressed entrance, a selected preview or the archive. Do not recreate the permanent study-list column or expanded feature descriptions beside/above the entry.

An entrance is an entry intent, never a required sequence. Show one brief purpose and an operation-specific data tag, with the full input requirement in a disclosure. Editable examples populate the question; the continuation action carries the original text as an unsent draft into the native composer. It creates no study or job, forces no specialist, and duplicates no native upload/chat control. Generic new research remains open across entrances. Per-entrance unsent questions (an older area id reads the draft of the entrance that replaced it) survive SPA route changes in the current document, are absent from browser history and disk storage, and retire on account boundaries.

Use query-based module areas to avoid study-id routing collisions. Within an explicitly addressed study, sidebar destinations preserve the same study and native conversation/result context. Do not infer ownership from the global project or most recent study. Records/search, saved results and compatible libraries remain reachable; same-scope sidebar refresh retains existing conversation rows. Source and rendered acceptance for this change are recorded separately from deployment.

## DS17 Other module policies

Owner **B** for schedules/extensions and **H** for host settings/inbox presentation. The [scheduled-task correction plan](../../docs/superpowers/plans/2026-10-25-scheduled-tasks-correction.md), [extension-center design](../../docs/superpowers/specs/2026-10-01-dsh-ecosystem-and-extension-center-design.md), and [adoption plan's module register](../../docs/superpowers/plans/2026-10-26-frontend-design-system-v3.1-adoption.md#module-policy-register) own their evolving product decisions. Shared feedback placement, pending/effective states and accessibility live in DS09/DS21 and component contracts. Keep actual project/timezone, provenance, role boundaries and useful results. AT26-AT28 test those boundaries without claiming a form screenshot proves runtime execution.

**DS17.inbox Read-state cues (5.2; owner H).** Ordinary unread notices use Mail and `info` /
`info-soft`; read or empty uses MailOpen and neutral treatment. Keep the visible/accessible
read-state label, truthful count and existing unread count marker. Clinical safety retains
ShieldAlert, danger framing, safety-first order and its independent read policy. Preserve polling,
grouping, sorting, selection, routes and read mutations. Clock accompanies an existing timestamp
without changing precision. Glyphs and color support state rather than supplying it. Verify T
read/count/group behavior and G/W/M theme, keyboard and assistive-technology reading under
AT28/31; component results alone do not establish real-account or production acceptance.

### DS17.a EviMed membership center (2026-11-09)

Owner H. `/app/membership` consolidates the migrated account's benefits, bean recharge,
orders and bean ledger. Account settings and the sidebar account name link to it;
insufficient download balance links to the same center. DSH AI allowance remains in
settings and is neither replaced nor paid from this ledger. Use the T4 data template
at `PageShell` page width, shared tabs, a stable account summary, catalogue comparison,
shared dialogs and locally scrollable history tables. Tab drafts and pagination persist
within the account; account boundaries clear them.

Unknown balance, quota, price and order state remain unknown. Catalogue descriptions
are commercial copy, never authorization. Real payment/invoice amounts use `元`, bean
balances use `灵豆`, and no conversion is inferred. Order creation, payment and invoices
are explicit actions; terms are not preselected. Provider return parameters never imply
payment success: only a re-read owned order does. Polling is sequential, pauses off-screen,
stops at a terminal state and offers manual recovery after a bounded wait. Late responses
cannot undo confirmed payment. Status and selection controls occupy stable slots;
switching payment method reuses the order. Alipay uses a verified native form rather
than provider HTML execution. Profile editing preserves identity/institution requirements
and cannot change a bound phone/email through an ordinary profile field.

Proof: membership client/route/checkout/history/profile tests (T), scoped lint/types (L),
and separate responsive browser receipts (W). Mocked payment tests do not establish real
money settlement or production acceptance.

## DS18 Accessibility motion and performance

Target applicable WCAG 2.2 A/AA across complete workflows. Normal text meets 4.5:1; qualifying large text 3:1; necessary non-text identification generally 3:1. Pure decoration, disabled controls and other exceptions retain their exact scope. Do not claim compliance from token pairs alone. Labels in fixed-color scientific canvases remain text.

Keyboard focus is visible, ordered and not obscured. Native semantics come first. Single-character shortcuts are manageable; icon names match purpose. Charts and maps expose readable alternatives. Screen readers receive meaningful state changes without token-by-token interruption. Reduced motion retains short state feedback; it does not justify destroying all hierarchy through a blanket animation kill. Match the current generated motion roles rather than hand-typing alternative durations.

Check 320px reflow, 390px phone, intermediate/tablet and desktop; 200% text resize; forced colors and both themes. Emulated layout is not real touch. Exercise pointer cancel, lost capture, interrupted gestures, keyboard equivalents, VoiceOver/Safari and NVDA/Chromium. Restore temporary browser overrides after testing.

Use LCP <=2.5s, INP <=200ms and CLS <=0.1 as field goals at the 75th percentile, segmented by device, not as measured achievements here. Keep model latency separate. When telemetry is not authorized, use labeled synthetic baselines. Do not enable prohibited content telemetry to obtain a metric. Profile steady rendering, large lists, long histories and scientific canvases; decorative CPU activity should stop when not needed.

## DS19 Components and page templates

Reuse PageShell and its supported scope/steps/activity/tabs/toolbar/headline slots; align controls with the content they affect. Keep list, master-detail, workflow, data-map, reader and settings templates, plus a connected workbench for the current task and mode as defined in DS22. New structure needs an explicit task rationale and responsive proof, not another arbitrary nested-card system.

Helpful purpose, units, prerequisites, limitations and recovery instructions are allowed. A mechanical grey-sentence counter cannot distinguish useful guidance from internal narration. Keep existing regression budgets while updating their semantic intent and tests; never delete necessary task guidance just to reduce a count. Informative zero-count or currently empty destinations may remain discoverable when they explain a prerequisite or preserve a selected filter; provide a useful reset/next action.

Every shared component adopts the ordered JSDoc contract template in DESIGN.md: anatomy, variants, states, hit area, keyboard, long content, theme, responsive behavior, verification. The component header is the maintained implementation contract; `/__gallery` and composition fixtures are its executable examples, not another separately authored component manual. The adoption matrix records existing gaps and migration proof, including missing primitives. It does not assert that unimplemented props already exist. Do not confuse a static Tag with a button, or a screenshot of a state with its behavioral contract. Gallery goldens cover only their registered fixtures. Add scientific readers, complex overlays, composition templates and native-frame states to acceptance rather than claiming the primitive gallery covers the whole platform.

Button regression checks use computed accessible names and the public Astryx variant state rather than renderer-specific color classes. Status checks retain uniqueness and exact feedback while excluding the upstream button's unused empty live regions.

The November 17 global adoption retains the current menus, destination identities, project scope
and native conversation. The shared `Button` uses a narrow adapter around the real Astryx button
while retaining its public API, rich accessible labels, native events/ref/form attributes, caller
geometry and busy activation guards. Existing `buttonClasses()` consumers continue to work.
`Input`/`Textarea`/`Select` and `Card` keep their native contracts under the shared product tokens;
unsupported input types, uncontrolled values, constraints, slots and section/header/footer
semantics are not traded for an extra component wrapper. Existing Menu/Popover/Drawer/Tooltip
interactions are preserved. The standalone Astryx preview remains a separate sample document and
does not replace the production DSH composer.

## DS20 Governance and rollout

Maintain one normative English specification here, one engineering companion in DESIGN.md, and one generated token table. Module policies stay in their maintained plans. Chinese deliverables are dated immutable reading snapshots or a link/index; do not hand-maintain a second normative body. A future generated translation must record its source revision and hash and cannot silently replace the English authority. Mark old material historical. AGENTS.md points to the current authority and records new owner decisions without reversing unrelated edits. Each exception names rule, surface, rationale, equivalent access, owner, expiry and evidence.

Do not deploy solely because a new palette builds. Review generated assets, theme-disabled native behavior, fixed scientific canvases, original/derived content, installed PWA and external Vue consumers. Preserve source revision, build/image identity and acceptance state separately. For a token/brand release, publish the adopted brand in one coordinated change containing this specification, DESIGN.md, AGENTS.md, token 5.6.0 source/package/release metadata, generated consumers, brand assets and required consumer pin/readback updates. Consumer adoption outside this repository remains an explicit release gate. Product code, documentation and tests change together where the rule is executable. User-task outcomes decide whether a mechanical guardrail remains useful.

The [adoption plan](../../docs/superpowers/plans/2026-10-26-frontend-design-system-v3.1-adoption.md#work-packages-and-closure) owns the ordered work packages and their exit conditions. Keep sequencing there instead of maintaining a second roadmap in this normative specification.

## DS21 Cross-component interaction contracts

These rules are adopted defaults. Timing values are EviMed product budgets, not WCAG requirements or measured latency claims. Component details and migration states are in DESIGN.md.

### DS21.1 Feedback latency and durable work

Owner **B**: H for host requests/ledger/inbox, K for native turn feedback. Verify **T** fake-clock transitions and abort races, **W/M** slow-network and durable-navigation journeys; AT33/34.

| Elapsed / condition | Required presentation | Boundary |
|---|---|---|
| Immediately, including <100ms | Press/focus/selection feedback and duplicate-action guard | Do not delay the action or suppress normal control feedback to satisfy a timer |
| Before 300ms | Avoid flashing an unnecessary spinner/skeleton for a fast read | Preserve existing useful content; an admitted mutation can already be pending |
| At 300ms while unresolved | Initial read: relevant skeleton; refresh: retain old content with refresh status; mutation: stable busy action | Skeletons are not the universal answer to every operation |
| At 10s while unresolved | Real elapsed time or last update, useful stage and cancel if the producer actually supports it | Never invent progress or display a cancel button that cannot cancel |
| At 60s while unresolved | For a durable admitted task, surface the safe leave/resume path and its persistent result/inbox route | Duration alone cannot create a background job, change billing, cancel/restart the run or guarantee a notification. Non-durable requests explain their limitation and retain actual recovery |

Numeric progress is permitted for any real measured work denominator, not uploads alone. File transfer bytes and parse/search readiness remain distinct. Counting model tokens or advancing a timer is not percent-complete proof.

### DS21.2 Mutation state vocabulary

Owner **H** for shared host mutations; **B** when persistence or runtime activation participates. Verify **T/W**, AT35/36/37.

| State | Meaning | Presentation and retained data |
|---|---|---|
| `idle` | No outstanding mutation | Current persisted state plus editable draft |
| `pending` | Exactly one admitted intent awaiting a result | Stable action, accessible busy state, same request identity; prevent duplicate side effects |
| `settled` | Authoritative save result received | Reconcile persisted value. Display effective-now or effective-at-next-session separately |
| `failed-reverted` | Confirmed rejection of an optimistic reversible change | Restore previous persisted value and explain failure inline with retry |
| `failed-kept` | Failure with a valuable draft/previous result retained | Keep draft or stale result in place; show error, timestamp and actual recovery |

A transport timeout after submission may have an unknown server outcome. Do not blindly roll back, resubmit or invent a sixth UI success: retain the submitted intent under `failed-kept` with an explicit unknown-outcome marker, then reconcile by request/version identity. Late earlier responses cannot overwrite newer user intent. Read lifecycle and mutation lifecycle are different state machines.

For patient matching, the installed plugins list shows when a release requires an update and reports any retry or failure until the current runtime version is verified. If the deployment replaces a withdrawn selection with its default release, the row confirms the version change after that release is verified.

An immediate reversible Switch may move optimistically once, then locks at that requested position while pending; it does not keep moving with retries. A confirmed failure reverts it. Scope, invariant label and error remain visible. Configuration that takes effect only in a later runtime/session is a labelled switch for the saved choice with its persisted/effective status beside it (「已保存，下次对话生效」), so nothing implies immediate activation (integration review 2026-10-26).

### DS21.3 Undo and unsaved work

Owner **H**, backed by actual backend recovery contracts. Verify **T/W/M**, AT38/39.

| Situation | Default |
|---|---|
| Existing reversible archive/delete with an actual restoration path | Perform, offer Undo and a durable trash/history recovery route; no extra confirmation ceremony |
| Irreversible operation or meaningful external consequence | Structured confirmation names object(s), count, consequence and recovery limits; preserve existing permission/approval boundaries |
| Unsaved form/drawer closing by Escape, backdrop, close button or route leave | One shared unsaved guard offers keep editing or discard; offer save only if real save is available |

An Undo toast cannot be the only recovery path because it expires. Do not invent a recycle bin or restore promise for an API that cannot restore. If recovery is partial, say which side effects remain. `beforeunload` can only provide the browser's generic prompt where supported; it is not a mobile persistence guarantee. A pending irreversible mutation cannot be dismissed as if nothing happened; reversible drafts should remain escapable with useful recovery. Confirmed save resets the dirty baseline; a failed save does not.

### DS21.4 Feedback placement and announcement

Owner **H** for host feedback; **B** for kernel status/event delivery. Verify **T/G/M** and AT40/41.

| Channel | Use | Do not use for |
|---|---|---|
| Field error / form summary | Invalid input, with linked field and retained raw value | An unrelated global service incident |
| `InlineAlert` | Persistent first-read/save failure, missing prerequisite or scoped warning, with action | A disappearing replacement for necessary recovery |
| `Freshness` in summary/headline | Previous valid data, last successful timestamp, failed refresh and retry | Relabeling old data as current or converting failure to empty |
| Toast | Brief completion or an optional Undo supplement | Sole first-load error, sole clinical safety record or sole recovery mechanism |
| Inbox | Durable task completion, requested follow-up, user decision or incident update | A new item for every internal retry or unchanged heartbeat |
| Badge | Count of actionable/unread items linked to their actual list | Autonomous waits counted as actions required from the person |

Mount one empty host polite live region at application startup and route host `announce()` calls through it; use a separate assertive channel only for urgent, interrupting cases. Preserve focus. Deduplicate by event/entity identity and normalized text within a short documented window (default 5s), retaining visible repetition counts; identical wording from different tasks must not merge their task identities. Test re-announcement after the window and notification priority changes. A toast and its associated inline message announce one event, not two. Kernel announcements remain owned by K; the host cannot promise cross-frame deduplication without an agreed event identity and supported integration.

### DS21.5 Keyboard map and precedence

Owner **H** for host viewers/navigation, **K** for the native editor, **B** for supported shortcut forwarding. Verify **T/W/M**, AT42/47.

| Context | Keys | Contract |
|---|---|---|
| Host chrome | `?`; Cmd/Ctrl+B | Help (respect the single-key preference), sidebar toggle; do not intercept typing/editor commands |
| Native composer | Native slash menu and editor submit keys | Keep the pinned kernel's mapping; `/` is not asserted to be an existing host-global search shortcut |
| Focused scientific viewer | Arrows; `+`/`-`; `0` | Pan; zoom; reset, only where the view supports that operation |
| Focused rotatable scientific viewer | Shift+Arrows | Rotate; in a non-rotatable view do not hijack an unrelated selection shortcut |
| Focused scientific feature/value mode | Enter; Escape | Read/select the current value; release the current interaction/capture, without deleting selection data |
| Tabs | Arrows, Home/End; Enter/Space in manual mode | Cheap/preloaded panels may auto-activate; expensive/asynchronous panels move focus first and activate on intent |
| Modal/menu layers | Tab/Shift+Tab; Escape | Appropriate local traversal and top eligible layer handling, then focus return |

Controls and accessible data alternatives expose the same operations without memorizing shortcuts. Viewer bindings act only while their view has focus, ignore editable descendants and composition, and do not trap Tab or intercept browser zoom. Do not assign `role="application"` just to force key handling. Kernel text editing has precedence inside the iframe; global keys cross it only through a declared bridge.

### DS21.6 Navigation lifecycle

Owner **H**. Verify **T/W/M**, AT18/43. Put mobile drawer closure in the layout/router integration once. Close after an accepted destination transition, including back/forward; a query change that is merely a filter does not count as new destination navigation. If an unsaved guard refuses navigation, keep the old route and draft. A same-destination selection may close explicitly. After leaving the menu, use the existing route-focus mechanism; do not race drawer-trigger focus restoration against the new heading. A pending upstream task continues according to its producer contract.

### DS21.7 Long names and identity

Owner **H**. Verify **T/G/W**, AT19/44. Prefer wrapping for document identity. In compact navigation, preserve a useful prefix and distinguishing tail with middle truncation. Duplicate display names get a stable visible disambiguator derived from an existing short ID/scope, not a persisted rename or an unstable current-sort index. Keep the full accessible name and a touch-accessible way to inspect it; a native hover title alone is insufficient. This does not redefine the name of the underlying project.

### DS21.8 Microcopy numbers and time

Owner **H** for host formatting, **B** for source timezone and output interpretation. Verify **T/G/W**, AT45.

Buttons use an action verb and object where ambiguity exists. Error content answers what happened, what it means for the work and what can be done; this is a three-part content contract, not a forced three-sentence paragraph. No internal exception text or invented remedy. Error labels remain attached to the relevant object.

Use existing `lib/format.ts` as the sole host formatter authority: `formatNumber`, quantity/unit formatting and the adopted `formatRelativeTime` policy. Migrate `runPresentation.relativeTime` and `compactTime` to thin options/wrappers of that authority, then retire duplicate logic. Counts use tabular digits and grouping; IDs/PMIDs/years and typed machine input do not. Number/unit pairs use one nonbreaking space and a shared quantity formatter; currency/percentage grammar and machine exports follow their declared formatter, not page-local string concatenation. Preserve scientific precision and uncertainty.

Default display zone is `Asia/Shanghai`. Under 24 elapsed hours show an appropriate relative time; otherwise show an absolute date/time, including year when needed for identity. Also expose the exact timestamp accessibly on touch and keyboard. Future schedule times are absolute and carry the actual selected timezone. Date-only values remain calendar dates, never shifted through UTC. Publication, collection, generation and last successful refresh times are distinct fields. Pin clock and timezone in tests, including 23:59/24h boundaries, UTC conversion, invalid/future values and midnight.

### DS21.9 Composition-safe submission

Owner **B**: H implements SearchInput/shared submit guard; K supplies native composer behavior. Verify **L/T/W/M**, AT46/47. Host submit handlers consult composition state before Enter or Escape causes a task action, without suppressing the editor's normal composition. Cover compositionend followed by Enter, native-event composition flags and browser-specific fallback in Chromium/WebKit/Firefox. Scope a lint rule to submission/search handlers, with reviewed exceptions; do not ban Enter handling in every accessible widget or generated upstream code. A click submit also validates the current raw field value. The native frame gets its own acceptance case and seam/upstream issue if it fails.

### DS21.10 Batch selection

Owner **H**, with existing server permissions. Verify **T/W/M**, AT48. Adopt opt-in batch operations where the backend supports them: visible selection checkboxes, indeterminate page checkbox, count, clear selection and labeled batch action bar. Default Select All means the current page. Selecting all matching results requires an explicit query-scoped option with a frozen scope/count and exclusions; it cannot silently include later arrivals. Cross-page selection uses stable IDs. Scope/tenant change clears selection; ordinary sorting preserves it. Mixed outcomes show per-item success/failure and retry only the failed subset without repeating successful effects. Disabled/unavailable objects state why. Destructive batch actions follow DS21.3; there is no blanket product-wide ban or promise of batch support on every list.

## DS22 Page composition and complexity

Adoption targets approved 2026-10-27. Owner **H**, with **B** acceptance where native navigation or task state crosses the host boundary; producer permissions, outcomes and evidence remain authoritative. These rules extend existing PageShell, Toolbar, StepRail and DocumentExport patterns. They require no second composer or parallel page framework. Each subrule's acceptance ID below includes its applicable populated, empty and failure transitions; record unsupported states explicitly rather than fabricating fixtures.

### DS22.1 Current task and modes

Verify **L/G/W**, AT51. A page MUST express one coherent current task. Overview, list, edit/import and analysis are distinct modes with explicit entry and return. Do not stack complete workbenches by default. Legitimate same-task vertical sections and side-by-side input/result or master/detail layouts remain valid when their relationship is clear and their responsive order preserves the task. Review whole-page hierarchy, not a count of containers.

### DS22.2 Action ownership and budgets

Verify **T/G/W/M**, AT52. Actions MUST belong to page, list, row or selection scope and appear beside the scope they affect. A page header SHOULD contain at most one primary and two common secondary actions, followed by labeled overflow for remaining actions; a read-only view may have zero primary actions. This is a header default, not permission to hide frequent actions, safety consequences, costs, permissions or unknown mutation outcomes. Preserve accessible labels and keyboard paths. Group export formats in one labeled menu using the existing export component, retaining every supported format, permission, pending/error state and actual output. Do not export invented empty data or advertise a format without its working path.

In the memory section, a state mutation uses a secondary `Button` with `actionKind="set"` and `destructive` where applicable. A text `Button` must instead carry a non-mutating `actionKind` or an explicit `data-text-action="navigation|cancel|view"` exception; the source guard rejects unclassified text actions.

### DS22.3 Workflow, views and filters

Verify **T/G/W/M**, AT53. Workflow progress, view navigation and query filtering MUST have distinct semantics. Do not repeat a context selector or add competing navigation for the same state. Preserve the existing eight-step workflow: every step remains reachable through the rail or an explicit labeled all-steps/overflow affordance at narrow widths. Compact presentation must preserve current step, status, dependencies and result destinations; it cannot remove real workflow stages.

### DS22.4 Adaptive filters and conditional tools

Verify **T/G/W/M**, AT54. Filters MUST adapt to available width with deliberate grouping, wrapping or accessible disclosure, plus an applied-filter summary and clear/reset action. Avoid cascades of accidental wrapped controls and never shrink fonts to force a row. A conditional toolbar MUST NOT reserve an empty row solely to match another view's height. Keep core navigation stable, preserve focus on transitions, and maintain selection and scroll anchoring when controls appear or disappear. Content-dependent heights are valid.

Owner **H**, medical-search list metadata. Full body/600 search titles lead a compact wrapping journal/date/author line and a quieter ui/400, two-line abstract within the reading measure. On narrow screens, authors occupy a separate full-width line so row actions cannot squeeze their names. The compact collection index retains ui/400 titles. Journal, date and author labels remain visibly explicit so readers do not have to infer their meaning; ordinary abstract headings remain accessible without a repeated visible prefix. Ambiguous values also retain visible labels, including registration/revision/approval/update dates, manufacturers, trade names, indications, study phases and recruitment status. Labels follow the exact selected provider field, including fallbacks, rather than the category or array position. Missing titles have an explicit absent-title fallback; empty placeholders and duplicate source text are omitted without removing meaningful typed values such as a not-applicable phase. Preserve original values and compact collection-index scope. Unrestricted results have no empty applied-filter strip; explicit applied filters reveal their chips and reset action independently of loading, count and selection changes. Verify **T** normalized labels, fallback pairing, accessible names and retained values; **G/W** narrow/wide result rows and toolbar states.

Owner **H**, medical-search ordering. Literature and guideline searches default to latest publication for an unqualified query or filter reset. The visible sort and request MUST agree; explicit supported alternatives, including comprehensive ordering, remain addressable and survive pagination, reader return and category restoration. Verify **T** default requests, reset behavior and explicit-sort URL round trips.

Owner **H**, medical-search language adoption. The visible language choice, request, results, year distribution and related filter options MUST use the same scope; unrestricted is a distinct scope. Language selection filters records rather than translating their titles. Verify **T/W** with distinct Chinese, English and unrestricted results, including a late response after switching and cache restoration; a selected radio and a correct parameter alone do not establish correct results.

### DS22.5 Shared emptiness and independent truth

Verify **T/G/W**, AT55. When sibling sections share one first-use cause or missing prerequisite, the parent MUST explain that cause and next action once rather than repeat empty cards. Keep valid partial data, independent failures, prior results and history visible in their own scope with local recovery. Unknown is not zero; filtered-empty is not first-use-empty. Do not suppress an independent error or manufacture an export to satisfy an empty-state layout.

### DS22.6 Import and edit in context

Verify **T/G/W/M**, AT56. Explicit import/edit modes belong in the main area when they are long or complex, with a clear return to the list that preserves draft and scope under the actual persistence policy. Short auxiliary edits/previews may use drawers. Essential sampling, cost and evidence parameters MUST remain visible at the commit point, including consequential choices disclosed earlier. Simplifying a page cannot remove workflow functionality or substitute a decorative control for it. Keep existing unsaved-work, pending, permission and unknown-outcome contracts.

### DS22.7 Density and meaningful grouping

Verify **G/W/M**, AT57. Cards MUST represent meaningful groups rather than enclose every heading. Sparse history should use a compact list; short selectors should use an appropriate width rather than fill available space automatically. Preserve readable labels, useful guidance and result content. No universal card maximum applies, and hiding content to satisfy a numeric complexity budget is invalid. Same-task scientific comparison may legitimately require multiple panels.

### DS22.8 Whole-page verification and scope

Verify **L/T/G/W/M** as applicable, AT58. Maintain an exact affected-surface map with route, mode, state, width, owner and evidence. Review whole pages across initial loading, first-use/filtered empty, populated, partial, stale, denied, error and mutation states where applicable, at narrow, intermediate and wide widths; include dark theme, zoom/short height and native boundaries where affected. A shared-component test alone cannot close page adoption. Geometry/lint tests detect their declared mechanical constraints; UI review separately judges task coherence, discoverability and preserved behavior. Neither a cosmetic classifier pass nor arbitrary budget relaxation establishes compliance. Timing evidence must name the measured interaction and environment: there is no universal five-second acceptance standard. Preserve historical v3.1 audit findings and its seven OPEN acceptance items separately from new DS22 work; local proof, commit/push, main adoption and deployment are separate receipts.

## DS23 Module workspace

Evidence-card preview sources (owner **H**; verify **T/W**): when a source URL matches a provider-returned reference or a recognized first-party detail URL in the returned card prose, open the corresponding in-app reader using a session-bound medical-search detail reference. A trial reference with a supplied registration number opens the in-app trial search. Unmatched or ambiguous URLs retain their existing behavior. Returning from a source restores the task and open card, selected style and reading position from a single-use session-scoped snapshot, while the card refreshes in the background.

Medical search category navigation (owner **H**; verify **T/W/M**, DS21.6/DS22.2): the sidebar has one entry, and the home and results pages contain the four category choices. Switching results carries the keyword and retains category-scoped filters and pagination. The detail reader keeps its return path. On wide medical-search results, show the existing filters beside the results; on narrower screens use the retained filter drawer. Keep unfinished filter drafts when the viewport changes, the applied filters and category state, and the same keyboard and reset behavior.

For DS21/DS22 integration, medical-search loading and ready states retain one result-list frame and
pagination surface, with category-specific decorative placeholders and unknown pending counts.
Closing a retained drawer releases its keyboard layer before its exit animation completes;
workspace-scoped result suspension and an explicitly selected stable dialog opener remain effective.
Component and route tests establish these state transitions; browser geometry and AT proof remain separate.

Adopted 2026-11-01 from the owner's review of a GEO project's conversation. Owner **H**, with **B** acceptance where the native frame is involved. The November 1 audit found that the platform has no shared idea of a module's work: 9 progress displays and 8 next actions in GEO, 22 sets of state words across the app, 10 ways into a conversation, buttons that look alike and either fill a draft, spend money or change state, and results that vanish while the conversation is open. Evidence and the plan are in [the audit](../../docs/ui-ux-audit/2026-11-01-module-workspace/整改方案.md). These rules apply to a page that combines work with a conversation: a GEO project, a VCR study, a scheduled task, a 主动科研 goal. They add no approval, no second composer and no new state of the work. Where DS22.1 or older rulings differ on the conversation's place, this section wins.

### DS23.1 One projection

Verify **T**, AT59. A module projects its records onto one structure, and its list, preview, workbench and conversation read that one result: identity, stages, now, needs, activity, automation, results. No surface words a state or computes a next step of its own. Permissions are decided once, in the projection, and a person is never told of something they cannot act on.

Active Research applies this rule to the observatory. Its local toolbar switches the graphic between 「研究流程」 and 「研究光环」.
「研究流程」 holds the operations feed and its detail; 「研究光环」 is the HaloFlux lab console, whose panels read the same run stream
and show the operation pinned in the flow view. 「全屏观测」 is the console's full layout as a dialog named by the run's title. Reading
a file from the observatory and returning restores the same observation within its project. Fullscreen supports keyboard dismissal, focus return, narrow screens and reduced motion. Bound canvas resolution and instrument redraws, avoid rebuilding unchanged sizes, and keep still initialization short; scene updates remain visible when motion is off.

### DS23.2 One vocabulary

Verify **L/T**, AT60. A work state is one of `@evimed/domain` `WORK_STATES`, in its one word: 待开始, 排队中, 进行中, 等你 (followed by what: 等你设预算), 简版已完成, 已完成, 未完成, 已过期, 已停止, 已暂停. Work outside what was asked for has **no state and says only its name**; it is not 未开始 or 未请求. A dependency that will run is 待开始. 未完成 keeps what was computed; failure is not worded otherwise. Connection, parsing, editorial and calendar states are not work states and keep their own words, without borrowing these.

### DS23.3 One 现在

Verify **T/W**, AT61. Except for the GEO result-page conversation entry described below, the header's primary action is the next step and nothing else. It is never “对话”, which has its own place in DS23.5. Already standing where the next step is, or with nothing to do, the header has no primary. A long-running stage does not invent one: the strip says what is going on.

### DS23.4 Four kinds of action

Verify **T/W**, AT62. Every action on a module's page declares what pressing it does (`Button` `actionKind`, `PageAction` `kind`), and its words match:

| Kind | Pressing it | Words |
|---|---|---|
| `draft` | Fills the composer, unsent; the page stays | “让 AI …”, with the pencil where it is the main way in |
| `start` | Runs on the server now; the strip appears and can stop it | “开始 …”, “生成 …”; states the cost where known |
| `set` | Changes state where it stands | a verb and its object |
| `external` | Spends money or goes outside the platform | says the consequence; uses the confirmation it already had |

A button named for a piece of work must do that work. Only filling a draft is never worded as doing it. A setting whose change ends automation says so before it is saved.

### DS23.5 One conversation, two forms

Verify **T/W/M**, AT63. Except for the GEO workspace below, the conversation is one native composer in two forms, on every view of the work.

- **Collapsed:** a bar in PageShell's `dock`, at the window's bottom. It occupies its own layout space below the results' scroll viewport; it must not cover a result's text or click target. It is drawn by the host and starts no runtime, because a person has two at a time and a cold one takes as long as it takes. What is typed goes unsent into the native composer when the conversation opens. Nothing sends from the bar.
- **Open:** from 1180 px a 432 px column on the right, results beside it (`WorkspaceSplit`), its composer at the column's foot and in the window always. Under 1180 px it covers the results, with a way back. The address says it is open and which result is beside it (`…/chat/<session>?result=<tab>`), so it can be linked and reloaded. A press in the results changes what is beside the conversation and leaves it open. Collapsing is leaving that address; the resident frame stays alive.

A blank module conversation has no greeting and no project card, because the page beside it says where the work stands; it offers the module's ways to begin as small pills that fill the composer, and its composer is at the bottom, where it will stay. A role that reads and does not run has a link to the kept conversation and nothing to type into. Entering a module does not open the conversation by itself, for the same reason the bar starts no runtime.

### GEO workspace adoption (owner, 2026-11-03)

The approved [GEO workspace design](../../docs/superpowers/specs/2026-11-03-geo-experience-redesign.md) replaces GEO's persistent eight-step rail and full-width conversation dock, while the eight execution stages, their true states and run records remain reachable in project work and execution detail. The project collection opens a project directly. The November 4 owner review keeps the global sidebar destinations in fixed order inside GEO, expanding project work, AI performance, content and publication, and product and evidence beneath its global entry. The November 16 global sidebar revision places the function directory, conversation area and account in one scrolling flow. A single project selector in the main header's measured sticky context bar governs the entire project; history filters govern only the conversation list and never replace global navigation or repeat an inert project-name strip. AI performance uses visibility, medical review, citations and questions/answers tabs with contextual filters and analysis.

Project creation keeps an account-generation-bound request key for an uncertain outcome. Retry reuses that key; a known deletion is distinct from an unknown result. An older server without the account generation keeps existing projects readable but cannot safely offer this new creation path. Different request keys, mixed-version tabs and browsers without Web Locks retain the concurrency boundaries documented in the implementation plan. Project work hosts the single native conversation beside product context. Result pages offer “询问 AI” or a read-only conversation link and keep the exact result, scope, version and session; a wide page shows a 432 px column, while a narrow page covers but retains the result state. The resident frame is never duplicated. Legacy chat and result URLs remain valid. An explicit action opens or repairs a session; passive recovery must address the kept session exactly and may not create a replacement. Missing measurements, failed reads and insufficient medical judgment remain distinct from measured zero. Historical group observations without verified sampling or judgment context keep both readings and their source links, render an incomparable change instead of a null percentage, and offer current analysis without asserting a threshold or causal improvement. The `geo-areas` walk checks this module-specific composition without weakening general page budgets. Local verification, real native/model runs and deployment remain distinct evidence.

On entering project work, an editor may initialize the primary when none exists; a kept conversation is resumed exactly, and only an explicit owner retry can repair a missing default primary. An addressed session is never silently replaced. A switchable main surface presents the same actual programme records and result links as the execution drawer. The work sidebar uses the session-authorized project sources and scope, distinguishes default, selected and no documents, and refreshes after that conversation settles. A permitted owner may upload to the exact project; upload completion does not mean parsing or use by the assistant. The interface does not label a recent request as a separately persisted project goal.

The GEO analytical scope names the selected dates, comparison, platforms and question groups. Each result area offers only its own relevant analysis views. AI performance declares its analysis-view selector in the shared toolbar, while the metric and supported series comparison are chart-local `ChartCard.selectors`; those settings never replace the observation scope. The KPI band precedes the trend, emphasizes its leading measurement, and uses a full-width leading tile plus paired secondary tiles on a phone. A measured rival comparison uses its exact cohort beside the trend; loading reserves that column, stale usable pairs retain it, and an established empty comparison becomes a full-width actionable note. Disabled comparison does not register a rival read. Peer result destinations do not repeat an extra project-work back row or a project-week tag; project work remains in the fixed sidebar. These choices preserve the existing four typography rungs in the visibility body (12/400, 14/400, 18/600, 32/600), without widening the data-page budget. Each setting retains its URL and keyboard return. The sidebar uses the shared compact search and named icon controls, neutral hover/current rows and a quiet expandable management entry; legacy analysis links retain their identity and scope. A competitor ranking is not shown as if it were a different metric, and an overdue schedule is not plotted as a future point. Domain-only citation filters are cleared with an explanation when the page-level analysis cannot preserve their semantics. Article and publication tables use actual objects and version identities; a planned action is not a draft. Project-wide pending actions live in project work rather than repeating above each result, while the real active-work strip and stop action remain reachable.

### Paper-and-ink visual application (owner review, 2026-11-02)

DS23 remains the structure for the general visual refresh. The subsequent 2026-11-03 GEO workspace adoption above changes GEO's navigation, result composition and conversation placement. Use the existing page-ground and surface roles to distinguish work from navigation; align existing spacing, ink and weak boundaries before adding containers. Static cards gain no shadow or new palette. The native conversation's usable 432px column and its right-side panel remain acceptance requirements.

Brand expression varies with the touchpoint within the existing one-brand-moment rule: entry and welcome surfaces may carry the established brand moment; workbench controls stay quiet; reading and data surfaces give priority to content. This does not add a welcome banner to each module, a new safety/source status panel, or an explanation of page value. Empty states say how to proceed. Keep the 24px page-title role and the kernel's 280px sidebar constant, including legitimate saved widths.

Memory's star continues to lead its T4 overview; actual previews, categories and changes follow it. No approval or pending-memory area is introduced. The general home keeps its native input first; sidebar history and inbox work are not duplicated there. Existing navigation may have static group headings without changing routes or merging Research Tools with Extensions. Use the existing T1–T6 templates and page-templates.json; no parallel page-pattern registry is created. DS22.5 and DS22.6 continue to own data-state truth and contextual editing.

The monitoring-page review adds the following composition requirements inside that structure (AT61/64/66):

- The result composition owns spacing between sibling modules. A list, a summary, a loading state and a following section must remain distinct in every conditional combination; a child's internal row gap is not a module boundary. Do not repair each child with a different incidental margin.
- View selectors change what is read; filters narrow its data. A metric selector belongs with view navigation, outside the filters' active count and clear operation. Less frequent dimensions use the existing filter panel, with applied values and removal visible. Never render a long metric chip row merely because it fits on a large screen.
- Routine queued/running information and a person's pending action remain visible in their existing slots, but need not paint consecutive full-width banners. Preserve explicit state words, counts, progress, stop and recovery actions; warnings and errors do not lose their meaning or recovery in the quieter treatment.
- A findings list has one consistent reading surface, one aligned title column, secondary metadata and an identifiable timestamp. An interactive row keeps its full keyboard target and visible opening affordance. Avoid making every row or every neighboring section a separate card.
- Recurring automation keeps its actual state, current scope, accepted measurement and stop action/consequence in sight. Schedule and allowance details may be disclosed after consent; before enabling or re-enabling, show what will be scheduled and charged. Stopping recurrence is never described as canceling an already accepted measurement.
- Review the composed page with full, empty, failed and long-content states, at narrow and split widths, in both themes. Check relationships between sections, not only isolated primitive screenshots. Preserve the existing page inventory and complexity budgets.

#### Platform adoption outside GEO (owner review, 2026-11-03)

- T4 memory starts with the existing interactive star when available. Retain its renderer, controls, relationship and topic modes, and compact fallback. The overview gives the star the main column, with a preview of an actual selected mark beside it when the available content width allows. Its category counts and recent changes follow the picture, with the change chart still available below. On a narrow view, a mark opens its existing detail drawer. Full details and editing continue in that drawer at all widths.
- T5 addressed reports put the document first. On roomy layouts keep the outline and a compact summary of recorded sources beside the document, with one action leading to the full source list for the current report version. In a narrow reader keep the same evidence and version actions reachable in the reading flow. Embedded readers follow the enclosing workspace's layout.
- T1 and T4 put related information beside the main list or selected record when it can be read independently. The curated feed remains primary beside its ranking; priority inbox notices precede the ordinary list. In a workbench, a secondary section yields space to the work under review. Determine fit from the content area's width after navigation and panels, and keep a single reading order on compact layouts.
- Apply the existing templates by task and state. Group controls by the object they affect, and keep their current permission and recovery rules. GEO is reserved for the owner's separate reconstruction; the November 3 adoption applies to the other platform areas.

### DS23.6 Needs

Verify **T/W**, AT64. What waits for a person (待提供, 待确认, 需处理, 平台外) is said over the results on every view and in the conversation's company, not only on an overview; the need is done in its own place. GEO's 2026-11-03 workspace is an exception: project-wide pending actions are collected in project work, while an object-specific need remains with the object. Only what already needs a person is listed. What is missing to begin is a checklist that ticks itself from what the project records, filled by saying it in the conversation or sending a file: not a form, and not a template pasted into the composer. Only what is stored can be ticked.

### DS23.7 Linkage

Verify **T/W**, AT65. The end of a conversation's turn refreshes the page beside it at once (`CONVERSATION_SETTLED_EVENT`), and not at the next poll. What a turn wrote is marked where it appears, and a newer version never silently replaces the one being read. Running work has a strip (PageShell `activity`) with its stop, on every view. A stage's press on a page with an open detail leaves that detail. A status sentence that promises something (“正在搜集”, “正在复核”) re-reads itself until it is resolved, and says when it stops trying. A run that holds the project's conversation says so before anyone meets it.

### DS23.8 Automation

Verify **T/W/M**, AT66. Work is described to its person in three tiers: **自动** (runs unasked: dependencies, queues, recovery), **授权后自动** (agreed once, then recurring: weekly measurement, placing within a budget) and **每次要人** (budget, release, a choice that is theirs). Automatic work that spends the person's allowance is visible with its next run and can be stopped. A promise of automatic work is made only when the agreement behind it stands. Notifications are sent when the person is the blocker, or when long work ends and they are elsewhere. Say what happens, in the reader's words; workers and queues stay off the page.

### Memory capsule person information (owner plan, 2026-11-04)

The memory capsule retains its existing overview, animated sky, lists and record drawers. Account-level person files appear under 人物 and notes under 其他记忆; project-labelled entries remain in 项目记忆 with their project label. Person and note marks retain their own record destination, and a person is never presented as the account owner's identity. Use existing entity/document colours and geometry; this change creates no token or layout-budget exception.

Default-private sharing is distinct from the existing user action that suppresses a memory from recall. A person's own records remain readable and usable to them. Sharing lists private person entries unchecked, with a separate explicit choice for each entry. File export, delivery and link use the same current preview and selection. Changing the source, opening an update, changing capsules or completing a share requires a new selection; a historical version never supplies permission or silently broadens the current preview. Do not expose source hashes or protocol fields as product controls.

Apply AT52, AT56 and AT58 to the share preview, entry selection, reset and error states, including narrow widths and keyboard use. Component tests and a source review are scoped evidence; real-engine, real-GPU and assistive-technology acceptance remain separate recorded checks.

## Minimum acceptance scenarios (existing and new; not a pass list)

| ID | Scenario | Required result |
|---|---|---|
| AT01 | Ordinary document/spreadsheet task | Native general flow, useful file, no medical gate prerequisite |
| AT02 | Home from a specialist project | No inherited specialist title/binding; history preserved |
| AT03 | Local brand across host/native/icons | Original-logo blue actions/identity, neutral layers, decorative category accents and separate clinical/data hues |
| AT04 | Native theme body disabled in dark mode | Logo remains visible through native text fallback |
| AT05 | Theme switch with table overflow | Fade follows current surface; no old white/dark strip |
| AT06 | First metrics/account read fails | No fabricated zero/stopped fact; persistent local retry |
| AT07 | Unmeasured vs measured-zero safety | Distinct state and sample scope |
| AT08 | Rate/time scientific inputs | Units/scale and interpreted value explicit |
| AT09 | Specialist binding failure | Preserved intended capability and recovery, no disguised fallback |
| AT10 | Native menu | Task-oriented names; diagnostics appropriately separated |
| AT11 | Stream while reading upward | Stable selection/scroll and explicit new-content control |
| AT12 | Reconnect/reload | No resubmission, duplicates or false run failure |
| AT13 | Modal with roving/hidden/fieldset-disabled inputs | Correct Tab/Shift+Tab loop and focus return |
| AT14 | Genome first mount at 358px then resize | Observer attaches to real canvas; coordinate width follows |
| AT15 | Scientific view using keyboard | Pan/rotate/zoom/value inspection have equivalents |
| AT16 | Fixed scientific canvas labels | Normal instruction text >=4.5:1 |
| AT17 | Touch interrupted/canceled | No stuck drag, swallowed scroll or missing state cleanup |
| AT18 | Mobile navigation to another module | Menu closes, focus/context identifies destination |
| AT19 | Long similar project names | Distinguishable without hover; actions do not crowd identity |
| AT20 | GEO task detail at 390px | Requested execution steps and their states remain reachable; contextual navigation, narrow conversation return, scope and waits remain distinct |
| AT21 | Sparse memory graph | Real labels/selection/list, no fabricated links |
| AT22 | Article and source reading | Distinct content roles, source access, return position, no hidden essential title |
| AT23 | Upload complete but parsing pending | Transferred and ready are different |
| AT24 | Updated checked file | New version does not inherit old check label |
| AT25 | VCR matching/cohort request | Only task-required context; no recruitment operations |
| AT26 | Scheduled task and human continuation | Clear timezone/scope/state and actual resumed task evidence |
| AT27 | Plugin configured vs active | Real provenance/scope and truthful effective-time wording |
| AT28 | Repeating incident then recovery | One current incident with retained history; useful action count |
| AT29 | Long menus, 320px reflow, zoom and AT | No inaccessible actions; test-specific evidence recorded |
| AT30 | Export/print/open output | Correct object/version/content; no shell or internal diagnostics leakage |
| AT31 | Derived roles together in light/dark/forced colors | Verification, information, run state, safety, popularity and field focus retain their meanings; gold collection, violet AI importance and envelope read-state cues remain distinct from clinical confidence and warnings |
| AT32 | Comparison and categorical chart palettes | Compute own-versus-each-rival CIE76 distance >=15; preserve scientific category meanings and required contrast |
| AT33 | Fast/300ms/10s request transitions | No needless flashing, no delayed duplicate guard, truthful stage/elapsed/cancel behavior |
| AT34 | 60s durable versus non-durable operation | Background/resume and inbox claims only when the producer actually supports them |
| AT35 | Busy Button activated by mouse, Enter and form submit | One mutation, focus retained, stable width, unchanged accessible action label |
| AT36 | Immediate Switch save fails or times out | Lock after optimistic change; confirmed rejection reverts; unknown outcome reconciles without duplicate submission |
| AT37 | Measurement and quantity boundary | Unknown has no numeric value; real zero survives; invalid/blank input remains distinct; percent/fraction conversions agree across input/config/result |
| AT38 | Dirty FormDialog and Drawer exit | Shared guard covers close/backdrop/Escape/route; save failure preserves input; confirmed save clears dirty state |
| AT39 | Recoverable versus irreversible deletion | Real Undo plus durable recovery for recoverable action; object/count/consequence/recovery confirmation otherwise |
| AT40 | Persistent read/refresh failure | InlineAlert and Freshness retain actual old values/time with retry; toast is supplemental |
| AT41 | Host announcement and repeated message | Empty regions pre-exist; one announcement per event; repeated different-task messages remain distinct; actual AT behavior checked |
| AT42 | Expensive Tabs | Arrows only move focus in manual mode; Enter/Space activates once; focus and selection remain distinguishable |
| AT43 | Router change with mobile menu and dirty form | Only accepted destination changes close the drawer; no focus-return race or discarded draft |
| AT44 | Duplicate long project names | Stable display-only disambiguation, preserved tail/full accessible name, no stored rename |
| AT45 | Shared numeric/time formatting | 24h/midnight/timezone/future/date-only cases and scientific precision remain correct; old wrappers delegate |
| AT46 | Host IME/search submission | Composition Enter never submits; following intentional Enter/click submits once; lint exception is scoped |
| AT47 | Native composer/scroll and theme focus | Test the pinned kernel surface, record K/B gaps separately; no shell duplicate or cross-origin DOM repair |
| AT48 | Batch operation with mixed outcomes | Query/page selection scope explicit; permissions retained; retry failed items only; recovery truthful |
| AT49 | Combobox/date/file primitives | Out-of-order async results and IME safe; date semantics stable; transfer/parse readiness and partial failure distinguishable |
| AT50 | Component contract and release adoption | Nine JSDoc fields plus executable fixture/proof links; major version, generated consumers and external adoption receipts agree |
| AT51 | Current task and explicit modes | Overview/list/edit/analysis entries and returns preserve coherent task, scope and legitimate same-task panels |
| AT52 | Scoped actions and export menu | Header default, row/list/selection ownership, every export format and permission/pending/error outcome remain usable |
| AT53 | Workflow and navigation semantics | Distinct workflow/view/filter controls; all eight steps reachable at narrow and wide widths |
| AT54 | Adaptive filters and conditional toolbars | Applied summary/reset, readable wrapping/disclosure, no empty reserved toolbar; focus and scroll anchor survive transitions |
| AT55 | Shared first-use state | One parent explanation; partial/history data and independent errors retained; unknown remains unknown and empty export is honest |
| AT56 | Import/edit mode and return | Main-area complex work, short auxiliary drawer, preserved draft/scope and visible consequential commit parameters |
| AT57 | Information density | Meaningful card groups, compact sparse history, appropriate selector width; no content hidden to pass a budget |
| AT58 | Whole-page state and width matrix | Exact affected-surface map and separate geometry/behavior/UI evidence; historical open gates and release receipts remain distinct |
| AT59 | One projection | List, preview, workbench and conversation agree on stage state and next step; a need is shown only to who can act on it |
| AT60 | One vocabulary | Every state word from the domain; work outside the request says only its name; a dependency reads 待开始 |
| AT61 | One 现在 | Header primary is the next step or absent, never the conversation; unchanged before and after later reads land |
| AT62 | Action kinds | Draft: address's work stays and composer holds it unsent. Start: strip within 2 s, stoppable. External: consequence first. Words match the kind |
| AT63 | Conversation forms | Bar on every view starts no runtime; typed text arrives unsent; split from 1180 px with composer in the window; cover below; reload keeps result; read-only role has no input |
| AT64 | Needs | Needs visible on every view; checklist ticks itself after a real turn writes the fact; nothing new asks approval |
| AT65 | Linkage | Turn end refreshes at once; stage press clears an open detail; promising sentences resolve or say they stopped; hold is announced first |
| AT66 | Automation | Next automatic run visible and stoppable; changing what automation agreed to warns before and says after; promises conditional on agreement |

## Appendix A — ownership and verification coverage

Every requirement within a DS group inherits its row; a more specific DS02/DS21/component row adds proof rather than removing it. Existing test names are starting points, not declarations that all new assertions exist. A missing assertion/fixture stays open in the adoption plan. New MUST/SHOULD rules need an explicit owner and proof row before acceptance.

| Rules | Owner / boundary | How to verify | Minimum scenarios |
|---|---|---|---|
| DS01 product grammar | B; H entry/scope, K general composer | T routing/composition; W ordinary and medical task; M content hierarchy | AT01/02 |
| DS02 brand and derived roles | B; shared tokens, supported native mapping | L generated-value constraints; T contrast/role/data tests; G theme matrix; W installed/native identity | AT03/04/31/32 |
| DS03 generation/theme | B; H generators, K supported override | T `tokens:check`, release digests and native seam; W theme switch with overlays | AT04/05/50 |
| DS04 typography | H; document body K where native | L named scales; G long CJK/Latin; W title and reading; M readability | AT19/22 |
| DS05 geometry | B; H shell, K native pane | G template states; W 320/390/intermediate/zoom; M touch | AT18/19/20/29 |
| DS06 action grammar | H; K native buttons accepted separately | T activation/focus; G variants; W row outcome; M touch | AT09/35/36 |
| DS07 form/scientific input | B; host fields H, native composer K | T parser/type/IME; G all field states; W rejected submission | AT08/37/46/47 |
| DS08 layers and focus | B; H layers, K native layers | T tabbability/layer contract; G; W/M keyboard and AT | AT13/38/39 |
| DS09 state truth | B; producer facts + host rendering | T response-to-state adapters and negative cases; W failure/refresh recovery | AT06/07/33/34/40 |
| DS10 conversation/long work | B; K stream/composer, H routing/ledger | T seam/intent identity; W actual pinned frame; M reading/selection | AT01/02/09/10/11/12/47 |
| DS11 medical/output identity | B; existing domain policy | T domain/view-model contracts; W source/version/export; M claim scope | AT24/30 |
| DS12 frontier reading | H; producer provenance unchanged | T dates/labels; G source types; W reader and return; M editorial value | AT22/45 |
| DS13 files/viewers | B; H inspectors, K native files | T decode/resize; W actual files; M keyboard/touch/AT | AT14/15/16/17/23/30 |
| DS14 memory/capsules | H presentation with existing backend rights | T scope/state; W populated sparse graph/import preview; M record readability | AT21/24 |
| DS15 GEO | B; product plan owns sequencing | T scope/missingness; W process-to-result on desktop/phone | AT07/20 |
| DS16 VCR | B; product reset owns scope | T units/history/provenance; W contextual AI scientific journey | AT08/15/25 |
| DS17 module policies | B; host settings/inbox H | T lifecycle/roles; W actual schedule/activation and incident recovery | AT26/27/28 |
| DS18 accessibility/performance | B; iframe separately included | T accessibility contracts; W reflow; M AT/touch; measured field or labeled synthetic performance | AT15/16/17/29/41/47 |
| DS19 component contracts | H; K inventory stays upstream | L ordered JSDoc/fixture references; T/G public variants; W composition | AT35-AT42/49/50 |
| DS20 governance | B release ownership | L/T version/digest/doc-link consistency; W native and consumer adoption receipt | AT03/04/50 |
| DS21.1-DS21.10 | Per subrule above | Per-subrule L/T/W/G/M; do not replace behavioral proof with prose compliance | AT33-AT49 |
| DS22.1-DS22.8 | H; B for native/task-state boundaries | Per-subrule L/T/G/W/M; exact page-state-width scope and retained functionality | AT51-AT58 |

### References and provenance

- [Huashu Design 3.0.0, inspected commit](https://github.com/alchaincyf/huashu-design/blob/4fc7bfdbd5ec3fa2d43ce7a6433de60976a5e4b1/SKILL.md): requested design-review method; approved brand direction takes precedence over generic aesthetic warnings.
- [Impeccable 4.7.1, inspected commit](https://github.com/pbakaus/impeccable/blob/3671d50f0ac9a662ce0615e85a256110c9cd720b/.agents/skills/impeccable/SKILL.md): Operate/Read, independent critique and technical review. Context/detector were attempted but engine unavailable; no clean detector claim.
- [Carbon component documentation](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines): anatomy, use, behavior and accessibility structure.
- [Carbon empty-state patterns](https://www.carbondesignsystem.com/building-blocks/core/patterns/empty-states): contextual guidance and action hierarchy when several empty states coexist.
- [NN/g progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/): keep frequent choices discoverable and defer specialized choices without obscuring their purpose.
- [Atlassian foundations](https://atlassian.design/foundations) and [tools](https://atlassian.design/tools): semantic decisions connected to reusable implementation.
- [Fluent responsible AI](https://fluent2.microsoft.design/responsible-AI): appropriate expectations, agency and attribution.
- [WCAG 2.2](https://www.w3.org/TR/WCAG22/) and [APG modal pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/): normative target versus implementation guidance.
- [Target-size minimum](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html), [non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html), and [reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html): exact exceptions retained.
- [DTCG 2025.10](https://www.designtokens.org/tr/2025.10/format/): stable community interchange format, not a W3C Recommendation.
- [Web Vitals](https://web.dev/articles/vitals): performance goals and field measurement methodology.
- [APG tabs](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/), [combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/) and [switch](https://www.w3.org/WAI/ARIA/apg/patterns/switch/): interaction patterns; expensive tabs justify manual activation.
- [ARIA disabled](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-disabled), [fieldset semantics](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/fieldset) and [checkVisibility](https://developer.mozilla.org/en-US/docs/Web/API/Element/checkVisibility): ARIA requires activation suppression; focus eligibility is more than an attribute selector. These implementation references were refreshed for v3.1.

The official skill snapshots were freshly read on October 26 through the GitHub connector. Carbon, Atlassian foundations, Fluent responsible AI, WCAG 2.2, APG modal guidance, target-size minimum, DTCG 2025.10 and Web Vitals were refreshed from their primary websites on October 26. Carbon's empty-state pattern and NN/g's progressive-disclosure guidance were consulted on October 27 for DS22. Their recommendations inform the product rules; numeric action budgets and verification thresholds are EviMed decisions, not external standards. The other reference links remain from the earlier research. Browser/source findings and task-specific decisions are the October audit's own evidence.


### Evidence-zone core workspace acceptance (2026-11-19)

Use the same navy panorama on the overview and at `?tab=functions`. On wide screens the
current zone's title sits at the centre of eight surrounding module links. Keep link names,
reading order and keyboard order consistent across container sizes. Opening a link presents
the selected workbench across the cockpit. The 返回驾驶舱全景 link returns to `?tab=functions`.
Direct module links and browser history reach the same views. A product dossier read can be
pending, empty or unavailable while all module destinations remain accessible from the panorama.

The product header presents the selected medicine and indication. Organize the four evidence
dimensions around the product dial on desktop and in reading order on narrow screens.
Keep evidence counts, year filters, full-width expansion and the timeline within this module.
The timeline preserves the meaning of each date. Both modes expose record titles, sources
and dates with the excerpt folded. Opening an internal article retains the return context.

Use the relative heading scale on zone details: 1.25rem for the zone, 1rem for the
medicine and evidence sections, and 0.875rem for each record. Keep long headings
wrappable and let controls grow vertically or move to the next line as text is enlarged.

Start each available function's first page when the zone opens. Only the selected function presents content and loading feedback. Another function's slow or failed read must leave the current view usable. Additional pages, searches and package creation follow explicit user actions.

Maintain one selected function and one main work area. Trial searches start with the zone topic, accept refinements and preserve successful results on a later failure. Trial counts and filters apply to the retrieved records. Show each pipeline and comparison study in a wrapping list with labelled fields. Expanded study outcomes keep the group label, unit and time frame beside its values. Show overview approval and research records as a list by medicine. Display the catalog publication date separately from its effective date. An access-material row links to the official entry and notice. Calendar dates, report identifiers and source links keep their own labels.

Evidence-package selection is explicit and bounded, with matching multiline purpose/scope fields, independent material/history errors and reachable creation/download actions. The material selector displays one searchable type at a time and expands in the page scroll; selections persist across the search and type switch. The zone view tabs wrap in narrow panes. Each text field has its own AI action for drafting or regenerating text. Generated text remains editable and creation requires a separate action. Mark the fields as required and identify missing text or selection when creation is attempted. Focus the first missing field or the material selection. Explain a disabled action while materials refresh or cannot be read. A saved snapshot has a stable identity, cutoff and coverage statement. Show supplied identifiers beside their selected material and retain each registration independently in exports. A repeated registration identifies reports that mention the same number. Validate creation, reload and download against the real persistence layer in addition to stubbed tests.


## November 7 VCR owner amendment — implementation target

Five entrances replace the prior six-directory target; lower research/conversation history owns resumable studies. The five intents are virtual population, patient trajectory prediction, virtual laboratory, synthetic control and separately maintained patient matching. Seven internal work-step identifiers are compatible history, not a required navigation sequence. A technically runnable experiment without validation remains available and delivers model-conditional findings. Explain computational prerequisites, assumptions and evidence limits together in the existing single premises block using ordinary language; no additional evidence-grade badge panel. Invalid inputs, absent executable behavior and authorization/resource failures still have actionable recovery states. This amendment updates the target, not the recorded release status. Follow the November 7 implementation plan for numerical/reference reuse, staged design search and scientific reproduction limits.

## November 8 navigation

Frontier uses the top navigation specified in DS12. Modules whose pages have peer views (知识库, 记忆胶囊) show them as nested sidebar directories under their row while the module is current, built from the shared `ModuleDirectoryNav` with the same indentation (`pl-7 pr-3`), `navItemClasses`, native `Link`s and `aria-current="page"` as the VCR and GEO directories; the in-page view switchers they replace are removed and old addresses keep landing on the same view. 科研工具 is retired (`/app/capabilities` redirects to `/app/home`; professional workflows are reached by asking or by `/<capability-id>`), superseding the October 14 and October 20 Research Tools sentences. The plugin and skill market is retired: 「技能与插件」 lists only what is added and is reachable from the outer sidebar navigation and 设置, superseding the October 14 discovery-market behavior and the November 8 removal of its sidebar entry.

### Memory title reachability (2026-11-17)

关于你 includes a named profile H1 as an ordinary background row. The template's
neutral unnamed heading is not a personal fact and contributes no row or count;
the overview, 关于你 count and map agree with the visible active rows. Its name can be opened,
corrected and forgotten through the same FactDrawer as body facts; surrounding facts
survive. A file's current H1 takes precedence over its old filename as its visible
title. A filename-only topic appears as an editable H1 in the existing text editor; opening or cancelling that editor alone changes nothing. Forgetting title text must also withdraw it from recall and extraction;
derived summaries and old filenames may not reintroduce it. The forgotten drawer
continues to offer explicit undo. Retain the existing shared left edge, row actions,
status copy and `/api/me` feature admission; this adds no optional panel.

## Research workflows

Open the tool picker on the selected or first row. Keep Tab inside the picker,
support arrows and Home/End, and return focus on Escape. After a selection,
focus the composer. Preserve the draft and tell the user when a choice starts
another conversation. Show inputs and outputs before advanced constraints.

An unavailable status service leaves tools selectable with an explicit notice.
An unavailable catalogue still allows ordinary conversation. Preserve the last
confirmed choice on failure, offer a retry for a transient error in the same
conversation and ignore stale responses. Label partial analyses beside their
usable files. Show first-file time only for an observed file in the current run.
