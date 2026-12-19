/**
 * What a finished research run hands back, said in the conversation: its
 * files as cards at the end of the answer that delivered them, opening in the
 * kernel's own right sidebar without replacing the reader's tab selection.
 *
 * Until 2026-09-23 this was a card docked above the composer: 已交付 · 结论 N
 * 条，已核对 N 条 · N 个文件 · 用时 · 约 ¥. The owner's ruling (整改方案 §5.3)
 * is that the conversation shows what the reader acts on and none of the
 * machinery: each file, with its name, its type and size, and one way to open
 * it, after the answer — where DSH itself puts delivered files ("between the
 * closing message's body and its action footer") and where Manus ends a task.
 * Cost is on 设置 → 用量; whether a conclusion checked out is the report's own
 * 「依据」 marks.
 *
 * Hidden knowledge, read off the pinned 0.1.5-rc.2 client:
 *
 *  - Every answer is an `assistant-step` chat node in the keyed slot
 *    `conversation.chat.node`; `ui-chat` holds the key at priority 0 and the
 *    lowest priority renders. The reply-check body takes it over at -1; this
 *    body goes below that, at -2, renders the row it shadows (the reply
 *    check's, or the kernel's own when that body is off) and adds the cards
 *    after it. Taking over `turn-tail` instead would put the kernel's footer
 *    under our entry's props, and its `renderSlotChain` is bound per entry to
 *    the children that entry declared — which a second entry may not declare
 *    again (`SlotCore.register`: "is already declared").
 *  - Which step is the answer: the turn's own data. `ui-chat` publishes the
 *    `turn-tail` value at `turn/end` with the closing message it chose
 *    (`closing.finalNode.seq`); every chat node reads it through the slot's
 *    `useTurnData` hook, and a settled step is the answer when its
 *    `finalNode.seq` is that one.
 *  - Which turn: the frame knows one run, the one the shell binds to the
 *    conversation (the newest on its root session). Its files go on the
 *    conversation's newest turn (`useChat` → `timeline.turnOrder`), and only
 *    when that turn belongs to the run — it began before the run finished and
 *    ended after the run began — so a later question never wears an earlier
 *    run's files. A delegated child's view is the same run and shows none.
 *  - The size is the kernel's own `file` resource: `useResource`, a hook every
 *    slot component receives, on `dsh-resource://file/session/<id>/<path>`,
 *    which stats a workspace-relative path through `workspaceFiles.stat` (the
 *    proxy holds it to the workspace). Without it a card names the type alone.
 *  - `ctx.sidebarRight.openResource(address)` uses the mounted native seat;
 *    tab creation, reuse and presentation remain the kernel's responsibility.
 *
 * Opening a file uses the native resource provider. The shell's standalone
 * reader remains a fallback when a native provider or mounted seat is absent.
 *
 * @module @evimed/harness-port/runtime-ui-panels
 */

import { artifactPresentation, compareArtifacts } from '@evimed/domain';
import { frameStyles } from './runtimeUiStyles.mjs';
import { liveRunFor } from './runtimeUiToolviews.mjs';

/** Services this body needs outright: the slot registry and the sessions. */
export const inject = ['slots', 'sessions'];

/** The kernel's own file-tree tab kind. */
export const KERNEL_FILES_TAB = 'files';

/**
 * What a delivered file is, from its name: the type a reader knows it by, the
 * icon it wears, and where it sorts (the report first, then its evidence
 * table, then documents, sheets, pictures and the rest).
 * @param {string} path
 * @returns {{ name: string, type: string, icon: 'doc' | 'sheet' | 'data' | 'image' | 'file', rank: number }}
 */
export function fileTypeOf(path) {
  const { name, type, icon, rank } = artifactPresentation(path);
  return { name, type, icon, rank };
}

/**
 * What a researcher calls a delivered document, or null for a file known by
 * its name alone. These are the shell's own names — the report reader's title
 * (`apps/web/src/lib/artifactNames.ts`) — written out because this function
 * is shipped into the frame on its own; a test holds the two tables equal, so
 * a card and the reader it opens name one document one way.
 * @param {string} path
 * @returns {string | null}
 */
export function documentNameOf(path) {
  /** @type {Record<string, string>} */
  const names = {
    'clinical-evidence-report.md': '证据分析报告',
    'clinical-evidence-matrix.json': '证据矩阵',
    'safety-report.md': '安全性分析报告',
    'signals.csv': '信号数据表',
    'revision-notes.md': '修订说明',
    'reporting-checklist.md': '报告规范清单',
    'delivery-summary.md': '交付摘要',
    'comprehensive-evaluation-report.md': '综合评价报告',
    'drug-selection-report.md': '遴选评价报告',
    'off-label-report.md': '超说明书用药分析报告',
    'meta-analysis-report.md': 'Meta 分析报告',
    'mendelian-randomization-report.md': '孟德尔随机化报告',
    'bibliometric-analysis-report.md': '文献计量分析报告',
    'peer-review-report.md': '审稿报告',
    'research-topic-report.md': '科研选题报告',
    'research-portfolio.md': '研究选题组合',
    'manuscript-section.md': '论文章节',
    'specific-aims.md': '具体目标',
    'proposal-outline.md': '申报书大纲',
    'grant-audit.md': '申报书自查',
    'study-protocol.md': '研究方案',
    'feasibility-matrix.md': '可行性矩阵',
    'data-profile.md': '数据剖析',
    'data-quality.md': '数据质量说明',
    'evidence-map.md': '证据图谱',
    'appraisal-table.md': '证据评价表',
    'geo-content-pack.md': '内容包',
    'geo-measurement.md': '答案引擎测量',
    'geo-insight.md': '证据与问题地图',
    'journey.md': '患者旅程矩阵',
    'geo-strategy.md': '信源与目标',
    'geo-content.md': '稿件清单',
    'geo-proposal.md': '提案资料包说明',
  };
  const name = String(path ?? '').split('/').pop() ?? '';
  return Object.hasOwn(names, name) ? names[name] : null;
}

/**
 * The files a finished run hands back, in the order a reader looks for them,
 * each under the name a reader knows it by, or null while it runs or when it
 * wrote nothing. Accepted and unchecked files are both the run's output (a
 * gate verdict never withholds a delivery), and neither says which it is.
 * Revision notes are the run's answer to its reviewer — a backstage file
 * (principle 10a) — and stay in the file tree. A file the run handed over with
 * the kernel's own `present` tool is not drawn twice: the kernel's page already
 * shows it as a card, with the sentence the run wrote about it. Two files of one name — one
 * per deliverable — say which deliverable's folder each is in (`where`), the
 * folder the answer names them by.
 * @param {any} live
 * @returns {{ runId: string, files: { path: string, name: string, label: string, type: string, icon: string, rank: number, where: string | null }[], deferred: boolean } | null}
 */
export function fileCardsModel(live) {
  const state = String(live?.state ?? '');
  if (!live || !live.runId || !['succeeded', 'failed', 'canceled', 'cancelled'].includes(state)) return null;
  /** @type {Set<string>} */
  const seen = new Set(Array.isArray(live.presentedFiles) ? live.presentedFiles : []);
  const files = [];
  for (const path of [...(Array.isArray(live.artifacts) ? live.artifacts : []), ...(Array.isArray(live.unverifiedArtifacts) ? live.unverifiedArtifacts : [])]) {
    // The shell opens what the bridge lets through: a relative path that climbs nowhere.
    if (typeof path !== 'string' || !path || seen.has(path) || path.startsWith('/') || path.includes('\\')
      || path.split('/').some((part) => part === '' || part === '.' || part === '..')) continue;
    seen.add(path);
    const type = artifactPresentation(path, live.artifactRoles?.[path]);
    if (!type.readable) continue;
    files.push({ path, ...type, label: documentNameOf(path) ?? type.name, where: /** @type {string | null} */ (null) });
  }
  /** @type {Map<string, number>} */
  const named = new Map();
  for (const file of files) named.set(file.label, (named.get(file.label) ?? 0) + 1);
  for (const file of files) {
    const folders = file.path.split('/');
    if ((named.get(file.label) ?? 0) > 1 && folders.length > 1) file.where = folders[folders.length - 2];
  }
  files.sort(compareArtifacts);
  // Where the run presented some of its files, what is left is what it did not choose to hand over — the helper scripts
  // beside the workbook it presented — and waits behind the fold.
  const deferred = Array.isArray(live.presentedFiles) && live.presentedFiles.length > 0;
  return files.length ? { runId: String(live.runId), files, deferred } : null;
}

/**
 * Whether the run wrote a report or its evidence table — what the right
 * column opens itself for.
 * @param {any} live
 */
export function hasReport(live) {
  const paths = [...(Array.isArray(live?.artifacts) ? live.artifacts : []), ...(Array.isArray(live?.unverifiedArtifacts) ? live.unverifiedArtifacts : [])];
  return paths.some((path) => typeof path === 'string' && fileTypeOf(path).rank <= 1);
}

/**
 * What the platform says about a finished run's citation check, as one tag (Wave 2, 2026-12-18). The gate leaves a succeeded run's mark
 * `clean` when it found nothing to object to — which is also what a run with no claims, or a capability the gate does not apply to,
 * looks like — so `clean` is said as 「引文已核对 N/N」 only over a denominator above zero where every claim was checked; otherwise it is
 * a neutral 「未核对」, never a green mark. `state` is the shared four-state word (`checked_clean`, `empty`, `unchecked`, `unavailable`;
 * `issues` is the check having run and objected). An empty label draws nothing. The web's copy is `runVerdict` in
 * `apps/web/src/lib/checkStateUi.ts`; `checkStateUi.test.ts` holds the two equal. Self-contained: the frame serializes it.
 * @param {unknown} verification the run's mark @param {any} claimSummary the ledger's `{ total, verified, unverified }`
 * @returns {{ state: string, label: string }}
 */
export function runVerdictLabel(verification, claimSummary) {
  if (verification === 'unverified') return { state: 'issues', label: '引文核对未通过' };
  if (verification === 'unchecked') return { state: 'unavailable', label: '引文核对未完成' };
  if (verification === 'not_reached') return { state: 'unchecked', label: '未核对' };
  if (verification !== 'clean') return { state: 'unchecked', label: '' };
  const whole = (/** @type {unknown} */ value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
  const total = whole(claimSummary?.total);
  if (total <= 0) return { state: 'unchecked', label: '未核对' };
  const verified = Math.min(whole(claimSummary?.verified), total);
  const open = claimSummary?.unverified === undefined ? total - verified : whole(claimSummary.unverified);
  return open > 0 || verified < total
    ? { state: 'unchecked', label: `引文已核对 ${verified}/${total}` }
    : { state: 'checked_clean', label: `引文已核对 ${total}/${total}` };
}

/**
 * The odometer of a running run: the phase it is in and the counts observed so far, from the record's `progress` (`run/progress`).
 * Counts only — never a percentage or a countdown, because an agent run has no known length. A zero is shown once the phase that
 * produces it was observed (「检索 6 次 · 纳入 0 篇」) and is left out while it was not. The web's copy is `progressCountsLine` and
 * `currentPhaseLabel` in `apps/web/src/lib/runProgress.ts`; `runProgress.test.ts` holds the two equal. Self-contained.
 * @param {any} progress @param {Record<string, string> | null | undefined} labels the phase words (`vocabulary.phaseLabels`)
 * @returns {{ phase: string | null, counts: string }}
 */
export function runOdometer(progress, labels) {
  const count = (/** @type {unknown} */ value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
  const phases = progress && typeof progress.phaseCounts === 'object' && progress.phaseCounts ? progress.phaseCounts : {};
  const sources = progress && typeof progress.sources === 'object' && progress.sources ? progress.sources : {};
  const claims = progress && typeof progress.claims === 'object' && progress.claims ? progress.claims : {};
  const search = count(phases.search);
  const included = count(sources.included);
  const fullText = count(sources.fullText);
  const total = count(claims.total);
  const parts = [];
  if (search > 0) parts.push(`检索 ${search} 次`);
  if (included > 0 || search > 0) parts.push(`纳入 ${included} 篇`);
  if (fullText > 0 || count(phases.fulltext) > 0) parts.push(`全文 ${fullText} 篇`);
  if (total > 0) parts.push(`结论 ${Math.min(count(claims.verified), total)}/${total} 已核对`);
  else if (count(phases.claims) > 0) parts.push('结论 0 条');
  const word = progress && typeof progress.currentPhase === 'string' && labels ? labels[progress.currentPhase] : undefined;
  return { phase: typeof word === 'string' && word ? `正在${word}` : null, counts: parts.join(' · ') };
}

/**
 * Whether a turn belongs to the run: it began before the run finished and
 * ended after the run began, give or take a clock's worth of slack between the
 * kernel's event times and the ledger's. A time either side does not know
 * does not decide.
 * @param {{ start?: number, end?: number }} turn epoch ms
 * @param {any} live
 */
export function turnCarriesRun(turn, live) {
  const slack = 120_000;
  const began = Number(turn?.start);
  const ended = Number(turn?.end);
  const runStart = Date.parse(String(live?.progress?.startedAt ?? ''));
  const runEnd = Date.parse(String(live?.progress?.updatedAt ?? live?.updatedAt ?? ''));
  if (Number.isFinite(began) && Number.isFinite(runEnd) && began > runEnd + slack) return false;
  if (Number.isFinite(ended) && Number.isFinite(runStart) && ended < runStart - slack) return false;
  return true;
}

/**
 * A byte count the way a file list says it.
 * @param {unknown} bytes
 * @returns {string | null}
 */
export function formatBytes(bytes) {
  const value = Number(bytes);
  if (bytes === null || bytes === undefined || !Number.isFinite(value) || value < 0) return null;
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The kernel's resource address of a workspace file, as its own file tree
 * names one: the session, then the workspace-relative path, each segment
 * encoded.
 * @param {string} sessionId @param {string} path
 */
export function fileAddress(sessionId, path) {
  return `dsh-resource://file/session/${encodeURIComponent(sessionId)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Let DSH own resource providers, tab reuse and preview presentation.
 * @param {any} sidebarRight
 * @param {string | null} sessionId
 * @param {string} path
 * @param {() => unknown} openReader
 * @returns {Promise<'native' | 'reader'>}
 */
export async function openDeliveredFile(sidebarRight, sessionId, path, openReader) {
  if (sessionId && typeof sidebarRight?.openResource === 'function') {
    try {
      await sidebarRight.openResource(fileAddress(sessionId, path));
      return 'native';
    } catch { /* The standalone reader remains usable without a native provider. */ }
  }
  openReader();
  return 'reader';
}

/**
 * @param {any} ctx Native Cordis client context.
 * @param {any} [_config]
 * @param {any} target Browser global (the stop button's deadline timers).
 * @param {(id: string) => any} [_require]
 * @param {any} [kit] The frame kit.
 */
export function apply(ctx, _config, target = globalThis, _require = undefined, kit = undefined) {
  if (!kit || !kit.ours || !kit.h || !kit.react) return;
  const h = kit.h;
  const React = kit.react;
  const slot = 'conversation.chat.node';
  const { text, meta, title, textButton, tag } = frameStyles();
  /** @type {{ openResource: (address: string) => unknown } | null} */
  let sidebarRight = null;
  kit.withServices(['sidebarRight'], (/** @type {any} */ scope) => {
    sidebarRight = scope.sidebarRight;
    scope.effect(() => () => { if (sidebarRight === scope.sidebarRight) sidebarRight = null; });
  });

  /**
   * 「下载」 in the document preview's header (2026-11-05). The kernel's only download is the file card's context menu, which a
   * person does not find; its preview header held one launcher, `open-in-app`, which opens an application on the serving machine
   * and is off here. This is the same save the menu makes -- the file's original bytes through `workspaceFiles.readBytes` (held to
   * the workspace by the proxy) handed to `fileActions.save(..., 'download')`, a browser download -- on a button.
   * @type {{ save: (source: any, mode: string) => Promise<any> } | null}
   */
  let fileActions = null;
  /** @type {any} */
  let remote = null;
  kit.withServices(['fileActions', 'remote', 'remote.workspaceFiles'], (/** @type {any} */ scope) => {
    fileActions = scope.fileActions;
    remote = scope.remote;
    scope.effect(() => () => { if (fileActions === scope.fileActions) { fileActions = null; remote = null; } });
  });
  /** @param {{ sessionId?: string, absolutePath?: string, path?: string }} props the kernel's file owner for the open preview */
  function DownloadAction(props) {
    const [state, setState] = React.useState('idle');
    const sessionId = props?.sessionId;
    const path = props?.absolutePath ?? props?.path;
    if (typeof sessionId !== 'string' || typeof path !== 'string' || !path) return null;
    const name = path.slice(path.lastIndexOf('/') + 1);
    const failed = state === 'failed';
    const download = async () => {
      if (!fileActions || !remote?.workspaceFiles || state === 'busy') return;
      setState('busy');
      try {
        const result = await fileActions.save({ name, read: async (/** @type {AbortSignal} */ signal) => {
          const read = await remote.workspaceFiles.readBytes(sessionId, path, {}, signal);
          if (!read.ok) throw new Error('Original file unavailable');
          return new globalThis.Blob([new Uint8Array(read.value.data)]);
        } }, 'download');
        setState(result?.status === 'cancelled' ? 'idle' : 'done');
        setTimeout(() => setState('idle'), 1500);
      } catch { setState('failed'); setTimeout(() => setState('idle'), 3000); }
    };
    const label = failed ? '没能下载，点击重试' : '下载文件';
    return h('button', { type: 'button', 'aria-label': label, title: label, 'data-evimed-download': state, disabled: state === 'busy', onClick: () => void download(),
      style: { flex: 'none', width: '24px', height: '24px', padding: 0, border: 'none', borderRadius: '8px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        cursor: state === 'busy' ? 'progress' : 'pointer', background: 'transparent', color: failed ? 'var(--dsw-alias-state-warn-label)' : 'inherit', opacity: state === 'busy' ? 0.5 : 1 },
      onMouseEnter: (/** @type {any} */ event) => { event.currentTarget.style.background = 'var(--dsw-alias-bg-layer-2)'; },
      onMouseLeave: (/** @type {any} */ event) => { event.currentTarget.style.background = 'transparent'; } },
    h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      state === 'done' ? h('path', { d: 'M20 6 9 17l-5-5' }) : [h('path', { key: 'a', d: 'M12 3v12' }), h('path', { key: 'b', d: 'm7 10 5 5 5-5' }), h('path', { key: 'c', d: 'M5 21h14' })]));
  }
  kit.guarded('document download', () => kit.occupy({ slot: 'sidebar.right.tab.document.actions', id: 'evimed-download', order: 10 }, DownloadAction));

  function useLive() {
    const runState = kit.useFrameState((/** @type {any} */ state) => state.runState);
    const session = kit.useFrameState((/** @type {any} */ state) => state.session);
    return liveRunFor(runState, session);
  }

  /**
   * The stop button's own state (UX-15, 2026-12-11). Stopping is not reversible, so it is not optimistic: the button says it is
   * stopping and waits for the shell's `stop-run-result`, for at most STOP_DEADLINE_MS. Every end is said — stopped, already over,
   * could not — and a failure gives the button back. No answer in time reads as a failure, never as a stop.
   */
  const STOP_DEADLINE_MS = 10_000;
  function StallNotice() {
    const live = useLive();
    const [phase, setPhase] = React.useState('idle');
    const deadline = React.useRef(/** @type {any} */ (null));
    React.useEffect(() => kit.hub.on('stop-run-result', (/** @type {any} */ result) => {
      if (deadline.current !== null) { target.clearTimeout?.(deadline.current); deadline.current = null; }
      if (result?.ok === true) { setPhase('stopped'); target.setTimeout?.(() => setPhase('idle'), 5000); }
      else setPhase(result?.reason === 'finished' ? 'ended' : 'error');
    }), []);
    React.useEffect(() => () => { if (deadline.current !== null) target.clearTimeout?.(deadline.current); }, []);
    const stoppable = live?.availableActions?.some((/** @type {any} */ action) => action.kind === 'stop' && action.targetId === live.runId);
    if (phase === 'stopped') return h('div', { role: 'status', 'data-evimed-stall-notice': true, style: { ...meta, margin: '0 auto 8px' } }, '已停止，已完成的文件仍在对话里');
    if (phase === 'ended') return h('div', { role: 'status', 'data-evimed-stall-notice': true, style: { ...meta, margin: '0 auto 8px' } }, '这项任务已经结束');
    if (!live || (!live.stalled && phase === 'idle') || (live.state !== 'running' && phase === 'idle')) return null;
    const stopping = phase === 'stopping';
    return h('div', { role: 'status', 'data-evimed-stall-notice': true,
      style: { ...meta, display: 'flex', alignItems: 'center', gap: '8px', width: 'calc(100% - 32px)',
        maxWidth: 'var(--dsh-chat-user-width,var(--dsh-chat-content-width,920px))', margin: '0 auto 8px' } },
      h('span', null, phase === 'error' ? '没能停止，请重试' : '这项任务暂时没有新进展，仍在继续。'),
      stoppable || phase === 'error' || stopping ? h('button', { type: 'button', disabled: stopping, 'data-evimed-stop': phase,
        style: { ...textButton, ...meta },
        onClick: () => {
          setPhase('stopping');
          kit.hub.send('stop-run', { runId: live.runId });
          deadline.current = target.setTimeout?.(() => { deadline.current = null; setPhase('error'); }, STOP_DEADLINE_MS) ?? null;
        } }, stopping ? '正在停止…' : '停止') : null);
  }
  kit.guarded('stall notice', () => kit.occupy({ slot: 'conversation.input.dock', id: 'evimed-stall', order: 10 }, StallNotice));

  /**
   * The run's odometer above the composer while it runs (Wave 1 G1): the phase it is in, what it has counted so far and when that was
   * last said, as one muted line. Observed counts only — no percentage, no countdown — and nothing until the run has counted something.
   */
  function RunOdometer() {
    const live = useLive();
    if (!live || live.state !== 'running') return null;
    const { phase, counts } = runOdometer(live.progress, kit.vocabulary && kit.vocabulary.phaseLabels);
    if (!phase && !counts) return null;
    const at = new Date(String(live.progress?.updatedAt ?? ''));
    const time = Number.isFinite(at.getTime()) ? `更新于 ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : '';
    return h('div', { role: 'status', 'aria-live': 'off', 'data-evimed-odometer': true,
      style: { ...meta, width: 'calc(100% - 32px)', maxWidth: 'var(--dsh-chat-user-width,var(--dsh-chat-content-width,920px))', margin: '0 auto 8px', overflowWrap: 'anywhere' } },
      [phase, counts, time].filter(Boolean).join(' · '));
  }
  kit.guarded('run odometer', () => kit.occupy({ slot: 'conversation.input.dock', id: 'evimed-odometer', order: 5 }, RunOdometer));

  /** The newest turn of the conversation on screen, from the chat's own timeline. */
  function latestTurn(/** @type {any} */ snapshot) {
    const order = snapshot?.timeline?.turnOrder;
    return Array.isArray(order) && order.length ? order[order.length - 1] : null;
  }

  /** @param {{ kind: string }} props */
  const FileIcon = ({ kind }) => {
    const marks = /** @type {Record<string, string[]>} */ ({
      doc: ['M10 9H8', 'M16 13H8', 'M16 17H8'],
      sheet: ['M8 13h2', 'M14 13h2', 'M8 17h2', 'M14 17h2'],
      data: ['M10 12.5 8 15l2 2.5', 'm14 12.5 2 2.5-2 2.5'],
      image: ['m20 17-3.1-3.1a2 2 0 0 0-2.8 0L8 20', 'M9 11a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z'],
    })[kind] ?? [];
    return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }),
      h('path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }),
      ...marks.map((d, index) => h('path', { key: index, d })));
  };
  const OpenIcon = () => h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: 'M7 7h10v10' }), h('path', { d: 'M7 17 17 7' }));
  const SaveIcon = () => h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: 'M12 10v6' }), h('path', { d: 'M9 13h6' }),
    h('path', { d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z' }));

  /**
   * One delivered file: its name, 「类型 · 大小」 (「文件夹 · 类型」 when two
   * files share the name), and the two things to do with it — open it, or
   * keep it in the project's knowledge base (「存入知识库」, which the shell
   * does; the frame only names the run's file). The name is the document's
   * (the reader's title); the file's own name is the tooltip, as it is in the
   * file tree. The card is the button that opens the file and the save is its
   * sibling in a wrapper, since a button cannot hold a button.
   * @param {{ file: any, runId: string, sessionId: string | null, useResource?: (address: string) => any }} props
   */
  const FileCard = ({ file, runId, sessionId, useResource }) => {
    // Always the same hook call for one card; an address the resource model
    // does not recognise reads as `none`, not as a failure.
    const resource = typeof useResource === 'function' ? useResource(sessionId ? fileAddress(sessionId, file.path) : '') : null;
    const size = resource && resource.status === 'live' ? formatBytes(resource.value?.bytes) : null;
    const facts = [file.where, file.type, size].filter(Boolean).join(' · ');
    return h('div', { style: { position: 'relative', minWidth: 0 } },
      h('button', {
        type: 'button', 'data-evimed-file': file.path, 'aria-label': `打开${file.label}`, title: file.name,
        onClick: () => { void openDeliveredFile(sidebarRight, sessionId, file.path,
          () => kit.hub.send('open-artifact', { runId, path: file.path })); },
        style: {
          display: 'flex', alignItems: 'center', gap: '10px', width: '100%', minWidth: 0, boxSizing: 'border-box',
          padding: '10px 76px 10px 12px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '12px',
          background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
        },
      },
      h('span', { 'aria-hidden': true, style: { flex: 'none', width: '32px', height: '32px', borderRadius: '8px', display: 'grid', placeItems: 'center', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)' } },
        h(FileIcon, { kind: file.icon })),
      h('span', { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' } },
        h('span', { style: { ...text, ...title } }, file.label),
        h('span', { style: { ...meta, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, facts))),
      // The right edge: the save beside the open mark. The row passes clicks through to the card except on the save.
      h('span', { style: { position: 'absolute', top: 0, bottom: 0, right: '10px', display: 'flex', alignItems: 'center', gap: '4px', pointerEvents: 'none' } },
        h('button', {
          type: 'button', 'data-evimed-file-save': file.path, 'aria-label': `把${file.label}存入知识库`, title: '存入知识库',
          onClick: () => { kit.hub.send('save-to-knowledge-base', { runId, path: file.path }); },
          style: {
            pointerEvents: 'auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '32px', height: '32px',
            border: 'none', borderRadius: '8px', background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', font: 'inherit', cursor: 'pointer',
          },
        }, h(SaveIcon)),
        h('span', { 'aria-hidden': true, style: { display: 'inline-flex', width: '24px', justifyContent: 'center', color: 'var(--dsw-alias-label-tertiary)' } }, h(OpenIcon))));
  };

  /**
   * The run's files, two to a row: its readable files first, at most four;
   * the rest behind one control, as the kernel's own delivery cards do.
   * @param {{ model: { runId: string, files: any[], deferred?: boolean }, sessionId: string | null, useResource?: any }} props
   */
  const FileCards = ({ model, sessionId, useResource }) => {
    const [all, setAll] = React.useState(false);
    // Cards are for what a reader opens — documents, tables, data, figures.
    // A helper script the run left beside its report (build_tables.py) waits
    // behind 「显示全部」 with everything else (production, 2026-09-24: two
    // scripts took half the cards of a finished review).
    const readable = model.files.filter((/** @type {any} */ file) => file.rank <= 4);
    const lead = model.deferred ? [] : (readable.length ? readable : model.files).slice(0, 4);
    const shown = all ? model.files : lead;
    return h('div', { 'data-evimed-files': model.runId, style: { marginTop: '16px', minWidth: 0 } },
      h('div', { style: { display: 'grid', gridTemplateColumns: model.files.length > 1 ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)', gap: '8px' } },
        shown.map((file) => h(FileCard, { key: file.path, file, runId: model.runId, sessionId, useResource }))),
      model.files.length > lead.length
        ? h('button', { type: 'button', 'aria-expanded': all, onClick: () => setAll(!all), style: { ...textButton, ...meta, marginTop: '4px' } },
          all ? '收起' : model.deferred ? `显示其余 ${model.files.length} 个文件` : `显示全部 ${model.files.length} 个文件`)
        : null);
  };

  /**
   * The files of the bound run, when the turn they follow belongs to it.
   * Mounted after one answer only, so one row follows the run state as it
   * changes rather than every step of the transcript.
   * @param {{ turn: { start?: number, end?: number }, useResource?: any }} props
   */
  const TurnFiles = ({ turn, useResource }) => {
    const live = useLive();
    const session = kit.useFrameState((/** @type {any} */ state) => state.session);
    if (!live || session?.subagent === true || !turnCarriesRun(turn, live)) return null;
    const model = kit.guarded('file cards', () => fileCardsModel(live));
    // Native present cards can account for every file. The verdict still belongs beside this answer.
    if (!model && (!live.presentedFiles?.length || live.state !== 'succeeded')) return null;
    const mark = live.verification;
    // Said over what was checked, never over the absence of an objection (Wave 2): see `runVerdictLabel`.
    // The ledger's summary is final but only on the record; a run that ended in this page still carries its live count in `progress`.
    const { label } = runVerdictLabel(mark, live.claimSummary?.total > 0 ? live.claimSummary : live.progress?.claims);
    const fixes = Array.isArray(live.mustFix) ? live.mustFix : [];
    const verdict = label || fixes.length
      ? h('div', { 'data-evimed-verification': '', style: { ...text, marginTop: '8px', overflowWrap: 'anywhere' } },
        label ? h('span', { style: tag }, label) : null,
        fixes.length ? h('ul', { style: { margin: '4px 0', paddingInlineStart: '20px' } },
          fixes.map((/** @type {string} */ item, /** @type {number} */ index) => h('li', { key: index }, item))) : null)
      : null;
    if (!model) return verdict;
    const cards = h(FileCards, { model, sessionId: typeof session?.sessionId === 'string' ? session.sessionId : null, useResource });
    // UX-21: a run recorded as no analysis (`didNotDeliver`, the run record's own word) still hands its files over, titled for
    // what they are — files it wrote — and not as a delivery.
    const fileHeading = live?.didNotDeliver === true ? '已写出的文件' : live?.partialResearch === true ? '部分完成，以下文件可用' : '';
    const seconds = live?.firstFileSeconds;
    const time = Number.isSafeInteger(seconds) && seconds >= 0
      ? `首个文件用时 ${seconds < 60 ? seconds + ' 秒' : Math.ceil(seconds / 60) + ' 分钟'}` : '';
    const files = fileHeading || time
      ? h('div', { 'data-evimed-files-title': '' }, h('div', { style: { ...meta, marginTop: '16px' } }, [fileHeading, time].filter(Boolean).join(' · ')), cards)
      : cards;
    return verdict ? h(React.Fragment, null, verdict, files) : files;
  };

  /**
   * The answer row: whatever this takeover shadows, then — when this is the
   * closing answer of the conversation's newest turn — the files that turn
   * delivered.
   * @param {any} props
   */
  function AnswerWithFiles(props) {
    const Shadowed = kit.shadowed(slot, 'assistant-step', AnswerWithFiles);
    // The slot's own hooks: the closing answer the turn chose (the kernel's own
    // answer row reads it the same way), and the chat's newest turn. Present
    // on every chat node; read unconditionally per instance, which is what the
    // rules of hooks ask.
    const tail = typeof props?.useTurnData === 'function' ? props.useTurnData('turn-tail') : undefined;
    const newest = typeof props?.useChat === 'function' ? props.useChat(latestTurn) : undefined;
    const own = Shadowed ? h(Shadowed, props) : null;
    const node = props?.node;
    const seq = node?.data?.finalNode?.seq;
    const closing = Number.isInteger(seq) && tail?.closing?.finalNode?.seq === seq && (newest === undefined || newest === node.data.turn);
    // The kernel draws one answer node in two parts when it folds the turn's process:
    // its reasoning (inside the fold) and the response. What follows the answer
    // follows the response only.
    if (!closing || props?.groupPart === 'reasoning') return own;
    return h(React.Fragment, null, own, h(TurnFiles, { turn: { start: node?.location?.turn?.start?.time, end: tail?.time }, useResource: props?.useResource }));
  }
  kit.guarded('file cards', () => kit.occupyOver({ slot, key: 'assistant-step', priority: -2, locale: 'chat' }, AnswerWithFiles));

}

/** The body as the socket's build composes it. */
export const BODY = Object.freeze({
  name: 'panels',
  inject,
  parts: Object.freeze([frameStyles, liveRunFor, runVerdictLabel, runOdometer, artifactPresentation, compareArtifacts, fileTypeOf, documentNameOf, fileCardsModel, hasReport, turnCarriesRun, formatBytes, fileAddress, openDeliveredFile, apply]),
});
