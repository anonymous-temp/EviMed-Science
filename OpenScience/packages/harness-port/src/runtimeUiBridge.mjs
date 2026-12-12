import { mainViewSession } from './runtimeUiKit.mjs';

/**
 * Native client services, injected only in the kernel's browser application.
 * `uiWorkspace` is where 0.1.7 moved opening a session (`openSession`, a
 * session id or a child's catalogue address); `sessions.open` and
 * `sessions.openSubagent` are gone.
 */
export const inject = ['sessions', 'conversation', 'connection', 'workspaces', 'uiWorkspace'];

/**
 * The frame's half of the channel to the hosted shell.
 *
 * It owns the one postMessage transport and the strictly increasing sequence
 * number the shell validates per frame — which is why the other frame bodies
 * talk to the shell through the kit's hub rather than posting themselves: a
 * second sender with its own counter would have every message dropped as a
 * replay.
 *
 * The vocabulary, both ways (`evimed.runtime-ui.<type>`, every message carrying
 * `version`, `frameId`, `projectId` and `seq`):
 *
 *   shell → frame  navigate · resume · theme · run-state · evidence · kb-result · reply-check ·
 *                  capability · geo · vcr · search
 *   frame → shell  booted · ready · connecting · error · ack · session ·
 *                  shell-navigate · shell-shortcut · open-artifact · save-to-knowledge-base ·
 *                  kb-query · bind-capability · geo-options · vcr-options · search-result
 *
 * `session` carries the lineage the shell needs to keep its ledger and its URL
 * honest: `forkedFrom` when the researcher branched a finished turn into a new
 * session (the kernel's `session/fork`, which the hosted surface allows — the
 * control plane takes forks into the run ledger), and `subagent` with
 * `rootSessionId` when the view moved into a delegated child, whose address
 * is its parent's and which the shell must not treat as a task of its own.
 *
 * The body is self-contained for browser bundling. `apply` must return
 * synchronously: the gateway starts only after `loader.await()`.
 *
 * @param {any} ctx Native Cordis client context.
 * @param {any} [_config]
 * @param {any} target Browser global, injectable by the contract suite.
 * @param {(id: string) => any} [_require]
 * @param {any} [kit] The frame kit; without one the bridge still navigates.
 */
export function apply(ctx, _config, target = globalThis, _require = undefined, kit = undefined) {
  const frame = target.__EVIMED_FRAME__;
  if (!frame || frame.version !== 1 || target.parent === target) return;
  const parent = target.parent;
  const boundCwd = frame.cwd;
  const hub = kit && kit.hub ? kit.hub : null;
  let outgoing = 0;
  let incoming = 0;
  let ready = false;
  let activated = false;
  /** @type {string | null} */ let selectedSession = null;
  let disposed = false;
  /** @type {{ generation: any, pending: boolean } | null} */ let readiness = null;
  let resumeRequested = false;
  /** @type {string | null | undefined} */ let previousSession;
  /** @type {string | null} */ let requestedMainView = null;
  /** @type {Set<string>} */ let retainedMainViews = new Set();
  let actions = Promise.resolve();
  const requests = new Map();
  /** @type {string | null} */ let latestNavigationRequest = null;
  /** @type {any} */ let pendingNavigation;
  /** @type {Map<string, AbortController>} */ const searches = new Map();
  /** @param {string} type @param {any} [fields] */
  function post(type, fields = {}) {
    if (disposed) return;
    parent.postMessage({ type: `evimed.runtime-ui.${type}`, version: 1, frameId: frame.frameId,
      projectId: frame.projectId, seq: ++outgoing, ...fields }, frame.shellOrigin);
  }
  function unavailable() {
    const wasReady = ready;
    ready = false;
    if (wasReady) post('connecting');
  }
  /** @param {any} command */
  function retain(command) {
    if (!pendingNavigation || command.seq >= pendingNavigation.seq) pendingNavigation = command;
  }
  /** @param {any} workspace @param {string} sessionId */
  const workspaceContains = (workspace, sessionId) => Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(sessionId);
  const validId = (/** @type {unknown} */ value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
  /** @param {string} requestedId */
  async function createBoundSession(requestedId) {
    if (typeof boundCwd !== 'string' || !boundCwd.startsWith('/') || boundCwd.startsWith('//')
      || boundCwd.length > 4096 || boundCwd.includes('\\')
      || [...boundCwd].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      || boundCwd.split('/').some(part => part === '.' || part === '..')) throw new Error('Native frame workspace unavailable');
    const workspace = await ctx.workspaces.create({ path: boundCwd });
    if (typeof workspace?.workspaceId !== 'string' || !workspace.workspaceId) throw new Error('Native workspace unavailable');
    const sessionId = await ctx.sessions.create({ sessionId: requestedId, workspaceId: workspace.workspaceId });
    // create(path) idempotently resolves and publishes the authoritative row.
    // The public facade has no refresh verb; resolve again if its follow stream
    // has not yet published the session attachment, before claiming readiness.
    const listed = ctx.workspaces.list.getSnapshot().items.find((/** @type {any} */ item) => item.workspaceId === workspace.workspaceId);
    const attached = workspaceContains(listed, sessionId) ? listed : await ctx.workspaces.create({ path: boundCwd });
    if (attached.workspaceId !== workspace.workspaceId || !workspaceContains(attached, sessionId)) throw new Error('Native workspace attachment unavailable');
    return sessionId;
  }
  /** The kernel's automation-tasks page (`PANEL_ID` of `dsh-client-ui-schedule`). Inside the body: bodies travel as text, without their module. */
  const SCHEDULED_TASKS_PANEL = 'schedules';
  /** Optional, like every service of a page (`RUNTIME_UI_OPTIONAL_SERVICES`): a required one that is absent would park this whole bridge. @type {any} */
  let layout = null;
  ctx.inject?.(['layout'], (/** @type {any} */ scope) => { layout = scope.layout; });
  /**
   * Yield until the selected panel has committed and painted a frame before acknowledging
   * navigation, so lifting the host cover never reveals the previous blank conversation hero.
   * @param {string} panel
   */
  async function waitForPanelPaint(panel) {
    if (typeof target.requestAnimationFrame !== 'function') return;
    const selector = panel === SCHEDULED_TASKS_PANEL ? '[data-testid="task-manager-page"]' : null;
    const doc = target.document;
    for (let frameIndex = 0; frameIndex < 8 && !disposed; frameIndex += 1) {
      if (selector && doc?.querySelector?.(selector)) {
        await new Promise(resolve => target.requestAnimationFrame(() => resolve(undefined)));
        return;
      }
      await new Promise(resolve => target.requestAnimationFrame(() => resolve(undefined)));
    }
  }
  /**
   * Show one of the kernel's main-view pages. Its row registers the page in its own time, and `selectPanel` throws on one it does not
   * know yet. A page that never comes leaves the conversation open, which is what the person would have without it.
   * @param {string} panel
   */
  async function showPanel(panel) {
    for (let attempt = 0; attempt < 50 && !disposed; attempt += 1) {
      if (layout?.hasMainPanel(panel)) {
        layout.selectPanel(panel);
        await waitForPanelPaint(panel);
        return;
      }
      await new Promise(resolve => (target.setTimeout ?? globalThis.setTimeout)(resolve, 100));
    }
  }
  /** @param {any} command */
  function schedule(command) {
    const { requestId, intent, request } = command;
    if (disposed || request.queued || request.ack) return;
    if (!ready) { retain(command); return; }
    request.queued = true;
    actions = actions.then(async () => {
      if (disposed) return;
      if (!ready) { request.queued = false; retain(command); return; }
      try {
        let sessionId = intent.sessionId;
        // Scoped bootstraps carry an access projection. It is a UI hint, not authority: the server still checks every operation.
        // A delegated frame is never allowed to create/adopt a session. Wait for the exact authorised list row instead of asking the
        // kernel to create a different conversation when its snapshot has not yet caught up with the control plane.
        const scoped = Object.hasOwn(frame, 'access');
        if (scoped) {
          if (intent.kind !== 'open') throw new Error('Scoped frames cannot create sessions');
          const generation = ctx.connection.generation.getSnapshot();
          for (let attempt = 0; attempt < 4; attempt++) {
            await ctx.sessions.refresh();
            if (disposed || !ready || ctx.connection.generation.getSnapshot() !== generation || latestNavigationRequest !== requestId) {
              throw new Error('Scoped navigation is no longer current');
            }
            if (ctx.sessions.list.getSnapshot().byId?.[sessionId]) break;
            if (attempt < 3) await new Promise(resolve => (target.setTimeout ?? globalThis.setTimeout)(resolve, 150));
          }
          if (!ctx.sessions.list.getSnapshot().byId?.[sessionId]) throw new Error('Scoped session unavailable');
        } else if (intent.kind === 'create') sessionId = await createBoundSession(sessionId);
        else {
          // Opening is the kernel's own door: the list is refreshed and the main view retains the session by the id it was
          // asked for. Nothing here may call `session/create` to "adopt" a session: from 0.2.1 the kernel reuses a named
          // session only while it is accounted in the requested workspace AND has not started a turn, and mints another one
          // otherwise (dsh-api-session-controller `create` -> `claim`: lib/index.js:769, :443, :452), so an adoption call
          // changes the identity of every conversation that has a history. A session has its workspace account from the
          // moment the kernel creates it, and the control plane creates its sessions inside the project's workspace
          // (`RuntimeManager.createRuntimeSession`); a session with a history that is not accounted (made by directory alone)
          // still reads and continues natively, and a BLANK one that is not accounted has a disabled composer in the kernel's
          // own view (dsh-client-ui-conversation lib/client.js:17812), which nothing on this side can repair.
          await ctx.sessions.refresh();
          // A conversation the platform named and the kernel has never held — a study's or a GEO project's, made before the platform
          // created its sessions in the kernel (its id is the platform's own, `vcr-…`, `geo-…`) — is opened by creating it under that
          // name: a free name is the one thing the kernel honours (`claim`: lib/index.js:426-430, a session it cannot find is created
          // with the id asked for), and the workspace account comes with the creation. Anything but the same id back is an identity
          // change and is refused below.
          if (!ctx.sessions.list.getSnapshot().byId?.[sessionId] && typeof boundCwd === 'string') sessionId = await createBoundSession(sessionId);
        }
        // Whatever the branch, an open is of the session that was asked for.
        if (intent.kind === 'open' && sessionId !== intent.sessionId) throw new Error('Existing native session identity changed');
        if (!validId(sessionId)) throw new Error('Invalid native session identity');
        if (disposed) return;
        // Retains the session for the main view, which is what makes its
        // scope (and so its composer) exist for the draft below.
        target.__EVIMED_RESULT_REVISION__?.clear(); target.__EVIMED_GEO_PLAN__?.clear(); target.__EVIMED_VCR_SELECTION__?.clear();
        ctx.uiWorkspace.openSession(sessionId);
        // After the open, which clears the main view's panel: the kernel's own task page, the one global page the shell asks for.
        if (intent.panel === SCHEDULED_TASKS_PANEL) await showPanel(SCHEDULED_TASKS_PANEL);
        let draftRestored;
        if (intent.draft !== undefined || intent.resultRevision || intent.geoPlanContext || (Array.isArray(intent.references) && intent.references.length)) {
          const scope = ctx.sessions.scope(sessionId);
          if (!scope) throw new Error('Native session scope unavailable');
          const input = ctx.conversation.input.for(scope);
          if (intent.draft !== undefined) {
            const currentDraft = intent.restoreDraft === true ? input.state?.getSnapshot?.()?.draft : null;
            draftRestored = intent.restoreDraft !== true || (typeof currentDraft === 'string' && !currentDraft.trim());
            if (draftRestored) input.setDraft(intent.draft);
          }
          for (const reference of Array.isArray(intent.references) ? intent.references : []) {
            // Lexical publishes draft revisions asynchronously. Each insertion must observe the preceding edit.
            await new Promise(resolve => (target.setTimeout ?? globalThis.setTimeout)(resolve, 0));
            // Clipboard text expands a chip to its title; insertion coordinates count it as one placeholder.
            // The native capture is the only correct coordinate/revision pair after the first chip.
            const span = input.actions?.captureInsertion?.();
            if (!span || !input.insertReference(kit.knowledgeChip(reference), span)) throw new Error('Native reference chip refused');
          }
          if (intent.vcrReference) {
            if (!target.__EVIMED_VCR_SELECTION__) throw new Error('Research reference transport unavailable');
            target.__EVIMED_VCR_SELECTION__.stage({ sessionId, reference: intent.vcrReference, draft: intent.draft });
          }
          if (intent.geoPlanContext) {
            if (!target.__EVIMED_GEO_PLAN__) throw new Error('GEO planning transport unavailable');
            target.__EVIMED_GEO_PLAN__.stage({ sessionId, referenceId: intent.geoPlanContext.referenceId, draft: intent.draft ?? '' });
          }
          if (intent.resultRevision) {
            if (!target.__EVIMED_RESULT_REVISION__) throw new Error('Result revision transport unavailable');
            target.__EVIMED_RESULT_REVISION__.stage({ sessionId, referenceId: intent.resultRevision.referenceId, draft: intent.draft ?? '' });
          }
        }
        activated = true; selectedSession = sessionId; previousSession = sessionId;
        requestedMainView = sessionId;
        request.ack = { requestId, ok: true, sessionId, ...(intent.restoreDraft === true ? { draftRestored: draftRestored === true } : {}) };
      } catch (error) {
        const code = /** @type {{code?:string}} */ (error)?.code;
        const retryable = code === 'memory_source_cleanup_busy' || code === 'plugin_apply_in_progress';
        request.ack = { requestId, ok: false, error: retryable ? code : 'NAVIGATION_FAILED' };
      }
      request.queued = false;
      post('ack', request.ack); sessionChanged();
    });
  }

  /**
   * Where the current session sits: a fork of another session, a delegated
   * child of one, or neither.
   *
   * Read off the kernel's own list rows: `parentId`, and `origin: 'subagent'`
   * for a delegated child. At 0.1.7 a child the main view opened is a row of
   * the list too — the controller projects every retained child from its
   * address — so the row is the whole answer (0.1.5 published the open
   * child's address as a separate list field, which no longer exists). A fork is the other kind of
   * child: same `parentId`, no subagent origin.
   *
   * @param {any} snapshot @param {string} sessionId
   * @returns {{ forkedFrom?: string, subagent?: true, rootSessionId?: string }}
   */
  function lineageOf(snapshot, sessionId) {
    const byId = snapshot?.byId ?? {};
    const row = byId[sessionId];
    if (row?.origin === 'subagent') {
      // Walk up to the session the researcher started, a few levels at most:
      // a child may delegate again, and a cycle in a corrupt list must not
      // hang the page.
      let root = row.parentId;
      for (let depth = 0; depth < 8 && validId(root) && byId[root]?.origin === 'subagent' && validId(byId[root]?.parentId); depth++) {
        root = byId[root].parentId;
      }
      return validId(root) ? { subagent: true, rootSessionId: root } : { subagent: true };
    }
    if (row && validId(row.parentId) && row.parentId !== sessionId) return { forkedFrom: row.parentId };
    return {};
  }
  let observedTurn = { sessionId: /** @type {string | null} */ (null), running: false };
  const scopedStartup = Object.hasOwn(frame, 'access') ? target.__EVIMED_SCOPED_STARTUP__ : null;
  let startupOpening = false;
  let startupOpened = false;
  let startupDone = false;
  function openScopedStartup() {
    if (!scopedStartup || startupDone || startupOpening || disposed || !validId(scopedStartup.sessionId)) return;
    const root = scopedStartup.sessionId;
    if (!ctx.sessions.list.getSnapshot().byId?.[root]) return;
    if (!startupOpened) {
      startupOpening = true;
      try { ctx.uiWorkspace.openSession(root); startupOpened = true; } catch { /* Wait for a later native list update. */ }
      finally { startupOpening = false; }
    }
    if (startupOpened && mainViewSession(ctx.sessions.list.getSnapshot()) === root) {
      startupDone = scopedStartup.release(root) === true;
    }
  }
  function sessionChanged() {
    openScopedStartup();
    if (!ready || !activated || disposed) return;
    const snapshot = ctx.sessions.list.getSnapshot();
    const retained = new Set();
    for (const row of Object.values(/** @type {Record<string, any>} */ (snapshot?.byId ?? {}))) {
      if (validId(row?.id) && row.retainedBy?.mainView > 0) retained.add(row.id);
    }
    // The native view can publish the departing retain before it publishes
    // the requested session, then publish both until the old one is released.
    // A shell acknowledgement must not be undone by either transient state.
    const newlyRetained = [...retained].find(id => !retainedMainViews.has(id));
    retainedMainViews = retained;
    if (requestedMainView && !retained.has(requestedMainView)) return;
    const stillRetained = previousSession && retained.has(previousSession) ? previousSession : null;
    const sessionId = requestedMainView ?? newlyRetained ?? stillRetained ?? retained.values().next().value ?? null;
    requestedMainView = null;
    // SessionSummary.running is the controller's public host-running state.
    // Observe it before the same-session navigation guard: a turn does not
    // change the selected conversation, but may have changed its project.
    const running = sessionId !== null ? snapshot.byId?.[sessionId]?.running : undefined;
    if (sessionId && observedTurn.sessionId === sessionId && observedTurn.running && running === false) {
      post('turn-settled', { sessionId });
    }
    observedTurn = { sessionId, running: running === true };
    if (sessionId === previousSession) return;
    target.__EVIMED_RESULT_REVISION__?.clear(); target.__EVIMED_GEO_PLAN__?.clear(); target.__EVIMED_VCR_SELECTION__?.clear();
    previousSession = sessionId;
    selectedSession = sessionId;
    const lineage = sessionId === null ? {} : lineageOf(snapshot, sessionId);
    hub?.deliver('session', { sessionId, ...lineage });
    post('session', { sessionId, ...lineage });
  }
  async function establish() {
    if (disposed) return;
    const generation = ctx.connection.generation.getSnapshot();
    if (!generation) { readiness = null; unavailable(); return; }
    if (readiness && readiness.generation === generation && (readiness.pending || ready)) return;
    // A replaced carrier may still have a pending list read. Only the current
    // carrier can restore this frame, and its own concurrent reads are joined.
    const attempt = { generation, pending: true };
    readiness = attempt;
    resumeRequested = false;
    unavailable();
    try {
      await ctx.sessions.refresh();
      if (disposed || readiness !== attempt || ctx.connection.generation.getSnapshot() !== generation) return;
      if (activated && selectedSession) {
        ctx.uiWorkspace.openSession(selectedSession);
        requestedMainView = selectedSession;
      }
      ready = true;
      post('ready'); sessionChanged();
      const pending = pendingNavigation;
      pendingNavigation = undefined;
      if (pending) schedule(pending);
    } catch {
      if (readiness === attempt && ctx.connection.generation.getSnapshot() === generation) post('error', { error: 'NATIVE_NOT_READY' });
    }
    finally {
      attempt.pending = false;
      if (!disposed && readiness === attempt && !ready && resumeRequested
        && ctx.connection.generation.getSnapshot() === generation) void establish();
    }
  }

  /**
   * A full-text search over this project's sessions, asked by the shell's own
   * task list (`session/search`, which the hosted surface allows). The kernel
   * answers from its message-content index; the list snapshot supplies the
   * titles, because a result carries only an id and a snippet.
   * @param {string} requestId @param {string} query
   */
  async function search(requestId, query) {
    searches.get(requestId)?.abort();
    const controller = new globalThis.AbortController();
    searches.set(requestId, controller);
    try {
      const result = typeof ctx.sessions.search === 'function'
        ? await ctx.sessions.search(query, controller.signal)
        : { ok: false, error: { code: 'search_unavailable' } };
      if (controller.signal.aborted) return;
      if (!result || !result.ok) {
        post('search-result', { requestId, ok: false, error: String(result?.error?.code ?? 'search_failed').slice(0, 80) });
        return;
      }
      const byId = ctx.sessions.list.getSnapshot().byId ?? {};
      const items = (Array.isArray(result.value?.items) ? result.value.items : [])
        .filter((/** @type {any} */ item) => validId(item?.sessionId))
        .slice(0, 20)
        .map((/** @type {any} */ item) => ({
          sessionId: item.sessionId,
          snippet: String(item.snippet ?? '').slice(0, 240),
          title: String(byId[item.sessionId]?.displayTitle ?? byId[item.sessionId]?.title ?? '').slice(0, 200),
        }));
      post('search-result', { requestId, ok: true, items, hasMore: result.value?.hasMore === true });
    } catch {
      if (!controller.signal.aborted) post('search-result', { requestId, ok: false, error: 'search_failed' });
    } finally {
      if (searches.get(requestId) === controller) searches.delete(requestId);
    }
  }

  /**
   * What the shell may put into the frame besides navigation, validated here
   * once so no body has to. Each returns the payload to deliver, or null to
   * drop the message.
   */
  const INBOUND = {
    /** @param {any} data */
    'source-citations-result'(data) {
      if (typeof data.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.requestId)) return null;
      return { requestId: data.requestId, ok: data.ok === true,
        items: (Array.isArray(data.items) ? data.items : []).filter((/** @type {any} */ item) => /^src_[a-f0-9]{32}$/.test(item?.sourceId)).slice(0, 20) };
    },
    /** @param {any} data */
    'source-scope-result'(data) {
      if (typeof data.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.requestId)) return null;
      return { requestId: data.requestId, ok: data.ok === true, sessionId: validId(data.sessionId) ? data.sessionId : null,
        originReference: (data.originReference?.kind === 'frontier-event' || data.originReference?.kind === 'frontier-item') && /^[a-z0-9]{12,32}$/.test(data.originReference.id) && typeof data.originReference.title === 'string' ? { kind: data.originReference.kind, id: data.originReference.id, title: data.originReference.title.slice(0, 300) } : null,
        sourceScopeMode: data.sourceScopeMode === 'selected' ? 'selected' : 'project',
        sourceIds: (Array.isArray(data.sourceIds) ? data.sourceIds : []).filter((/** @type {unknown} */ id) => typeof id === 'string' && /^src_[a-f0-9]{32}$/.test(id)).slice(0, 50) };
    },
    /** @param {any} data */
    theme(data) {
      const preference = ['light', 'dark', 'system'].includes(data.preference) ? data.preference : null;
      const resolved = ['light', 'dark'].includes(data.resolved) ? data.resolved : null;
      return preference && resolved ? { preference, resolved } : null;
    },
    /** @param {any} data */
    'run-state'(data) {
      if (data.runId !== null && !validId(data.runId)) return null;
      // Bounded: this is another origin's payload, rendered by React only
      // (never as markup), and a runaway one must not stall the page.
      let size = 0;
      try { size = JSON.stringify(data).length; } catch { return null; }
      if (size > 512_000) return null;
      const { type: _type, version: _version, frameId: _frameId, projectId: _projectId, seq: _seq, ...rest } = data;
      return rest;
    },
    /**
     * The claims and sources behind the bound run's report, read by the shell
     * from the delivered evidence matrix. Large and rare, so it travels apart
     * from the run state that changes every few seconds.
     * @param {any} data
     */
    evidence(data) {
      if (data.runId !== null && !validId(data.runId)) return null;
      let size = 0;
      try { size = JSON.stringify(data).length; } catch { return null; }
      if (size > 1_000_000) return null;
      const { type: _type, version: _version, frameId: _frameId, projectId: _projectId, seq: _seq, ...rest } = data;
      return rest;
    },
    /**
     * Which research tool this conversation runs, as the control plane holds
     * it. The frame shows it and offers the way out of it; the binding itself
     * is the control plane's, so a page that lies about it changes nothing.
     * @param {any} data
     */
    capability(data) {
      const id = typeof data.capabilityId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(data.capabilityId) ? data.capabilityId : null;
      // `unknown`: the shell could not read which tool the conversation runs (UX-8); the frame must not offer a picker for it.
      return { capabilityId: id, sessionId: validId(data.sessionId) ? data.sessionId : null, ...(data.unknown === true ? { unknown: true } : {}) };
    },
    /**
     * What came of a stop the person asked for (UX-15): `ok`, or `reason: 'finished'` for a run already over; anything else is
     * a failure the frame says and gives the button back for.
     * @param {any} data
     */
    'stop-run-result'(data) {
      return { ok: data.ok === true, ...(data.reason === 'finished' ? { reason: 'finished' } : {}) };
    },
    /**
     * The reply checks of the open conversation (L1), polled by the shell from
     * the control plane: one per checked answer, keyed by the closing
     * message's sequence. Every field is rebuilt from a closed shape — this is
     * another origin's payload — and a link is kept only when it is https.
     * `evidence` is the source's own words the reviewer rested a verdict on
     * (verbatim, and checked against the source by the control plane).
     * @param {any} data
     */
    'reply-check'(data) {
      if (!validId(data.sessionId)) return null;
      const verdictWords = ['supported', 'partial', 'unsupported', 'unresolvable', 'uncertain'];
      const statuses = ['queued', 'running', 'done', 'failed'];
      const text = (/** @type {unknown} */ value, /** @type {number} */ max) => String(value ?? '').slice(0, max);
      const checks = (Array.isArray(data.checks) ? data.checks : []).slice(0, 100)
        .filter((/** @type {any} */ check) => check && typeof check === 'object' && (check.turnSeq === null || Number.isInteger(check.turnSeq)))
        .map((/** @type {any} */ check) => ({
          turnSeq: check.turnSeq,
          status: statuses.includes(check.status) ? check.status : 'done',
          verdicts: (Array.isArray(check.verdicts) ? check.verdicts : []).slice(0, 40).map((/** @type {any} */ verdict) => ({
            sentence: text(verdict?.sentence, 400),
            verdict: verdictWords.includes(verdict?.verdict) ? verdict.verdict : 'uncertain',
            reason: text(verdict?.reason, 400),
            evidence: text(verdict?.evidence, 600),
            safety: ['none', 'consistent', 'contradicted'].includes(verdict?.safety) ? verdict.safety : 'none',
            source: verdict?.source && typeof verdict.source === 'object' ? {
              number: Number.isInteger(verdict.source.number) ? verdict.source.number : null,
              title: text(verdict.source.title, 240),
              url: /^https:\/\/[^\s]{1,500}$/.test(String(verdict.source.url ?? '')) ? String(verdict.source.url) : '',
            } : null,
          })),
          cautions: (Array.isArray(check.cautions) ? check.cautions : []).slice(0, 10).map((/** @type {any} */ caution) => ({
            title: text(caution?.title, 120),
            message: text(caution?.message, 600),
          })),
        }));
      return { sessionId: data.sessionId, checks };
    },
    /**
     * 循证 GEO's options for the conversation on screen: the project's
     * coverage window and engines (with `controls` when there is a GEO project
     * to write them to), the engines on offer with their names, and the
     * single-step starters. Rebuilt from a closed shape; `clear` drops them.
     * @param {any} data
     */
    geo(data) {
      if (data.clear === true) return { sessionId: validId(data.sessionId) ? data.sessionId : null, starters: null };
      const engineId = (/** @type {unknown} */ value) => typeof value === 'string' && /^[a-z0-9-]{1,32}$/.test(value);
      const text = (/** @type {unknown} */ value, /** @type {number} */ max) => String(value ?? '').slice(0, max);
      const days = (/** @type {unknown} */ value) => Number.isInteger(value) && Number(value) > 0 && Number(value) <= 730;
      const offered = (Array.isArray(data.offered) ? data.offered : []).slice(0, 12)
        .filter((/** @type {any} */ engine) => engine && engineId(engine.id) && typeof engine.name === 'string' && engine.name)
        .map((/** @type {any} */ engine) => ({ id: engine.id, name: text(engine.name, 24) }));
      const offeredIds = offered.map((/** @type {{ id: string }} */ engine) => engine.id);
      return {
        sessionId: validId(data.sessionId) ? data.sessionId : null,
        controls: data.controls === true,
        coverageDays: days(data.coverageDays) ? data.coverageDays : null,
        coverageOptions: (Array.isArray(data.coverageOptions) ? data.coverageOptions : []).filter(days).slice(0, 8),
        engines: (Array.isArray(data.engines) ? data.engines : []).filter((/** @type {unknown} */ id) => engineId(id) && offeredIds.includes(id)).slice(0, 12),
        offered,
        ...(typeof data.unavailable === 'string' && data.unavailable ? { unavailable: text(data.unavailable, 300) } : {}),
        starters: (Array.isArray(data.starters) ? data.starters : []).slice(0, 8)
          .filter((/** @type {any} */ starter) => starter && typeof starter.label === 'string' && starter.label && typeof starter.draft === 'string' && starter.draft)
          .map((/** @type {any} */ starter) => ({ label: text(starter.label, 24), draft: text(starter.draft, 400), ...(typeof starter.requirement === 'string' && starter.requirement ? { requirement: text(starter.requirement, 500) } : {}), ...(typeof starter.minimumFields === 'string' && starter.minimumFields ? { minimumFields: text(starter.minimumFields, 800) } : {}), ...(typeof starter.inputLabel === 'string' && starter.inputLabel ? { inputLabel: text(starter.inputLabel, 80) } : {}) })),
      };
    },
    /**
     * 虚拟临床研究's options for the conversation on screen: where the study starts
     * (起点) and what its results are for (预期用途), each with the choices on
     * offer and their words, and the single-task starters. `controls` is true
     * when the shell found the study this conversation belongs to; `canSetUse`
     * when the reader may change its intended use (the lead's). Rebuilt from a
     * closed shape; `clear` drops them.
     * @param {any} data
     */
    vcr(data) {
      if (data.clear === true) return { sessionId: validId(data.sessionId) ? data.sessionId : null, starters: null };
      const key = (/** @type {unknown} */ value) => typeof value === 'string' && /^[a-z][a-z_]{0,31}$/.test(value);
      const text = (/** @type {unknown} */ value, /** @type {number} */ max) => String(value ?? '').slice(0, max);
      const choices = (/** @type {unknown} */ list, /** @type {number} */ limit) => (Array.isArray(list) ? list : []).slice(0, limit)
        .filter((/** @type {any} */ choice) => choice && key(choice.id) && typeof choice.label === 'string' && choice.label)
        .map((/** @type {any} */ choice) => ({ id: choice.id, label: text(choice.label, 16) }));
      const startOptions = choices(data.startOptions, 8);
      const useOptions = choices(data.useOptions, 6);
      return {
        sessionId: validId(data.sessionId) ? data.sessionId : null,
        controls: data.controls === true,
        canSetUse: data.canSetUse === true,
        start: startOptions.some((/** @type {{ id: string }} */ choice) => choice.id === data.start) ? data.start : null,
        startOptions,
        intendedUse: useOptions.some((/** @type {{ id: string }} */ choice) => choice.id === data.intendedUse) ? data.intendedUse : null,
        useOptions,
        starters: (Array.isArray(data.starters) ? data.starters : []).slice(0, 8)
          .filter((/** @type {any} */ starter) => starter && typeof starter.label === 'string' && starter.label && typeof starter.draft === 'string' && starter.draft)
          .map((/** @type {any} */ starter) => ({ label: text(starter.label, 24), draft: text(starter.draft, 400), ...(typeof starter.requirement === 'string' && starter.requirement ? { requirement: text(starter.requirement, 500) } : {}), ...(typeof starter.minimumFields === 'string' && starter.minimumFields ? { minimumFields: text(starter.minimumFields, 800) } : {}), ...(typeof starter.inputLabel === 'string' && starter.inputLabel ? { inputLabel: text(starter.inputLabel, 80) } : {}) })),
      };
    },
    /** @param {any} data */
    'kb-result'(data) {
      if (typeof data.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.requestId)) return null;
      const items = (Array.isArray(data.items) ? data.items : []).slice(0, 50)
        .filter((/** @type {any} */ item) => item && typeof item.id === 'string' && /^src_[A-Za-z0-9_-]{1,120}$/.test(item.id))
        .map((/** @type {any} */ item) => ({
          id: item.id,
          title: String(item.title ?? '').slice(0, 300),
          detail: String(item.detail ?? '').slice(0, 300),
        }));
      return { requestId: data.requestId, ok: data.ok !== false, items };
    },
  };

  /** @param {any} event */
  function message(event) {
    if (disposed || event.source !== parent || event.origin !== frame.shellOrigin) return;
    const data = event.data;
    if (!data || data.version !== 1
      || data.frameId !== frame.frameId || data.projectId !== frame.projectId
      || !Number.isSafeInteger(data.seq) || data.seq <= incoming) return;
    if (data.type === 'evimed.runtime-ui.resume') {
      incoming = data.seq;
      // Cookie renewal need not replace the carrier generation. Retry only
      // the readiness read, preserving native input and pending navigation.
      if (!ready) { resumeRequested = true; void establish(); }
      return;
    }
    const kind = typeof data.type === 'string' && data.type.startsWith('evimed.runtime-ui.') ? data.type.slice('evimed.runtime-ui.'.length) : '';
    if (kind === 'search') {
      if (typeof data.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.requestId)
        || typeof data.query !== 'string' || !data.query.trim() || data.query.length > 200) return;
      incoming = data.seq;
      void search(data.requestId, data.query.trim());
      return;
    }
    if (Object.hasOwn(INBOUND, kind)) {
      const payload = INBOUND[/** @type {'theme' | 'run-state' | 'evidence' | 'kb-result'} */ (kind)](data);
      if (!payload) return;
      incoming = data.seq;
      hub?.deliver(kind, payload);
      return;
    }
    if (data.type !== 'evimed.runtime-ui.navigate'
      || typeof data.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(data.requestId)) return;
    const intent = data.intent;
    if (!intent || !['create', 'open'].includes(intent.kind)
      || typeof intent.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(intent.sessionId)
      || (intent.panel !== undefined && intent.panel !== SCHEDULED_TASKS_PANEL)
      || (intent.draft !== undefined && (typeof intent.draft !== 'string' || intent.draft.length > 100_000))) return;
    // Knowledge-base sources the conversation is opened with: ids and titles,
    // rebuilt from a closed shape (this is another origin's payload).
    if (intent.references !== undefined) {
      if (!Array.isArray(intent.references) || intent.references.length > 50
        || intent.references.some((/** @type {any} */ reference) => !reference || typeof reference.id !== 'string'
          || !/^src_[A-Za-z0-9_-]{1,120}$/.test(reference.id) || typeof reference.title !== 'string')) return;
      intent.references = intent.references.map((/** @type {any} */ reference) => ({ id: reference.id, title: reference.title.slice(0, 300) }));
    }
    if (intent.restoreDraft !== undefined && typeof intent.restoreDraft !== 'boolean') return;
    if (intent.vcrReference && (typeof intent.vcrReference !== 'object' || JSON.stringify(intent.vcrReference).length > 4096 || typeof intent.draft !== 'string' || !intent.draft)) return;
    if (intent.resultRevision && (typeof intent.resultRevision.referenceId !== 'string'
      || !/^rr_[a-f0-9]{64}$/.test(intent.resultRevision.referenceId))) return;
    if (intent.geoPlanContext && (Object.keys(intent.geoPlanContext).length !== 1 || !/^gpc_[a-f0-9]{64}$/.test(intent.geoPlanContext.referenceId))) return;
    incoming = data.seq;
    const signature = JSON.stringify([intent.kind, intent.sessionId, intent.panel ?? null, intent.draft ?? null, intent.restoreDraft === true, intent.vcrReference ?? null, intent.resultRevision?.referenceId ?? null, intent.geoPlanContext?.referenceId ?? null, (intent.references ?? []).map((/** @type {{ id: string }} */ reference) => reference.id)]);
    const existing = requests.get(data.requestId);
    if (existing) {
      if (existing.signature !== signature) return;
      if (existing.ack) post('ack', existing.ack);
      else schedule({ requestId: data.requestId, intent, request: existing, seq: data.seq });
      return;
    }
    if (requests.size >= 128) { post('ack', { requestId: data.requestId, ok: false, error: 'NAVIGATION_CAPACITY' }); return; }
    const request = { signature, ack: undefined, queued: false };
    requests.set(data.requestId, request);
    latestNavigationRequest = data.requestId;
    schedule({ requestId: data.requestId, intent, request, seq: data.seq });
  }
  /**
   * What the shell's own navigation is called, from inside the frame.
   *
   * A closed vocabulary, not a path: the frame is third-party-composed code on
   * its own origin, and a destination it could spell freely would be a
   * redirect it could choose. The shell maps each name to a route and ignores
   * anything else.
   */
  const SHELL_DESTINATIONS = ['new-task', 'knowledge', 'memory', 'capabilities', 'account', 'geo', 'virtual-research', 'autopilot'];
  /** The tabs of a 循证 GEO project a `geo` destination may name; the project is the shell's to know. */
  const GEO_TABS = ['overview', 'evidence', 'journey', 'questions', 'diagnosis', 'sources', 'content', 'distribution', 'monitoring'];

  /**
   * The channel the frame bodies leave through.
   *
   * Placed on the global rather than posted directly by the bodies because this
   * bridge owns the sequence counter: the shell validates a strictly increasing
   * `seq` per frame, and a second sender with its own counter would have every
   * one of its messages dropped as a replay.
   */
  target.__EVIMED_SHELL__ = {
    /**
     * @param {string} destination one of `SHELL_DESTINATIONS`
     * @param {string} [draft] a brief to pre-fill the composer with. Only
     *   meaningful for `new-task`; the shell sends it back in as the
     *   navigation intent's draft. Bounded here as well as there, because this
     *   side runs third-party-composed code.
     * @param {{ tab?: string }} [options] for `geo`: which tab of the
     *   project to open (a report linking to 诊断); one of `GEO_TABS`.
     */
    navigate(destination, draft = undefined, options = {}) {
      if (typeof destination !== 'string' || !SHELL_DESTINATIONS.includes(destination)) return;
      if (draft !== undefined && (typeof draft !== 'string' || !draft || draft.length > 100_000)) return;
      const tab = destination === 'geo' && typeof options?.tab === 'string' && GEO_TABS.includes(options.tab) ? options.tab : undefined;
      post('shell-navigate', { destination, ...(draft === undefined ? {} : { draft }), ...(tab ? { tab } : {}) });
    },
  };

  /**
   * What a body may send the shell through the hub, validated at the one exit.
   * The shell validates again: it cannot trust this side any more than this
   * side trusts it.
   */
  /**
   * A delivered file as the shell is told of it: the run it came from and a path that climbs nowhere. The shell's reader
   * and its copy into the knowledge base both name a file this way, and neither may name anything else.
   * @param {any} fields
   */
  const deliveredFile = (fields) => {
    if (!validId(fields.runId) || typeof fields.path !== 'string' || !fields.path || fields.path.length > 1024
      || fields.path.startsWith('/') || fields.path.includes('\\')
      || fields.path.split('/').some((/** @type {string} */ part) => part === '..' || part === '.')) return null;
    return { runId: /** @type {string} */ (fields.runId), path: /** @type {string} */ (fields.path) };
  };
  const OUTBOUND = {
    /** @param {any} fields */
    'home-visibility'(fields) {
      return typeof fields.visible === 'boolean' ? { visible: fields.visible } : null;
    },
    /** @param {any} fields */
    'stop-run'(fields) {
      return validId(fields.runId) ? { runId: fields.runId } : null;
    },
    /** @param {any} fields */
    'capability-reread'(fields) {
      return validId(fields.sessionId) ? { sessionId: fields.sessionId } : null;
    },
    /** @param {any} fields */
    'source-citations'(fields) {
      if (typeof fields.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(fields.requestId)
        || !Array.isArray(fields.references) || fields.references.length > 20
        || fields.references.some((/** @type {any} */ ref) => !/^src_[a-f0-9]{32}$/.test(ref?.sourceId)
          || typeof ref.quote !== 'string' || ref.quote.length > 2000)) return null;
      return { requestId: fields.requestId, references: fields.references };
    },
    /** @param {any} fields */
    'open-event'(fields) {
      return /^[a-z0-9]{12,32}$/.test(fields?.eventId ?? '') ? { eventId: fields.eventId } : null;
    },
    /** @param {any} fields */
    'open-item'(fields) {
      return /^[a-z0-9]{12,32}$/.test(fields?.itemId ?? '') ? { itemId: fields.itemId } : null;
    },
    /**
     * A 虚拟临床研究 result a reply linked to: which study and which of its seven tabs, both from the closed shapes (a study id the
     * application puts in an address, a tab of the study page), and for the comparison tab which saved comparison it opens on. The shell
     * opens that page; the address is the shell's to spell, and nothing else this frame could name reaches it.
     * @param {any} fields
     */
    'open-vcr-result'(fields) {
      const tabs = ['overview', 'population', 'patients', 'comparator', 'trial', 'matching', 'data'];
      if (!(validId(fields?.studyId) && typeof fields?.tab === 'string' && tabs.includes(fields.tab))) return null;
      const object = fields.tab === 'comparator' && validId(fields.object) ? { object: fields.object } : {};
      return { studyId: fields.studyId, tab: fields.tab, ...object };
    },
    /** @param {any} fields */
    'open-source'(fields) {
      if (!/^src_[a-f0-9]{32}$/.test(fields.sourceId)) return null;
      return { sourceId: fields.sourceId,
        page: Number.isInteger(fields.page) && fields.page > 0 ? fields.page : null,
        start: Number.isSafeInteger(fields.start) && fields.start >= 0 ? fields.start : null,
        end: Number.isSafeInteger(fields.end) && fields.end > fields.start && fields.end - fields.start <= 2000 ? fields.end : null,
        sha: typeof fields.textSha256 === 'string' && /^[a-f0-9]{64}$/.test(fields.textSha256) ? fields.textSha256 : null };
    },
    /** @param {any} fields */
    'source-scope'(fields) {
      if (fields.sourceScopeMode !== undefined && fields.sourceScopeMode !== 'project' && fields.sourceScopeMode !== 'selected') return null;
      if (!validId(fields.sessionId) || typeof fields.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(fields.requestId)
        || (fields.sourceIds !== undefined && (!Array.isArray(fields.sourceIds) || fields.sourceIds.length > 50
        || fields.sourceIds.some((/** @type {unknown} */ id) => typeof id !== 'string' || !/^src_[a-f0-9]{32}$/.test(id))))) return null;
      return { requestId: fields.requestId, sessionId: fields.sessionId,
        ...(fields.sourceScopeMode === 'selected' || fields.sourceScopeMode === 'project' ? { sourceScopeMode: fields.sourceScopeMode } : {}),
        ...(fields.sourceIds === undefined ? {} : { sourceIds: [...new Set(fields.sourceIds)] }) };
    },
    /** @param {any} fields */
    'open-artifact'(fields) {
      const file = deliveredFile(fields);
      if (!file) return null;
      const anchor = typeof fields.anchor === 'string' && /^[A-Za-z0-9_.:=-]{1,120}$/.test(fields.anchor) ? fields.anchor : undefined;
      return { ...file, ...(anchor ? { anchor } : {}) };
    },
    /**
     * 「存入知识库」 on a delivered file's card: which file of which run. The shell copies it into the project's own
     * knowledge base through the control plane's guarded read; the destination is never named from here.
     * @param {any} fields
     */
    'save-to-knowledge-base'(fields) {
      return deliveredFile(fields);
    },
    /** @param {any} fields */
    'kb-query'(fields) {
      if (typeof fields.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(fields.requestId)) return null;
      return { requestId: fields.requestId, query: String(fields.query ?? '').slice(0, 200) };
    },
    /**
     * The tool chip's × and `/工具`: which research tool this conversation
     * should run (or none), with the draft that travels with a rebinding. Was
     * missing from this list until 2026-09-25, so both were dropped here and
     * never reached the shell.
     * @param {any} fields
     */
    'bind-capability'(fields) {
      const capabilityId = fields.capabilityId === null ? null
        : typeof fields.capabilityId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(fields.capabilityId) ? fields.capabilityId : undefined;
      if (capabilityId === undefined) return null;
      const draft = typeof fields.draft === 'string' && fields.draft.length <= 100_000 ? fields.draft : '';
      return { capabilityId, sessionId: validId(fields.sessionId) ? fields.sessionId : null, draft };
    },
    /**
     * A 循证 GEO option the reader changed beside the chip: the coverage
     * window in days, or the engines. The shell writes it to the project.
     * @param {any} fields
     */
    'geo-options'(fields) {
      const payload = /** @type {{ sessionId: string | null, coverageDays?: number, engines?: string[] }} */ ({ sessionId: validId(fields.sessionId) ? fields.sessionId : null });
      if (Number.isInteger(fields.coverageDays) && fields.coverageDays > 0 && fields.coverageDays <= 730) payload.coverageDays = fields.coverageDays;
      if (Array.isArray(fields.engines)) {
        const engines = fields.engines.filter((/** @type {unknown} */ id) => typeof id === 'string' && /^[a-z0-9-]{1,32}$/.test(id)).slice(0, 12);
        if (engines.length) payload.engines = engines;
      }
      return payload.coverageDays === undefined && payload.engines === undefined ? null : payload;
    },
    /**
     * A 虚拟临床研究 option the reader changed beside the chip: where the study
     * starts, or what its results are for. The shell writes it to the study.
     * @param {any} fields
     */
    'vcr-options'(fields) {
      const key = (/** @type {unknown} */ value) => typeof value === 'string' && /^[a-z][a-z_]{0,31}$/.test(value);
      const payload = /** @type {{ sessionId: string | null, start?: string, intendedUse?: string }} */ ({ sessionId: validId(fields.sessionId) ? fields.sessionId : null });
      if (key(fields.start)) payload.start = fields.start;
      if (key(fields.intendedUse)) payload.intendedUse = fields.intendedUse;
      return payload.start === undefined && payload.intendedUse === undefined ? null : payload;
    },
  };
  const detachHub = hub?.attach((/** @type {string} */ type, /** @type {any} */ fields) => {
    if (!Object.hasOwn(OUTBOUND, type)) return;
    const payload = OUTBOUND[/** @type {'open-artifact' | 'open-vcr-result' | 'save-to-knowledge-base' | 'kb-query' | 'bind-capability' | 'geo-options' | 'vcr-options'} */ (type)](fields ?? {});
    if (payload) post(type, payload);
  });

  /**
   * The shell's two shortcuts, forwarded while focus is in this document
   * (2026-09-16 review, U8). The frame is another origin, so with focus here
   * the shell's own window listeners never hear a key — and the first click on
   * the chat page puts focus here. A closed set, and only keys the kernel left
   * unhandled: a key the application used for itself stays its own, and `?`
   * typed into a field is text.
   * @param {any} event
   */
  function keydown(event) {
    if (!event || event.defaultPrevented || event.altKey) return;
    const key = String(event.key ?? '');
    const modifier = Boolean(event.metaKey || event.ctrlKey);
    let shortcut = null;
    // Ctrl K opened the shell's palette until 2026-09-22; with the palette gone
    // the key stays the kernel's own.
    if (modifier && !event.shiftKey && key.toLowerCase() === 'b') shortcut = 'sidebar';
    else if (!modifier && key === '?') {
      const element = event.target;
      if (element && (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable)) return;
      shortcut = 'shortcuts';
    }
    if (!shortcut) return;
    event.preventDefault();
    post('shell-shortcut', { shortcut });
  }

  target.addEventListener('message', message);
  target.addEventListener('keydown', keydown);
  const unsubscribe = ctx.sessions.list.subscribe(sessionChanged);
  scopedStartup?.onFailure?.(() => { if (!disposed) { unavailable(); post('error', { error: 'NATIVE_NOT_READY' }); } });
  openScopedStartup();
  const unsubscribeGeneration = ctx.connection.generation.subscribe(() => { void establish(); });
  // Said at once, before the kernel's session list is read: the shell answers
  // with its theme, which is the difference between the first paint following
  // the reader's choice and following the deployment default until `ready`.
  post('booted');
  const boot = ctx.loader?.await?.() ?? Promise.resolve();
  void boot.then(() => establish(), () => post('error', { error: 'NATIVE_NOT_READY' }));
  ctx.effect(() => () => {
    disposed = true; ready = false;
    target.removeEventListener('message', message); target.removeEventListener('keydown', keydown);
    unsubscribe(); unsubscribeGeneration();
    detachHub?.();
    for (const controller of searches.values()) controller.abort();
    searches.clear();
    pendingNavigation = undefined;
    if (target.__EVIMED_SHELL__) delete target.__EVIMED_SHELL__;
    requests.clear(); target.__EVIMED_RESULT_REVISION__?.clear(); target.__EVIMED_GEO_PLAN__?.clear(); target.__EVIMED_VCR_SELECTION__?.clear(); target.__DSH_TRANSPORT__?.dispose?.();
  }, 'evimed.runtime-ui.bridge');
}

/** The body as the socket's build composes it. */
export const BODY = Object.freeze({ name: 'bridge', inject, parts: Object.freeze([mainViewSession, apply]) });
