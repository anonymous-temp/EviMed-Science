/**
 * What the kernel's own browser application may reach through the hosted
 * surface, and what it may not.
 *
 * The application is a single-user local product. It ships settings, model,
 * credential, workspace and preset panels because on a laptop the person
 * looking at them owns the machine. Hosted, the person looking at them owns
 * one project inside somebody else's deployment, and the runtime's home
 * directory is a writable volume — so a call it makes is a durable change to
 * the deployment, not a preference. Those panels are hidden in the profile,
 * but hiding a panel hides a button, not a method: the page is JavaScript the
 * browser can call anything from. This list is the part that holds.
 *
 * Derived from a live kernel rather than from a package grep. On 2026-09-04
 * this was probed against a running `@deepseek-ai/dsh@0.1.2-rc.1` booted from
 * the production runtime image, and every method named below answered
 * `gateway/arguments-invalid` or `ok` — that is, it exists and is reachable —
 * **except** the `cordis/` and `agentTeams/`
 * namespaces, which this composition does not export at all (`not found`).
 * Those two are kept as forward bans and are named here as not-yet-real, so
 * nobody later reads this list as uniformly load-bearing: a ban that matches
 * nothing protects nothing, and the way that stays invisible is by not being
 * written down. `settings/describe` is worth singling out — it answered `ok`,
 * so before this list a hosted page could read the deployment's own
 * configuration document. Since 2026-10-28 that read is forwarded again, but
 * only as a projection onto the chat's presentation (`RUNTIME_UI_SETTINGS_READ`).
 *
 * It is a deny list, not an allow list, and that is a deliberate,
 * time-boxed choice. Enumerating what the application legitimately calls means
 * observing it, and no such observation exists yet; an allow list written from
 * a package grep would refuse something real on the first day and read as the
 * product being broken. So the namespaces that can change the deployment are
 * closed now — those are enumerable, from the client packages that exist — and
 * every method that passes is named in the audit row, which is what turns the
 * allow half into observed data instead of a guess. `docs/` records the flip.
 *
 * @module @evimed/domain/runtime-ui-surface
 */

/**
 * Native follow snapshots can contain complete tool results (17 MiB observed
 * with 2,900 records). One finite UTF-8 budget covers response frames and
 * pending delivery on both sides of the bridge; request limits stay separate.
 */
export const RUNTIME_UI_MUX_RESPONSE_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Namespaces no hosted browser may enter, whatever the method.
 *
 * Each one is a durable change to the deployment or a way out of the project:
 *
 * - `settings`   the runtime's own configuration document (one read is
 *                forwarded narrowed to the chat's presentation:
 *                `RUNTIME_UI_SETTINGS_READ`; every write stays here)
 * - `credentials`model provider keys — hosted runtimes hold none, and this is
 *                how they would start to
 * - `llm`        provider discovery and configuration; the model a run uses is
 *                certified by the model gateway, not chosen in a page
 * - `directoryPicker` the container's filesystem outside the workspace
 * - `goals`      cross-day scheduling the control plane does not know about
 * - `agentTeams` an execution topology outside the run ledger
 * - `cordis`     dynamic plugin load and retract: arbitrary code into a
 *                running kernel
 * - `messageFeedback` the upstream feedback channel; nothing about a hosted
 *                run leaves this deployment except through the gateways
 *
 * `workspaceFiles` is not here: the kernel's file tree and previews read
 * through it, and the proxy holds its paths to the workspace instead
 * (`runtimeUiWorkspacePathRefusal`).
 */
export const RUNTIME_UI_DENIED_NAMESPACES = Object.freeze([
  "evimedPlugins",
  "settings",
  "credentials",
  "llm",
  "directoryPicker",
  "dynamicCordisRunner",
  "goals",
  "agentTeams",
  // The browser has no authority to change MCP servers, start a child turn,
  // interrupt an arbitrary child by id or discover direct web providers.
  // DSH 0.3 host, connector, sharing and background services.
  "appCast",
  "connectorAccounts",
  "connectors",
  "desktopFiles",
  "deviceHub",
  "execHostOption",
  "frameForwarding",
  "officePreview",
  "pluginEvents",
  "readAloud",
  "remoteConnection",
  "sessionAutoResume",
  "sessionStatus",
  "cuaAccess",
  "deepseekChatImport",
  "mcpManager",
  "subagents",
  "web",
  // Not exported by the composition the hosted image runs: on 2026-09-04,
  // against a running kernel at 0.1.2-rc.1, every `cordis/*` and
  // `agentTeams/*` name answered `not found`. Kept because both are upstream
  // features that a later
  // composition could mount, and a ban that arrives with the feature is worth
  // more than one written after it ships.
  "cordis",
  "messageFeedback",
  // `sessionFeedback` arrived in 0.1.5 with `fileUploads` and `workspaceFiles`,
  // reachable before anyone had an opinion about it, because this is a deny
  // list and silence is consent. It is `messageFeedback` renamed for the
  // session scope -- the same upstream channel, banned for the same reason.
  //
  // `workspaceFiles` stood beside it until 2026-09-22. It is what the
  // kernel's own file tree and document previews read through, and refusing
  // it wholesale is what took the preview away (「预览也没了」). Its `list`
  // confines the path to the workspace; `read`, `readAll`, `readBytes`,
  // `stat` and `readRelated` resolve it with the workspace as cwd and never
  // confine it ("files outside it are allowed", upstream's own words). So the
  // namespace is open and those five methods are held to the workspace by
  // the proxy instead (`runtimeUiWorkspacePathRefusal`) -- the same shape as
  // the upload route, whose size the proxy holds.
  //
  // `fileUploads` was the third until 2026-09-22 and is the composer's
  // paperclip: a file attached to a message. It writes nowhere a browser can
  // name -- the bytes go to the attachment store under `DSH_HOME` (the
  // project's own data volume, so they count against its quota and leave with
  // it), content-addressed, and the message carries the reference -- which is
  // the ledger a chat attachment needs. The knowledge base stays the intake for
  // material a whole project should cite. Refusing it left the one surface
  // where researchers type with no way to hand over a file (2026-09-22,
  // 「文件上传不了」). The raw route's size is held by the proxy
  // (`maxFileBytes`), not here.
  "sessionFeedback",
  // Arrived in 0.1.7, each a way out of the project or into the deployment:
  //
  // - `terminal`  a PTY in the kernel's process that the page types into,
  //               outside the agent's sandbox and as the runtime's own user
  // - `pluginManager` / `pluginRegistryProbe`  installing, removing and
  //               switching bundles in a running kernel, and probing registries
  // - `account`   signing the kernel into a DeepSeek account (an OAuth flow
  //               and a stored provider credential); runtimes hold none
  // - `speech`    experimental voice input that ships audio to a recognizer
  // - `permissionPresets` the permission table behind the access-mode chip,
  //               which the hosted page does not show
  //
  // The socket's bundle also disables the rows behind the first three, so on a
  // hosted runtime most of these are not exported at all; the bans are what
  // hold if a later composition mounts them again.
  "terminal",
  "pluginManager",
  "pluginRegistryProbe",
  "account",
  "speech",
  "permissionPresets",
  // Arrived in 0.2.0, classified the day the pin moved rather than found open later
  // (`scripts/ops/verify-harness-seams.mjs` reports a shipped method nobody classified):
  //
  // - `productAnalytics`  the page's usage reporter and its policy watch; the host half
  //               sends to DeepSeek's collector, and both rows are disabled by value in
  //               the composition, so nothing of it is exported on a hosted runtime
  // - `pluginInventory`   the read-only snapshot of every mounted plugin and each
  //               preset's flattened rows (with their `!!js` disable expressions): only
  //               names of environment variables, never values, but a deployment's own
  //               composition is not a browser's to read. It was open since 0.1.7: the
  //               hidden panel behind it was paired with our own `evimedPlugins`
  //               namespace, which is not the one that panel's client calls.
  //
  // `userQuestions` is deliberately not here: `answer` and `attachWait` are what the
  // kernel's own page uses to answer a question after the turn moved on (ask-user's
  // timed mode, off in this deployment), and `watchTimeout` / `holdTimeout` (added in
  // 0.3.0) observe and permanently disable the auto-reject deadline on a blocking
  // question that carries `timeout.id` (used by CUA first-use notices; CUA is disabled
  // here, and hosted `ask_user_question` sets no blocking timeout). Keeping the
  // namespace open for owner frames lets the browser card handle any future blocking
  // deadline while delegated/shared GEO frames stay closed in `NativeUiScope` (matching
  // upstream `dsh-experimental-liveshare`, which classifies both as `owner-only`). The
  // seam manifest lists all four methods under `wire.denied` because the control plane's
  // own adapter never calls them (it answers through `$events/result`); that list is
  // the adapter's, not this proxy's.
  "productAnalytics",
  "pluginInventory",
  // Arrived in 0.2.1, classified the day the pin moved:
  //
  // - `pluginMarket`    searching plugin indexes and editing which indexes a kernel trusts:
  //               the first step of installing downloaded code into a running kernel,
  //               which a hosted runtime never does (its plugin manager row is disabled)
  // - `cotTranslation`  translating the model's reasoning with another model call; the
  //               experimental bundle that serves it is not in this composition, so
  //               nothing answers today, and a call that spends model budget outside a
  //               run is not a browser's to make when a later composition mounts it
  //
  // `remoteAccess` is deliberately not here: its one method (`follow`) is the read-only
  // snapshot of what this peer may call, which the session and workspace views inject to
  // decide what to draw. It narrows; refusing it would only leave the page guessing.
  "pluginMarket",
  "cotTranslation",
  // Arrived in 0.2.2, classified the day the pin moved. None of their rows is in this composition, so nothing answers today:
  //
  // - `forgePanel`       Git worktrees and pull requests on a forge, with a token of its own
  // - `liveshareShares`  publishing a session through a relay to people outside the deployment
  // - `pluginRecommendations`  an index of plugins to install, which a hosted runtime never does
  // - `actionCards`      cards that act for the person, from a plugin this composition does not mount
  //
  // `schedule` left this list the same day: the kernel's automation tasks are the product's scheduled tasks now, and what
  // a browser could do with them beyond its own project is held by `runtimeUiScheduleRefusal` below.
  "forgePanel",
  "liveshareShares",
  "pluginRecommendations",
  "actionCards",
]);

/** The two calls that can name where a task's conversations open. */
const SCHEDULE_TARGET_METHODS = new Set(["schedule/create", "schedule/edit"]);

/**
 * A scheduled task from the browser opens its conversations in this project and this composition, or not at all.
 *
 * Hidden knowledge: `schedule/create` and `schedule/edit` take `target.create.cwd` and `target.create.agentPreset` as given,
 * with nothing confining them, and the session they make runs there at the first delivery: the same hole as the
 * `working_directory` tool the composition leaves out, reached a day later. The model's tools cannot name either value (they
 * capture the calling session's), so this is the browser's half. Omitting both is always fine: the Host's defaults are the
 * project's workspace and the composition.
 *
 * @param {string | null | undefined} method
 * @param {unknown} payload the native RPC's payload on either transport (`{ args: { request } }`)
 * @param {string} workspaceRoot
 * @param {string} presetId the only agent preset a hosted session runs
 * @returns {string | null} why it is refused, or null
 */
export function runtimeUiScheduleRefusal(method, payload, workspaceRoot, presetId) {
  if (!method || !SCHEDULE_TARGET_METHODS.has(String(method))) return null;
  const request = /** @type {any} */ (payload)?.args?.request;
  if (!request || typeof request !== "object" || Array.isArray(request)) return "a scheduled-task call must carry its request";
  const target = method === "schedule/create" ? request.target : request.patch?.target;
  if (target === undefined) return null;
  if (!target || typeof target !== "object" || Array.isArray(target)) return "a task's destination must be an object";
  const create = target.create;
  if (create === undefined) return null;
  if (!create || typeof create !== "object" || Array.isArray(create)) return "a task's new-conversation settings must be an object";
  if (create.cwd !== undefined && !isRuntimeUiWorkspacePath(create.cwd, workspaceRoot)) return "a task's conversations open in this project's workspace";
  if (create.agentPreset !== undefined && create.agentPreset !== presetId) return "a task's conversations run this deployment's composition";
  return null;
}

/**
 * The file-reading methods whose `path` the kernel resolves against the
 * workspace but never confines to it. The proxy refuses a call whose path
 * would leave the workspace before it reaches the kernel; `list` confines
 * itself upstream and is held here too, so the rule reads the same for the
 * whole namespace.
 */
export const RUNTIME_UI_WORKSPACE_PATH_METHODS = Object.freeze([
  // 0.1.7's Office preview: it authorizes through `workspaceFiles` and reads
  // the file's bytes by the path it is given, so it is held the same way.
  "officeKit/render",
  "workspaceFiles/list",
  "workspaceFiles/read",
  "workspaceFiles/readAll",
  "workspaceFiles/readBytes",
  "workspaceFiles/readRelated",
  "workspaceFiles/stat",
]);

const workspacePathMethods = new Set(RUNTIME_UI_WORKSPACE_PATH_METHODS);

/** A path segment that would climb: `..`, in any of the spellings a resolver reads. */
const CLIMBING_SEGMENT = /^(?:\.\.|%2e%2e|%2e\.|\.%2e)$/i;

/**
 * Whether a path the browser named stays inside the workspace root the
 * runtime was started with.
 *
 * Absolute paths must be the root or under it; relative ones are resolved by
 * the kernel against that root, so they only have to avoid climbing. A
 * backslash is refused outright: no path in this container is spelt with
 * one, and a resolver that treated it as a separator would read a different
 * file from the one this checked.
 *
 * @param {unknown} value
 * @param {string} workspaceRoot an absolute path, as the runtime reports it
 * @param {{ relativeOnly?: boolean }} [options] `readRelated`'s second path is
 *   documented relative to the first, so an absolute one there is a disguise
 * @returns {boolean}
 */
export function isRuntimeUiWorkspacePath(value, workspaceRoot, { relativeOnly = false } = {}) {
  if (typeof value !== "string" || !value || value.length > 4096 || value.includes("\0") || value.includes("\\")) return false;
  const segments = value.split("/");
  if (segments.some((segment) => CLIMBING_SEGMENT.test(segment))) return false;
  if (!value.startsWith("/")) return true;
  if (relativeOnly) return false;
  const root = typeof workspaceRoot === "string" && workspaceRoot.startsWith("/") ? workspaceRoot.replace(/\/+$/, "") : "";
  if (!root) return false;
  return value === root || value.startsWith(`${root}/`);
}

/** Resolve a native preview asset relative to its containing file, within the same workspace.
 * @param {unknown} value @param {unknown} baseFile @param {string} workspaceRoot
 */
function isRuntimeUiRelatedWorkspacePath(value, baseFile, workspaceRoot) {
  if (!isRuntimeUiWorkspacePath(baseFile, workspaceRoot)
    || typeof value !== "string" || !value || value.length > 4096 || value.includes("\0") || value.includes("\\")) return false;
  if (value.startsWith("/")) return isRuntimeUiWorkspacePath(value, workspaceRoot);
  const root = typeof workspaceRoot === "string" && workspaceRoot.startsWith("/") ? workspaceRoot.replace(/\/+$/, "") : "";
  if (!root) return false;
  const base = /** @type {string} */ (baseFile);
  const parts = (base.startsWith("/") ? base : `${root}/${base}`).split("/").filter(part => part && part !== ".");
  parts.pop();
  const rootDepth = root.split("/").filter(Boolean).length;
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length <= rootDepth) return false;
      parts.pop();
    } else {
      if (CLIMBING_SEGMENT.test(part)) return false;
      parts.push(part);
    }
  }
  return isRuntimeUiWorkspacePath(`/${parts.join("/")}`, root);
}

/**
 * Why a workspace-file call must not be forwarded, or `null` when it may.
 *
 * `payload` is the native RPC's payload on either transport
 * (`{ args: { workspaceFileScopeId, path, ... } }`); a call that does not
 * carry its path in that shape is refused rather than guessed at.
 *
 * @param {string | null | undefined} method
 * @param {unknown} payload
 * @param {string} workspaceRoot
 * @returns {string | null}
 */
export function runtimeUiWorkspacePathRefusal(method, payload, workspaceRoot) {
  if (!method || !workspacePathMethods.has(String(method))) return null;
  const args = payload && typeof payload === "object" && !Array.isArray(payload) ? /** @type {any} */ (payload).args : null;
  if (!args || typeof args !== "object" || Array.isArray(args)) return "a workspace-file call must carry its arguments";
  if (method === "workspaceFiles/readBytes" && args.options !== undefined) {
    if (!args.options || typeof args.options !== "object" || Array.isArray(args.options)) return "file-read options must be an object";
    if (Object.hasOwn(args.options, "baseFile")) {
      return isRuntimeUiRelatedWorkspacePath(args.path, args.options.baseFile, workspaceRoot)
        ? null : "the related file is outside this project's workspace";
    }
  }
  if (!isRuntimeUiWorkspacePath(args.path, workspaceRoot)) return "the path is outside this project's workspace";
  if (method === "workspaceFiles/readRelated" && !isRuntimeUiWorkspacePath(args.relativePath, workspaceRoot, { relativeOnly: true })) {
    return "the related path is outside this project's workspace";
  }
  return null;
}

/**
 * Methods denied one by one, inside namespaces that are otherwise the product.
 *
 * `session/` and `agentPresets/` carry the conversation the product is made of,
 * so they cannot be closed wholesale; these are the members that would step
 * outside the composition or the project.
 */
export const RUNTIME_UI_DENIED_METHODS = Object.freeze([
  // Session-root subprocess search lacks the path proof used for file opens.
  "workspaceFiles/search",
  // Swapping the agent preset swaps the composition every gate assumes.
  "agentPresets/select",
  "agentPresets/copy",
  "agentPresets/deletePreset",
  // selectModel is admitted by the native proxy only for the certified
  // provider/model and a closed reasoning effort; provider settings stay denied.
  // Opening a workspace path is a host integration: it asks the machine
  // running the kernel to reveal or open a directory.
  "session/openWorkspacePath",
  "session/canOpenWorkspacePath",
  // 0.1.7: which local applications can open a path, the same host
  // integration; and a default model written for a blank session, the same
  // model choice `selectModel` is.
  "session/workspacePathApplications",
  "agentPresets/composed",
  "workspace/archiveAllSessions",
  "models/initializeDefaultModel",
  // A project is the isolation unit and it is created by the control plane.
  // These would make, rename and destroy them behind its back.
  "workspace/create",
  "workspace/delete",
  "workspace/rename",
  "workspace/archiveSession",
  "workspace/insertBefore",
  "workspace/insertSessionBefore",
  // 0.1.7's workspace mutators: a default workspace created on first open,
  // and a session list pinned or un-archived behind the control plane.
  "workspace/initializeDefault",
  "workspace/pinSession",
  "workspace/unpinSession",
  "workspace/unarchiveSession",
  // `session/uploadFileBinary` stood here until 2026-09-22: the raw-byte half
  // of `fileUploads` (see the namespace list), open again with it.
]);

/**
 * Denied methods the control plane answers itself, with the reply the kernel
 * gives when there is nothing to do. Each is also in the deny list, so it is
 * never forwarded, and a call that is not a well-formed request for it gets
 * the ordinary refusal.
 *
 * `workspace/initializeDefault` (0.1.7): the page, opened on a runtime with no
 * workspace and no session yet -- a new project's first open -- asks the
 * kernel to create a default workspace under the host's Documents directory.
 * That is outside the project, so it stays denied. But a refusal is a failure
 * the page reports ("无法创建默认工作区，请通过'选择工作区'选择文件夹", pointing
 * at a picker this surface hides), while the kernel's own answer when first-use
 * initialization is ineligible -- `{ ok: true }` and no workspace, captured
 * from a live 0.1.7-rc.2 kernel on 2026-09-28 -- leaves the page waiting for
 * the workspace the frame bridge binds, which is what happens next.
 */
export const RUNTIME_UI_ANSWERED_METHODS = Object.freeze({
  "workspace/initializeDefault": Object.freeze({ ok: true }),
});

/**
 * The one denied method the control plane forwards, with the kernel's answer
 * narrowed to what a hosted page may read (2026-10-28).
 *
 * The kernel's chat keeps its presentation in the `ui-chat` settings
 * namespace: `transcriptView` (compact | standard | detailed | verbose) and
 * `linkOpening` (sidebar | new-tab). The page reads them through the generic
 * settings mirror, whose only read is `settings/describe`, and with `settings`
 * denied that read always failed, so a hosted conversation always drew the
 * web client's own default, `detailed`: no step grouping while a turn is open,
 * so a 34-minute run showed some 200 flat 「思考 · …」 and tool rows instead
 * of one folded work group with a live status line (the owner's question
 * that day). `standard` is the kernel's own answer to that, chosen by the
 * profile (`dshProfilePatch.mjs`), and this is how the page gets to read it.
 *
 * The rest of the namespace stays denied, and so does the rest of the read:
 * `settings/describe` answers one view per configurable row of the whole
 * composition (the model provider's endpoint, the sandbox's limits, the
 * permission table...), which before 2026-09-04 a hosted page could read in
 * full. So the answer is projected field by field onto the namespaces named
 * here, says the document is not writable and has no local file, and any
 * answer that is not a well-formed success is refused rather than forwarded.
 * Only the HTTP transport carries it — the page calls a unary method over
 * `fetch` (seen on a live 0.2.1-rc.2 page) — so `isDeniedRuntimeUiMethod`
 * still says yes and the multiplexed socket keeps refusing it.
 *
 * Measured against a live `@deepseek-ai/dsh@0.2.1-rc.2` on 2026-10-28: the
 * page posts `{ type: "client-request", rpcId, method: "settings/describe",
 * payload: { args: {} } }`, and the kernel refuses any other payload; a
 * `ui-chat` row's config in the `--patch` overlay arrives in the view's
 * `value` (neither `base` nor `user`), which is the field the chat adopts.
 * The recorded answer is `packages/contracts/dsh/fixtures/settings-describe.json`.
 */
export const RUNTIME_UI_SETTINGS_READ = "settings/describe";

/**
 * The settings namespaces a hosted page may read: the chat's presentation and the shared developer-tools preference.
 *
 * `ui-settings` carries one boolean, `enabled`, which the kernel's page reads for three things: the conversation's
 * 「运行」 (trajectory) tab, the deliverables' code diff and the interactive HTML preview. The page reads it as `false`
 * when the namespace is missing from the answer, which is how a hosted conversation lost its trajectory tab from
 * 2026-10-28 until 2026-11-05 although the row was mounted. The profile sets it true (`dshProfilePatch.mjs`) and a
 * write stays refused.
 */
export const RUNTIME_UI_READABLE_SETTINGS = Object.freeze(["ui-chat", "ui-settings"]);

const readableSettings = new Set(RUNTIME_UI_READABLE_SETTINGS);

/** @param {unknown} value @returns {value is Record<string, any>} */
const isPlainRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** @param {unknown} value @param {readonly string[]} fields */
const hasExactly = (value, fields) => isPlainRecord(value)
  && Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));

/**
 * Whether a call is the settings read the page makes, exactly: no other
 * envelope field and no argument, because the kernel's read takes none.
 *
 * @param {unknown} call the parsed request body
 * @returns {boolean}
 */
export function isRuntimeUiSettingsRead(call) {
  return hasExactly(call, ["type", "rpcId", "method", "payload"])
    && /** @type {any} */ (call).type === "client-request"
    && /** @type {any} */ (call).method === RUNTIME_UI_SETTINGS_READ
    && typeof (/** @type {any} */ (call).rpcId) === "string"
    && /** @type {any} */ (call).rpcId.length > 0 && /** @type {any} */ (call).rpcId.length <= 128
    && hasExactly(/** @type {any} */ (call).payload, ["args"])
    && hasExactly(/** @type {any} */ (call).payload.args, []);
}

/**
 * One readable namespace view, rebuilt field by field, or `null` when it is
 * not the shape the kernel's settings controller answers.
 * @param {Record<string, any>} view
 */
function readableSettingsView(view) {
  const { ns, autoGenerate, schema, value, base, user, applies, secrets, revision } = view;
  if (typeof ns !== "string" || typeof autoGenerate !== "boolean" || !isPlainRecord(schema) || !isPlainRecord(value)
    || (base !== undefined && !isPlainRecord(base)) || (user !== undefined && !isPlainRecord(user))
    || applies !== "live" || !Number.isFinite(revision) || !Array.isArray(secrets)
    || !secrets.every((secret) => isPlainRecord(secret) && typeof secret.set === "boolean"
      && Array.isArray(secret.path) && secret.path.every((/** @type {unknown} */ part) => typeof part === "string"))) return null;
  return {
    ns, autoGenerate, schema, value,
    ...(base === undefined ? {} : { base }),
    ...(user === undefined ? {} : { user }),
    applies,
    secrets: secrets.map((/** @type {any} */ secret) => ({ path: [...secret.path], set: secret.set })),
    revision,
  };
}

/**
 * The kernel's answer to {@link RUNTIME_UI_SETTINGS_READ}, narrowed to
 * {@link RUNTIME_UI_READABLE_SETTINGS}, as the body to send the page — or
 * `null` when the answer must be refused instead: not a 200 JSON reply to this
 * call, a failure, a document of another shape, or a readable namespace whose
 * view is malformed or repeated. Never the kernel's document as it came.
 *
 * @param {{ rpcId: string }} call the request {@link isRuntimeUiSettingsRead} accepted
 * @param {{ body: Uint8Array | string, status: number, contentType: string }} response
 * @returns {string | null}
 */
export function runtimeUiSettingsAnswer(call, response) {
  if (response?.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(String(response.contentType ?? "").trim())) return null;
  /** @type {any} */ let answer;
  try {
    answer = JSON.parse(typeof response.body === "string" ? response.body : new TextDecoder().decode(response.body));
  } catch { return null; }
  if (answer?.type !== "server-response" || answer.rpcId !== call?.rpcId || answer.result?.ok !== true
    || !isPlainRecord(answer.result.value) || !Array.isArray(answer.result.value.namespaces)) return null;
  const namespaces = [];
  const seen = new Set();
  for (const view of answer.result.value.namespaces) {
    if (!isPlainRecord(view) || !readableSettings.has(view.ns)) continue;
    if (seen.has(view.ns)) return null;
    seen.add(view.ns);
    const readable = readableSettingsView(view);
    if (!readable) return null;
    namespaces.push(readable);
  }
  return JSON.stringify({
    type: "server-response",
    rpcId: call.rpcId,
    // Writes stay refused and the profile's document is not the page's to open, and the page is told both.
    result: { ok: true, value: { writable: false, hasDocument: false, namespaces } },
  });
}

/**
 * Kernel HTTP routes this surface answers itself, by method and exact path.
 *
 * `GET /api/present.host` is what the kernel's page asks before it draws the
 * cards of the files a turn handed over (`present`, mounted 2026-10-12): the
 * serving host's name, whether it has a desktop to open a file in, and which
 * file manager. It is not a `<namespace>/<method>` path, so the gate below
 * refused it as malformed, and every reply with a presented file carried
 * 「无法读取主机桌面信息 · 重试」 (seen on a real kernel behind this proxy).
 * The hosted answer is fixed and is the true one: no desktop — the file is
 * previewed in the page's own sidebar, which reads through `workspaceFiles`.
 * Never forwarded, so the runtime container's hostname stays where it is; the
 * routes that act on that answer (`/api/present.open`, `/api/changes.open`)
 * stay refused by the gate.
 */
export const RUNTIME_UI_ANSWERED_HOST_ROUTES = Object.freeze({
  "GET /api/present.host": Object.freeze({ name: "EviMed", available: false, fileManager: null }),
});

/**
 * Kernel HTTP routes that are not method calls, and are refused by path.
 *
 * Everything above this classifies `/api/<namespace>/<method>`. That is not the
 * whole surface: a plugin may register any route on the composition's web
 * server, and one that does not start with `/api/` never reaches the method
 * gate at all -- it is forwarded, because that is how the application's own
 * document, assets and plugin bundles load.
 *
 * 0.1.5 is where that stopped being theoretical. `@deepseek-ai/dsh-host-open-in-app`
 * mounts three routes under `/open-in-app/`, and the last of them launches a
 * locally installed application on the machine running the kernel -- which
 * here is the runtime container, from a page in someone's browser.
 *
 * A prefix list and not an allow list, for the same time-boxed reason the
 * method side is a deny list: the legitimate non-API traffic is the web
 * application's own assets, nobody has observed that set, and an allow list
 * written from a guess refuses the product on its first day. What is
 * enumerable today is the routes that are not assets, and this is them.
 *
 * The composition answers this one too -- the hosted profile disables the
 * `open-in-app` row, and a probe against a kernel booted that way gets 404
 * where an unpatched one gets 401. Both halves are kept: the row disable is
 * what removes the capability, and this is what holds if a later composition
 * mounts it again.
 */
export const RUNTIME_UI_DENIED_HOST_ROUTES = Object.freeze([
  "/open-in-app/",
]);

/**
 * Whether the hosted surface refuses this path outright, before any method
 * question is asked.
 *
 * @param {string | null | undefined} pathname
 * @returns {boolean}
 */
export function isDeniedRuntimeUiHostRoute(pathname) {
  const clean = String(pathname ?? "").split("?")[0];
  return RUNTIME_UI_DENIED_HOST_ROUTES.some((prefix) => clean === prefix.replace(/\/$/, "") || clean.startsWith(prefix));
}

const deniedNamespaces = new Set(RUNTIME_UI_DENIED_NAMESPACES);
const deniedMethods = new Set(RUNTIME_UI_DENIED_METHODS);

/** A kernel endpoint name: exactly two slash-separated segments (0.1.2). */
const ENDPOINT_NAME = /^[a-zA-Z][a-zA-Z0-9-]*\/[a-zA-Z][a-zA-Z0-9_-]*$/;

/**
 * The kernel method a proxied request would invoke, or `null` if the request
 * is not a method call at all (the document, an asset, the socket).
 *
 * The application calls a method by posting to `/api/<namespace>/<name>`, so
 * the path is the method. Nothing here reads the body: a body that disagreed
 * with the path would be a second answer to the same question, and the kernel
 * routes on the path.
 *
 * @param {string} pathname
 * @returns {string | null}
 */
export function runtimeUiMethodFromPath(pathname) {
  const clean = String(pathname ?? "").split("?")[0];
  if (!clean.startsWith("/api/")) return null;
  const method = clean.slice("/api/".length).replace(/\/+$/, "");
  // The pinned LoopX native bundle registers this one dotted HTTP endpoint; the deliverables client reads two more.
  if (method !== "loopx.goalbar" && !RUNTIME_UI_READ_ROUTES.includes(method) && !ENDPOINT_NAME.test(method)) return null;
  return method;
}

/**
 * The two dotted GET routes of the kernel's changed-files card (`ui-deliverables`), the one a turn that wrote files ends with:
 * `changes.summary?sessionId&seq` (which files the turn changed, with line counts) and `changes.diff?sessionId&seq&index` (one of
 * them, the file at turn start and at turn end). They are the kernel's own record of what its workspace changed during the
 * turn, read while the session lives; neither names a path. Not `<namespace>/<method>`, so the gate answered 400 to both and the
 * card never drew (2026-11-05). `changes.open` and `present.open` stay refused: they launch an application on the serving host.
 */
export const RUNTIME_UI_READ_ROUTES = Object.freeze(["changes.summary", "changes.diff"]);

const READ_ROUTE_QUERY = Object.freeze({
  "changes.summary": ["sessionId", "seq"],
  "changes.diff": ["sessionId", "seq", "index"],
});

/**
 * Why a read route must not be forwarded, or `null` when it may: GET, exactly its own query parameters, a session id and
 * non-negative integers, nothing else.
 * @param {string | null | undefined} method
 * @param {string} httpMethod
 * @param {URLSearchParams} query
 * @returns {string | null}
 */
export function runtimeUiReadRouteRefusal(method, httpMethod, query) {
  if (!method || !RUNTIME_UI_READ_ROUTES.includes(method)) return null;
  if (String(httpMethod).toUpperCase() !== "GET") return "this route is read-only";
  const allowed = READ_ROUTE_QUERY[/** @type {keyof typeof READ_ROUTE_QUERY} */ (method)];
  const keys = [...query.keys()];
  if (keys.length !== allowed.length || new Set(keys).size !== keys.length || !allowed.every((key) => keys.includes(key))) return "the query is not the route's own";
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(query.get("sessionId") ?? "")) return "a session id is required";
  for (const key of allowed.slice(1)) if (!/^\d{1,12}$/.test(query.get(key) ?? "")) return `${key} must be a non-negative integer`;
  return null;
}

/**
 * Whether the hosted surface refuses this method.
 *
 * @param {string | null | undefined} method
 * @returns {boolean}
 */
export function isDeniedRuntimeUiMethod(method) {
  if (!method) return false;
  const name = String(method);
  if (deniedMethods.has(name)) return true;
  return deniedNamespaces.has(name.split("/")[0]);
}
