/**
 * The kernel client's slot contracts this frame layer occupies, and the
 * services it reaches, as the pinned client declares them.
 *
 * Transcribed from the `.d.ts` and the registration calls of the browser
 * client (the packages the production runtime image serves), not inferred
 * from names — first at 0.1.5-rc.2, re-read at 0.1.7-rc.2 (every slot below is
 * declared by the same package with the same kind; `conversation.hero.agentPreset`
 * widened to `session-maybe`, the chat node and tool-view slots gained hooks), and
 * again at 0.2.0-rc.2 (2026-10-14: every line of the client bundles that names one of
 * these slots is the same text as at 0.1.7-rc.2, and the one registration the new
 * kernel adds on a slot we occupy is `ui-user-questions`' `question-reply` chat node
 * kind, which is a new kind and not a takeover of one listed below), and at 0.2.1-rc.2
 * (2026-10-17: compared line by line with the 0.2.0-rc.2 bundles of ui-layout,
 * ui-conversation, ui-chat, ui-sidebar, ui-tool, ui-sidebar-right and ui-renderer;
 * every slot is declared by the same package with the same kind and scope, the chat
 * node kinds are the same fifteen, and the only changes are how `ui-chat` writes its
 * registrations — `conversation.chat.node` as a `children` declaration of its own
 * entry, `conversation.composer.dock` through a generator — not what they declare).
 * At 0.2.1-rc.5 (2026-11-01) the eight client packages whose bundles changed since rc.2 (ui-chat,
 * ui-conversation, ui-sidebar, ui-sidebar-right, ui-workspace, ui-agent-preset, ui-plugin-manager,
 * ui-settings-general) were diffed against the rc.2 bundles: not one line that names a slot below changed;
 * what the three added is three new list slots, `sidebar.panellist.actions`,
 * `conversation.session.header.views.actions` and `sidebar.right.tab.guide.actions`, which only the
 * kernel's `entry-customization` row (hidden by the hosted profile) occupies.
 * `dsh-client-connection`, which provides `connection`, now serves the browser
 * `lib/client.browser.js` through its `./client` export instead of `lib/client.js`. At 0.3.0-rc.4
 * (2026-12-18) every client package declaring or occupying a slot below was diffed against 0.3.0-rc.2:
 * all layout, conversation, chat, sidebar-right, documentpreview, renderer and model-selection bundles
 * are byte-identical, `ui-sidebar` changed only its build version string, and `ui-tool` changed only
 * `terminal-card-model.ts` (`shellCall`). The slot catalog added only `app-cast.overlay` and a CUA
 * `FirstUseNotice` entry on `conversation.composer`, both under disabled `ui-cua`/`cua-runtime` rows. Three rules of that registry decide whether an occupant
 * appears at all, and each has already cost this codebase a shipped no-op:
 *
 *  - A list slot takes `options.id`; a keyed slot takes `options.key`; a chain
 *    slot takes `options.select`. The registry refuses the wrong one with
 *    "requires options.id" — and the refusal, caught by a guard, read as an
 *    occupant that simply never rendered.
 *  - A single slot renders its LOWEST priority and refuses a second entry at an
 *    occupied priority. The kernel's own occupants sit at the default 0, so an
 *    occupant of ours goes below them. The same holds per key in a keyed slot:
 *    a second entry for a shipped key at the same priority is refused, so a
 *    takeover of a shipped key (the chat's `system-prompt` row) goes below too.
 *  - A slot is declared by the `register()` call of the entry that owns its
 *    parent seat. A composition row that is disabled declares nothing, and an
 *    occupant waiting on an undeclared slot waits forever, silently.
 *
 * `declaredBy` names the composition row whose registration declares the slot,
 * so a test can hold every occupied slot to a row the hosted composition
 * actually mounts (the row list is `deploy/runtime-dsh/dump-config.baseline.json`,
 * minus what the control plane's profile patch disables).
 *
 * One correction to earlier notes, read off the pinned code rather than
 * repeated: `conversation.hero.agentPreset` is declared by `ui-conversation`'s
 * own `main.conversation` entry, not by `ui-agent-preset`, which only occupies
 * it. It looked undeclared because it renders inside the hero's workspace row,
 * which the hosted stylesheet used to hide whole.
 *
 * Data only: the build inlines this table into the browser bundle, because the
 * serialized frame bodies may import nothing.
 *
 * @module @evimed/harness-port/runtime-ui-slots
 */

/** The kernel client version these contracts were read from. */
export const RUNTIME_UI_KERNEL_PIN = '0.3.0-rc.4';

/** Public keyed body/title cell registered by the pinned sidebar-browser client. */
export const RUNTIME_UI_NATIVE_BROWSER_KEY = '@deepseek-ai/dsh-client-ui-sidebar-browser';

/**
 * The chat node kinds `ui-chat` registers (`registerChatNodeRenderers`). A
 * key in this list is a takeover, not an addition.
 */
const CHAT_NODE_KINDS = Object.freeze([
  'user', 'steering', 'context', 'system-prompt', 'assistant-step', 'command', 'manual-compaction',
  'compaction', 'model-retry', 'turn-error', 'turn-max-tokens', 'turn-process', 'turn-tail', 'turn-trigger', 'unknown',
]);

/**
 * The tool names the shipped composition already renders with a keyed view
 * (`ui-tool`'s own rows, `ui-skill`, `ui-deliverables`, `ui-cordis`,
 * `ui-user-questions`). None of ours is among them; the list exists so a
 * future takeover is made deliberately, below the shipped entry.
 */
const SHIPPED_TOOL_VIEW_KEYS = Object.freeze([
  'ask_user_question', 'bash', 'cordis_define', 'cordis_inspect_list', 'cordis_inspect_query', 'cordis_inspect_self',
  'cordis_run', 'cordis_stop', 'cordis_undefine', 'create_goal', 'edit', 'get_goal', 'glob', 'grep', 'interrupt_agent',
  'job_kill', 'job_list', 'job_output', 'list_agents', 'list_subagent_models', 'lsp', 'present', 'ralph', 'read',
  'read_image', 'schedule_create', 'schedule_delete', 'schedule_list', 'schedule_update', 'send_message',
  'session_event_read', 'session_event_search', 'session_event_trace', 'session_search', 'session_trace', 'skill',
  'spawn_teammate', 'subagent', 'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  'terminal_close', 'terminal_list', 'terminal_open', 'terminal_read', 'terminal_signal', 'todo_write',
  'update_goal', 'wait_agent', 'web_fetch', 'web_search', 'workflow', 'write',
]);

/**
 * @typedef {object} RuntimeUiSlotContract
 * @property {'single'|'list'|'keyed'|'chain'} kind
 * @property {'root'|'session'|'session-maybe'} scope
 * @property {string} declaredBy the composition row whose registration declares it
 * @property {readonly string[]} [shippedKeys] keyed slots only: keys a shipped entry already holds
 */

/** @type {Readonly<Record<string, RuntimeUiSlotContract>>} */
export const RUNTIME_UI_SLOTS = Object.freeze({
  // The whole left column (ui-layout's AppFrame declares it).
  sidebar: Object.freeze({ kind: 'single', scope: 'root', declaredBy: 'ui-layout' }),
  // Declared by the left column's own entry, which stays registered under our
  // occupant — so these stay declared and are the fallback brand.
  'sidebar.brand.mark': Object.freeze({ kind: 'single', scope: 'root', declaredBy: 'ui-sidebar' }),
  'sidebar.brand.name': Object.freeze({ kind: 'single', scope: 'root', declaredBy: 'ui-sidebar' }),
  // The blank-session hero: `main.conversation`'s children table.
  'conversation.hero.brand.mark': Object.freeze({ kind: 'single', scope: 'root', declaredBy: 'ui-conversation' }),
  'conversation.hero.workspace': Object.freeze({ kind: 'single', scope: 'root', declaredBy: 'ui-conversation' }),
  'conversation.hero.agentPreset': Object.freeze({ kind: 'single', scope: 'session-maybe', declaredBy: 'ui-conversation' }),
  // The conversation's own view ring: one entry per tab, rendered one at a
  // time, with the tab strip in the session header. `ui-chat` holds `chat` at
  // order 0 and `ui-trajectory` holds `trajectory` (operator-only here), so an
  // entry of ours adds a tab beside them rather than replacing either. The
  // registration's `label` is read through the kernel's own label resolver and
  // may be a thunk, so it re-reads on a language change.
  'conversation.view': Object.freeze({ kind: 'list', scope: 'session', declaredBy: 'ui-conversation' }),
  // Above the composer card: `main.conversation`'s children table. Only the
  // conditional stalled-run notice sits here; it follows the composer's width.
  'conversation.input.dock': Object.freeze({ kind: 'list', scope: 'session', declaredBy: 'ui-conversation' }),
  // Below the composer card, one centred row: `ui-chat` holds the session
  // statistics there (`stats`, order 0), and the kernel draws its context ring
  // after the slot — both an operator's, hidden for a researcher by the shell
  // stylesheet. Nothing of ours sits there since E-17 (2026-10-08): the tool
  // chip moved into the toolbar (`conversation.input.left`), because this row
  // is 4 px from the window's edge. Declared by the composer bar's own
  // children table.
  'conversation.composer.dock': Object.freeze({ kind: 'list', scope: 'session', declaredBy: 'ui-conversation' }),
  // The composer: `conversation.composer.bar`'s children table.
  'conversation.composer.bar': Object.freeze({ kind: 'single', scope: 'session-maybe', declaredBy: 'ui-conversation' }),
  'conversation.input.left': Object.freeze({ kind: 'list', scope: 'session', declaredBy: 'ui-conversation' }),
  'conversation.input.attachments': Object.freeze({ kind: 'single', scope: 'session-maybe', declaredBy: 'ui-conversation' }),
  'conversation.input.right': Object.freeze({ kind: 'list', scope: 'session', declaredBy: 'ui-conversation' }),
  // The model and effort seat at the right end of the toolbar, after `conversation.input.right`: the same children table declares it and
  // renders it with the owner's `locked`. `ui-model-selection` occupies it at priority 0 with the kernel's `ModelSelect`, registered with
  // `locale: 'model'` and an `inject` that hands its occupant `{ available, directory, load, select }` -- the session's shared model
  // directory (a snapshot store: the session's `current` selection, the catalogue `groups` with each model's advertised `reasoning`, a
  // `pending` selection), a verb that refreshes the catalogue, and the call that sends `session.selectModel`. The kernel's own seat reads
  // 「deepseek-flash High」, the catalogue's model id and the adapter's English effort name, which no locale key reaches. When the row's
  // controls cannot share a line it sets `--dsh-composer-model-text-display` and `--dsh-composer-model-icon-display`, for an occupant's
  // compact form. A takeover must carry that `inject` (`kit.occupyOver`), or its props are empty.
  'conversation.input.model': Object.freeze({ kind: 'single', scope: 'session', declaredBy: 'ui-conversation' }),
  // The transcript: the `chat` view's children table. `assistant-step` is
  // taken over three times, each below the last — the reply check at -1, the
  // delivered files at -2, the source cards at -3 — and each draws the entry it
  // shadows first. The kernel registers that row with an `inject` (its
  // `usePresentation` hook), and the renderer hands a render the props of the
  // entry that wins, so each takeover is made over the shipped entry
  // (`kit.occupyOver`) and carries that `inject` with it (E-11).
  'conversation.chat.node': Object.freeze({ kind: 'keyed', scope: 'session', declaredBy: 'ui-chat', shippedKeys: CHAT_NODE_KINDS }),
  // One tool call's row: ui-tool's `tool-call` chat node declares it.
  'tool.call.toolview': Object.freeze({ kind: 'keyed', scope: 'session', declaredBy: 'ui-tool', shippedKeys: SHIPPED_TOOL_VIEW_KEYS }),
  // The document preview's header actions, one entry per action, beside the reload button: the kernel's `open-in-app` row held
  // the only occupant (a launcher on the serving machine, off here). The kernel hands each entry the file owner,
  // `{ sessionId, path, paneId, line? }`. Declared by the document preview's own `sidebar.right.pane.tab` entry.
  'sidebar.right.tab.document.actions': Object.freeze({ kind: 'list', scope: 'session', declaredBy: 'ui-sidebar-documentpreview' }),
  // The right sidebar's tab bodies and live titles.
  'sidebar.right.pane.tab': Object.freeze({ kind: 'keyed', scope: 'session', declaredBy: 'ui-sidebar-right' }),
  'sidebar.right.pane.tab.title': Object.freeze({ kind: 'keyed', scope: 'session', declaredBy: 'ui-sidebar-right' }),
});

/**
 * Services the frame bodies use beyond the slot registry and the locale
 * runtime, with the composition row that provides each and the client package
 * `dsh.client.inject` must name so the loader delivers it first.
 *
 * Reached through `ctx.inject` inside the body that needs it — never required
 * at plugin level: a required service that is absent parks the whole plugin,
 * the navigation bridge included, and one missing panel must not take the
 * conversation down with it.
 */
export const RUNTIME_UI_OPTIONAL_SERVICES = Object.freeze({
  theme: Object.freeze({ row: 'ui-theme', package: '@deepseek-ai/dsh-client-ui-theme' }),
  layout: Object.freeze({ row: 'ui-layout', package: '@deepseek-ai/dsh-client-ui-layout' }),
  sidebarRight: Object.freeze({ row: 'ui-sidebar-right', package: '@deepseek-ai/dsh-client-ui-sidebar-right' }),
  sidebarRightTabs: Object.freeze({ row: 'ui-sidebar-right', package: '@deepseek-ai/dsh-client-ui-sidebar-right' }),
  commandUi: Object.freeze({ row: 'ui-commands', package: '@deepseek-ai/dsh-client-ui-commands' }),
  inputTriggers: Object.freeze({ row: 'ui-input-trigger', package: '@deepseek-ai/dsh-client-ui-input-trigger' }),
  // The original-bytes save of the context menu's 「下载」 (`save(source, 'download')`: a browser download), and the Remote
  // namespaces its read goes through. The visible download of the document preview calls both.
  fileActions: Object.freeze({ row: 'ui-file-actions', package: '@deepseek-ai/dsh-client-ui-file-actions' }),
  remote: Object.freeze({ row: 'api-remotes', package: '@deepseek-ai/dsh-api-remotes' }),
  'remote.workspaceFiles': Object.freeze({ row: 'api-remotes', package: '@deepseek-ai/dsh-api-remotes' }),
});

/**
 * Services a body requires outright, with their providers. These are the ones
 * every hosted page already has; the navigation bridge cannot work without the
 * first five and the brand cannot without the last two. `uiWorkspace` joined
 * at 0.1.7, where opening a session moved to it from `sessions`; its row is
 * one the hosted profile can never disable (the sidebar, the conversation and
 * the chat inject it).
 */
export const RUNTIME_UI_REQUIRED_SERVICES = Object.freeze({
  sessions: Object.freeze({ row: 'session-controller', package: '@deepseek-ai/dsh-api-session-controller' }),
  conversation: Object.freeze({ row: 'ui-conversation', package: '@deepseek-ai/dsh-client-ui-conversation' }),
  connection: Object.freeze({ row: 'connection', package: '@deepseek-ai/dsh-client-connection' }),
  workspaces: Object.freeze({ row: 'workspace-controller', package: '@deepseek-ai/dsh-api-workspace-controller' }),
  uiWorkspace: Object.freeze({ row: 'ui-workspace', package: '@deepseek-ai/dsh-client-ui-workspace' }),
  slots: Object.freeze({ row: 'ui-renderer', package: '@deepseek-ai/dsh-client-ui-renderer' }),
  locale: Object.freeze({ row: 'locale', package: '@deepseek-ai/dsh-client-locale' }),
});
