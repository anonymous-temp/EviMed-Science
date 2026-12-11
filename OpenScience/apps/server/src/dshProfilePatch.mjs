import path from "node:path";
/**
 * The profile patch the control plane writes before a runtime starts.
 *
 * Hidden knowledge: the split between what ships in the bundle and what the
 * deployment decides. The bundle carries the rows that are the same everywhere;
 * every row that names a path, an address, a token variable or a limit is
 * generated here, per project, per start. That split is what lets one tarball
 * plug into the hosted container and into a laptop without a line changing.
 *
 * Three rules govern the output.
 *
 * 1. **Literal values only.** A generated patch never uses `!!js`: a generated
 *    file that evaluates code at load is a generated file that can be made to
 *    evaluate someone else's code (§14 rule 25).
 * 2. **Every row carries an explicit id.** A row without one is read as a
 *    delete plus an insert on every config read, which remounts it.
 * 3. **No real key.** The provider key never enters the container. `apiKeyEnv`
 *    names a *reference*, resolved per request from a 0600 credentials file the
 *    control plane rewrites in place every few minutes — so a token refresh is
 *    not a restart.
 *
 * The module is pure: it renders text. Writing it is the caller's job, which
 * keeps the generator testable without a filesystem.
 *
 * @module dshProfilePatch
 */

import { validatePluginConfig } from "./pluginService.mjs";
import { DEEPSEEK_MODEL_NATIVE_UPDATES, MCP_SERVER_NAME, MODEL_RETRY_POLICY, RESEARCH_NATIVE_BUNDLES, nativeResearchToolProfileHolds } from "@evimed/domain";

/** The reference name the kernel resolves the workload token through. */
export const WORKLOAD_TOKEN_REF = "EVIMED_WORKLOAD_TOKEN";
/** The provider id the `llm-deepseek` row registers in the kernel: a child or agent that names a provider must name this one. */
export const KERNEL_DEEPSEEK_PROVIDER = "deepseek-official";

/** The one composition. */
export const EVIMED_PRESET = "evimed-universal";

/** The plugin that speaks MCP on our behalf. It ships inside the kernel's own
 *  install, which is why an inserted row may name it: bare specifiers resolve
 *  against the loader's directory, and that is the one tree they reach. */
import { BROWSER_SESSION_CREDENTIAL_KEY } from "./dshBrowserAuth.mjs";

export const MCP_CLIENT_PLUGIN = "@deepseek-ai/dsh-mcp-client";

/** Namespace for the sidecar's model-facing tool names: the model sees
 *  `mcp__tooluniverse__execute_tool`. Distinct from `MCP_SERVER_NAME` because
 *  a duplicate server name fails the later plugin instance at load. */
export const TOOL_UNIVERSE_SERVER_NAME = "tooluniverse";

/** The permission preset a hosted deployment runs under: confined *and*
 *  unattended, which is a pair the kernel does not ship. */
/**
 * How long the kernel waits for one MCP tool call before it abandons it.
 *
 * This is a ceiling on every gateway an MCP tool talks to, and it was written
 * as a literal here while the GEO probe gateway's own deadline was set to twice
 * it. The gateway could therefore never answer inside the caller's window: its
 * `geo_probe_timeout` — the one that says in words "this is a measurement
 * failure, not a result" — was unreachable, and every slow probe surfaced as
 * the kernel's opaque abort at ~183 s instead. Three production geo-content
 * runs failed that way and none of them could say why.
 *
 * A gateway behind this ceiling must finish, and write its answer, before it.
 */
export const MCP_TOOL_CALL_TIMEOUT_MS = 180_000;

export const HOSTED_PERMISSION_PRESET = "evimed-hosted";
/** What the composer's access-mode chip shows for it. The product face is
 *  Chinese; the id stays the kernel-facing English identifier. */
export const HOSTED_PERMISSION_PRESET_NAME = "项目工作区";
export const HOSTED_PERMISSION_PRESET_DESCRIPTION = "只能读写本项目的工作区；任何离开工作区的操作都会被拒绝。";

/**
 * @typedef {object} ProfilePatchInput
 * @property {string} modelGatewayUrl        absolute URL of /internal/model/v1
 * @property {string} model                  the certified model id
 * @property {string} [reasoningEffort]      off | low | high | max; initial default for unconfigured sessions
 * @property {number} contextWindow
 * @property {number} [maxOutputTokens]    what the kernel reserves for one model answer; the compaction trigger is contextWindow - this - 65,536
 * @property {string} sessionsDir            absolute path inside the container
 * @property {string} mcpServerPath          absolute path to the MCP server entrypoint
 * @property {Record<string, string>} mcpEnvironment
 * @property {string} [toolUniverseUrl]   Control-plane ToolUniverse bridge endpoint; omitted
 *   when the deployment does not run one, and then no row is emitted at all
 * @property {string} presetSkillsDir        absolute path to the preset's shipped skill roots
 * @property {string} capabilitiesDir
 * @property {string} capabilitySkillsDir
 * @property {string} capsuleMethodsDir
 * @property {string} [personalSkillsDir]
 * @property {string[]} [disabledPlatformSkills]
 * @property {any[]} [nativeResearchPlugins] verified frozen generation rows
 * @property {string} [extensionProjectionFile]
 * @property {string} [vcrGatewayUrl]
 * @property {string} [extensionGatewayUrl]
 * @property {{entrypoint:string,endpoint:string,tokenFile:string}} [patientMatching]
 * @property {string} capsuleGatewayUrl
 * @property {string} [revisionGatewayUrl]
 * @property {{revision:number,enabled:boolean,settings:{timeoutMs:number}}} [pluginConfig]
 * @property {string} [publicSourceGatewayUrl]
 * @property {string} [webSearchGatewayUrl]
 * @property {string} [modelGatewayTokenFile]
 * @property {{publicKey:string,userId:string,projectId:string}} [attendanceAuthority]
 * @property {string} workloadTokenFile
 * @property {string} bundleVersion
 * @property {string} dshVersion
 * @property {{ deliveryAttemptLimit: number, maxChildrenTotal?: number, maxConcurrentChildren?: number, maxParallelChildren?: number, childMaxMs?: number, maxConsecutiveJobWakes?: number, maxSteps: number, maxTokens: number, evidenceStaleMinutes: number, screeningBatchSize?: number }} limits
 *   `maxParallelChildren` is the retired single limit, read only as the
 *   fallback for the two that replaced it.
 * @property {{ hosted: boolean, askUser: boolean, askUserMode?: 'attended'|'timed', memorySearchHint?: boolean, memoryForgetToolHint?: boolean, memoryForgetTargets?: boolean, memoryPersonMerge?: boolean, memoryStandingInstructions?: boolean, scheduleNewSessionIntervalSeconds?: number, review: boolean, capsule: boolean, operator?: boolean, requiredEnforcement: 'full'|'partial' }} flags
 * @property {readonly string[]} [disabledClientBundles] ids of `COMMUNITY_CLIENT_BUNDLE_ROWS`
 *   the deployment switched off; each becomes a `disabled: true` row
 */

/**
 * The community client bundles the runtime image installs, by the switch
 * that turns each off, and the composition row each one inserts (recorded
 * from the kernel's own --dump-config, deploy/runtime-dsh/dump-config.baseline.json).
 * Client-side only: no tools, no settings, nothing on the network. Off is a
 * `disabled: true` on the row, the same mechanism the telemetry and
 * open-in-app rows use, so the kernel neither loads nor serves the bundle.
 * `runtime/skills/community/plugin-support.json` records the same rows and
 * switches, and a test holds the three equal.
 */
export const COMMUNITY_CLIENT_BUNDLE_ROWS = Object.freeze({
  annotation: "dsh-annotation",
  mermaid: "ui-mermaid",
});

/**
 * The DeepSeek models the kernel's adapter lists as taking images: the
 * default catalog of `@deepseek-ai/dsh-llm-deepseek`, confirmed against 0.1.5-rc.2,
 * and confirmed against 0.2.1-rc.2 again, whose catalog holds `deepseek-flash` (shown there as
 * DeepSeek-V4.1-Flash; the 1017 build is the same id) and `deepseek-v4-pro`, the
 * second text-only. The vision preview id is no longer in it and stays listed for
 * a deployment that still names it (re-read it when the pin moves). Read once more at
 * 0.2.1-rc.5 (2026-11-01, `settings/describe` of a live kernel): the same two ids with the same
 * modalities; only the window it states for both moved, 1,000,000 to 1,048,576, which this
 * deployment never reads because its model row names its own.
 */
export const IMAGE_INPUT_MODELS = Object.freeze(new Set(["deepseek-flash", "deepseek-v4-flash-vision-exp"]));

/**
 * The kernel chat's presentation, set on its `ui-chat` row (2026-10-28).
 *
 * `transcriptView` is the chat's "work details" mode. The web client defaults
 * to `detailed`, whose step grouping is `history`: nothing is grouped while a
 * turn is open, so a long run is a flat list of 「思考 · …」 and tool rows —
 * some 200 of them in the 34-minute run the owner asked about that day.
 * `standard` (the Desktop client's default) groups the steps while the turn
 * runs, under a title that names the step under way, and folds the turn when
 * it ends; seen side by side on a live 0.2.1-rc.2 kernel the same day.
 * `compact` would also drop that live title and the reasoning preview.
 *
 * `linkOpening: new-tab` is the owner's 2026-10-27 ruling in the kernel's own
 * terms: a link in the chat opens in the reader's tab, not in the sidebar
 * browser. The shell's capture listener (`runtimeUiShell.mjs`) still answers
 * answer prose first; it stays until a hosted page has been seen to open them
 * through this preference with the managed browser's tab present, which the
 * bare kernel probe could not show (it has no such tab).
 *
 * Both reach the page only because the proxy forwards one settings read,
 * narrowed to this namespace (`RUNTIME_UI_SETTINGS_READ` in `@evimed/domain`).
 */
export const CHAT_PRESENTATION = Object.freeze({ transcriptView: "standard", linkOpening: "new-tab" });

/** What a researcher sees where the kernel names the model (its /model popup); the catalogue id is not shown. */
export const MODEL_DISPLAY_NAME = "DeepSeek";

/** The model provider's retry policy; defined in `@evimed/domain` beside the other mirrored kernel rows. */
export { MODEL_RETRY_POLICY };

/**
 * Renders the patch.
 *
 * @param {ProfilePatchInput} input
 * @returns {string}
 */
export function renderProfilePatch(input) {
  assertLiteral(input.modelGatewayUrl, "modelGatewayUrl");
  assertLiteral(input.sessionsDir, "sessionsDir");
  assertLiteral(input.mcpServerPath, "mcpServerPath");
  assertLiteral(input.presetSkillsDir, "presetSkillsDir");

  const rows = [
    "# Generated by the control plane on every runtime start. Do not edit.",
    "#",
    "# It holds exactly the rows that differ between deployments: the gateway the",
    "# kernel talks to, the MCP command and its environment, the read-only roots,",
    "# and the limits the control plane owns. Everything else ships in the bundle.",
    "",
    "# The kernel never holds a real provider key. `baseURL` is our own gateway,",
    "# which authenticates a short-lived workload token and exchanges it for the",
    "# real credential server-side; `apiKeyEnv` names a reference resolved per",
    "# request from $DSH_HOME/.credentials.yaml, so a token refresh is a file",
    "# rewrite rather than a restart.",
    "- id: llm-deepseek",
    "  config:",
    `    baseURL: ${yamlScalar(input.modelGatewayUrl)}`,
    `    apiKeyEnv: ${yamlScalar(WORKLOAD_TOKEN_REF)}`,
    "    thinking: enabled",
    `    reasoningEffort: ${yamlScalar(input.reasoningEffort || "high")}`,
    // The adapter reserves 256,000 output tokens per request unless told, and 0.2.1 compacts at
    // contextWindow - maxTokens - 65,536: about 78,000 tokens of input on a 400,000 window (live check, 2026-10-28).
    `    maxTokens: ${Math.max(1024, Math.trunc(Number(input.maxOutputTokens) || 65_536))}`,
    "    models:",
    `      - id: ${yamlScalar(input.model)}`,
    // Shown by a name, never by its id (owner ruling 8, 2026-10-10): the kernel's /model popup lists this entry, and an entry
    // without a name is shown as 「deepseek-flash」. The id stays what the gateway certifies and every request carries.
    `        name: ${yamlScalar(MODEL_DISPLAY_NAME)}`,
    `        contextWindow: ${Number(input.contextWindow) || 1000000}`,
    // This list replaces the adapter's own catalog wholesale, and an entry
    // that does not say it takes images is a text-only route: every image
    // attached in the composer was refused at send with "does not support
    // image input" (2026-09-22). Said for the models the adapter's default
    // catalog marks image-capable.
    ...(IMAGE_INPUT_MODELS.has(String(input.model)) ? ["        inputModalities: [text, image]"] : []),
    // And the two native update modes the kernel's catalogue gives the same model (`DEEPSEEK_MODEL_NATIVE_UPDATES`):
    // without them a changed system prompt rewrote the first message and a tool could not join a running conversation.
    ...(Object.hasOwn(DEEPSEEK_MODEL_NATIVE_UPDATES, String(input.model))
      ? [`        systemPromptUpdate: ${DEEPSEEK_MODEL_NATIVE_UPDATES[/** @type {keyof typeof DEEPSEEK_MODEL_NATIVE_UPDATES} */ (String(input.model))].systemPromptUpdate}`,
        `        toolUpdate: ${DEEPSEEK_MODEL_NATIVE_UPDATES[/** @type {keyof typeof DEEPSEEK_MODEL_NATIVE_UPDATES} */ (String(input.model))].toolUpdate}`]
      : []),
    // The adapter's default retry codes leave out MALFORMED_RESPONSE, and
    // 0.1.7's Messages stream raises it when the model's tool call arguments
    // do not parse: the turn then ends as a session error instead of the
    // model call being asked again (production, 2026-09-28: an MR run died
    // two minutes in on "tool input is invalid JSON"). A retry is a second
    // sample of the same request, bounded like every other retried code; the
    // policy is executed by the composition's `llm-retry` row.
    "    retryPolicy:",
    "      mode: normal",
    `      maxRetries: ${MODEL_RETRY_POLICY.maxRetries}`,
    `      retryableCodes: [${MODEL_RETRY_POLICY.retryableCodes.join(", ")}]`,
    "      backoff:",
    `        initialDelayMs: ${MODEL_RETRY_POLICY.backoff.initialDelayMs}`,
    `        maxDelayMs: ${MODEL_RETRY_POLICY.backoff.maxDelayMs}`,
    `        jitterRatio: ${MODEL_RETRY_POLICY.backoff.jitterRatio}`,
    "",
    "- id: agent-default-model",
    "  config:",
    `    provider: ${KERNEL_DEEPSEEK_PROVIDER}`,
    `    model: ${yamlScalar(input.model)}`,
    "",
    "# Session logs live on the project's own data volume, so they are backed up,",
    "# exported and deleted with the project.",
    "- id: session-persistence-jsonl",
    "  config:",
    `    root: ${yamlScalar(input.sessionsDir)}`,
    "",
    "# Cross-session full-text search stays in memory: the index would be a second",
    "# copy of session content on disk, and we do not read it.",
    "- id: session-query-sqlite",
    "  config:",
    "    path: ':memory:'",
    "",
    "# Telemetry has no redaction rules and its full mode ships message bodies off",
    "# the box. Disabled here as well as by environment variable.",
    "- id: session-telemetry-otel",
    "  disabled: true",
    "",
    "# The 0.2.0 product-usage pair and the OTLP service under both telemetry",
    "# adapters. Upstream disables the pair with a profile-name expression; here they",
    "# are off by value, so nothing about the hosted runtime's egress rests on what the",
    "# profile is called.",
    "- id: otel",
    "  disabled: true",
    "- id: desktop-product-telemetry",
    "  disabled: true",
    "- id: product-analytics",
    "  disabled: true",
    "",
    "# Open-in-app launches a locally installed application on the machine running",
    "# the kernel, which here is this project's container, and it does so over three",
    "# routes under /open-in-app/ rather than as an /api/ method -- so the method",
    "# deny list, which reads the path as a namespace and a name, never sees them.",
    "# This row is what removes the routes: booted without it a probe gets 401 and",
    "# booted with it a probe gets 404. The path refusal in runtimeUiServer.mjs is",
    "# the second half, for a later composition that mounts them again.",
    "#",
    "# The two other capabilities 0.1.5 added -- file-upload and workspace-files --",
    "# are NOT disabled here, and the difference is measured rather than assumed:",
    "# with `file-upload` disabled the kernel refuses to boot at all",
    "# (`dsh-api-session-controller: pending (waiting for service: fileUploads)`,",
    "# and `dsh-client-ui-deliverables` pending behind it), and deliverables",
    "# requires `workspaceFiles` the same way. Those two are held by the deny list",
    "# alone.",
    "- id: open-in-app",
    "  disabled: true",
    "",
    "# The conversation's presentation, in the kernel chat's own settings namespace.",
    "# `standard` folds a running turn's steps into one work group whose title is",
    "# the step under way, where the web client's default (`detailed`) lists every",
    "# reasoning and tool row flat until the turn ends. Links in the chat open in",
    "# the reader's own tab. The page reads these through the one settings read",
    "# the hosted proxy forwards, narrowed to this namespace; writes stay refused.",
    "- id: ui-chat",
    "  config:",
    `    transcriptView: ${CHAT_PRESENTATION.transcriptView}`,
    `    linkOpening: ${CHAT_PRESENTATION.linkOpening}`,
    "",
    "# The shared developer-tools preference. The conversation's 「运行」 tab (the kernel's trajectory), the code diff",
    "# of a turn's changes and the interactive HTML preview all read this one boolean, and the page reads a namespace",
    "# the proxy does not forward as false. The kernel's default is true; it is written down so a changed default",
    "# upstream does not take the tab away again. Writes stay refused.",
    "- id: ui-settings",
    "  config:",
    "    enabled: true",
    "",
    "# The preset a session gets when it names none. Since DSH 0.1.7 a preset is",
    "# a row of the composition -- the socket ships `evimed-universal` in its own",
    "# bundle patch -- and the registry that chooses among the declared ones reads",
    "# no directories and no roots. The socket names the same default; this row",
    "# holds it for a deployment whose bundle was built without it.",
    "- id: agent-preset-registry",
    "  config:",
    "    default: " + yamlScalar(EVIMED_PRESET),
    "",
    "# The research tools. The MCP process runs outside the kernel's sandbox by",
    "# design (its command is trusted executable code), so it holds the workload",
    "# token and nothing else.",
    "- insert:",
    "    - id: mcp-evimed",
    // An inserted row must name the plugin to load. `id` alone identifies an
    // existing row for configuration; on an insert there is no existing row, so
    // a nameless one reaches the loader as `undefined` and fails with "Cannot
    // read properties of undefined (reading 'startsWith')" — which names
    // neither the row nor the omission.
    `      name: ${yamlScalar(MCP_CLIENT_PLUGIN)}`,
    "      config:",
    // The transport is a discriminator on a flat object, not a nested one:
    // `transport: stdio` selects a shape whose `command`, `args` and `env` sit
    // beside `serverName`. `failOnStartupError: true` rejects this row's
    // activation when the server does not start, and nothing more: the kernel's
    // app boot stops only for its own required entries, so the session starts
    // without the research tools (DSH 0.2.x `dsh-app-boot`). The run policy
    // checks at the first root step, tells the model and records
    // `run_research_tools_absent` (N8); ordinary work goes on without them.
    "        transport: stdio",
    `        serverName: ${yamlScalar(MCP_SERVER_NAME)}`,
    "        failOnStartupError: true",
    `        toolCallTimeoutMs: ${MCP_TOOL_CALL_TIMEOUT_MS}`,
    "        command: python3",
    "        args:",
    `          - ${yamlScalar(input.mcpServerPath)}`,
    "        env:",
    ...environmentRows(input.mcpEnvironment, input.workloadTokenFile),
    "",
    ...toolUniverseRows(input),
    ...presetRows(input),
    ...hostedBrowserPanelRows(input),
    ...clientBundleRows(input),
    ...patientMatchingRows(input),
    ...nativeResearchRows(input),
  ];
  return `${rows.join("\n")}\n`;
}

/** First-party native code is a verified read-only mount selected before boot. No package-provided patch is evaluated.
 * @param {ProfilePatchInput} input @returns {string[]} */
function patientMatchingRows(input) {
  if (!input.patientMatching) return [];
  const { entrypoint, endpoint, tokenFile } = input.patientMatching;
  if (entrypoint !== '/opt/evimed/patient-matching/package/index.mjs' || !endpoint || !tokenFile) throw new TypeError('Invalid patient matching native projection.');
  return ['- insert:', '    - id: evimed-patient-matching', `      name: ${yamlScalar(entrypoint)}`, '      config:', '        enabled: true',
    `        endpoint: ${yamlScalar(endpoint)}`, `        tokenFile: ${yamlScalar(tokenFile)}`];
}

/**
 * The community client bundles this deployment switched off. Nothing is
 * written for one that is on: the image's composition already carries its row.
 * @param {ProfilePatchInput} input
 * @returns {string[]}
 */
function clientBundleRows(input) {
  const off = [...new Set(input.disabledClientBundles ?? [])];
  for (const id of off) {
    if (!Object.hasOwn(COMMUNITY_CLIENT_BUNDLE_ROWS, id)) throw new Error(`Unknown community client bundle: ${id}`);
  }
  if (!off.length) return [];
  return [
    "",
    "# Community client bundles this deployment switched off",
    "# (OPEN_SCIENCE_RUNTIME_<NAME>_ENABLED=false).",
    ...off.flatMap((id) => [`- id: ${COMMUNITY_CLIENT_BUNDLE_ROWS[/** @type {keyof typeof COMMUNITY_CLIENT_BUNDLE_ROWS} */ (id)]}`, "  disabled: true"]),
  ];
}

/** Only preinstalled fixed rows can be selected; hosted settings override package environment defaults.
 * @param {ProfilePatchInput} input */
function nativeResearchRows(input) {
  const selected = input.nativeResearchPlugins ?? [];
  if (selected.length > 5 || new Set(selected.map(row => row.extensionId)).size !== selected.length
    || selected.some(row => !nativeResearchToolProfileHolds(row))) throw new Error('extension_contract_invalid');
  return Object.entries(RESEARCH_NATIVE_BUNDLES).flatMap(([id, spec]) => [
    `- id: ${spec.row}`,
    `  disabled: ${!selected.some(row => row.extensionId === id && row.enabled)}`,
    '  config:', '    mode: hosted', "    workspace: ''", "    engineRoot: ''", '    rscript: Rscript',
  ]);
}

/**
 * The panels the kernel's browser application must not show a hosted user.
 *
 * On a laptop the person reading a settings panel owns the machine. Hosted,
 * they own one project inside somebody else's deployment, and the runtime's
 * home directory is a writable volume — so a change made in one of these
 * panels is a durable change to the deployment, not a preference. Three of
 * them are worse than confusing: models, because the release receipt certifies
 * the model that actually ran; presets, because switching one swaps the
 * composition every delivery gate assumes; the directory picker, because it
 * reaches outside the project.
 *
 * This is the visible half only. Hiding a panel hides a button, and the page
 * is JavaScript that can call anything — `@evimed/domain`'s runtime-UI surface
 * is what actually refuses the calls, and it is not derived from this list
 * because the two answer different questions ("should a person see this" and
 * "may this deployment be changed from a browser").
 *
 * Only leaves are disabled. `ui-settings` is the shell nine other rows inject,
 * and `ui-workspace` is injected by the sidebar, the conversation and the
 * chat: disabling either takes the application down at boot, which is the
 * opposite of hiding a panel. The settings shell therefore stays and opens
 * empty.
 *
 * @param {ProfilePatchInput} input
 * @returns {string[]}
 */
function hostedBrowserPanelRows(input) {
  if (!input.flags?.hosted) return [];
  const ids = input.flags.operator
    ? HOSTED_DISABLED_BROWSER_PANELS
    : [...HOSTED_DISABLED_BROWSER_PANELS, ...OPERATOR_ONLY_BROWSER_PANELS];
  return [
    "",
    "# Panels the hosted browser application does not show; see",
    "# apps/server/src/dshProfilePatch.mjs for why each one.",
    ...ids.flatMap((id) => [`- id: ${id}`, "  disabled: true"]),
  ];
}

/**
 * Panels a researcher account does not get and an operator does.
 *
 * None since 2026-09-22. The kernel's trajectory tab was the one row here: it
 * renders the assembled system prompt and every tool call's raw JSON, and it
 * did so for everybody (2026-09-16 walk, U5). The owner's ruling on 09-22 is
 * that the process view is the kernel's own (「运行那部分咋没有用 dsh 那种
 * 有图的那种呢」): the timing overview, the per-step ledger and the record
 * inspector are what a researcher reads a run by, and the pairing test had
 * already recorded that hiding the tab was cosmetic — the frames reach the
 * browser over the session socket whether or not a tab draws them. So the tab
 * is offered to everyone, labelled 「运行」 by the product's language pack.
 *
 * Kept as a list, empty, because the patch and three tests read it: the
 * operator distinction stays a thing the profile can express.
 */
export const OPERATOR_ONLY_BROWSER_PANELS = Object.freeze([]);

/**
 * The row ids of those panels, as the composition names them.
 *
 * Listed here rather than inline so the test that checks them against the
 * image's recorded composition reads the same list the patch writes — a row id
 * that upstream renames must fail that test rather than silently stop
 * disabling anything.
 */
export const HOSTED_DISABLED_BROWSER_PANELS = Object.freeze([
  // Paired with what stops each one being reached another way in
  // `test/hiddenPanelsHaveAMethodBan.test.mjs`. Adding a row here without a
  // pairing fails that test, which is the only moment anyone decides whether
  // hiding the panel was the whole of the change.
  "ui-settings-general",
  "ui-settings-models",
  // 0.1.7's settings leaves: shell, agent loop, subagent and web-search
  // settings, each a page of the runtime's own configuration document.
  "ui-settings-shell",
  "ui-settings-agent-loop",
  "ui-settings-subagent",
  "ui-settings-web-search",
  "ui-settings-plugin-inventory",
  "ui-settings-plugins",
  // 0.2.0: the "upload the session log with API requests" switch, a general-settings
  // item and a shell notice over the `session-log-deepseek` configuration form. That
  // row is disabled and the gateway refuses the field, so nothing serves the form and
  // the item never draws; hidden anyway, because the preference it would write is the
  // one a hosted runtime must not have a button for.
  "ui-settings-session-log",
  // 0.2.1-rc.4: the "More" menus of the left sidebar, the conversation's view tabs and the right sidebar's guide, with
  // two items each: "Browse other plugins" (opens the plugin manager's page, hidden above with its service) and "Create
  // your plugin" (opens a blank session on the plugin-writing preset, which this composition does not declare). Both
  // can only fail here, and the row draws nothing else; its client reaches no host namespace of its own
  // (packages/contracts/dsh/panel-remotes.json).
  "entry-customization",
  // The composition names this row `ui-permission`, not
  // `ui-permission-presets` after its package. Written from the package name it
  // addressed nothing, and the check that reads the recorded composition is
  // what said so -- the same class of miss as the `permission-presets` row the
  // patch addressed with a key that did not exist for weeks.
  "ui-permission",
  "ui-agent-preset",
  "ui-message-feedback",
  "ui-goal",
  "ui-cordis",
  "ui-brand-official",
  // Arrived in 0.1.5. A leaf: the "Open In..." split button is a
  // session-header row that launches applications on the machine running the
  // kernel. Its two neighbours, `ui-sidebar-files` and
  // `ui-sidebar-documentpreview`, stood here until 2026-09-22: they are the
  // kernel's own file tree and document previews (Markdown, code, images,
  // PDF, HTML), and the owner asked where the preview had gone. They read
  // through `workspaceFiles`, which the proxy now holds to the workspace path
  // by path (`runtimeUiWorkspacePathRefusal`) instead of refusing outright.
  // The right sidebar that docks them (`ui-sidebar-right`) stays, because
  // `dsh-client-ui-chat` requires it -- the `ui-workspace` lesson, checked
  // rather than recalled.
  "ui-open-in-app",
  // Not a panel: the browser half of dynamic Cordis packages. Its node half is
  // an empty `apply` (the row exists only so the page loads the client half),
  // its one consumer is `ui-cordis` above, and every method it calls lives in
  // `dynamicCordisRunner/*`, which the hosted surface denies wholesale. So on
  // every session open it did exactly one visible thing: sync its inspect
  // manifest, twice (at start and on the connection's reset), and put two 403s
  // in the console (2026-09-18 walk, F7). Not mounting it is the composition's
  // answer; the namespace ban stays as the one that holds.
  "cordis-client-runner",
  // Not panels either: the owners of two slash commands a researcher could
  // pick and that cannot work here. Asked of a live 0.1.5-rc.2 kernel booted
  // with this patch (2026-09-19), `commands/list` for an `evimed-universal`
  // session answered `export`, `feedback` and `permission` and nothing else --
  // with our `/能力`, the whole `/` menu. `permission` is handled on its row
  // below, because that row is the sandbox itself and cannot go.
  //
  // `command-feedback` owns `/feedback` and the `sessionFeedback` Remote. Its
  // dialog is `ui-message-feedback`, disabled above, so a pick fell through to
  // the text form: the remark became a log-only `feedback/record` event that
  // nothing in this deployment reads, acknowledged in English with the session
  // id and an anonymous user id the command mints into DSH_HOME. Upstream that
  // event is what authorizes `session-telemetry-otel` to upload the session,
  // and the hosted profile disables that row. Nothing injects `sessionFeedback`
  // and `dsh-message-feedback` imports only the category list from the
  // package, so the row goes whole.
  "command-feedback",
  // `session-log-download` owns `/export` and the session header's
  // 「下载 Session 日志」 item. Both fetch the ZIP from `/api/session.export`,
  // which is not a `<namespace>/<name>` method, and the runtime-UI proxy
  // answers 400 to every `/api/` path that is not one -- so both ended in a
  // 「Session 导出失败」 dialog. The archive is the whole session tree besides:
  // the injected brief, the capsule profile and every raw tool call, which is
  // what `ui-trajectory` is operator-only for.
  "session-log-download",
]);

/**
 * The browser's directory picker is deliberately absent from that list.
 *
 * It is loaded by the client (`dsh-client-ui-directory-picker-browse` appears
 * in the page's boot manifest) but the image's composition has no row for it:
 * the only picker row there is the host-side `directory-picker`. Disabling a
 * row id that does not exist would have looked exactly like disabling one that
 * does. What actually stops it is the method deny list -- `directoryPicker/*`
 * is refused whether or not a button is drawn.
 */

/**
 * Optional ToolUniverse discovery through the workload-authenticated stdio
 * bridge. The control plane owns the sidecar's service credential. The initial
 * sidecar uses public providers without keys and exposes four compact tools.
 * Unavailability degrades optional discovery without refusing ordinary work.
 * @param {ProfilePatchInput} input
 * @returns {string[]}
 */
function toolUniverseRows(input) {
  const url = String(input.toolUniverseUrl ?? "").trim();
  if (!url) return [];
  assertLiteral(url, "toolUniverseUrl");
  const workspace = String(input.mcpEnvironment?.OPEN_SCIENCE_WORKSPACE_DIR ?? "").trim();
  if (workspace) assertLiteral(workspace, "mcpEnvironment.OPEN_SCIENCE_WORKSPACE_DIR");
  return [
    "# Workload-authenticated bridge; the private sidecar credential stays on the control plane.",
    "- insert:",
    "    - id: mcp-tooluniverse",
    `      name: ${yamlScalar(MCP_CLIENT_PLUGIN)}`,
    "      config:",
    "        transport: stdio",
    `        serverName: ${yamlScalar(TOOL_UNIVERSE_SERVER_NAME)}`,
    // A sidecar that is down degrades the run; it must not refuse it.
    "        failOnStartupError: false",
    `        toolCallTimeoutMs: ${MCP_TOOL_CALL_TIMEOUT_MS}`,
    "        command: python3",
    "        args:",
    `          - ${yamlScalar(path.posix.join(path.posix.dirname(input.mcpServerPath), "tooluniverse_bridge.py"))}`,
    "        env:",
    `          EVIMED_TOOLUNIVERSE_GATEWAY_URL: ${yamlScalar(url)}`,
    `          EVIMED_WORKLOAD_TOKEN_FILE: ${yamlScalar(input.workloadTokenFile)}`,
    // The bridge keeps each result it returns as an immutable capture in the project workspace, the same
    // directory the research server publishes its captures into.
    ...(workspace ? [`          OPEN_SCIENCE_WORKSPACE_DIR: ${yamlScalar(workspace)}`] : []),
    "",
    "",
  ];
}

/**
 * Rows this patch may configure at all.
 *
 * Only the host-scope plugins are mounted in the host composition — the
 * bundle's patch inserts them — and a profile's `cordis.patch.yml` can reach
 * exactly those. The agent-scope plugins are mounted in agent scope from the
 * preset's own `agent.cordis.yml`, so naming them here does not override them:
 * DSH reports an unmatched target on stderr and drops the row, and the plugins
 * then run on their schema defaults while the deployment believes it configured
 * them. Their values travel as container environment instead, which the preset
 * rows read with `!!js` — see {@link runtimeEnvironment}.
 *
 * @param {ProfilePatchInput} input
 * @returns {string[]}
 */
function presetRows(input) {
  return [
    "# The two plugins the bundle mounts in the host composition. Every other",
    "# setting of ours travels as container environment, because a profile patch",
    "# cannot reach a row that a preset mounts.",
    // Profile overrides run after every bundle, regardless of install order.
    "- id: cite",
    "  disabled: true",
    "",
    "- id: evimed-seam-probe",
    "  config:",
    `    requiredEnforcement: ${yamlScalar(input.flags.requiredEnforcement)}`,
    `    dshVersion: ${yamlScalar(input.dshVersion)}`,
    "",
    "",
    "# Inside a container whose only writable place is the workspace nothing",
    "# needs approval; the only things that ask are attempts to leave the",
    "# sandbox, and an unattended run should refuse those rather than hang.",
    "#",
    "# The row is `approval` and its field is `policy`, both read from a running",
    "# host's own --dump-config. An earlier version of this file addressed a",
    "# `permission-presets` row with a `presets` list, which does not exist: the",
    "# patch was reported as an unmatched target on stderr and dropped, leaving",
    "# an unattended runtime on the stock policy that asks and then waits.",
    "- id: approval",
    "  config:",
    `    policy: ${yamlScalar(input.flags.hosted ? "never" : "ask")}`,
    "",
    "# The pair above has to be a NAMED preset, or nothing starts.",
    "#",
    "# `dsh-permission-presets` derives the default preset from the composed",
    "# sandbox mode and approval policy, and refuses to load when the pair",
    "# matches none of them: \"composed sandbox and approval defaults match no",
    "# preset; configure defaultPreset explicitly\". Its three shipped presets",
    "# pair a confined sandbox with `ask` and an unconfined one with `never` —",
    "# and a hosted run wants neither. It wants `workspace-write` with `never`,",
    "# because inside the sandbox nothing needs approval and the only things",
    "# that ask are attempts to leave it, which an unattended run should refuse.",
    "#",
    "# The table is replaced wholesale rather than extended. A local profile",
    "# restates the three shipped rows so a person keeps every preset they could",
    "# otherwise select. A hosted profile holds ONE: the browser's composer",
    "# offers every row of this table as an access mode, and the switch travels",
    "# as a `/permission <id>` command through the same prompt path a research",
    "# question takes — so a table that listed `danger-full-access` was a menu",
    "# item away from an unconfined sandbox, behind nothing but a checkbox.",
    "# The runtime-UI deny list never covered it, because it is not an API",
    "# method. With one row there is nothing to switch to.",
    "#",
    "# Hosted, the row also mounts without the command registry. `/permission`",
    "# was still listed in the `/` menu as a command of its own, and with one row",
    "# all it could do was answer, in English, which preset was current. A",
    "# private `commands` that nothing provides means its registration never",
    "# runs. The presets and the approval policy do not use the registry, and",
    "# the composer's chip sends `/permission` only to switch to another row,",
    "# of which there is none.",
    "- id: permission",
    // `isolate` is the loader's own entry option: the named service resolves in
    // a realm local to this row. The row's required services (`shell`,
    // `approval`, `sessions`, `sessionProjections`) still come from the parent,
    // so the row activates; `/permission` is registered inside an optional
    // `ctx.inject(['commands'])`, whose sub-fiber just stays pending. The boot
    // audit (`assertEntriesActivated`) walks loader entries, not sub-fibers,
    // and a fiber's state follows its own inject list only. Measured on
    // a live 0.1.5-rc.2 kernel booted with this patch: it boots, sessions
    // create, and `commands/list` no longer names `permission`. The chip stays
    // safe without the command: it returns before sending when the pick is
    // the current preset, and one row is all it can offer.
    ...(input.flags.hosted ? ["  isolate:", "    commands: true"] : []),
    "  config:",
    "    presets:",
    ...(input.flags.hosted
      ? [
          `      ${HOSTED_PERMISSION_PRESET}:`,
          "        sandbox: workspace-write",
          "        approval: never",
          `        name: ${yamlScalar(HOSTED_PERMISSION_PRESET_NAME)}`,
          `        description: ${yamlScalar(HOSTED_PERMISSION_PRESET_DESCRIPTION)}`,
        ]
      : [
          "      read-only:",
          "        sandbox: read-only",
          "        approval: ask",
          "      workspace-write:",
          "        sandbox: workspace-write",
          "        approval: ask",
          "      danger-full-access:",
          "        sandbox: danger-full-access",
          "        approval: never",
        ]),
    `    defaultPreset: ${yamlScalar(input.flags.hosted ? HOSTED_PERMISSION_PRESET : "workspace-write")}`,
  ];
}

/**
 * The socket plugins a deployment may switch off, by the variable their preset
 * row reads (`enabled: !!js process.env.<NAME> !== '0'`). Off, a plugin
 * registers nothing and the session runs on the kernel's own composition — the
 * control a plugin is measured against. Review and the citation tools are not
 * here: each already follows its own lever (the review module, the project's
 * plugin settings), and a second path to the same switch would disagree with it.
 */
export const SOCKET_PLUGIN_SWITCHES = Object.freeze({
  "evimed-duplicate-lines": "EVIMED_DUPLICATE_LINES_ENABLED",
  "evimed-guidance": "EVIMED_GUIDANCE_ENABLED",
  "evimed-run-policy": "EVIMED_RUN_POLICY_ENABLED",
  "evimed-evidence": "EVIMED_EVIDENCE_ENABLED",
  "evimed-capsule": "EVIMED_CAPSULE_ENABLED",
  // The capsule's recall and note tools alone; the methods and the conversation's context stay with `evimed-capsule`.
  // Whatever this says, an account on the native memory engine has no such tools (its runtime is given
  // EVIMED_MEMORY_GATEWAY_URL, and the preset's row reads that too).
  "evimed-capsule-memory": "EVIMED_CAPSULE_MEMORY_ENABLED",
  "evimed-screening": "EVIMED_SCREENING_ENABLED",
  "evimed-compaction": "EVIMED_COMPACTION_ENABLED",
});

/**
 * The environment the container must carry for the preset's rows to resolve.
 *
 * Every key here is read by a `!!js` expression in
 * `presets/evimed-universal/agent.cordis.yml`. The two files are a pair: a name
 * added on one side and not the other leaves a plugin on its schema default,
 * silently, which is the failure this whole split exists to make visible. A
 * test asserts every name this returns appears in the preset.
 *
 * The parameter is the settings half of {@link ProfilePatchInput} rather than
 * the whole of it: a launch plan holds these and has no gateway to validate, so
 * asking for the full input would make building an environment depend on
 * something it never reads.
 *
 * @typedef {Pick<ProfilePatchInput, 'presetSkillsDir'|'capabilitiesDir'|'capabilitySkillsDir'|'capsuleMethodsDir'|'personalSkillsDir'|'disabledPlatformSkills'|'disabledClientBundles'|'extensionProjectionFile'|'extensionGatewayUrl'|'vcrGatewayUrl'|'capsuleGatewayUrl'|'revisionGatewayUrl'|'publicSourceGatewayUrl'|'webSearchGatewayUrl'|'pluginConfig'|'modelGatewayTokenFile'|'attendanceAuthority'|'workloadTokenFile'|'bundleVersion'|'flags'|'limits'> & { compaction?: Record<string, string>, disabledToolsFile?: string, disabledPlugins?: readonly string[], loopxEnabled?: boolean, geoSkills?: boolean, timeZone?: string }} RuntimeEnvironmentInput
 *
 * @param {RuntimeEnvironmentInput} input
 * @returns {Record<string, string>}
 */
export function runtimeEnvironment(input) {
  const pluginConfig = input.pluginConfig ?? { revision: 0, enabled: true, settings: { timeoutMs: 15000 } };
  validatePluginConfig({ expectedRevision: pluginConfig.revision, enabled: pluginConfig.enabled, settings: pluginConfig.settings });
  const disabledPlugins = new Set(input.disabledPlugins ?? []);
  const unknownPlugins = [...disabledPlugins].filter((id) => !Object.hasOwn(SOCKET_PLUGIN_SWITCHES, id));
  // A name that switches nothing off would leave that plugin on while the
  // deployment believes it is off; config.mjs refuses it first.
  if (unknownPlugins.length) throw new Error(`Unknown socket plugin to switch off: ${unknownPlugins.join(", ")}`);
  return {
    // Every switch is always sent, so a row never falls back to its default
    // while the deployment believes it set one.
    ...Object.fromEntries(Object.entries(SOCKET_PLUGIN_SWITCHES)
      .map(([id, name]) => [name, disabledPlugins.has(id) ? "0" : "1"])),
    EVIMED_LOOPX_ENABLED: input.loopxEnabled === false ? "0" : "1",
    EVIMED_LOOPX_ROOT: "/opt/evimed/loopx",
    // Whether this runtime is a 「循证 GEO」 project's, and so carries the GEO method pack as a skill root. Per project, unlike
    // LoopX's switch above, and always sent: absent it reads as off, which is the right answer for every other runtime, but
    // "the control plane said no" is a value the preset reads rather than a name it failed to find.
    EVIMED_GEO_SKILLS: input.geoSkills === true ? "1" : "0",
    LOOPX_USAGE_PING: "0",
    DO_NOT_TRACK: "1",
    LOOPX_BIN: "/opt/evimed/venv/bin/loopx",
    EVIMED_CITE_ENABLED: pluginConfig.enabled ? "1" : "0",
    EVIMED_CITE_TIMEOUT_MS: String(pluginConfig.settings.timeoutMs),
    EVIMED_CITE_CONFIG_REVISION: String(pluginConfig.revision),
    // Absolute, because the skill loader resolves its roots with `path.resolve`
    // — a relative root lands under `process.cwd()`, which in a runtime
    // container is `/workspace`. The preset carried `./skills/core` and three
    // siblings, so every root pointed into the user's own upload directory:
    // nothing shipped was found, and an uploaded `skills/core/x/SKILL.md`
    // would have been read as an instruction. The row above it says default
    // root discovery is off for exactly that reason.
    EVIMED_PRESET_SKILLS_DIR: input.presetSkillsDir,
    EVIMED_CAPABILITIES_DIR: input.capabilitiesDir,
    EVIMED_CAPABILITY_SKILLS_DIR: input.capabilitySkillsDir,
    EVIMED_CAPSULE_METHODS_DIR: input.capsuleMethodsDir,
    EVIMED_PERSONAL_SKILLS_DIR: input.personalSkillsDir ?? '/opt/evimed/personal-skills',
    EVIMED_DISABLED_PLATFORM_SKILLS: JSON.stringify(input.disabledPlatformSkills ?? []),
    EVIMED_DISABLED_CLIENT_BUNDLES: JSON.stringify(input.disabledClientBundles ?? []),
    EVIMED_EXTENSION_PROJECTION_FILE: input.extensionProjectionFile ?? '',
    EVIMED_EXTENSION_GATEWAY_URL: input.extensionGatewayUrl ?? '',
    EVIMED_VCR_GATEWAY_URL: input.vcrGatewayUrl ?? '',
    EVIMED_CAPSULE_GATEWAY_URL: input.capsuleGatewayUrl,
    EVIMED_REVISION_AUTHORIZE_URL: input.revisionGatewayUrl ?? "",
    EVIMED_PUBLIC_SOURCE_GATEWAY_URL: input.publicSourceGatewayUrl ?? "",
    // The other half of the kernel's web registry. Absent until 2026-09-15,
    // which is why `evimed-web` registered a fetch provider and no search one
    // however the deployment was configured: the row reads this variable and
    // the container was never given it.
    EVIMED_WEB_SEARCH_GATEWAY_URL: input.webSearchGatewayUrl ?? "",
    EVIMED_MODEL_GATEWAY_TOKEN_FILE: input.modelGatewayTokenFile ?? "",
    EVIMED_ATTENDANCE_PUBLIC_KEY: input.attendanceAuthority?.publicKey ?? "",
    EVIMED_ATTENDANCE_USER_ID: input.attendanceAuthority?.userId ?? "",
    EVIMED_ATTENDANCE_PROJECT_ID: input.attendanceAuthority?.projectId ?? "",
    EVIMED_WORKLOAD_TOKEN_FILE: input.workloadTokenFile,
    EVIMED_BUNDLE_VERSION: input.bundleVersion,
    EVIMED_ASK_USER: input.flags.askUser ? "1" : "0",
    EVIMED_MEMORY_PERSON_MERGE_ENABLED: input.flags.memoryPersonMerge === true ? "1" : "0",
    EVIMED_MEMORY_FORGET_TARGETS_ENABLED: input.flags.memoryForgetTargets === true ? "1" : "0",
    EVIMED_MEMORY_FORGET_TOOL_HINT_ENABLED: input.flags.memoryForgetToolHint === true ? "1" : "0",
    EVIMED_MEMORY_SEARCH_HINT_ENABLED: input.flags.memorySearchHint === true ? "1" : "0",
    EVIMED_MEMORY_STANDING_INSTRUCTIONS_ENABLED: input.flags.memoryStandingInstructions === true ? "1" : "0",
    // Always sent, like every switch: the preset's `tool-ask-user` row reads it, and a name that is sent only when a caller
    // passes it would leave the row on the blocking tool while the deployment believes it chose the other.
    EVIMED_ASK_USER_MODE: input.flags.askUserMode === "timed" ? "timed" : "attended",
    // The `schedule` row of the socket's bundle reads it; 900 is the same default as the row's own.
    EVIMED_SCHEDULE_NEW_SESSION_INTERVAL_SECONDS: String(input.flags.scheduleNewSessionIntervalSeconds ?? 900),
    // The kernel's clock row reads it for a turn that carries no browser zone (config `runtimeTimeZone`).
    EVIMED_TIME_ZONE: String(input.timeZone ?? "Asia/Shanghai"),
    // The `tool-jobs` row's cap on turns a finished background command opens in a row (config `runtimeMaxConsecutiveJobWakes`).
    EVIMED_MAX_CONSECUTIVE_JOB_WAKES: String(integer(input.limits.maxConsecutiveJobWakes, 3)),
    EVIMED_CAPSULE_ACTIVE: input.flags.capsule ? "1" : "0",
    EVIMED_REVIEW_ENABLED: input.flags.review ? "1" : "0",
    // Where the control plane wrote the tools this runtime does not offer
    // (`syncRuntimeDshProfile`, the MCP server's own EVIMED_DISABLED_TOOLS).
    // The guidance row reads it to leave out a capability whose module tools
    // are off — 「循证 GEO」's for an account the module is not open to. A path,
    // not the list: the launch argv is built by the controller, which does not
    // hold the settings the list is derived from.
    EVIMED_DISABLED_TOOLS_FILE: String(input.disabledToolsFile ?? ""),
    // A nonsense limit falls back to the schema's own default rather than being
    // written through: a plugin reading `maxParallelChildren: -1` would honour
    // it, and a misconfiguration should not be able to stop delegation.
    EVIMED_DELIVERY_ATTEMPT_LIMIT: String(integer(input.limits.deliveryAttemptLimit, 3)),
    // Two limits where one variable used to carry both meanings: the children
    // a run may start over its life, and the children that may work at once
    // (also the screening wave). Non-blocking delegation is what made the
    // second one real.
    EVIMED_MAX_CHILDREN_TOTAL: String(integer(input.limits.maxChildrenTotal ?? input.limits.maxParallelChildren, 30)),
    EVIMED_MAX_CONCURRENT_CHILDREN: String(integer(input.limits.maxConcurrentChildren ?? input.limits.maxParallelChildren, 30)),
    // The wall-clock limit of one native sub-agent child, in ms (`OPEN_SCIENCE_RUNTIME_CHILD_MAX_MS`, 45 minutes by default).
    EVIMED_CHILD_MAX_MS: String(integer(input.limits.childMaxMs, 45 * 60_000)),
    EVIMED_MAX_STEPS: String(integer(input.limits.maxSteps, 200)),
    EVIMED_MAX_TOKENS: String(integer(input.limits.maxTokens, 400_000)),
    EVIMED_EVIDENCE_STALE_MINUTES: String(integer(input.limits.evidenceStaleMinutes, 10)),
    EVIMED_SCREENING_BATCH_SIZE: String(integer(input.limits.screeningBatchSize, 50)),
    // The compaction rows read these four with `!!js`, so all four are always
    // sent. Written out rather than spread from the caller for the reason this
    // whole function exists: the preset and this map are one contract in two
    // files, and a name that appears only when a caller happens to pass it is a
    // plugin left on its schema default while the deployment believes it
    // configured one. A test walks the preset's `process.env` names against
    // these keys in both directions.
    EVIMED_COMPACTION_THRESHOLD_RATIO: String(input.compaction?.EVIMED_COMPACTION_THRESHOLD_RATIO ?? 0.8),
    EVIMED_COMPACTION_RETAIN_RATIO: String(input.compaction?.EVIMED_COMPACTION_RETAIN_RATIO ?? 0.16),
    EVIMED_COMPACTION_MAX_TOKENS: String(integer(Number(input.compaction?.EVIMED_COMPACTION_MAX_TOKENS), 8192)),
    // The request size at which the run forces a compaction before the model
    // gateway would refuse the body. 0 is off; the launch plan derives it from
    // the gateway's own limit (`compactionConfigFromEnv`).
    EVIMED_COMPACTION_MAX_REQUEST_BYTES: String(integer(Number(input.compaction?.EVIMED_COMPACTION_MAX_REQUEST_BYTES), 0)),
  };
}

/**
 * @param {Record<string, string>} environment
 * @param {string} workloadTokenFile
 * @returns {string[]}
 */
function environmentRows(environment, workloadTokenFile) {
  const merged = { ...environment, EVIMED_WORKLOAD_TOKEN_FILE: workloadTokenFile };
  return Object.entries(merged)
    .filter(([, value]) => value != null && String(value) !== "")
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => {
      assertLiteral(String(value), `mcpEnvironment.${key}`);
      return `          ${key}: ${yamlScalar(String(value))}`;
    });
}

/**
 * The credentials file the kernel resolves `apiKeyEnv` references from.
 *
 * It is rewritten in place — atomically, every refresh interval — rather than
 * being injected as an environment variable, because a process environment is
 * fixed at exec time and a short-lived token that cannot be refreshed without a
 * restart is a token that will expire mid-run.
 *
 * The browser-session secret rides in the same file for the same reason: the
 * kernel reads its cookie key from here, so writing it anywhere else would mean
 * two credential stores with two lifetimes.
 *
 * @param {{ token: string|null, browserSessionSecret?: string|null }} input
 * @returns {string}
 */
export function renderCredentialsFile({ token, browserSessionSecret = null }) {
  if (token != null) assertLiteral(token, "workload token");
  if (browserSessionSecret != null) assertLiteral(browserSessionSecret, "browser-session secret");
  return [
    "# Generated by the control plane. Rewritten in place on every refresh.",
    "# Mode 0600. This is a short-lived workload token, not a provider key: the",
    "# provider key never enters this container.",
    // `version: 1` is not decoration. Without it the provider reads the file as
    // the pre-release flat layout and refuses to load — "uses the pre-release
    // flat layout. Add `version: 1` and nest the existing 1 entry under
    // `refs:`" — which fails the whole plugin tree, so the container exits
    // during boot rather than starting without credentials.
    "version: 1",
    // The kernel's own browser-session signing secret, seeded rather than
    // generated by the kernel.
    //
    // 0.1.2 authenticates every `/api` request, including on loopback. The
    // kernel's own route to a credential is a launch token printed on stdout,
    // which would mean scraping a container's log for a secret and racing its
    // boot. The cookie it accepts is an HMAC keyed by exactly this record, so
    // writing the key here lets the control plane mint the cookie before the
    // container exists — deterministic, and never printed anywhere.
    ...(browserSessionSecret == null
      ? []
      : [
        "records:",
        `  ${BROWSER_SESSION_CREDENTIAL_KEY}:`,
        "    kind: grant",
        "    payload:",
        "      version: 1",
        `      secret: ${yamlScalar(browserSessionSecret)}`,
      ]),
    ...(token == null ? ["refs: {}"] : ["refs:", `  ${WORKLOAD_TOKEN_REF}: ${yamlScalar(token)}`]),
    "",
  ].join("\n");
}

/**
 * Quotes a scalar so a value can never become YAML structure. Single quotes
 * with doubled inner quotes is YAML's own literal form and needs no escape
 * table.
 * @param {string} value @returns {string}
 */
export function yamlScalar(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** @param {unknown} value @param {number} fallback @returns {number} */
function integer(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

/**
 * A generated file must not be able to carry structure the generator did not
 * intend. A newline in a value would end the scalar and start a new row.
 * @param {string} value @param {string} field
 * @returns {void}
 */
function assertLiteral(value, field) {
  const text = String(value ?? "");
  if (/[\r\n\0]/.test(text)) {
    throw new Error(`evimed: ${field} must not contain control characters (generated YAML would be reshaped by it)`);
  }
}
