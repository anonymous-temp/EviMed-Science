/**
 * What the platform itself writes into a conversation, and what it calls its
 * own machinery — the two closed vocabularies a memory write is checked against
 * in code.
 *
 * Hidden knowledge: why a list of tags rather than a pattern. On 2026-09-19 the
 * acceptance account held 54 memories and 30 of them were about the platform —
 * gates, quotes, artifacts, deliverables — not about the researcher. Part of the
 * cause was the extractor's injection filter, which recognised four
 * `<evimed-*>` markers while the platform emitted eighteen: an autopilot
 * episode's prompt, a budget marker, a verification brief all reached it as
 * "something the user said". A marker the platform writes is a closed
 * vocabulary we control, so recognising one is a structural check (principle
 * 5); a pattern like `<evimed-[a-z-]+>` would also be one, and would silently
 * start treating a tag nobody reviewed as machine text. So every tag is named
 * here with the file that writes it, and `memoryVocabulary.test.mjs` walks the
 * source tree and fails on a tag emitted anywhere that this list does not name.
 *
 * Whether a sentence is *about* the platform — "the gate rejected the package
 * twice" — is language, and belongs to the extraction model's instructions.
 * What code may check is only the closed half: tool names, workspace paths,
 * contract kinds — identifiers no researcher types as research.
 *
 * @module @evimed/domain/memoryVocabulary
 */

import { CONTRACT_KINDS } from './contractKinds.mjs'
import { KERNEL_MOUNTED_TOOL_NAMES, MCP_TOOL_BASE_NAMES, MCP_TOOL_PREFIX, SOCKET_TOOL_NAME_LIST } from './toolNames.mjs'
import { workspaceLayout } from './workspaceLayout.mjs'

/**
 * Every `<evimed-*>` tag the platform writes into a conversation, and the one a pinned plugin writes beside them.
 *
 * `role` says what a message carrying the tag is:
 *  - `injected` — machine text in the user slot (a brief, a recalled memory, a
 *    budget notice). Nothing in such a message is the researcher's own words.
 *  - `user-wrapper` — the researcher's own words, wrapped by us so a compaction
 *    keeps them (`POST /api/agent-runs/:id/steer`). The wrapper is removed and
 *    the words are kept: a correction typed mid-run is the most direct thing a
 *    researcher ever tells the system.
 *
 * `emitters` names where the tag is written, so the test that holds this list
 * complete can say which file added a tag nobody listed. `legacy` marks a tag
 * no current code writes but older transcripts still carry.
 *
 * `upstream` marks a tag a pinned third-party plugin writes into the conversation: no file of this repository emits it, and
 * it is machine text all the same.
 *
 * @type {readonly { tag: string, role: 'injected' | 'user-wrapper', emitters: readonly string[], legacy?: string, upstream?: string }[]}
 */
export const PLATFORM_CONTEXT_TAGS = Object.freeze([
  { tag: 'evimed-vcr-selection', role: 'injected', emitters: ['apps/server/src/vcrConversationReference.mjs'] },
  { tag: 'evimed_geo_plan_context', role: 'injected', emitters: ['apps/server/src/geoPlanContext.mjs'] },
  { tag: 'evimed_result_selection', role: 'injected', emitters: ['apps/server/src/resultRevision.mjs'] },
  // The brief an evolution run was dispatched with, deleted with the online engine on 2026-11-04: nothing writes the tag now, and earlier transcripts still carry it as machine text.
  { tag: 'evimed-evolution', role: 'injected', emitters: [], legacy: 'the brief of an evolution run, retired 2026-11-04 with the online experiment engine; transcripts from before still carry it' },
  // The capability handbooks of an account and the platform's on probation, deleted with their arm on 2026-10-25: nothing writes either tag now, and the
  // transcripts of the last ninety days still carry them as machine text.
  { tag: 'evimed-handbook', role: 'injected', emitters: [], legacy: 'an account\'s capability handbook in a dispatch context, retired 2026-10-25 with the handbook arm; transcripts from before still carry it' },
  { tag: 'evimed-platform-handbook', role: 'injected', emitters: [], legacy: 'the platform handbook on probation served to a sampled run, retired 2026-10-25 with the handbook arm; transcripts from before still carry it' },
  { tag: 'evimed-brief', role: 'injected', emitters: ['packages/socket/src/run/brief.mjs'] },
  { tag: 'evimed-capsule', role: 'injected', emitters: ['packages/socket/src/run/brief.mjs'] },
  // A 「试用一次」 conversation's borrowed capsule, in its dispatch context.
  { tag: 'evimed-capsule-trial', role: 'injected', emitters: ['apps/server/src/capsuleService.mjs'] },
  { tag: 'evimed-research-goal', role: 'injected', emitters: ['apps/server/src/researchGoal.mjs', 'apps/server/src/server.mjs'] },
  { tag: 'evimed-research-team', role: 'injected', emitters: ['apps/server/src/researchTeamService.mjs'] },
  { tag: 'evimed-agenda', role: 'injected', emitters: ['packages/socket/src/run/brief.mjs'] },
  { tag: 'evimed-budget', role: 'injected', emitters: ['packages/socket/src/run/hooks.mjs'] },
  { tag: 'evimed-run', role: 'injected', emitters: ['packages/socket/src/run/hooks.mjs', 'packages/socket/src/run/helpers.mjs', 'packages/socket/src/run/tools/delegation.mjs'] },
  // The files earlier conversations of the project left in the shared workspace, said once at a person's conversation's first step (2026-11-02).
  { tag: 'evimed-earlier-files', role: 'injected', emitters: ['packages/socket/src/earlierFiles.mjs'] },
  // A method the control plane mounts into a dispatch's context. The guidance plugin wrote it too until 2026-10-12, around the
  // evidence method it injected into every conversation; transcripts from before carry that copy under the same tag.
  { tag: 'evimed-skill', role: 'injected', emitters: ['apps/server/src/researchContext.mjs'] },
  { tag: 'evimed-orchestration', role: 'injected', emitters: ['packages/socket/src/guidanceText.mjs'] },
  // The capability's method, handed to the session that is doing the work
  // itself rather than delegating it (2026-09-20).
  { tag: 'evimed-method', role: 'injected', emitters: ['packages/socket/src/runPolicy.mjs'] },
  { tag: 'evimed-delegated', role: 'injected', emitters: ['packages/socket/src/guidanceText.mjs'] },
  // The rules of an evidence deliverable, a section of its own for the delegated child of evidence work (2026-12-11, N12).
  { tag: 'evimed-evidence-deliverable', role: 'injected', emitters: ['packages/socket/src/guidanceText.mjs'] },
  { tag: 'evimed-memory', role: 'injected', emitters: ['apps/server/src/researchContext.mjs'] },
  {
    tag: 'evimed-knowledge', role: 'injected', emitters: [],
    legacy: 'the knowledge-base excerpts every dispatch used to carry, retired 2026-09-20 when kb_search became a tool the model chooses; transcripts from before still carry it',
  },
  { tag: 'evimed-specialist', role: 'injected', emitters: ['apps/server/src/researchContext.mjs'] },
  // The retired scheduler's three tags (2026-11-05): its execution brief, its episode tag and its verification tag. Nothing writes them now, and the
  // transcripts of the conversations it ran still carry them as machine text.
  { tag: 'evimed-autopilot-brief', role: 'injected', emitters: [], legacy: 'a scheduled execution\'s brief in its run context, retired 2026-11-05 with the scheduler; transcripts from before still carry it' },
  { tag: 'evimed-autopilot-episode', role: 'injected', emitters: [], legacy: 'a bounded execution\'s tag beside the signed budget scope, retired 2026-11-05 with the scheduler; transcripts from before still carry it' },
  { tag: 'evimed-autopilot-verification', role: 'injected', emitters: [], legacy: 'an independent verification\'s tag, retired 2026-11-05 with the scheduler; transcripts from before still carry it' },
  { tag: 'evimed-claim', role: 'injected', emitters: [], legacy: 'a claim handed to an independent verification, retired 2026-11-05 with the scheduler; transcripts from before still carry it' },
  { tag: 'evimed-claim-source', role: 'injected', emitters: [], legacy: 'a source of that claim, retired 2026-11-05 with the scheduler; transcripts from before still carry it' },
  { tag: 'evimed-claim-effect', role: 'injected', emitters: [], legacy: 'the effect of that claim, retired 2026-11-05 with the scheduler; transcripts from before still carry it' },
  // A platform dispatch's own tag, written whether or not a budget marker
  // rides along (2026-09-26 audit, M-2: a GEO brief sent into a runtime that
  // happened to be open carried no marker and was stored as the researcher's
  // words). `apps/server/test/platformDispatchTags.test.mjs` walks every
  // dispatch site and holds each to a tag like these or to a named reason.
  { tag: 'evimed-source-understanding', role: 'injected', emitters: ['apps/server/src/sourceUnderstandingRuntime.mjs'] },
  // The delivery gate's repair round, sent back into the researcher's own
  // conversation: the gate's words, never theirs.
  { tag: 'evimed-repair', role: 'injected', emitters: ['apps/server/src/server.mjs'] },
  // Every 「循证 GEO」 dispatch's brief, open runtime or not (`geoRunPrompt`,
  // and the GEO dispatch site in server.mjs, which writes the same text).
  { tag: 'evimed-geo-run', role: 'injected', emitters: ['apps/server/src/geoOrchestrator.mjs', 'apps/server/src/server.mjs'] },
  // The instruction of a 「循证 GEO」 step's run, in the run's own context (2026-10-17, as 虚拟临床研究's since 10-14): the first
  // message of its session is the step's sentence (「写第 2 批稿件」) and the orchestrator's brief arrives here, never as anything a
  // person said.
  { tag: 'evimed-geo-brief', role: 'injected', emitters: ['apps/server/src/geoOrchestrator.mjs'] },
  // 虚拟临床研究's own mark, written the same way: a brief dispatched by the
  // module's orchestrator is never the researcher's words, and the mark is
  // what the run ledger and the delivery import read it by.
  { tag: 'evimed-vcr-run', role: 'injected', emitters: ['apps/server/src/vcrOrchestrator.mjs', 'apps/server/src/server.mjs'] },
  // The instruction of a step's run, in the run's own context (2026-10-14): the first message of its session is the step's sentence
  // (「生成虚拟患者」) and the model's brief arrives here, never as anything a person said.
  { tag: 'evimed-vcr-brief', role: 'injected', emitters: ['apps/server/src/vcrOrchestrator.mjs'] },
  // That the researcher stopped the step that ran in the study's own conversation (R19 phase 2): the context the conversation's next turn
  // is handed, so a question about the step is answered from the study and not from the stopped turn's history.
  { tag: 'evimed-vcr-stopped', role: 'injected', emitters: ['apps/server/src/vcrOrchestrator.mjs'] },
  { tag: 'evimed-budget-scope', role: 'injected', emitters: ['apps/server/src/modelGateway.mjs'] },
  { tag: 'evimed-correction', role: 'user-wrapper', emitters: ['apps/server/src/server.mjs'] },
  // A learning step's brief — a distillation or a relations pass — as the
  // loop dispatches it into the account's learning project (2026-09-27).
  { tag: 'evimed-learning-step', role: 'injected', emitters: ['apps/server/src/learningRuntime.mjs'] },
  {
    tag: 'evimed-context',
    role: 'injected',
    emitters: [],
    legacy: 'the dispatch context block before it moved into context.md; transcripts from that time still carry it',
  },
  // Not ours either: the kernel's own envelope (`dsh-tool-skill` wraps the skill catalogue in it, and the catalogue arrives in
  // the user slot as a message of the `skill-catalog` sender). The extraction templates name it as machine text, so the door in
  // front of the engine has to know it too (2026-10-23: the templates named it and this list did not).
  {
    tag: 'system-reminder',
    role: 'injected',
    emitters: [],
    upstream: 'the DSH kernel (dsh-tool-skill: the skill catalogue and the reminders it writes into the user slot), pinned in deps-version.json',
  },
  // Not ours: the block the official OpenViking memory plugin injects (the profile at a session's start, a recall when
  // auto-recall is on). It is memory read back into the conversation, and learning from it again is how a memory comes to
  // quote itself; the memory gateway holds captured messages to this list (`memoryGateway.mjs`).
  {
    tag: 'openviking-context',
    role: 'injected',
    emitters: [],
    upstream: '@openviking/dsh-memory-plugin (pinned in deps-version.json), which runs unmodified in the runtime',
  },
])

/** @param {string} value @returns {string} */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * What OpenViking v0.5.2 puts where it replaced a credential in a session (`{{ov_privacy:session:<id>:<field>}}`, and `{{ov_redacted:…}}`
 * from the plugin's own redaction, withdrawn upstream): a placeholder is the engine's machinery, never a thing the person said, and a
 * memory that quotes one is a copy of it. Treated as injected text wherever a platform tag is: the gateway drops a message that carries one,
 * the checks after a write take out a line that does, and a display strips it.
 */
const PLATFORM_PLACEHOLDER = /\{\{\s*ov_(?:privacy|redacted)\s*:[^}]*\}\}/

/** @param {'injected' | 'user-wrapper'} role */
function tagPattern(role) {
  const names = PLATFORM_CONTEXT_TAGS.filter((entry) => entry.role === role).map((entry) => entry.tag)
    // Longest first, so `evimed-claim-source` is never read as `evimed-claim`.
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
  // An opening tag may carry attributes (`<evimed-memory index="1" …>`).
  return new RegExp(`</?(?:${names.join('|')})(?=[\\s>/])[^>]*>`, 'g')
}

/**
 * Whether a text carries a block the platform injected.
 * @param {unknown} text @returns {boolean}
 */
export function carriesPlatformContext(text) {
  const value = String(text ?? '')
  return tagPattern('injected').test(value) || PLATFORM_PLACEHOLDER.test(value)
}

/**
 * The text with every user-wrapper tag removed and its content kept.
 * @param {unknown} text @returns {string}
 */
export function unwrapUserWrappers(text) {
  return String(text ?? '').replace(tagPattern('user-wrapper'), '').trim()
}

/**
 * The one line the platform writes at the head of each batch of a conversation's memory session that holds the person's words, when the
 * conversation is held in a named project (not the catch-all): the engine is shown which project it belongs to, so a rule the person gives for "this repository" or "this
 * project" goes on that project's card and not into their preferences, which every conversation is handed (measured on the lab engine
 * 2026-10-27: c03 wrote a preference 3/3 without it and the project's card with the rule under 约束 3/3 with it; its second sentence says
 * that a question, a request or the person's background is no description of the project, which a card drawn from a question's topic
 * still is in about two samples of three of `standing-role-and-focus`). It is the
 * platform's, said as such, and the templates keep nothing the platform says; the memory gateway writes it and the write-quality
 * runner replays it for a case held in a named project.
 * @param {unknown} projectName @returns {string | null} null when there is no name to give
 */
export function projectContextLine(projectName) {
  const name = String(projectName ?? '').replace(/[\r\n「」]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
  return name ? `（平台信息，不是用户说的话）这段对话在用户的项目「${name}」里进行。用户问的问题、让做的事和讲的个人背景都不是对这个项目的描述。` : null
}

/**
 * The text with every platform tag removed — for display of a record that was
 * stored before the extractor could recognise them. Never a summary: what is
 * left is what was stored, minus envelopes nobody typed.
 * @param {unknown} text @returns {string}
 */
export function stripPlatformTags(text) {
  return String(text ?? '').replace(tagPattern('injected'), '').replace(tagPattern('user-wrapper'), '').replace(new RegExp(PLATFORM_PLACEHOLDER.source, 'g'), '').trim()
}

/**
 * The platform's own identifiers: what its tools, files and contracts are
 * called. Identifier-shaped on purpose — a name with an underscore, a leading
 * dot, a file extension or a contract kind of three or more joined words —
 * because those are the ones no researcher writes as research. A bare English
 * word the platform also happens to use is language and stays with the model:
 * `health` is an MCP tool and a word in half the questions this product is
 * asked, `analysis-plan` is a phrase in half the protocols, `deliverable` and
 * `gate` are how anyone would describe the machinery in prose.
 */
const PLATFORM_IDENTIFIERS = Object.freeze([...new Set([
  ...SOCKET_TOOL_NAME_LIST,
  ...MCP_TOOL_BASE_NAMES.filter((name) => name.includes('_')),
  ...KERNEL_MOUNTED_TOOL_NAMES.filter((name) => name.includes('_')),
  ...CONTRACT_KINDS.filter((kind) => kind.split('-').length >= 3),
  workspaceLayout.briefDir,
  workspaceLayout.runStateDir,
  workspaceLayout.capsuleDir,
  workspaceLayout.sourcesDir,
  workspaceLayout.knowledgeDir,
  workspaceLayout.planFile,
  workspaceLayout.receiptFile,
  workspaceLayout.deliverySummaryFile,
  workspaceLayout.revisionNotesFile,
])].sort((left, right) => right.length - left.length))

/** Prefixes that make whatever follows them ours. */
const PLATFORM_PREFIXES = Object.freeze([MCP_TOOL_PREFIX, 'evimed_'])

const IDENTIFIER_PATTERN = new RegExp(
  `(?<![A-Za-z0-9_-])(?:${PLATFORM_IDENTIFIERS.map(escapeRegExp).join('|')})(?![A-Za-z0-9_-])`
    + `|(?<![A-Za-z0-9_-])(?:${PLATFORM_PREFIXES.map(escapeRegExp).join('|')})[A-Za-z0-9_]+`,
  'g',
)

/**
 * The platform identifiers a text names, in order of first appearance.
 *
 * Used where a memory is written: a value that names `evimed_submit_deliverable`
 * or `.evimed-run/` is a note the system took about itself, and it has no place
 * in what the platform remembers about a researcher.
 * @param {unknown} text @returns {string[]}
 */
export function platformIdentifiersIn(text) {
  /** @type {string[]} */
  const found = []
  for (const match of String(text ?? '').matchAll(IDENTIFIER_PATTERN)) {
    if (!found.includes(match[0])) found.push(match[0])
  }
  return found
}

/**
 * The words this platform uses for its own machinery, in Chinese.
 *
 * Hidden knowledge: on 2026-09-20 the production account's 「项目档案」 held
 * sixteen rows and every one of them was the run talking about itself — a
 * ledger's field name, what the gate had asked for, which artifact had been
 * written. `platformIdentifiersIn` could not see any of it, because it only
 * knows identifiers we ship (`evimed_*`, `.evimed-run/`), and a run narrating
 * its own bookkeeping does it in prose: 「台账」, 「门禁」, 「交付物」.
 *
 * Enumerated, not patterned, for the same reason `PLATFORM_CONTEXT_TAGS` is:
 * this is a closed vocabulary we control (principle 5), and each entry names
 * where the platform itself says it, so a reader can check that it is our word
 * and not the researcher's. Terms a pharmacologist might plausibly write about
 * medicine — 证据, 评价, 方案 — are deliberately absent: whether prose is
 * *about* the machinery is language, and it belongs to the extraction
 * instructions.
 *
 * @type {readonly { term: string, saidIn: string }[]}
 */
// Only words a researcher does not use for their own work. 召回 (召回率), 预检 (预检分诊), 自检 (乳房自检) and 台账 (药品台账,
// 不良事件台账) were on this list and are ordinary clinical and research words: a memory that said them was refused as the run's
// bookkeeping (2026-10-12 replay, 3 of 3).
export const PLATFORM_JARGON_ZH = Object.freeze([
  { term: '控制面', saidIn: 'the control plane, in our own architecture prose' },
  { term: '门禁', saidIn: 'the delivery gate (`gateIssueText.mjs`)' },
  { term: '交付物', saidIn: 'a deliverable (`contractKinds.mjs`, the plan card)' },
  { term: '运行账本', saidIn: 'the run ledger' },
  { term: '运行环境', saidIn: 'a project runtime (`runtimeManager.mjs`)' },
  { term: '工作区', saidIn: 'the run workspace (`workspaceLayout.mjs`)' },
  { term: '提示词', saidIn: 'the system prompt' },
  { term: '内核', saidIn: 'the DSH kernel' },
  { term: '子任务', saidIn: 'a delegated child run (`runtimeUiToolviews.mjs`)' },
  { term: '回执', saidIn: 'the run receipt (`receipt.mjs`)' },
])

const JARGON_PATTERN = new RegExp(
  PLATFORM_JARGON_ZH.map((entry) => escapeRegExp(entry.term))
    .sort((left, right) => right.length - left.length)
    .join('|'),
  'g',
)

/**
 * Identifier shapes a researcher does not type as research: a field name in
 * camelCase (`referenceNumber`), a file name with one of the extensions a run
 * writes, or a dotted/slashed path. A format check, like a DOI or a PMID —
 * decidable from the token itself, with no opinion about what it means.
 *
 * camelCase only, never PascalCase: that is how research software and
 * databases are named — PubMed, EndNote, RevMan, GraphPad, ClinicalTrials —
 * and a researcher's 「检索一律用 PubMed 和 Embase，文献用 EndNote 管理」 was
 * refused as bookkeeping until 2026-10-12.
 *
 * `[A-Za-z]` only: a Chinese sentence quoting one still trips, which is the
 * point — 「ledger 的 referenceNumber 字段是…」 is the run's bookkeeping in the
 * researcher's language.
 */
const CODE_SHAPE_PATTERN = new RegExp(
  // camelCase: a lower-case start, then a lower→upper hump, at least two segments
  '(?<![A-Za-z0-9_-])[a-z][a-z0-9]+(?:[A-Z][a-z0-9]+)+(?![A-Za-z0-9_-])'
  // a file name with an extension a run writes
  + '|(?<![A-Za-z0-9_-])[A-Za-z0-9][A-Za-z0-9._-]*\\.(?:md|json|jsonl|ya?ml|csv|tsv|py|mjs|js|ts|bib|xlsx|docx|ipynb|log|txt|sh|R)(?![A-Za-z0-9])',
  'g',
)

/**
 * What a text says that makes it the run's own bookkeeping rather than
 * something known about the researcher — our Chinese jargon and identifier
 * shapes, in order of first appearance.
 *
 * Both halves are closed or structural on purpose. The decision this feeds is
 * "refuse to store", which is an engineering boundary (principle 14) and has
 * to be decidable; every judgement about whether a sentence is *about* the
 * machinery stays with the extraction model.
 *
 * @param {unknown} text @returns {string[]}
 */
export function runBookkeepingIn(text) {
  const value = String(text ?? '')
  /** @type {string[]} */
  const found = []
  for (const pattern of [JARGON_PATTERN, CODE_SHAPE_PATTERN]) {
    for (const match of value.matchAll(pattern)) {
      if (!found.includes(match[0])) found.push(match[0])
    }
  }
  return found
}

/** Whether a run of digits passes the Luhn check a bank card carries. @param {string} digits */
function luhnValid(digits) {
  let sum = 0
  let double = false
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index])
    if (double) { digit *= 2; if (digit > 9) digit -= 9 }
    sum += digit
    double = !double
  }
  return sum % 10 === 0
}

const RESIDENT_ID = /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/g
const CARD = /(?<![0-9])(?:\d[ -]?){15,18}\d(?![0-9])/g
const KEY_FORMAT = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}|\bBearer\s+[A-Za-z0-9._~+/-]{20,}/g
// Assignment labels are structural. A small value scanner is shared by detection and masking: quotes may contain
// whitespace, escaped quotes and line breaks, while every ASCII punctuation character inside an unquoted token is secret.
const SECRET_ASSIGNMENT_PREFIX = /(?:api[ _-]?key|access[ _-]?token|secret|password|passwd|密码|口令|密钥|令牌|verification[ _-]?code|one[ -]?time[ _-]?(?:password|code)|OTP|验证码|校验码|动态口令)\s*(?:(?:is\b|为|是)\s*(?:[:=：]\s*)?|[:=：]\s*)/gi
export const IDENTIFIER_MASK = '[已省略]'
const SECRET_QUOTES = new Map([['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’']])

/** The assigned values, including delimiters when quoted. @param {string} text @returns {{ start: number, end: number }[]} */
function assignedSecretsIn(text) {
  const spans = []
  let coveredUntil = 0
  for (const match of text.matchAll(SECRET_ASSIGNMENT_PREFIX)) {
    if (match.index < coveredUntil) continue
    const start = match.index + match[0].length
    let end = start
    const closeQuote = SECRET_QUOTES.get(text[start])
    if (closeQuote) {
      end += 1
      while (end < text.length) {
        const character = text[end++]
        if (character === '\\' && end < text.length) end += 1
        else if (character === closeQuote) break
      }
      // An unfinished quoted value consumes the remaining input; no suffix may escape as ordinary prose.
    } else {
      while (end < text.length && !/[\s，。；]/.test(text[end])) end += 1
      // A final prose comma/semicolon followed by whitespace is outside the token. Internal punctuation is always kept
      // inside the secret, and a punctuation-only password is still a value.
      if (end > start + 1 && /[,;]$/.test(text.slice(start, end)) && /\s/.test(text.charAt(end))) end -= 1
      // The English word form ("the secret is …", "password is …") is also ordinary prose: its value must be at least six characters
      // to be a secret (the floor the grammar had before 2026-11-05), so "the secret is out" keeps its word. A symbol ("password: abc"),
      // a quote and the Chinese 为/是 (「密码是abc」) state a value outright and have no floor.
      if (/\bis\s*$/i.test(match[0]) && end - start < 6) continue
    }
    coveredUntil = end
    if (end > start && text.slice(start, end) !== IDENTIFIER_MASK) spans.push({ start, end })
  }
  return spans
}

/** Replace the same spans detection recognizes, skipping nested labels within an already masked value. @param {string} text */
function maskAssignedSecrets(text) {
  let masked = ''
  let from = 0
  for (const { start, end } of assignedSecretsIn(text)) {
    if (start < from) continue
    masked += text.slice(from, start) + IDENTIFIER_MASK
    from = end
  }
  return masked + text.slice(from)
}

// Verification codes also occur directly after their label, without an assignment separator ("OTP 843021"). Explicit
// alphanumeric assignments use the same grammar above; this numeric form does not reinterpret ordinary prose as a code.
const VERIFICATION_CODE = /((?:verification[ _-]?code|one[ -]?time[ _-]?(?:password|code)|OTP|验证码|校验码|动态口令)\s*)\d{4,8}(?!\d)/gi

const KEY_FORMAT_MORE = /\bxox[abeprs]-[A-Za-z0-9-]{10,}|\bAIza[0-9A-Za-z_-]{35}\b|\bglpat-[A-Za-z0-9_-]{20,}|\b[rsp]k_(?:live|test)_[A-Za-z0-9]{16,}/g
// A bare run that may be a secret: the candidates are the long runs of the key alphabet, and `isTokenShaped` decides which of
// them are. A 40-character slug (`pneumonia-associated-with-…`), a naming convention (`NOAC_AF_cohort_2018_2024_…_cleaned`) and a
// git commit are runs of the same alphabet and are not credentials: they were refused as one, and a memory file holding only such
// a line was deleted with no message (2026-10-23 probe, research G §2.1 R6).
const LONG_TOKEN = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g

const VOWELS = new Set('aeiouy')

/**
 * Whether a run of letters of one case alternates between vowels and consonants the way random letters do and words do not. Written
 * words alternate: over 11,000 forty-letter runs of English prose, a German compound, chemical names, pinyin sentences and the long
 * identifiers of this repository, the share of adjacent letter pairs that change between vowel and consonant (y counts as a vowel)
 * averages 0.68 and the German compound, the lowest of the words one would write, has 0.52. Uniformly random letters change at 0.36 on
 * average (0.09 apart at forty letters, 0.07 at sixty-four). Below one half is random-looking: 94 % of random forty-letter runs, 98 % of
 * sixty-four, and under 1 % of ordinary prose run together, which is the price of a check that has no dictionary.
 * @param {string} letters one-case letters only, forty or more @returns {boolean}
 */
function alternatesLikeRandomLetters(letters) {
  let changes = 0
  for (let index = 1; index < letters.length; index += 1) {
    if (VOWELS.has(letters[index].toLowerCase()) !== VOWELS.has(letters[index - 1].toLowerCase())) changes += 1
  }
  return changes / (letters.length - 1) < 0.5
}

/**
 * Whether a long run of the key alphabet has the shape of a secret rather than of a name. Hex is a token from 32 characters
 * (a key, an MD5 or SHA-256 digest of something private) except at exactly 40, which is a git commit; anything else is one from 40
 * characters when it is at most one character in twenty a separator (`-`, `_`) — random strings are dense, names are made of
 * words — and it either mixes at least two of upper case, lower case and digits, or is letters of a single case that do not alternate
 * between vowels and consonants as words do (`alternatesLikeRandomLetters`: a secret that is all lower-case letters was let through
 * until 2026-10-25). A run that is mostly separators, a naming convention, a slug of words and a long compound word are not tokens;
 * a labelled secret (`password: …`) and a provider's own key format are caught elsewhere.
 * @param {string} run @returns {boolean}
 */
function isTokenShaped(run) {
  if (run.length < 32) return false
  if (/^[A-Fa-f0-9]+$/.test(run)) return run.length !== 40
  if (run.length < 40) return false
  const separators = (run.match(/[-_]/g) ?? []).length
  if (separators * 20 > run.length) return false
  const classes = Number(/[A-Z]/.test(run)) + Number(/[a-z]/.test(run)) + Number(/[0-9]/.test(run))
  if (classes >= 2) return true
  const letters = run.replace(/[-_]/g, '')
  return letters.length >= 40 && /^(?:[a-z]+|[A-Z]+)$/.test(letters) && alternatesLikeRandomLetters(letters)
}

/** The runs in a text that have the shape of a secret. @param {string} value @returns {string[]} */
function longTokensIn(value) {
  return [...value.matchAll(LONG_TOKEN)].map((match) => match[0]).filter(isTokenShaped)
}

/**
 * The credentials and personal identifiers a text carries, by their shape: a
 * resident ID number (the structure of one — region, birth date, sequence —
 * whether or not its check digit adds up: a number typed from memory or with
 * a slip is still the person's number, 2026-10-14), a mobile number, a card number
 * that passes Luhn, an e-mail address, a provider key's format, a secret
 * assigned to a name, a long bare token. Format checks, like a DOI or a PMID —
 * decidable from the token itself (principle 5) — and the only part of 「never
 * keep government or bank numbers, or a credential」 code can hold; the
 * rest is the extraction model's (2026-10-12 replay: a patient's ID card,
 * government identifiers reached project facts, and a regex over words
 * like 「我患有」 had been standing in for the judgement).
 * @param {unknown} text @returns {string[]} the kinds found, in a fixed order
 */
export function identifierShapesIn(text) {
  const value = String(text ?? '')
  /** @type {string[]} */
  const found = []
  if (new RegExp(RESIDENT_ID.source).test(value)) found.push('resident_id')
  if ([...value.matchAll(CARD)].some((match) => { const digits = match[0].replace(/[ -]/g, ''); return digits.length >= 16 && luhnValid(digits) })) found.push('card')
  if (new RegExp(KEY_FORMAT.source).test(value) || new RegExp(KEY_FORMAT_MORE.source).test(value) || assignedSecretsIn(value).length > 0 || new RegExp(VERIFICATION_CODE.source, 'i').test(value) || longTokensIn(value).length > 0) found.push('credential')
  return found
}

/**
 * A text with the identifier-shaped spans `identifierShapesIn` finds replaced
 * by 「[已省略]」, and otherwise untouched: what a quote or a conversation's
 * opening question keeps once it is stored.
 * @param {unknown} text @param {{ shapesOnly?: boolean }} [options] @returns {string}
 */
export function maskIdentifiers(text, { shapesOnly = false } = {}) {
  const masked = IDENTIFIER_MASK
  const safe = String(text ?? '')
    .replace(RESIDENT_ID, masked)
    .replace(CARD, (match) => { const digits = match.replace(/[ -]/g, ''); return digits.length >= 16 && luhnValid(digits) ? masked : match })
    .replace(KEY_FORMAT, masked)
    .replace(KEY_FORMAT_MORE, masked)
  return (shapesOnly ? safe : maskAssignedSecrets(safe.replace(VERIFICATION_CODE, (_match, label) => `${label}${masked}`))).replace(LONG_TOKEN, (run) => (isTokenShaped(run) ? masked : run))
}
