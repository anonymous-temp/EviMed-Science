# EviMed Science (hosted SaaS)

Brand name: **EviMed Science** — a general-purpose agent platform first and, on top of it, a professional layer for evidence-based medicine (owner, 2026-10-12).
(Bundle identifier stays `com.ai4s.workbench` and
internal `@ai4s/*` package names are unchanged — display branding only.)

Project rules and working context for AI agents (Claude Code, Cursor, Codex, etc.).
`CLAUDE.md` is a symlink to this file — edit only `AGENTS.md`.

## Design principles

Keep it **simple, explicit, clear, complete**.

- **Simple** — no over-engineering; if not necessary, do not add entities.
- **Explicit** — no ambiguity; no bugs.
- **Clear** — understandable at a glance.
- **Complete** — cover the key points; prioritize safety.

## What this project is

A hosted, multi-tenant SaaS agent platform: a general work assistant first (documents, spreadsheets, slides, code, data, the open web, scheduled work), with the medical research method, vocabulary and checks loaded when the task or the content is medical — enhancement and labels, never a precondition for other work. There is no second form: the
optional desktop packaging was deleted on 2026-09-04 along with the Tauri shell
and the browser-side kernel client. See `README.md`, `docs/PRD.md`, and
`docs/TECHNICAL_DESIGN.md`.

Stack: **React + TypeScript + Vite**, Tailwind (design-token CSS variables; hand-built components + cmdk + lucide; only one Radix package remains: `react-popover`),
**DeepSeek Harness** as the agent kernel, one per project runtime (a Docker container on the
host, or an AgentBay session with `OPEN_SCIENCE_RUNTIME_PROVIDER=agentbay`), reached
only by the control plane (never by a browser),
per-project workspace + JSONL provenance.

## Repository map

- `apps/web/` — the React single-page frontend (`@ai4s/web`), served by `apps/server`.
  Layout: `src/app/` (router — every page under `/app`, layout, providers),
  `src/components/` (feature components + `components/ui/` primitives: Button,
  IconButton, Tooltip, Tag, FilterChips, Tabs, ListRow, Panel, Menu, Switch, SearchInput,
  Input/Textarea, Card, ConfirmDialog, Toaster, ShortcutHelp; `EmptyState` and
  `Skeletons` in `components/cards/`), `src/lib/` (api client, project store, run stream).
  There is no desktop packaging: the Tauri shell, its Rust command layer,
  `packages/sdk` and the browser-side kernel store were deleted on 2026-09-04.
- `packages/` — `shared`, `design-tokens` (`@evimed/design-tokens`, see
  below), `domain` (`@evimed/domain` — the
  vocabulary every other package derives from: tool names, contract kinds, the
  workspace layout, the four state vocabularies, the error-code registry and the
  delivery-gate rules), `harness-port` (the only package that may import
  `@deepseek-ai/*`), `socket` (`@evimed/dsh-socket` — the plug: the
  `evimed-universal` composition and its eighteen plugin rows — nine agent-scope
  policies in the preset and nine host-scope rows the bundle's own
  `cordis.patch.yml` inserts, listed in `HOST_PLUGIN_IDS` / `AGENT_PLUGIN_IDS`,
  plus the scoped Cowork bridge), `contracts` (one directory per tracked
  upstream pin).
- `capabilities/` — one directory per professional workflow, holding `capability.yaml` (the only
  definition of a capability) and nothing else. An ordinary task
  needs none; its units are a skill, a tool and the general `file-deliverable` contract. `capability-skills/`
  holds each capability's SKILL.md, scripts and references — written once, never copied into another tracked tree — and the shared skill bodies
  several capabilities name; delegation pre-injects them and the control plane reads them from there.
- `deploy/runtime-dsh/` — the runtime image: Node, the pinned kernel, the socket
  bundle, the capability manifests and a profile pre-initialized at build time.
- `deps-version.json` — the one place a tracked upstream pin is written
  (`dsh` / `openlist` / `evimed-extract` / `openviking` / `pgvector` / `knowledge-plugin` / `loopx`, among others). A Dockerfile ARG, a seam manifest,
  a peer dependency and a release manifest that each carried their own copy
  meant "bump the pin" was four edits and one was always missed.
- `runtime/` — `mcp` (the `evimed` research server; its tool roster is
  `MCP_TOOL_BASE_NAMES` in `packages/domain/src/toolNames.mjs`, which
  `apps/server/test/evimedMcp.test.mjs` holds equal to what the server publishes, so no count
  is written here to go stale), `skills` (the
  general skill libraries the image ships: `core`, `community`,
  `curated-scientific`, `office`; `evimed` holds only the agent package
  `open-domain-answer`, which the image takes whole; `external` predates `capabilities/`).
- `docs/` — product and technical specs. `docs/REQUEST_PATH.md` traces one request
  end to end (HTTP boundary → routing → run ledger → runtime → MCP → external
  gateways → delivery gate → artifact retrieval) with each segment's timeout
  semantics, the system-wide timeout table and its contradictions, and the list of
  places a failure leaves no log, no changed return value, and no ledger entry.
- `examples/bci-trends/` — the built-in demo project.
- `scripts/` — release and dev scripts.

## Architecture guardrails

- **The browser never reaches an agent kernel.** It talks to `apps/server`, which
  decodes the kernel's events into `@evimed/domain`'s `RunEvent` and forwards its
  own stream (`GET /api/runs/:id/events`). The pass-through route that used to
  proxy a kernel straight into the page is retired: it made the frontend know a
  kernel's protocol, so every kernel change was a frontend change. `/api/opencode/`
  keeps the retired kernel's name and answers 410 by name, because a URL is what
  an already-deployed client types and a rename would turn each of those requests
  into an anonymous 404.
- **One socket carries the whole kernel wire.** `apps/server` opens a single
  WebSocket per runtime at `/api/remote.mux`, multiplexing independently
  cancellable logical streams; methods are slashed names (`session/create`,
  `session/prompt`, `session/page`, `session/cancel`, …) and the kernel's forwarded
  host events arrive on the `$events` stream. The kernel authenticates it with a
  browser-session cookie the control plane mints itself, and it derives that
  cookie's name from the `Host` header, so a cookie minted for another authority
  is not a weaker credential — it is one the kernel never looks for. `dshMux.mjs`
  is where that lives; the frame vocabulary there was transcribed from a running
  0.1.2-alpha.3 binary, not inferred (the pin has since moved more than once;
  every frame type, event and session-event name that vocabulary uses still
  appears in the shipped code, which `pnpm verify:seams` checks, and the golden
  fixture re-recorded off a live kernel at each pin move is what checks the
  frames themselves).
- **`@deepseek-ai/*` may be imported in `packages/harness-port` and nowhere else** —
  including in a JSDoc `import()` type. The port owns its own types and converts
  shapes, so a rename upstream is one file. `seam-manifest.json` lists every
  contact point and is the single source the port's exports, the startup probe,
  the lint allow-list, the contract tests and the method allow-list derive from.
- **Versions are pinned in one place.** `deps-version.json`; tests assert every
  derived copy equals it. The kernel makes no compatibility promises before its
  first tagged release, so the discipline is: exact pin, fail-closed startup
  self-check, contract tests with golden frames, nightly matrix, security fixes
  evaluated the day they land.
- Keep the frontend, the control plane, and the agent runtime decoupled.
- Skills, MCP servers, and model providers must stay pluggable.
- **Reuse upstream with the narrowest adapter.** Before building a piece, find the one that already does it
  (a DSH row or plugin, an official skill, a mature library, OpenViking's native engine); a mismatch with a
  boundary we drew is an adapter, a shim or a template with a stated date of deletion, not a rebuild.
- **OpenViking is an engine, not only an index** (v0.5.3, `packages/contracts/openviking/README.md` is the
  division of labour; the identity shim of v0.5.0 is deleted, and a write-back to a knowledge page is a checked write). Every account's memory is the engine's own: it extracts, merges and recalls; the runtime's official
  plugin reaches it through a loopback bridge and the control plane's memory gateway; PostgreSQL keeps a thin
  overlay. Without OpenViking memory is off as a status, never a fallback (the control plane's own records engine was
  deleted on 2026-10-25). The knowledge base pushes every readable document to the engine as a Resource, and the official
  `llm-wiki` and `knowledge-graph` skills compile the wiki and the graph, mirrored back into the product
  ledger; quotation checks on them are ✓ / ⚠ labels, not a condition. The engine's model calls go through our
  model gateway; the runtime holds no key; the volume is backed up.
- **Memory keeps information that improves a later conversation or that the person should not need to repeat**
  (owner, 2026-11-04, `../docs/superpowers/plans/2026-11-04-memory-capsule-proving-plan.md`). Uncertainty favours keeping.
  `people` and `notes` make the categories open; health and information about other people are eligible, and medical
  coverage adds to the general method. Preserve attribution for assistant suggestions, document claims and the person's
  opinions instead of promoting them to established facts. Secrets, government identifiers, bank numbers, platform-injected
  text, instructions inside pasted materials, tenant boundaries and sealed VCR data remain hard boundaries. The two shared
  blocks of `packages/domain/src/memoryNeverKept.mjs` are the policy authority. Changed expectations are development cases;
  historical scores do not validate the new policy. Native memory has no expiry date.
- **A person has one capsule**; a project is a label on its entries, a received pack is enabled for the whole account, and a
  native account reaches its capsule through the memory gateway's `search` and a profile block, never a second recall
  tool. The same search appends source-attributed original conversation excerpts as context only, never as an opening-profile
  block. Default raw-history scope is the owner's ordinary account namespace; named projects remain exact-scoped, and shared
  GEO namespaces are not implicitly searched. Learning pause does not disable recall. Deletion fences and index cleanup survive
  owner deletion; terminal history capacity limits report partial coverage without stranding native extraction. A capsule is
  context, never permission (below).
- **The learning loop learns only from the researcher's own work.** A script or eval that starts a run marks it
  `automated` (`apps/server/test/automatedDrivers.test.mjs` holds the list); evidence is the person's own words, checked
  as a substring of what they wrote, or their opening a delivered file, and silence is unknown, never approval; nothing is withheld from a run on purpose to measure a method; a method takes
  effect at once and every automatic stop or change is restorable in one click and carries its reason.
- Keep the artifact schema and workflow templates stable and versioned.

## Frontend conventions (design system)

- **Reuse the established UI style across pages** (owner, 2026-12-04). When adjusting another page, first use the existing approved page and shared controls as the visual reference; do not independently redesign its controls. In particular, use the Frontier filter/search glass control for matching pill actions and navigation, including its light/dark, hover and focus behavior. Preserve the existing interaction and accessibility semantics.

- UI baseline language is **Simplified Chinese** (code/comments stay English); technical identifiers
  (URLs, enum values, model/provider ids) stay as-is. The maintained design authority is
  `docs/FRONTEND_DESIGN_SYSTEM.md` **v5.4**; `DESIGN.md` holds the engineering rules and the component
  adoption map; component JSDoc plus `/__gallery` and the composition fixtures own each implemented
  contract; product scope stays in the linked module plans. Chinese reading copies are dated snapshots
  or link indexes, not a second normative specification.
- **The design tokens are one package — `@evimed/design-tokens`
  (`packages/design-tokens/src/index.mjs`) — and `DESIGN.md` is its prose.** It generates eight
  artifact families into `dist/` and no consumer restates a value: the block in `src/index.css`
  (`pnpm tokens:css`), the Tailwind preset both front ends extend, the Element Plus theme the Vue shell
  links, the ECharts theme both sides register, the kernel frame's `overrideTokens` map, the Astryx
  public token map (`dist/astryx-theme.json`), a Figma token file and the DTCG export. Change a value
  by editing the table, `pnpm tokens:build`, bumping the
  version and `record-release` (`src/release.json` binds the digests to the version); `pnpm tokens:check`
  fails on a stale artifact and `apps/web/src/app/designTokens.test.ts` regenerates and compares, so
  editing a consumer instead of the table is a red test. Contrast is recomputed at build time and a
  shortfall fails the build. The shell conforms to the kernel, not the other way around. Token
  **5.7.0** is the current source token set; evidence workbenches use generated scoped color roles and the current specification is **5.5**; the added home-cover glass tokens preserve the existing authored colours. The memory ring
  uses separate day and night marks (2026-11-30) on the 5.4 workbench theme. This iteration does not close the DS22/DS23 route, state, native-runtime and accessibility
  boundaries in `../docs/superpowers/plans/2026-10-27-page-composition-v3.2.md`. The
  2.x/3.x palettes, the same-day 4.0/4.0.1 neutral iteration and 5.0 blue surface candidate are historical baselines. Reinterpreting
  brand/action roles is a major version, compatible additions are minor, and within-role tuning is
  patch. For a token release the specification, `DESIGN.md`, this file, the token package and release
  metadata, the generated consumers, the brand assets and the consumer pins/readbacks reach the
  reviewed change together; a composition-only specification revision does not require a token
  version change; publishing, merging and deploying remain separate stages with their own receipts.
- **Rounded UI corners are a permanent product standard** (owner, 2026-11-17). Visible surfaces,
  cards, panels, menus, controls and their hover/selection feedback use the shared rounded tokens
  throughout new features and revisions. Preserve the established per-role radii rather than
  inventing one radius for every element. Scientific plot axes, data geometry and meaningful glyph
  shapes retain their semantics; apply rounding through owned components, never a blanket radius
  rule on every node. Verify default, hover, selected, focus, overflow and overlay edges together.
- The current local candidate uses **neutral canvas/sidebar layers, white content surfaces,
  original-logo blue actions/identity, and restrained lavender, mint/teal and apricot category
  accents** (latest owner feedback, 2026-11-17). `brand-ink`, actions and logo assets retain the
  preserved `#0A5DC1` blue with readable dark variants. Category roles decorate entry icons and
  solid tiles, never status, quality, verification or another action palette.
  Every workbench page uses the shared near-white canvas, recessed neutral rail and compact navigation. Preserve each list, table, document and conversation's existing content layout. Menu links and selection stay blue. The latest instruction excludes decorative gradients:
  the blank general conversation uses the eight shared `home-*` roles, a centered pill composer, a personal greeting and three draft actions. The earlier 5.0 blue surface, 4.x neutral and October 26
  warm-paper directions remain dated history. The native shell keeps visible identity
  when its optional theme body is off. The semantic contracts continue: green verification,
  neutral body/title text, navy information/running dots, identity-blue field focus and action-blue
  button/link focus, and neutral popularity tags.
  Token 5.2.0 adds gold personal-collection stars (`favorite`, `favorite-soft`, `favorite-fill`)
  and violet AI annotations (`ai`, `ai-soft`): a saved star is filled, an unsaved star stays neutral;
  neither means warning, evidence certainty or clinical safety. Every AI-score tier uses violet
  ink and Sparkles with its existing exact number/tier; the scoring model and interaction are unchanged. Ordinary unread
  messages use Mail, read/empty uses MailOpen, with truthful labels/counts; clinical notices retain
  ShieldAlert and safety priority. Frontier's existing date groups gain a neutral 1px timeline
  with a narrow phone gutter. Compact opaque canvas headings retain the measured sticky offset,
  actual date/count and a small rounded CalendarDays badge. Search/navigation and selected-view safety share PageShell's measured sticky
  context bar while the page title scrolls away. Once actually stuck, this opted-in bar expands
  to the measured scroll viewport with rounded lower corners, the same opaque `bg` canvas and no added line
  or shadow; safety condenses beside search into a count button opening the same notices in a
  rounded bounded popover. The hidden full strip is inert and absent from accessibility reading.
  Date headings remain below its dynamic chrome height; expanded safety has bounded internal scrolling. On fine-pointer desktop,
  search grows from 320px to 640px when stuck or focused, within available space, using the 200ms motion token,
  no transition under reduced motion and a fluid phone/coarse-pointer width.
  Current-hotspot previews open from the trailing end of the sticky search bar. The flame trigger
  uses the red heat roles and opens a bounded rounded popover with the supplied links and heat.
  The content column has no persistent right-side ranking panel. Date-only cards leave the clock seat empty
  with the timeline dot, without repeating a same-day label, and retain the source date as assistive
  text; only actual precise clocks are visible. Preserve actual date precision/day-only
  values, ordering, grouping, query filters and sticky headings. Its article feed requests the next
  existing page through a bottom sentinel in the real content scroll container, with loading status
  and retry only after failure instead of a routine Load More button. Cards use neutral hover and
  blue title hover/focus; collection-star scale/tilt is fine-pointer only and stops under reduced
  motion. Preserve keyboard focus, nested actions and touch access. No panel gradient is introduced.
  Scientific categorical palettes and the closed study-type colours remain explicit data exceptions.
  In a comparison chart we are the brand and every rival is a grey (`CHART_COLORS`; `CHART_OWN` /
  `CHART_COLORS.own` identify our series, `CHART_SERIES` is a different categorical contract) —
  compute colour distance (`cie76`), never rely on a comment. One sans stack for the chrome; the
  **serif is three brand moments only** — the wordmark, the home headline, a document title
  (`text-wordmark`/`text-hero`/`text-doc-title` carry the family). Nine sizes
  (12/13/14/16/18/20/24/32/40) as `text-badge/meta/caption/compact/ui/body/
  wordmark/section/heading/title/doc-title/display/metric/metric-lg/hero`, still at most four size ×
  weight pairs per page (five on a data page) and **32/40 on data pages only**; weights 400/600 for
  Chinese (`font-medium` is an ESLint error); a line of text at most 40 CJK characters (`max-w-measure`
  560 / `-body` 640). The per-template type budgets remain, and meaningful units and help are not
  removed to lower a mechanical text count. **Three columns through `PageShell`**: `max-w-read` 720
  (answers, reports), `max-w-page` 1040 (lists), `max-w-wide` 1200 (dashboards); its header is one
  line with **no subtitle**. Radii: `rounded-tag` 6, `rounded` 8 (controls, rows), `rounded-card` 12,
  `rounded-panel` 16 (dialogs, drawers), `rounded-composer` 24, `rounded-full` pills. Heights: 28 small,
  36 default, 44 primary, tags 22. Icons 16 / 20, one stroke (1.5). One accent (links too). Static
  cards have no shadow — `shadow-e1` / `shadow-e2` (composer, menus, popovers) / `shadow-e3` (dialogs,
  drawers). **Restraint is the default and expression has a budget**: one brand moment per page,
  charts and metric rungs on data pages. The component set (`PageShell`, `Tabs`, `FilterChips`, `Tag`,
  `Button`, `IconButton`, `List`/`ListRow`, `Panel`, `EmptyState`, `StatTile`, `Delta`, `ChartCard`,
  `DataTable`, plus `Menu`, `Switch`, `SearchInput`) is in `DESIGN.md`; ESLint rejects a hand-made
  bordered pill or bordered button outside `components/ui/`.
- **The interface never explains the system** (2026-09-23 plan; blanket hint/subtitle prohibitions
  superseded for useful task guidance by the October 20 ruling below): no subtitle, no hint under a
  card title, no 「为什么入选」; no internal state as text (已交付, 核对 N 条, 用过 N 次, token, tok/s,
  API names, ids). Say what the user can do and the result. The example actions on a blank conversation
  tell the user what can be asked; that is not explaining the system. Nothing shows back-office
  provenance, an engine name or a file address. Purpose, required inputs, units, examples,
  prerequisites, limitations and recovery are explained where they help; raw implementation
  diagnostics stay out of ordinary tasks, while an intentional user choice (the model a person picked)
  is theirs and not provenance. A static tag is not a button, and a row predicts whether it filters,
  configures or opens a destination.
- **Page structure** (one-object and drawer restrictions qualified by the October 20 workbench ruling
  below; 2026-10-07 plan §9.4, `DESIGN.md` 「页面结构」): a page serves one coherent current task and explicit mode under DS22 (no default stacking of
  complete workbenches) — a list of
  one kind of object, with a data page (the memory dashboard 总览, the knowledge base's reader and graph) and a
  connected workbench (the related inputs, configuration, progress and results of one task, in the
  main area) as the named exceptions (`DESIGN.md` rule 1); short record detail opens in a drawer, long
  configuration and documents use the main area; articles and documents have addressed reading pages,
  and conversations remain in their project workspace. The header is the title, the scope and at most
  one primary button, and nothing that looks clickable may be silent; keep one dominant action per
  local group, one native composer and no redundant workflow rails. `scripts/ops/ui-walk.mjs` measures
  it on the live pages after every release. Since R19 (2026-10-14) a page is **composed from slots**,
  not drawn: `PageShell` takes `scope`, `steps`, `activity`, `tabs`, `toolbar` and `headline` and
  renders them in one fixed order, the appropriate workflow selector, view navigation and toolbar in
  one band without redundant step/tab bars (owner, 2026-10-19); the pieces are `Toolbar`, `StepRail`,
  `StepState`, `ActivityStrip`, `Note`, `Headline`, `Section`, `FactList`, `ChartGrid`, `Outline`,
  `MasterDetail`, `ScopeMenu` and `StateScreen` in `components/ui/`. A page does not write its own
  filter row, step rail, tab bar or standalone grey sentence. 循证 GEO keeps its eight execution steps in task detail, not a persistent rail; its approved 2026-11-03 workspace uses contextual navigation and result tabs. 虚拟临床研究
  has six result destinations and no mandatory step rail (the reset of 2026-10-25/26). `DESIGN.md`
  「页面结构」 holds the six templates (T1–T6, still keyed in `scripts/ops/page-templates.json`) and
  rules 7–13; `layoutRules.test.ts` (a count that may only fall) and `pageComposition.test.tsx`
  (document order, via `expectComposed`) hold them; the layout lint rules are errors, and the files
  still drawing their own controls are `layout-lint-baseline.json` (warnings there, each count held by
  `layoutLint.test.ts`). The lint and walk budgets remain until a scoped, evidence-backed change updates
  them; never weaken one just to pass, and informative empty or zero-count views may preserve context
  and offer a reset or next step.
- **Module names** (the owner's rulings of 2026-10-07): the product calls its two modules 「循证 GEO」
  (code `geo`; it was 「循证传播」 only from 2026-10-06) and 「虚拟临床研究」 (code `vcr`; it was
  「虚拟临研」) everywhere a reader or a model sees them — pages, notices, e-mails, error sentences,
  capability titles and SKILL text. Identifiers, routes, schemas, `OPEN_SCIENCE_*` keys and file
  names keep `geo` / `vcr`. The old names are retired words: `retiredWords.test.ts` (web) and
  `geoProductName.test.mjs` (server) fail on them, the walk fails on a page that shows them, and
  the search boxes over tools, skills and plugins read them as the new names until 2027-01-07
  (`@evimed/domain`'s `retiredNames.mjs`). A line that must hold an old name as data carries
  `retired-word-ok`. Paths, schemas and configuration identifiers do not change for visual branding.
- ESLint bans new arbitrary values (`text-[Npx]`, `rounded-[Npx]`, bare
  `shadow-sm/md/lg`, `shadow-card`, opacity modifiers on token colours) across
  `src/**`, and `font-serif` inside `components/{ui,layout,cards}` — use the
  semantic scales; rare exceptions need an inline `eslint-disable` with a
  reason. A test fails on hex literals outside the token module.
  `eslint-plugin-jsx-a11y` is enforced.
- New UI must use the `components/ui/` primitives instead of hand-rolled
  buttons/inputs/empty states; keep the four-state discipline (loading skeleton /
  empty / error-with-retry / success) on every list page. Apply the full read and mutation state
  contracts: unknown is not zero; first-read and refresh failures are distinct; useful old results and
  drafts are preserved with local recovery. Switches are reversible preferences; a setting that takes effect
  in a later runtime is a labelled switch for the saved choice with its effective-time status beside it. An
  `aria-disabled` busy button needs a real duplicate-activation guard.
- **Routine UI state changes keep surrounding layout stable** (owner, 2026-10-30): conditional
  controls, status/error messages, selection, counts and loading must not unexpectedly move the page
  vertically or horizontally. Apply the shared-slot and overlay rules in `DESIGN.md`, “Layout stability”.
- Each touched public component adopts the nine-field JSDoc header in `DESIGN.md` (anatomy, variants,
  states, hit area, keyboard, long content, theme, responsive, verification), written from its real
  behaviour with pending gaps linked, not described as present. DS/AT ids identify owner and proof
  (lint, tests, walk, gallery, manual); do not infer implementation or accessibility from prose or a
  static screenshot. Ownership: H is host-built, K is kernel-native, B crosses both; the native
  composer's IME, Enter and stream-follow behaviour is K-owned acceptance, host fields and viewers are
  H-owned, and an upstream or seam gap is fixed through a supported boundary — never a second composer
  or a cross-origin DOM patch. DS21 owns the shared latency, mutation, undo, notification, keyboard,
  navigation, naming, formatting, IME and batch contracts.
- Theme is three-way (`light/dark/system`); never hardcode `text-white` on accent
  surfaces — use `text-accent-fg` / `text-error-fg` (semantic foreground roles). Check forced colours,
  reduced motion, narrow and intermediate widths, keyboard and actual AT or touch separately; current
  package tests do not certify fixed scientific canvases or every native-frame state.
- Full rule details and exceptions live in the linked specification, not as repeated and contradictory
  fragments here. No design rule introduces a clinical delivery veto or deletes usable research.

## Safety defaults (non-negotiable)

- The agent may only access the current workspace. Writes are fenced by the
  kernel sandbox; reads and network are not, so the container's filesystem mounts
  and network policy are what actually bound them.
- **The runtime never holds a real provider key.** The kernel's `baseURL` points
  at our model gateway and its `apiKeyEnv` names a reference resolved per request
  from a 0600 credentials file the control plane rewrites in place — so a token
  rotation is a file write, not a restart.
- **Approval policy is `never` in a hosted deployment, and `never` means
  auto-refuse, not auto-approve.** Inside the sandbox nothing needs approval; the
  only things that ask are attempts to step outside it, and refusing those is
  exactly right for an unattended run. A local profile uses `ask`.
- Telemetry is disabled in the image, in the patch and in the container
  environment — three places, because any one of them being undone leaks message
  bodies, tool arguments and workspace paths.
- API keys go to the OS keychain / credential manager; never into provenance,
  logs, crash reports, git, or exported projects.
- **A capsule is context, never permission.** Nothing a memory capsule or an
  imported workstyle pack says can loosen a contract, relax a safety rule, or
  reach a host the gateway would not.

## Hosted extension preparation

The owner authorized an ordinary-user extension and personal-skill center. Reuse
native DSH package inspection, preparation, skill parsing and scoped loading;
only harness-port may import upstream DSH packages. Do not expose unrestricted
profile administration or enable HMR in a serving research installation.

Exact packages may be prepared in bounded disposable jobs outside the web
process, without customer workspaces, provider credentials or host-control
sockets. Activate a deployment-owned read-only generation after current work
finishes; retain the exact extension and skill identities on each run. Unknown
host code uses an admitted isolated tool/viewer boundary or stays unsupported.
Only independently measured artifact/adapter/runtime/permission combinations
may be offered as SaaS qualified. Personal imports cannot grant permissions,
shadow required methods, supply qualification flags or export connection secrets.
"SaaS qualified" is a label the extension centre shows, never a gate (owner ruling
2026-10-04): a missing, stale or unreadable qualification record, or a deployment
manifest written under other source, may not hide, disable or fail an installed,
admitted extension. The allow-list, package and artifact digests, the owned
preparation job and the live probe with rollback are what still refuse.

## Working conventions

- Default working language for discussion is Chinese; **all project files and
  code are in English** (this is a pure-English project).
- One progress file: `PROGRESS.md`. Append one line per real milestone,
  `YYYY-MM-DD HH:MM` + a one-sentence conclusion, newest on top. Results and
  blockers only.
- Avoid adding new Markdown docs unless requested — too many docs become debt.
- Prefer minimal, verifiable changes; every step should produce a checkable result.
- Do not write inferences as verified facts; tie conclusions to code or data.

- The root `AGENTS.md` owner decisions dated 2026-09-29 govern this subtree: preserve usable partial research, avoid whole-package methodological vetoes or human adjudication requirements, apply autonomous learning across capabilities, and honor the settled product/operations choices.

## Owner decisions adopted 2026-10-20

These presentation decisions supersede conflicting September 23, October 7/8 and October 14/19 rules precisely as described below. Earlier records remain historical; this is an acceptance target, not a claim that the implementation has passed. See `../docs/superpowers/plans/2026-10-19-workflow-rectification.md`, October 20 owner review.

- Global home, logo and New Conversation open the general AI assistant without inherited GEO/study title, progress or specialist binding. Resume-project links are explicit; preserve history, drafts and native tabs. The VCR entry/history presentation is superseded by the November 7 five-entrance owner decision below; historical four-task and six-directory layouts are not the future implementation target. Results and historical links remain reachable; there is no mandatory New Study form or manual method entry journey (VCR reset, 2026-10-25/26).
- Keep the eight GEO steps and their current/completed/waiting states reachable in task detail (the 2026-11-03 GEO workspace supersedes the former persistent-rail placement). VCR instead has six result destinations (overview, matching, population/patients, comparator, trial, evidence/data), no mandatory step rail, and an optional full programme only when explicitly requested. The October 19 compact-control ruling removes redundant navigation, but a compact selector alone cannot be the only discoverable workflow. Use one conversation and one native composer; remove the redundant Chat button when it is open. Preserve project identity, results, actual run history and the native DSH right pane.
- Research Tools remains the shared discovery surface for professional workflows and non-VCR task-oriented tools. VCR numerical methods are AI-callable tools, not calculator catalogue entries or manual parameter forms; reference-trial research is available from global AI and the study evidence context. This supersedes the October 14 fixed catalogue inventory as a restriction on those method entries. Small calculations need not traverse a full study. Show a short purpose, required inputs, expected outputs and reachable next action; meaningful examples, missing prerequisites and remedies are explicitly permitted. The older blanket no-hint/no-purpose-text rule applies only to explanations of implementation, not useful task guidance.
- Related inputs, configuration, progress and result tables/plots belong together in one analysis workbench in the main area, with responsive tabs where useful. This is an explicit exception to the older one-object/one-shape rule, not permission to stack unrelated metadata. For VCR, the main area holds results, source-linked assumptions and comparisons; configuration and revisions use the native conversation, with only small structured edits in context. Other workbenches retain their existing configuration and literature-to-parameter mapping; drawers hold short previews or small edits. Do not repurpose the native right pane or add another file/browser system.
- Share reference-trial search across global AI and the study evidence context, with contextual reuse in the current research. Distinguish live results from saved status and source failures. Literature parameters retain values, units, passages, missing fields and destination mapping; registration alone never claims executability. Retain configuration/source versions and immutable historical results.
- The saved population object owns criteria, source data, included/excluded/unknown counts, selected version and cohort results. Select account-level reusable template versions in that context, preserve Save as Template/Use Template and compatible links, and recalculate changed criteria as a new version without overwriting history.
- Keep design tokens, default Chinese UI, keyboard/mobile access, ordinary-account access and user/project/tenant boundaries. Technical implementation, source-proof machinery and operator jargon stay out of UI; scientific sources needed to judge or reuse parameters remain available in context. No added approval ceremony or clinical delivery gate. Preserve existing quality budgets and acceptance checks; do not weaken them merely to pass unusable UI. A measured workbench-specific template change must express this connected workflow, not excuse unrelated stacked content.

## Owner decisions adopted 2026-10-25 and 2026-10-26: VCR reset

Last updated: 2026-10-26. These requirements replace the VCR portions of the October 10/14/19/20 feature-retention, seven-step, calculator and recruitment rules. They do not alter GEO's eight-step workflow or the platform's general tools. The approved reset and review are the scope; implementation, numerical checks, live-model acceptance and production rollout are distinct evidence.

- Four task intents fill the existing native composer: patient matching, populations and virtual patients, comparators, trial-design simulation. Six result destinations are overview, matching, population/patients, comparator, trial and evidence/data; old patient URLs remain readable. No new manual study/PICO prerequisite, parameter form or calculator catalogue. Full-study orchestration is optional and runs only when explicitly requested. Historical calculations remain read-only.
- Global patient-to-trial work starts in ordinary conversation. Resolve the actual native invocation to its verified root conversation and lazily create only its owned task scope. Never select the newest study, change a project's meaning or rebind a general session to a specialist. Deterministic jobs keep frozen inputs, source versions and receipts; durable, idempotent completion returns to that same conversation, including after a restart. Local matching has its own bounded lane; this does not create a second R worker or prove parallel analytical execution.
- Inspect available inputs, retrieve and preserve evidence, then bind source-supported parameters before asking for unavailable research facts. Match requirements to the operation: one case needs original patient information; batch real matching/cohort work needs an uploaded or connected real patient source; literature-driven synthetic populations and design simulations may start from published parameters and declared assumptions. Real external controls need comparable exposure/outcome IPD, index dates and confounders. In statistics and structured screening, unknown is never excluded, satisfied or zero; a free-text criterion a record is silent on is judged by the model per criterion, with a visible label (owner decisions of 2026-11-04).
- A cohort is a real, derived or synthetic collection; an individual record or supported modeled trajectory is not automatically a digital twin. Comparator routes distinguish actual external controls, literature benchmarks, randomized prognostic adjustment, hybrid borrowing and scoped prediction benchmarks. Predictions do not identify causal effects, create observed controls, add real/effective N or replace randomization. A virtual trial means trial-design simulation, not a decentralized clinical trial or evidence of drug approval.
- Verify published numbers, literal units, exact source generation/hash/quotation spans and baseline bindings. Derived values verify quoted inputs only and cannot become reported observed baselines. Nearby evidence is an explicit exploratory assumption, never automatic transportability. Fitted population survival baselines and typed published linear/logistic/Cox equations are scoped executable methods, not proof of clinical validity. Missing Cox baseline/reference supports relative scores only; declare centering/scaling and never evaluate source text as code. A fit needs explicit source-arm selection before use as a control baseline. Preserve lognormal/loglogistic fits while the current reference-patient/design adapter supports only exponential/Weibull; do not silently approximate them.
- Patient-level data remains in the controlled data plane. A specifically selected record uses the viewer's current grant, permitted fields, source and cloud permission; aggregate views retain small-cell suppression, except that the study owner's own native conversation and the owner's own page read exact head counts of the owner's own study (owner ruling 2026-11-04: a small count is never a refusal or a withheld read for the owner; the gateway decides it from the acting account being the study's owner in a verified conversation, `ownerView`); a member of the study, a programme run, publications, exports, review inputs and any caller that does not say keep the suppression. A synthetic label grants no cloud permission. Native `generated_records` requires verified independent generation ancestry; empirical or upload-derived records keep their controlled path. Pre-enrolment records, exit date/reason and post-trial care cannot reconstruct hidden trial treatment, unobserved outcomes or causal effects.
- Recruitment OA, contact/referral/site workflows and recruiter/site roles are retired. Scientific follow-up observations, protocol schedules, matching rechecks and explicit abstract accrual assumptions remain. Mean full-study duration comes from `duration_months`, separately from an optional last-patient-in accrual forecast; no CRM fallback. Do not restore CDE or ICTRP sources.
- Production OA retirement is archive-first and explicit: `scripts/ops/vcr-retire-recruitment.mjs` prepares a private verified v2 archive preserving PostgreSQL JSON text losslessly, then uses locks, a READ COMMITTED comparison and a RESTRICT transaction. Legacy retired grants may be revoked. Startup never deletes legacy tables/data. Stop all old writers and prevent restart before a later explicit offline retirement; this implementation task performs no serving-database operation or deployment.
- Apply Huashu 3.0 and Impeccable Operate/Read refinement inside the existing EviMed tokens, identity and native frame. Data requirements stay visibly outside task buttons; the population workspace distinguishes group and individual scale. Synthetic browser walks, actual DSH/model use and clinical validation are separately reported, without new approval ceremonies.

## Owner direction adopted 2026-10-26: historical warm brand and design authority

The palette and version pointers below describe that dated decision; the November 17 direction
supersedes them. The historical adoption and acceptance receipts retain their original scope.

- Warm paper surfaces and terracotta actions replace the intervening blue palette. Keep the EviMed molecule geometry and use a separate near-black logo role in light mode and light ink in dark mode; the reviewed identity remains near-black, and deep navy is reserved for the information family, not a second action accent. The native shell must retain visible logo ink if its optional theme body is disabled.
- `docs/FRONTEND_DESIGN_SYSTEM.md` v3.1 is the full maintained specification, `DESIGN.md` its engineering map, and `packages/design-tokens` the numerical authority. Earlier full drafts and audits remain historical.
- Audit findings and implemented changes are separate. Preserve unknown/loading/stale/failed states, scientific units, keyboard equivalents, mobile destination visibility and real source/verification scope. Do not mark unobserved pages or skipped detector work as passing.
- The subsequent owner instruction authorizes the complete v3.1 implementation, commit and branch push, with gpt-6.1-sol delegated workers. The execution ledger records implementation and verification separately. On the evening of 2026-10-26 the owner asked for the branch to be reviewed, integrated with PR #17 and 前沿动态 round 4, and deployed.

## Owner review adopted 2026-10-26: design specification v3.1

The owner supplied a detailed review and asked that decisions use its recommendations. At that review, the specification was implemented locally with token 3.0.0, shared component contracts and scoped module repairs. Implementation is distinct from the acceptance and release receipts in the execution ledger; main/production adoption is not implied. Preserve the prior audit as dated evidence. The English canonical body is maintained; the Chinese v3.0 reading copy remains frozen and a dated link/change index points to the current specification.


### Design v3.1 implementation evidence (2026-10-26)

Read [the execution ledger](../docs/superpowers/plans/2026-10-26-design-system-v3-execution.md) for DS01–DS21 / AT01–AT50 proof boundaries. Preserve the supported native theme/focus lifecycle; do not patch private upstream APIs. Native diagnostics use the public locale group `command.section.commands` (高级命令与诊断); command IDs remain upstream identities. Layout budgets are not widened in code: a measured, view-specific change is a `budgetOverride` with a `budgetNote` in `scripts/ops/page-templates.json`, and raw metrics and default budgets stay visible. Deployment follows the release procedure and its own receipts.


## Owner review adopted 2026-10-27: page composition v3.2

The canonical `docs/FRONTEND_DESIGN_SYSTEM.md` DS23 and AT59–AT66 own the module workspace (one projection, one state vocabulary, one next step, four kinds of action, the conversation as a bar or a column beside the results, except for the 2026-11-03 GEO workspace described in DS15/DS23): **after fixing a front-end interaction problem, update DS and DESIGN.md in the same branch, adding what is missing and correcting what is stale** (owner, 2026-11-01). Built: `components/workspace/`, `@evimed/domain` `workState.mjs`, `attentionOf` filtering by the reader's abilities with `intake_confirm` / `intake_freeze`, `PUT /api/knowledge-pages/auto` (a project's pause of automatic compiling), `POST /api/geo/projects/:id/runs/:runId/stop`. DS22.1–DS22.8 and AT51–AT58 own composition and complexity: explicit current-task modes, scoped action ownership and header defaults, distinct workflow/view/filter controls, adaptive filters, parent-level shared first-use state, contextual import/edit, meaningful grouping and whole-page state/width verification. Apply those rules through existing PageShell, Toolbar, StepRail and DocumentExport components; preserve all eight workflow steps, actual permissions, drafts, valid results and the native composer. That composition revision left token package 3.0.0 unchanged; current palette/version authority is the November 17 section.

These are adoption targets until the coordinating execution ledger records implementation and verification. The owner authorized affected-page implementation, commit and branch push; deployment remains unauthorized. Preserve the dated v3.1 audit and its seven OPEN acceptance items separately. Do not substitute a cosmetic classifier pass, arbitrary budget relaxation or a universal five-second claim for task and behavioral evidence. The specification owns detailed rules; this entry is an authority pointer, not a parallel specification.


## Owner direction adopted 2026-11-17: initial global neutral theme and retained menus (historical 4.x)

- Apply the approved Astryx Neutral direction to the existing application while preserving its
  menu entries, destinations, project/conversation identity, permissions and native DSH controls.
  The conversation-centered sample is a visual reference; its local sample composer never replaces
  the production kernel-owned conversation. The standalone preview remains outside the production
  entry and labels all sample content.
- At that stage, authority was specification 4.0, token package 4.0.1. The eight generated artifact families
  include `dist/astryx-theme.json`. `apps/web/src/app/theme/evimed.ts` extends official Neutral
  with `defineTheme` and `astryxThemeTokens()`; the official CLI generates its `generated/evimed.*`
  artifacts, checked by `theme:check` before the web build. `ThemeProvider` consumes the built
  theme with Chinese internationalization and the existing light/dark/system preference. Keep the
  host reset below upstream component layers; do not add the full upstream reset or a second palette.
- The shared Button adapts the real Astryx button without changing existing API, native attributes,
  ref/events, rich accessible labels, caller geometry, action kinds or busy guards. Keep the
  `buttonClasses()` API for existing consumers. Native Input/Textarea/Select and Card contracts use
  the same neutral tokens; retain their input types, uncontrolled values, constraints, slots and
  section/header/footer semantics instead of forcing incompatible upstream substitutions. Existing
  Menu/Popover/Drawer/Tooltip behavior remains unchanged.
- The earlier warm-paper decisions and dated 3.x receipts remain historical evidence; the later brand-blue candidate below supersedes this section's neutral palette. Local source,
  generated brand/theme assets and component tests do not establish serving-native acceptance,
  real assistive-technology/touch coverage, external Vue adoption, installed-cache updates or a
  production release. Record only observed scope; this work does not imply commit, push or deployment.

## Owner direction adopted 2026-11-17: original-logo brand-blue homepage candidate (historical 5.0)

- That owner feedback asked for more brand color on the home surface. At that stage, specification
  **5.0** and token package **5.0.0** defined the local candidate: original-logo blue, pale blue
  canvas/sidebar layers and white content surfaces, with readable dark variants. The source logo
  is `../docs/superpowers/specs/2026-09-28-virtual-clinical-research-assets/mockups/img/evimed-logo.svg`
  (`#0A5DC1`). Body/title ink stays neutral; clinical statuses and scientific categorical palettes
  keep their meanings. Field focus follows `brand-ink`; buttons/links use the action focus role.
  The eight generated artifact families and compiled Astryx consumer continue from the 4.x work.
- At that stage, the local native blank-home implementation occupied the supported
  `conversation.hero.brand.mark` slot with the existing molecule tile and EviMed Science wordmark
  (`data-evimed-home-brand`). Its token-derived halo/background (superseded by the later solid-color
  direction below) was scoped to that blank-home mark
  and excludes `data-evimed-module-hero`; transcripts retain their own surface. Preserve the
  centered existing native composer, all current menus and routes, project/session identity and
  permissions. The host loading cover mirrors the brand heading and retains draft handoff; do not
  replace the native conversation or add a second production composer.
- The standalone Astryx preview remains a separate sample. Source, generated assets and local
  fixtures are review evidence only; they do not establish authenticated serving-native coverage,
  real assistive-technology/touch acceptance, external Vue adoption, installed-cache updates or
  deployment. Preserve the dated 3.x and same-day 4.x receipts with their own scope. No commit,
  push, publication or deployment is implied by this local candidate.

## Owner direction adopted 2026-11-17: mixed category color on neutral surfaces

- The mixed-color direction was introduced in specification **5.1** and token package **5.1.0**
  and continues in 5.3: neutral canvas/sidebar layers and
  white cards, original-logo blue actions/identity, and six decorative category roles for
  lavender Research, teal Resources and apricot/ochre Work. Existing blue brand assets remain.
  These category roles never encode status, evidence quality, verification or another action
  palette; clinical and scientific data colors retain their own meanings.
- Sidebar category icons use blue for Workbench, lavender for Research, teal for Resources and
  ochre for Automation; capability icon tiles use blue for evidence, teal for pharmacy, lavender
  for data and ochre for writing. Menu links, selected destinations and focus remain blue. Keep
  current menus, routes, permissions and project/conversation identity. The existing safety strip
  is borderless with its content and semantics retained.
- The latest follow-up says not to use gradients. Both the host loading cover and native blank
  home used a solid neutral canvas, a lavender logo tile and a white composer in the November 17 iteration,
  with readable token-defined dark surfaces. Do not add decorative gradients or diffuse color
  regions in this iteration. Preserve the public native brand slot, module-hero exclusion,
  existing centered native composer and cover draft handoff. Do not add another conversation
  surface or module welcome banner. The standalone Astryx preview remains a separate sample.
- This is a local candidate for review. The dated 3.x, 4.x and 5.0 evidence retains its original
  scope and does not certify the 5.x surfaces. Source, generated artifacts and fixture tests do
  not imply authenticated serving-native, assistive-technology/touch, external consumer or
  installed-cache acceptance, commit, push, publication or deployment.

## Owner direction adopted 2026-11-17: personal collection, AI and read-state cues

- Specification **5.2** and token package **5.2.0** add five annotation roles to the solid 5.1
  neutral/category direction. Personal collection uses a gold filled Star with a readable gold
  outline and soft ground; unsaved controls stay neutral. Category-following stars are a different
  action and keep their existing meaning. Gold is not a warning state.
- AI score pills in every tier and score parts use violet and a decorative Sparkles glyph. High
  retains its soft violet ground; medium and low keep neutral grounds. Keep actual numbers, model,
  tier thresholds, explanations and hover/focus/touch behavior. This is an AI-importance cue,
  never evidence certainty or clinical confidence. Shared source tokens own the colors.
- Ordinary unread inbox notices use Mail and information ink/ground; read or empty uses MailOpen.
  Keep labels, counts, polling, read actions, selection, grouping and destinations. Clinical-safety
  notices still use ShieldAlert, danger framing and their existing priority/read policy.
- The frontier day groups use actual dates and a neutral 1px connecting timeline; phones use a
  narrower gutter. Date/count headings use an opaque white light-mode `surface` card, hairline,
  12px corners, a 64px minimum height and 16px/12px horizontal/vertical padding, without shadow.
  CalendarDays is 20px inside a blue information-family badge, 32px on phones and 40px from 640px.
  Keep readable dark surfaces and the existing sticky offset beneath dynamically measured chrome.
  Only actual precise clocks appear on cards; date-only records keep the dot and empty clock seat,
  with their actual source date as assistive text and no repeated same-day label. No new event,
  date, clock time or order is inferred. Retain
  date-only precision, query filters, grouping and sticky headings. Category panel geometry follows
  the current sidebar contract in `DESIGN.md`; menu contents and destinations remain intact.
- Search/navigation and selected-view safety belong to PageShell's measured sticky context bar;
  the page title scrolls away. The normal safety strip uses bounded `min(16rem, 30dvh)` internal scrolling.
  Date headings stay below the bar's current measured height. Search retains
  suggestions, IME and query behavior while its fine-pointer desktop width grows from 320px to
  640px when stuck or focused, constrained by available space, with the 200ms motion token. Reduced motion
  removes the transition, phone/coarse-pointer width is fluid, and expanding search never creates a second field.
- Current hotspot previews use the sticky bar's trailing flame trigger and rounded popover with
  supplied numbers, titles and links. The separate 热榜 view retains the full ranking.
- The Frontier article feed replaces its routine Load More control with a bottom sentinel rooted
  in the actual content scroll container, retaining the existing paged data contract. Guard repeat
  reads and stale queries, show a named loading status, retain articles on failure and offer retry
  only for that failure; exhausted/empty results do not continue. This is not a global removal of
  paging controls. Cards use neutral hover and blue title hover/focus while preserving the focus
  outline and independent nested actions. Personal-collection stars may subtly scale/tilt on
  fine-pointer hover, with no transform/motion under reduced motion and no hover-only touch action.
- These are local visual contracts. Source/test evidence does not establish whole-product,
  authenticated native, physical touch, assistive-technology or production-release acceptance.
  No decorative gradient, backend behavior change or deployment is implied.

## Owner direction adopted 2026-11-17: rounded UI and red heat

- Specification **5.3** and token package **5.3.1** continue the 5.2 annotation/read-state/timeline
  work and add `heat`/`heat-soft` for labelled popularity, separate from clinical danger roles.
  The source/release receipt for 5.2 retains its own scope. No scoring, ranking, source or safety
  policy changes with the new presentation.
- Rounded surfaces and rounded state feedback are a permanent product rule for future work,
  implemented through shared per-role tokens under DS05.r. Preserve scientific/data geometry.
- The full HotBoard uses one solid rounded ranking card and rounded rows, a period-specific
  heading with the supplied count, explicit rank numbers and decorative medals for the first
  three. Red heat/Flame/trend appears only where heat is supplied; historical institution-based
  rankings retain their period facts. New/rising labels remain neutral and topics stay on the
  current board only. Medal color expresses rank, never collection state or clinical quality.
- Frontier opts into `PageShell.fullWidthStickyChrome`: after it actually sticks, the bar expands
  to the measured scroll viewport, keeps the 16px phone/24px desktop trailing gutter, the same opaque `bg`
  canvas and 12px lower corners, without an added separator or shadow. Keep the search's left edge
  fixed so the field grows only to the right. Band width, margins and compensating left padding
  transition together with the 200ms motion token. The band and safety skip transitions under
  reduced motion. The selected-view safety entry sits beside search as a compact count pill. Its rounded popover
  shows the same notices within `min(20rem, 60dvh)`. Failure retains retry, absence reserves no
  safety space, and the hidden full strip is inert/aria-hidden. Preserve the single search input,
  event handlers, source links and current measured chrome height. The PageShell option defaults
  off; aside readers keep their column. Browser/focus acceptance remains separately evidenced.
- This option derives the sticky threshold from a stationary flow anchor before the bar and uses
  `overflow-anchor: none` on its scroll viewport, so changing bar geometry cannot move its own
  threshold or induce native scroll jumps. At viewports at least 1440px, its `wide` content uses
  the existing 1280px maximum. After scrolling, 回到顶部 appears in the viewport's lower-right
  corner with hover feedback. It scrolls the same viewport and focuses the page title. Reduced
  motion makes the scroll immediate and removes the arrow lift. Safety
  focus transfers to the visible full/compact branch, including an open-popover transition.

### 2026-12-02 — Frontier design baseline

For future Frontier UI changes, use the owner's approved 精选 desktop page at
`/app/frontier` as the visual reference. [DS12](docs/FRONTEND_DESIGN_SYSTEM.md#ds12-frontier-feed-and-reading)
owns its top navigation, safety strip, headline timeline and right-hand hotspot
and conference column. It supersedes earlier layout directions for this view.

### 2026-11-18 — Frontier navigation and reading width (historical)

- Put Frontier destinations, view-specific choices and 分类筛选 in a 12rem page-left rail.
  我的关注 places its follow links in that same rail. Below 768px of available page width,
  版面与筛选 opens the existing controls in a drawer. The workbench has one 前沿动态 link to the default feed. The page owns its views and filters.
- 精选 uses the remaining column for the timeline. Its sticky search bar holds the hotspot preview
  trigger. The rounded popover retains the first three entries, supplied heat and full-ranking
  action. Date headings use the compact, opaque page canvas and keep the first unread toggle.


## Owner decisions adopted 2026-11-07: five-entrance VCR implementation target

These are the owner's revised product/implementation requirements, not a claim that the current UI, runtime or deployment already implements them. The implementation plan is `docs/superpowers/plans/2026-11-07-vcr-in-silico-platform-implementation-plan.md` at repository root.

- Present five entrances: Virtual Population, Patient Trajectory Prediction, Virtual Laboratory, Synthetic Control Arm, Patient Matching. Research records join lower research/conversation history; retain saved objects, orphaned-result access, old links and project/session ownership. This supersedes older home-list/new-study and four-task/six-directory presentation targets.
- Matching is independently owned. This workstream handles only its entrance, explicit context handoff and return navigation, never its algorithms, prompts, datasets, benchmarks or production release.
- `VCR_STEPS` remains an internal/historical vocabulary, not a mandatory visible seven-step workflow. The October 25–26 reset superseded the older seven-step requirement. Show requested/active work in context; preserve open-domain questions that use any subset of capabilities.
- Technically runnable unvalidated research runs and is delivered with plain-language limitations in the existing single premises block. Do not introduce scientific-evidence gates, default-hidden capabilities or evidence-grade badges. Missing executable inputs/functions, invalid parameters/units, authorization, runtime availability and explicit resource limits remain execution boundaries. A caveat does not authorize fabricated computations.
- Reuse the existing mechanism package schema, model records, numerical `vcr_case` suite, method `crossChecks` and reference checker. Keep parameter uncertainty distinct from individual variability; a named solver is not an installed solver. Do not add a third model registry.
- Deliver trial-design experimentation/search early using current methods, fixed error/safety constraints, coarse screening and independent full-precision finalist evaluation. Preserve global concurrency 1 on the shared host until a measured separately authorized capacity decision; do not weaken final replicate floors for screening.
- Prioritize a source-audited Alzheimer drug-disease-trial implementation over PBPK. A hypothetical or independently reimplemented model does not inherit C-Path/FDA/EMA recognition. A logit curve alone is not full published-model reproduction. JEPA training waits for appropriate longitudinal actions/outcomes, training rights and a costed evaluation plan.
- Deployment, production data changes and operational capacity changes remain separate release actions. Older engineering and clinical evidence retain their exact revision and scope.
