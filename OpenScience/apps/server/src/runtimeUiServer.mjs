import { setTimeout as delay } from 'node:timers/promises';
import {withSessionPromptAdmission} from './runtimePromptAdmission.mjs';
import { reportUploadOwnershipFailure } from './uploadOwnership.mjs';
import { handleManagedBrowserRequest } from './managedBrowserRoutes.mjs';
import { EVIMED_PRESET } from "./dshProfilePatch.mjs";
import { MODEL_REASONING_EFFORTS } from "./modelReasoningPolicy.mjs";
import { CHAT_PRESENTATION } from "./dshProfilePatch.mjs";
/** The native browser application on an isolated origin, with immutable per-frame project bindings. */
import { createServer } from "node:http";
import path from "node:path";
import { SEAMS } from "@evimed/harness-port";

import { CAPABILITY_DISPLAY, capabilityBrief, capabilityListed, errorCodeMessage, isDeniedRuntimeUiHostRoute, isDeniedRuntimeUiMethod, isRuntimeUiSettingsRead, RUNTIME_UI_ANSWERED_HOST_ROUTES, RUNTIME_UI_ANSWERED_METHODS, RUNTIME_UI_SETTINGS_READ, RUNTIME_UI_WORKSPACE_PATH_METHODS, runtimeUiMethodFromPath, RUNTIME_UI_READ_ROUTES, runtimeUiReadRouteRefusal, runtimeUiScheduleRefusal, runtimeUiSettingsAnswer, runtimeUiWorkspacePathRefusal } from "@evimed/domain";
import { assertSpendWithinLimits } from "./usageMetering.mjs";

import { assertNoSymlinkPath, HttpError, mimeFor, openScopedFileNoFollow, readBody, readStableFileHandle } from "./security.mjs";
import { RUNTIME_UI_FRAME_COOKIE, parseRuntimeUiFramePath, runtimeUiCookie, runtimeUiOrigins, validateRuntimeUiFrame } from "./runtimeUiFrames.mjs";
import { runtimeUiBootstrapSource } from "./runtimeUiDocument.mjs";
import { IMMUTABLE_UI_CACHE, PLUGIN_CHUNK_ASSET, ROOT_PLUGIN_RUNTIME_ASSET, SHARED_UI_ASSET_PREFIX, isImmutableRuntimeUiAsset } from "./runtimeManager.mjs";

/**
 * The methods that make the deployment spend money.
 *
 * Only prompting does: everything else the application calls reads state,
 * navigates or renders. Refusing those on a spend cap would lock someone out
 * of work they have already paid for.
 */
export const RUNTIME_UI_SPENDING_METHODS = new Set(["session/prompt"]);

/** The composer's raw-byte attachment route (`dsh-client-file-upload`). */
export const RUNTIME_UI_UPLOAD_METHOD = "session/uploadFileBinary";

/**
 * How long a frame's release waits for its connections to report closed. A
 * destroyed socket closes within a tick; the bound is for one that never says
 * so, which must not hold the release — and the shell's next start behind
 * it — open.
 */
const FRAME_RELEASE_WAIT_MS = 2_000;

/** Browser cookies are accepted only from these explicit deployment origins.
 * Origin-less automation must use the control plane's authenticated API; this
 * browser surface deliberately has no implicit internal-client exception.
 * @param {any} req @param {Record<string, any>} config
 */
function assertBrowserOrigin(req, config) {
  const origin = req.headers.origin;
  const allowed = [config.runtimeUiPublicOrigin, config.publicUrl].some((value) => {
    try {
      const url = new URL(value);
      return ["https:", "http:"].includes(url.protocol) && url.origin === origin;
    } catch { return false; }
  });
  if (typeof origin !== "string" || !allowed) {
    throw new HttpError(403, "runtime_ui_origin_denied", "The runtime UI requires an allowed browser Origin.");
  }
}

/**
 * @param {Record<string, any>} config @param {any} project @param {string} method
 * @param {boolean} [boundWorkspace] @param {any} [usageLedger] @param {any} [runtimeManager]
 * @param {((project: any, payload: any) => Promise<void>) | null} [balanceGate] the research allowance's question
 * @param {any} [payload] the native RPC's payload, for a method that carries one
 */
async function authorizeMethod(config, project, method, boundWorkspace = false, usageLedger = null, runtimeManager = null, balanceGate = null, payload = null) {
  if (isDeniedRuntimeUiMethod(method) && !(method === "workspace/create" && boundWorkspace)) {
    throw new HttpError(403, "runtime_ui_method_denied", `${method} is not available in the hosted surface.`);
  }
  if (RUNTIME_UI_SPENDING_METHODS.has(method)) {
    runtimeManager?.assertInteractiveRuntimeAvailable(project);
    if (usageLedger) await usageLedger.assertWithinLimits(project.userId, {
      dailyLimit: Number(config.userDailySpendLimit) || 0,
      weeklyLimit: Number(config.userWeeklySpendLimit) || 0,
    });
    else await assertSpendWithinLimits(config, project.userId);
    // A message steered into a turn that is already running is that work's own:
    // refusing it would cut in-flight work off for a balance, which no verdict
    // here may do. Every other prompt begins a turn, and is asked.
    if (balanceGate && payload?.args?.request?.mode !== "steer") await balanceGate(project, payload);
  }
}

/**
 * A workspace-file read is held to this project's workspace before it is
 * forwarded. The kernel resolves the path against the workspace and, for the
 * five reading methods, never confines it (see `RUNTIME_UI_WORKSPACE_PATH_METHODS`
 * in `@evimed/domain`); this is the confinement, on both transports, with
 * the same refusal the method deny list gives.
 * @param {string | null} method @param {unknown} payload @param {string} workspaceRoot @param {any} project
 */
async function assertWorkspacePath(method, payload, workspaceRoot, project) {
  const refusal = runtimeUiWorkspacePathRefusal(method, payload, workspaceRoot)
    ?? runtimeUiScheduleRefusal(method, payload, workspaceRoot, EVIMED_PRESET);
  if (refusal) throw new HttpError(403, "runtime_ui_method_denied", `${method} refused: ${refusal}.`);
  if (!WORKSPACE_PATH_METHODS.has(method)) return;
  const args = /** @type {any} */ (payload).args;
  const local = value => path.resolve(project.workspaceDir,
    value.startsWith("/") ? path.posix.relative(workspaceRoot, value) : value);
  const files = [local(args.path)];
  if (method === "workspaceFiles/readBytes" && args.options?.baseFile !== undefined) {
    const base = local(args.options.baseFile);
    files[0] = args.path.startsWith("/") ? local(args.path) : path.resolve(path.dirname(base), args.path);
    files.push(base);
  } else if (method === "workspaceFiles/readRelated") {
    files.push(path.resolve(path.dirname(files[0]), args.relativePath));
  }
  for (const file of files) {
    try { await assertNoSymlinkPath(project.workspaceDir, file, { allowMissingTail: true }); }
    catch { throw new HttpError(403, "runtime_ui_method_denied", `${method} refused: the file path is not available inside this workspace.`); }
  }
}

const WORKSPACE_PATH_METHODS = new Set(RUNTIME_UI_WORKSPACE_PATH_METHODS);

/** The file-panel calls that are a person opening one file (`observeFileOpen`). */
const FILE_OPEN_METHODS = new Set(["workspaceFiles/read", "workspaceFiles/readAll", "workspaceFiles/readBytes", "officeToPdf/render"]);

/** Serve native Markdown media through the same descriptor-bound file boundary as the artifact reader.
 * @param {any} req @param {any} res @param {URL} url @param {any} project
 * @param {string} workspaceRoot @param {number} maxBytes @param {() => Promise<any>} revalidate
 */
async function serveWorkspaceMedia(req, res, url, project, workspaceRoot, maxBytes, revalidate) {
  if (!["GET", "HEAD"].includes(req.method)) { sendDenied(res, "workspace media method"); return; }
  const values = url.searchParams.getAll("path");
  if (values.length !== 1 || [...url.searchParams.keys()].some(key => key !== "path")) {
    throw new HttpError(400, "runtime_ui_endpoint_invalid", "One workspace media path is required.");
  }
  const file = values[0];
  if (!file.startsWith("/") || runtimeUiWorkspacePathRefusal("workspaceFiles/readBytes", { args: { path: file } }, workspaceRoot)) {
    throw new HttpError(403, "path_forbidden", "The media path is outside this project's workspace.");
  }
  const target = path.resolve(project.workspaceDir, path.posix.relative(workspaceRoot, file));
  const opened = await openScopedFileNoFollow(project.workspaceDir, target).catch(error => {
    if (error?.code === "ENOENT") throw new HttpError(404, "file_not_found", "File not found.");
    throw error;
  });
  try {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || opened.stat.size > maxBytes) {
      throw new HttpError(413, "file_too_large", "The media file exceeds the read limit.");
    }
    const bytes = req.method === "HEAD" ? null : await readStableFileHandle(opened.handle, opened.stat);
    await revalidate();
    res.writeHead(200, {
      "Content-Type": mimeFor(target), "Content-Length": String(opened.stat.size),
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
    });
    res.end(bytes);
  } finally { await opened.handle.close(); }
}

const exactFields = (value, fields) => value !== null && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

/** Only register the directory already selected and isolated by this frame's runtime. */
function isBoundWorkspaceRegistration(body, cwd) {
  return exactFields(body, ["type", "rpcId", "method", "payload"]) && body.type === "client-request"
    && typeof body.rpcId === "string" && body.rpcId.length > 0 && body.rpcId.length <= 128
    && body.method === "workspace/create" && exactFields(body.payload, ["args"])
    && exactFields(body.payload.args, ["request"]) && exactFields(body.payload.args.request, ["path"])
    && typeof cwd === "string" && cwd.startsWith("/") && body.payload.args.request.path === cwd;
}

/** @param {unknown} value @returns {string} HTML-safe text */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] ?? char
  ));
}

/**
 * What a reader should be told a raw code means.
 *
 * The page used to print the code itself as its whole explanation, so the
 * first thing a researcher saw when the deployment was at its runtime ceiling
 * was the words `runtime_limit_exceeded` (2026-09-15 walk, A4/D5). Every code
 * the control plane raises already has a Simplified Chinese sentence in
 * `@evimed/domain`; this routes through it, and adds the one sentence the
 * table cannot carry because it is about this surface rather than the code:
 * a conversation that cannot start because another is running is waited out or
 * freed, not retried. The same words as the shell's own (`RuntimeUiFrame`).
 *
 * @param {string} code
 */
function noticeDetail(code) {
  // The deployment's full house is waited out by the shell and the researcher's
  // own ceiling is theirs to lift; the words say which (`RuntimeUiFrame`).
  if (code === "runtime_capacity_full") return "所有研究环境都在使用中，空出后会自动开始。";
  if (code === "runtime_limit_exceeded") return "你同时进行的研究已达上限，先结束一个再试。";
  return errorCodeMessage(code);
}

/**
 * A page, not JSON, because everything served here is loaded by a browser as a
 * frame or a navigation: JSON would render as text the person cannot act on.
 *
 * @param {any} res @param {number} status @param {string} title
 * @param {string} detail a second line, or "" when the title says it all —
 *   the shell then shows the title
 * @param {{ code?: string, shellOrigin?: string }} [context] What to tell the
 *   embedding shell. Without it the shell learns nothing until its own 30 s
 *   deadline fires and blames a slow cold start for a refusal the server
 *   already named — which is exactly what the walk recorded (A8).
 */
function sendNotice(res, status, title, detail, context = {}) {
  const { code, shellOrigin } = context;
  // The bridge is not loaded on this page: it ships with the kernel's own
  // application, and this page is served instead of it. So the notice posts
  // for itself, with no frame claims and no sequence — the shell accepts it on
  // origin and source alone, and it selects a message rather than granting
  // anything.
  const announce = shellOrigin
    ? `<script>try{parent.postMessage({type:"evimed.runtime-ui.notice",version:1,`
      + `code:${JSON.stringify(String(code ?? ""))},title:${JSON.stringify(title)},`
      + `detail:${JSON.stringify(detail)}},${JSON.stringify(shellOrigin)})}catch(e){}</script>`
    : "";
  const body = `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title>`
    + `<body style="font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;`
    + `display:flex;align-items:center;justify-content:center;height:100vh;margin:0;color:#3f3a36">`
    + `<div style="text-align:center;max-width:36rem;padding:0 1.5rem">`
    + `<p style="font-weight:600;margin:0 0 8px">${escapeHtml(title)}</p>`
    + (detail ? `<p style="margin:0;color:#8a8178;font-size:14px;line-height:1.6">${escapeHtml(detail)}</p>` : "")
    + `</div>`
    + `</body>${announce}`;
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(body)),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

/**
 * A refusal the calling page can read, and the audit row can name.
 *
 * JSON rather than {@link sendNotice}'s page: these are reached by the
 * application's own `fetch`, not by a navigation, so a rendered notice would
 * arrive as a body no error surface can act on. Shared by the two refusals --
 * the method one and the route one -- because they answer the same question
 * about different halves of the surface, and a second copy of the shape is how
 * one of them quietly stops matching the other.
 *
 * @param {any} res @param {string} subject
 */
function sendDenied(res, subject) {
  const payload = JSON.stringify({
    error: { code: "runtime_ui_method_denied", message: `${subject} is not available in the hosted surface.` },
  });
  res.writeHead(403, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(payload)),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

/** @param {any} socket @param {number} status @param {string} code */
function destroyUpgrade(socket, status, code) {
  try {
    socket.write(`HTTP/1.1 ${status} ${code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch { /* the peer may already be gone */ }
  socket.destroy();
}

/** @param {Record<string, any>} config @param {any} payload */
function assertNativeModelSelection(config, payload) {
  const request = payload?.args?.request;
  if (!exactFields(payload, ["args"]) || !exactFields(payload.args, ["request"])
    || !request || typeof request !== "object" || Array.isArray(request)
    || Object.keys(request).some(key => !["sessionId", "provider", "model", "reasoningEffort"].includes(key))
    || typeof request.sessionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(request.sessionId)
    || request.provider !== "deepseek-official" || request.model !== config.deepseekModel
    || (request.reasoningEffort !== undefined && !MODEL_REASONING_EFFORTS.includes(request.reasoningEffort))) {
    throw new HttpError(403, "runtime_ui_model_selection_forbidden", "Only the certified model's thinking intensity can be changed.");
  }
}

/**
 * `agentRuns` is the run ledger a message steered into a running turn is
 * counted on (`recordSteer`); `audit` reports a count that could not be written.
 * @param {{ config: Record<string, any>, pasteRangeIndex?: any, store: any, runtimeManager: any, onGoalBarAction?: ((project: any, sessionId: string, op: "pause" | "start") => Promise<void>) | null, agentRegistry?: any, usageLedger?: any, balanceGate?:((project:any,payload:any)=>Promise<void>)|null, authorizePrompt?:(project:any,sessionId:string)=>Promise<void>, preparePrompt?:((project:any,request:any)=>Promise<any>)|null, recordPromptActor?:((user:any,project:any,request:any)=>Promise<any>)|null, recordPromptAttendance?:((user:any,project:any,request:any)=>Promise<any>)|null, bindResultRevision?:((user:any,project:any,request:any)=>Promise<any>)|null, bindVcrReference?:((user:any,project:any,request:any)=>Promise<any>)|null, bindGeoPlan?:((user:any,project:any,request:any)=>Promise<any>)|null, prepareGeoPlan?:((user:any,project:any,request:any)=>Promise<any>)|null, prepareSelections?:((user:any,project:any,request:any,pasted?:{text:string,spans:any[]})=>Promise<any>)|null, authorizeMutation?:((operation:()=>Promise<any>)=>Promise<any>)|null,
 *   recordUploadSuccess?: ((project:any,upload:any)=>Promise<any>)|null, recordUploadOwnership?: ((project:any,upload:any)=>Promise<any>)|null,
 *   recordUploadAttempt?: ((project: any) => Promise<void>) | null, managedBrowser?: any, sourceDeletion?: any, authorizeOpenSession?:((user:any,project:any,sessionId:string)=>Promise<void>)|null,
 *   resolveDelegatedFrame?:((user:any,delegation:any,options?:{recheck?:any})=>Promise<{project:any,principal:any}>)|null,
 *   createDelegatedPolicy?:((identity:any)=>Promise<any>)|null,
 *   agentRuns?: { recordSteeredInput: (project: any, sessionId: string, requestId: string, text?: string) => Promise<any>, noteStopRequest?: (project: any, target: { sessionId?: string | null, runId?: string | null }) => Promise<string | null> } | null,
 *   noteFileRead?: ((project: any, opened: { path: string }) => Promise<unknown>) | null,
 *   audit?: (event: string, detail: Record<string, any>) => Promise<void> }} deps
 * @returns {{ server: import('node:http').Server, releaseFrame: (frameId: string, userId: string) => Promise<number>, refreshFrameBinding: (renewed: any) => number, listen: (port?: number, host?: string) => Promise<any>, address: () => any, close: () => Promise<void> }}
 */
export function createRuntimeUiServer({ config, pasteRangeIndex = null, store, runtimeManager, onGoalBarAction = null, agentRegistry = null, usageLedger = null, balanceGate = null, authorizePrompt = null, preparePrompt = null, recordPromptActor = null, recordPromptAttendance = null, bindResultRevision = null, bindVcrReference = null, bindGeoPlan = null, prepareGeoPlan = null, prepareSelections = null, authorizeMutation = null,
  agentRuns = null, managedBrowser = null, sourceDeletion = null, authorizeOpenSession = null, recordUploadAttempt = null, recordUploadSuccess = null, recordUploadOwnership = null, noteFileRead = null, resolveDelegatedFrame = null, createDelegatedPolicy = null, audit = async () => {} }) {
  const capturePasteRanges = config.memorySourceEnvelopeEnabled === true || config.memoryClinicalSegmentsEnabled === true
    || config.memoryAccountPresentationEnabled === true || config.frontierSourcedInterestsEnabled === true;
  // The original bytes of a native upload are kept for the study's data intake beside the kernel's own copy. A failed
  // copy (the project's capacity, the ledger) is that copy's failure: the upload the kernel already stored stands.
  /** @param {any} project @param {any} upload */
  const keepUploadOriginal = async (project, upload) => {
    try {
      await recordUploadSuccess?.(project, upload);
    } catch (error) {
      await audit("vcr.upload_original.record", { userId: project.userId, projectId: project.id,
        code: /** @type {any} */ (error)?.code ?? "vcr_upload_original_unavailable" }).catch(() => {});
    }
  };
  /** @param {any} project @param {string} sessionId @param {string} fileId */
  const recordAttachmentOwner = async (project, sessionId, fileId) => {
    try { await recordUploadOwnership?.(project, { namespace: 'runtime-attachment', fileId, sessionId }); }
    catch (error) {
      // The upstream upload has already succeeded; do not turn it into a client-visible failure.
      await reportUploadOwnershipFailure(() => audit('file.upload_ownership', { userId: project.userId, projectId: project.id,
        code: /** @type {any} */ (error)?.code ?? 'upload_ownership_unavailable' }));
    }
  };
  /** The person's signed attendance receipt, written before the prompt is forwarded and never a reason to refuse it (review F5):
   * a missing receipt makes the turn read as unattended at worst. The writer counts its own failures
   * (`open_science_attendance_receipt_write_failures_total`). @param {any} user @param {any} project @param {any} request */
  const attend = async (user, project, request) => {
    try { await recordPromptAttendance?.(user, project, request); } catch { /* isolated: open_science_attendance_receipt_write_failures_total */ }
  };
  const delegatedPolicies = new Map();
  function pruneDelegatedPolicies() {
    for (const [id, value] of delegatedPolicies) if (value.expiresAt <= Date.now()) { value.policy.dispose(); delegatedPolicies.delete(id); }
  }
  /**
   * The researcher opening a file in the kernel's own file panel is a use of the run that delivered it (`LearningEvidence.noteFileUse`): the
   * panel reads it with `workspaceFiles/read`, `readAll` or `readBytes`, or renders an Office file (`officeToPdf/render`). A read of an asset a
   * preview embeds (`readBytes` with a `baseFile`), a listing and a stat are not an opening. Called once the call has passed the path
   * confinement and immediately before it is forwarded, on both transports. An observation, not a check: it never refuses, nothing waits
   * for it, and a failure is the evidence ledger's.
   * @param {any} project @param {string | null} method @param {any} payload the native `{ args: { path } }`
   */
  function observeFileOpen(project, method, payload) {
    if (!noteFileRead || !method || !FILE_OPEN_METHODS.has(method)) return;
    const args = payload?.args;
    if (typeof args?.path !== "string" || !args.path || (method === "workspaceFiles/readBytes" && args.options?.baseFile !== undefined)) return;
    try {
      const root = runtimeManager.runtimeWorkspaceRoot(project);
      const relative = args.path.startsWith("/") ? path.posix.relative(root, args.path) : args.path;
      void Promise.resolve(noteFileRead(project, { path: relative })).catch(() => {});
    } catch { /* an observation never decides */ }
  }

  /**
   * A message the researcher sends into a turn that is running is counted on
   * the run it steers, so the learning loop's correction trigger has an in-run
   * source (`AgentRunStore.recordSteeredInput`).
   *
   * `mode` is the kernel's own delivery vocabulary: `queue` hands the message
   * to the agent's follow-up, which becomes the sole message of a turn of its
   * own — and so of a run of its own in the ledger — while `steer` hands it to
   * the running turn at its next step (DSH `Agent.followup` / `Agent.steer`;
   * the composer sends `steer` on Ctrl/⌘+Enter while the agent is busy). Only
   * the second is input to a run already going. The queue dock's own steer
   * button is `session/updateQueue`, which this deployment denies, so a
   * `session/prompt` is the one way a steer reaches the kernel from here.
   *
   * Called once the prompt has passed every refusal this surface can give and
   * immediately before it is forwarded, on both transports. An observation, not
   * a check: it never refuses, and a count that could not be written is
   * audited while the message goes on.
   * @param {any} project @param {any} payload the native `{ args: { request } }`
   */
  async function recordSteer(project, payload) {
    const request = payload?.args?.request;
    if (!agentRuns || request?.mode !== "steer") return;
    try {
      // Their words as typed, for the learning loop: a steer is the researcher's own correction of the run that is going.
      const text = Array.isArray(request.content)
        ? request.content.filter((/** @type {any} */ part) => part?.type === "text" && typeof part.text === "string").map((/** @type {any} */ part) => part.text).join("\n") : "";
      await agentRuns.recordSteeredInput(project, request.sessionId, request.requestId, text);
    } catch (error) {
      await audit("run.correction.observe", {
        userId: project.userId, projectId: project.id,
        code: typeof error?.code === "string" ? error.code : "run_correction_observe_failed",
        detail: "runtime-ui",
      }).catch(() => {});
    }
  }

  /**
   * A stop pressed in the kernel's own window (`session/cancel`) is the researcher's, and is noted on the run it
   * stops before it reaches the kernel (review F4): the monitor reading the aborted turn would otherwise write a
   * cancel nobody is named for, which is not charged. The durable intent also invalidates unsent automatic
   * continuations. An observation, not a check: a stop is never held back because its intent could not be
   * written (principle 19) — the failure is audited and the stop goes on to the kernel.
   * @param {any} project @param {any} payload the native `{ args: { request: { sessionId } } }`
   */
  async function recordStop(project, payload) {
    if (!agentRuns?.noteStopRequest) return;
    const args = payload?.args;
    const sessionId = args?.request?.sessionId ?? args?.sessionId;
    if (typeof sessionId !== "string" || !sessionId) return;
    try {
      await agentRuns.noteStopRequest(project, { sessionId });
    } catch (error) {
      await audit("run.stop.observe", {
        userId: project.userId, projectId: project.id,
        code: typeof error?.code === "string" ? error.code : "run_stop_observe_failed",
        detail: "runtime-ui",
      }).catch(() => {});
    }
  }
  /**
   * A conversation opened on a cold kernel asks LoopX's bar before the kernel has taken the session up: the answer is `session_unavailable`,
   * the bar's client does not ask again, and the conversation shows no bar until the page is reloaded (`deps-version.json` `loopx.notes`). So
   * that one answer is asked again here while the kernel takes the session up, and the client reads whatever comes of it.
   * Delete when the plugin retries its first read.
   * @param {any} project @param {any} payload the bar's `read` request @param {Buffer} body what the kernel answered
   * @param {AbortSignal} [signal] the downstream request
   */
  async function goalBarReadOnceSessionOpens(project, payload, body, signal) {
    let answer;
    try { answer = JSON.parse(body.toString("utf8")); } catch { return body; }
    if (answer?.result?.value?.result?.code !== "session_unavailable") return body;
    const waitMs = Number(config.runtimeGoalBarReadWaitMs ?? 0);
    if (!(waitMs > 0)) return body;
    const budget = AbortSignal.timeout(Math.min(2_147_483_647, Math.ceil(waitMs)));
    const stop = signal ? AbortSignal.any([signal, budget]) : budget;
    while (!stop.aborted) {
      try { await delay(1000, undefined, { signal: stop }); }
      catch { break; }
      if (stop.aborted) break;
      const value = await runtimeManager.goalBar(project, payload, stop).catch(() => null);
      if (value?.v === payload.v.replace("request", "response") && value.result?.code !== "session_unavailable") {
        return Buffer.from(JSON.stringify({ ...answer, result: { ok: true, value } }), "utf8");
      }
    }
    return body;
  }
  /** Freeze the route (and the methods) of an input before forwarding the native request, never changing it. A failure refuses nothing,
   * except a selected GEO request whose route could not be preserved (`definitivelyRejected`). */
  async function prepareNativeContext(project, payload) {
    if (!preparePrompt) return;
    try {
      const prepared = await preparePrompt(project, payload?.args?.request);
      if (prepared?.supplementFailure) await audit("handbook.native.prepare", { userId: project.userId, projectId: project.id, code: prepared.supplementFailure }).catch(() => {});
    }
    catch (error) {
      await audit("native.route.prepare", { userId: project.userId, projectId: project.id,
        code: typeof error?.code === "string" ? error.code : "native_route_unavailable" }).catch(() => {});
      if (error?.definitivelyRejected) throw error;
    }
  }
  // An explicit selection is part of this operation's authority, not an
  // optional supplement. Refuse stale selections without forwarding a prompt
  // that silently loses the user's target. Strip our envelope before DSH.
  async function prepareNativePlan(user, project, payload) {
    const request = payload?.args?.request;
    let pasted;
    if (request?.evimedPasteRanges !== undefined) {
      if (capturePasteRanges && user.id === project.userId) pasted = pasteRangeIndex?.record(project, request, request.evimedPasteRanges);
      delete request.evimedPasteRanges;
    }
    if (request?.geoPlanContext !== undefined && prepareGeoPlan) await prepareGeoPlan(user, project, request);
    if (request && prepareSelections) await prepareSelections(user, project, request, pasted);
  }
  async function bindNativeResult(user, project, payload) {
    const request = payload?.args?.request;
    if (!request) return;
    if (request.evimedVcrReference !== undefined) {
      if (!bindVcrReference) throw new HttpError(503, "vcr_unavailable", "Research selection is unavailable.");
      await bindVcrReference(user, project, request);
      delete request.evimedVcrReference;
    }
    if (request.geoPlanContext !== undefined) {
      if (!bindGeoPlan) throw new HttpError(503, "geo_plan_context_unavailable", "Planning context is unavailable.");
      await bindGeoPlan(user, project, request);
      delete request.geoPlanContext;
    }
    if (!bindResultRevision && request.evimedResultRevision === undefined) return;
    if (!bindResultRevision) throw new HttpError(503, "result_revision_unavailable", "Result revision is unavailable.");
    await bindResultRevision(user, project, request);
    delete request.evimedResultRevision;
  }
  /** The authenticated frame supplies the actor. Failed derived binding keeps core research usable and extension access unbound.
   * @param {any} user @param {any} project @param {any} payload */
  async function recordNativeActor(user, project, payload) {
    if (!recordPromptActor) return;
    try { await recordPromptActor(user, project, payload?.args?.request); }
    catch (error) {
      await audit("extension.actor.bind", { userId: user.id, projectId: project.id,
        code: typeof error?.code === "string" ? error.code : "extension_access_denied" }).catch(() => {});
    }
  }
  async function authorizePromptSession(project, payload) {
    if (!authorizePrompt) return;
    // The existing native wire uses payload.args.request on both HTTP RPC and
    // mux opens, exactly as DshRuntimeAdapter.prompt and callKernel produce.
    const sessionId = payload?.args?.request?.sessionId;
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > 128) {
      throw new HttpError(400, "runtime_ui_prompt_invalid", "A native prompt must name its session.");
    }
    await authorizePrompt(project, sessionId);
  }
  const upgradeSockets = new Set();
  /** Only live transports are indexed. Renewal updates their short ticket, never their login. */
  const frameConnections = new Map();
  function trackFrame(snapshot, claims, transport) {
    const connections = frameConnections.get(claims.frameId) ?? new Set();
    const connection = { snapshot, claims, transport };
    connections.add(connection);
    frameConnections.set(claims.frameId, connections);
    const remove = () => {
      connections.delete(connection);
      if (!connections.size && frameConnections.get(claims.frameId) === connections) frameConnections.delete(claims.frameId);
      transport.removeListener("close", remove);
      transport.removeListener("finish", remove);
    };
    transport.once("close", remove);
    transport.once("finish", remove);
    if (transport.destroyed || transport.writableFinished) remove();
  }
  /**
   * Where a notice page may announce itself, or "" when this deployment has no
   * valid pair of origins.
   *
   * `runtimeUiOrigins` THROWS on an unconfigured or malformed pair — it is the
   * validator, not a getter — so reading it eagerly here threw during server
   * construction for every deployment that does not serve this surface, and
   * `createWebApiApp` never finished listening. Caught rather than hoisted out
   * of the constructor because a notice page that cannot name its parent is
   * still a notice page: it renders, it just does not post.
   */
  const noticeShellOrigin = () => {
    try { return runtimeUiOrigins(config).shellOrigin; } catch { return ""; }
  };
  const shellOrigin = noticeShellOrigin();

  /**
   * The capability cards the kernel's blank-session hero offers, resolved once.
   *
   * Carried in the frame's bootstrap object rather than fetched by the frame:
   * the hero renders on first paint, and a card grid that arrives a round-trip
   * later is a start screen that changes under the reader. It is also the only
   * way the plugin can have them at all — its body is serialized with
   * `toString()` into a browser bundle that may import nothing, and it sits on
   * an origin with no session of ours.
   *
   * Names come from `@evimed/domain`'s display table, so the cards inside the
   * frame and the 「科研能力」 page outside it say the same words. A capability
   * the table has no name for is left out rather than shown by its id: a start
   * screen is the wrong place to meet `dataset-research-scoping`.
   *
   * Each card also carries the display table's one-line description and the
   * manifest's typical duration, which the frame's `/能力` command shows beside
   * the title (2026-09-18 plan, §7.3).
   *
   * @returns {Promise<{ id: string, title: string, category: string, brief: string, summary: string, minutes: readonly number[], listed: boolean }[]>}
   */
  let capabilityCards = null;
  async function heroCapabilities() {
    if (capabilityCards) return capabilityCards;
    if (!agentRegistry) return (capabilityCards = []);
    try {
      const registry = await agentRegistry;
      capabilityCards = registry.list()
        .map((agent) => ({ agent, display: CAPABILITY_DISPLAY[agent.id] }))
        .filter((entry) => entry.display)
        .map(({ agent, display }) => ({
          id: agent.id,
          title: display.title,
          category: display.category,
          brief: capabilityBrief(display.title, display.starterPrompts[0] ?? ""),
          summary: display.description,
          minutes: agent.estimatedMinutes,
          // What the tool's own page shows above the composer: the three
          // example questions, what the run hands back, and whether it needs
          // material of the researcher's before it can start.
          starters: display.starterPrompts.slice(0, 3),
          outputs: (display.outputs ?? []).slice(0, 4),
          limits: (display.knownLimits ?? []).slice(0, 4),
          materials: typeof display.materials === "string" ? display.materials : "",
          // Kept in the catalogue so a session bound to it by id still shows
          // its chip, and left out of the frame's tool list: the 「循证 GEO」
          // capabilities are opened by their own module (`display.listed`).
          listed: capabilityListed(agent.id),
        }))
        .sort((left, right) => left.category.localeCompare(right.category, "zh") || left.title.localeCompare(right.title, "zh"));
    } catch {
      // A catalogue that cannot be read costs the cards, never the session.
      capabilityCards = [];
    }
    return capabilityCards;
  }

  /**
   * @param {any} req @param {any} res
   * @returns {Promise<Record<string, any>>} the project this request addresses
   */
  async function resolveFrame(req, res, { recheck = null } = {}) {
    const frame = parseRuntimeUiFramePath(req.url ?? "/");
    const { user, session } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    const claims = validateRuntimeUiFrame({ config, req, user, session, frameId: frame.frameId });
    if (claims.version === 2) {
      if (!resolveDelegatedFrame || !createDelegatedPolicy) throw new HttpError(403, "runtime_ui_frame_invalid", "This deployment cannot open the delegated frame.");
      const resolved = await resolveDelegatedFrame(user, claims.delegation, { recheck });
      if (resolved.project.userId !== claims.delegation.ownerId || resolved.project.id !== claims.projectId
        || resolved.principal.actorId !== user.id) throw new HttpError(403, "runtime_ui_frame_invalid", "The delegated frame identity changed.");
      pruneDelegatedPolicies();
      let existing = delegatedPolicies.get(frame.frameId);
      if (!existing) {
        if (delegatedPolicies.size >= 1024) throw new HttpError(503, 'runtime_ui_frame_limit', 'Too many active shared conversation frames.');
        const promise = Promise.resolve().then(() => createDelegatedPolicy({ user, ...resolved, claims }));
        // Concurrent bootstrap/assets share one registry, especially pending
        // native questions that are delivered on MUX and answered over HTTP.
        existing = { userId: user.id, expiresAt: claims.expiresAt, promise, policy: { dispose() {} } };
        delegatedPolicies.set(frame.frameId, existing);
        try { existing.policy = await promise; }
        catch (error) { if (delegatedPolicies.get(frame.frameId) === existing) delegatedPolicies.delete(frame.frameId); throw error; }
      }
      const scoped = await existing.promise;
      existing.expiresAt = Math.max(existing.expiresAt, claims.expiresAt);
      if (delegatedPolicies.get(frame.frameId) !== existing) { scoped.dispose(); throw new HttpError(403, 'runtime_ui_frame_invalid', 'The shared frame was released.'); }
      return { user, session, ...resolved, claims, frame, scoped };
    }
    const project = await store.requireProject(user, claims.projectId);
    return { user, session, project, claims, frame };
  }

  /**
   * The kernel application's build assets, under a path that does not change
   * from one frame to the next (`/__evimed/a/<projectId>/assets/<file>`), so a
   * browser that opened a session a minute ago does not download the whole
   * application again for the next one (2026-09-18 plan, session open). The
   * document is rewritten to reference them here (`rebaseRuntimeUiDocument`).
   *
   * Authorized by the login and the project it names, not by a frame: the
   * files are the kernel's published application, the same for every
   * researcher, and a frame cookie is scoped to its own path and is not sent
   * here. Read-only, and only files: nothing under this path reaches a method.
   * @returns {Promise<boolean>} whether the request was this route's
   */
  async function serveProjectAsset(req, res) {
    const target = String(req.url ?? "");
    if (target.startsWith(SHARED_UI_ASSET_PREFIX)) {
      await serveSharedAsset(req, res, target.slice(SHARED_UI_ASSET_PREFIX.length - 1));
      return true;
    }
    // A plugin renderer imported from a root path of this origin, with no frame in it (`ROOT_PLUGIN_RUNTIME_ASSET`).
    if (ROOT_PLUGIN_RUNTIME_ASSET.test(target)) {
      await serveSharedAsset(req, res, target);
      return true;
    }
    const match = /^\/__evimed\/a\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/(assets\/(?:(?:langs|fonts)\/)?[A-Za-z0-9._-]+)$/.exec(target.split("?")[0]);
    if (!target.startsWith("/__evimed/a/")) return false;
    if (!match || match[2].includes("..") || !["GET", "HEAD"].includes(String(req.method).toUpperCase())) {
      throw new HttpError(404, "runtime_ui_asset_not_found", "No such application file.");
    }
    const { user } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    const project = await store.requireProject(user, match[1]);
    const suffix = `/${match[2]}`;
    await runtimeManager.proxy(req, res, project, suffix, {
      surface: "ui",
      uiBasePath: `/__evimed/a/${project.id}/`,
      immutable: isImmutableRuntimeUiAsset(suffix),
      rebaseDocument: false,
    });
    return true;
  }

  /**
   * The kernel application's files at the one address every frame shares
   * (`SHARED_UI_ASSET_PREFIX`): build assets by hashed name, plugin bundles
   * by revision. Authorized by the login alone, like the per-project route
   * above, and read-only; served from the control plane's memory after the
   * first fetch, gzipped when the browser accepts it, so neither a reverse
   * proxy's configuration nor a runtime round trip decides how fast a
   * session opens.
   * @param {any} req @param {any} res @param {string} suffix what follows the prefix, with its leading `/`
   */
  async function serveSharedAsset(req, res, suffix) {
    // DSH web frontend emits top-level build assets plus hashed syntax-grammar
    // chunks under `/assets/langs/` and KaTeX/UI fonts under `/assets/fonts/`.
    const asset = /^\/assets\/(?:(?:langs|fonts)\/)?[A-Za-z0-9._-]+$/.test(suffix)
      || /^\/plugins\/\?\?[A-Za-z0-9@/._,-]{1,8192}&rev=[A-Za-z0-9._-]{6,64}$/.test(suffix)
      // A plugin's lazy chunk, imported by its own client (`client.pdf.js` and `client.excel.js` of the document preview): one
      // file of one package at a revision. Without it the PDF and Office viewers crashed their tab with 「Runtime bundle
      // unavailable」 and a document opened to a blank pane (2026-11-05).
      || PLUGIN_CHUNK_ASSET.test(suffix)
      || ROOT_PLUGIN_RUNTIME_ASSET.test(suffix);
    if (!asset || suffix.includes("..") || !["GET", "HEAD"].includes(String(req.method).toUpperCase())) {
      throw new HttpError(404, "runtime_ui_asset_not_found", "No such application file.");
    }
    const { user } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    const file = await runtimeManager.sharedUiAsset(String(user.id), suffix);
    const gzip = file.gzip && /\bgzip\b/i.test(String(req.headers["accept-encoding"] ?? "")) ? file.gzip : null;
    const body = gzip ?? file.body;
    /** @type {Record<string, string>} */
    const headers = {
      "Content-Type": file.contentType,
      "Content-Length": String(body.length),
      "Cache-Control": file.immutable ? IMMUTABLE_UI_CACHE : "private, no-store",
      "X-Content-Type-Options": "nosniff",
      Vary: "Accept-Encoding",
    };
    if (gzip) headers["Content-Encoding"] = "gzip";
    res.writeHead(file.status, headers);
    res.end(String(req.method).toUpperCase() === "HEAD" ? undefined : body);
  }

  async function handle(req, res) {
    if (!config.runtimeUiProxyEnabled) {
      sendNotice(res, 404, "对话暂不可用", "", { code: "runtime_ui_not_enabled", shellOrigin });
      return;
    }
    // An unauthenticated frame must not be handed a session: the cookie it
    // would receive is this deployment's, and minting one here would make a
    // frame a way in. It is told to log in, in the surface it is displayed in.
    if (!runtimeUiCookie(req, config.sessionCookieName)) {
      if (/^\/__evimed\/f\/[A-Za-z0-9_-]{32}\/__evimed_browser\//.test(req.url ?? "")) throw new HttpError(401,"unauthorized","Authentication is required.");
      sendNotice(res, 401, "请先登录", "请在 EviMed 中登录后重新打开。", { code: "unauthorized", shellOrigin });
      return;
    }
    if (await serveProjectAsset(req, res)) return;

    if (!["GET", "HEAD", "OPTIONS"].includes(String(req.method).toUpperCase())) assertBrowserOrigin(req, config);
    const { user, project, frame, claims, scoped } = await resolveFrame(req, res);
    const runtimeUrl = new URL(frame.suffix, "http://runtime.local");
    const pathname = runtimeUrl.pathname;
    if (pathname.startsWith("/__evimed_browser")) {
      if (scoped) { sendDenied(res, 'managed-browser'); return; }
      const requestSnapshot = { url: req.url, headers: { cookie: req.headers.cookie } };
      const scope = { userId: user.id, projectId: project.id, authSessionHash: claims.authSessionHash, frameId: frame.frameId };
      await handleManagedBrowserRequest({ req, res, pathname, scope, service: managedBrowser,
        authorizeSession: sessionId => authorizePromptSession(project, { args: { request: { sessionId } } }),
        authorizeOpenSession: authorizeOpenSession ? sessionId => authorizeOpenSession(user, project, sessionId) : null,
        revalidate: async () => {
          const current = await resolveFrame(requestSnapshot, null);
          if (current.user.id !== scope.userId || current.project.id !== scope.projectId || current.claims.authSessionHash !== scope.authSessionHash) throw new HttpError(403,"managed_browser_not_found","The browser session is unavailable.");
        } });
      return;
    }
    const hostResult = SEAMS.wire.gatewayEndpoints.hostInteractionResult;
    const method = pathname === `/api/${hostResult}` ? hostResult : runtimeUiMethodFromPath(pathname);
    // Only canonical native API method names enter the policy. Decode solely
    // to detect a disguised /api namespace, never to rewrite or forward it.
    let decodedPath;
    try { decodedPath = decodeURIComponent(pathname); } catch { throw new HttpError(400, "runtime_ui_endpoint_invalid", "A canonical runtime path is required."); }
    const workspaceMedia = pathname === "/api/file" && decodedPath === pathname;
    // A kernel route this surface answers itself (`RUNTIME_UI_ANSWERED_HOST_ROUTES` in `@evimed/domain`): the page asks
    // whether the serving host has a desktop before it draws a handed-over file's card, and here it has none. Exact
    // method and canonical path only; never forwarded.
    const answeredRoute = pathname === decodedPath
      ? /** @type {Record<string, unknown>} */ (RUNTIME_UI_ANSWERED_HOST_ROUTES)[`${String(req.method).toUpperCase()} ${pathname}`] : undefined;
    if (answeredRoute) {
      const payload = JSON.stringify(answeredRoute);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store" });
      res.end(payload);
      return;
    }
    if (!workspaceMedia && (pathname.startsWith("/api/") || decodedPath.startsWith("/api/"))
      && (!method || pathname !== `/api/${method}` || pathname !== decodedPath)) {
      throw new HttpError(400, "runtime_ui_endpoint_invalid", "A canonical native API method is required.");
    }
    // Not every kernel route is a method call. A path outside `/api/` never
    // reaches the method gate below -- it is forwarded, because that is how the
    // application's document, assets and plugin bundles load. 0.1.5 mounted
    // `/open-in-app/{apps,icon,open}` there, and `open` launches an application
    // on the machine running the kernel. Refused by path, here, because there
    // is no method to refuse.
    // Both spellings, for the reason the `/api/` check above decodes: a percent
    // escape is a disguise, and which of the two a downstream normalizer acts
    // on is not ours to assume.
    if (isDeniedRuntimeUiHostRoute(pathname) || isDeniedRuntimeUiHostRoute(decodedPath)) {
      sendDenied(res, pathname);
      return;
    }
    if (workspaceMedia) {
      const snapshot = { url: req.url, headers: { cookie: req.headers.cookie } };
      trackFrame(snapshot, claims, res);
      await serveWorkspaceMedia(req, res, runtimeUrl, project, runtimeManager.runtimeWorkspaceRoot(project),
        Number(config.maxFileBytes), () => resolveFrame(snapshot, null));
      return;
    }
    // A scoped frame needs only the platform's public presentation defaults.
    // Do not forward the kernel's settings document or admit any settings write.
    if (scoped && method === RUNTIME_UI_SETTINGS_READ) {
      if (req.method !== "POST" || frame.suffix !== `/api/${RUNTIME_UI_SETTINGS_READ}`) { sendDenied(res, method); return; }
      const snapshot = { url: req.url, headers: { cookie: req.headers.cookie } };
      trackFrame(snapshot, claims, res);
      const generation = runtimeManager.runtimeGeneration(project);
      if (!generation) throw new HttpError(403, "runtime_ui_frame_invalid", "The runtime generation is unavailable.");
      const raw = await readBody(req, Math.min(Number(config.maxJsonBytes), 16384));
      /** @type {any} */ let call = null;
      try { call = JSON.parse(raw.toString("utf8")); } catch { /* refused below */ }
      if (!isRuntimeUiSettingsRead(call)) { sendDenied(res, method); return; }
      const current = await resolveFrame(snapshot, null);
      if (current.scoped !== scoped || runtimeManager.runtimeGeneration(project) !== generation)
        throw new HttpError(403, "runtime_ui_frame_invalid", "The shared frame changed.");
      const payload = JSON.stringify({ type: "server-response", rpcId: call.rpcId, result: { ok: true, value: {
        writable: false, hasDocument: false, namespaces: [{ ns: "ui-chat", autoGenerate: false,
          schema: { uid: 3, refs: { "1": { type: "string", meta: {} }, "2": { type: "string", meta: {} },
            "3": { type: "object", meta: { default: {} }, dict: { transcriptView: 1, linkOpening: 2 } } } },
          value: CHAT_PRESENTATION, applies: "live", secrets: [], revision: 0 }],
      } } });
      await scoped.withAuthority(() => {
        if (res.destroyed || runtimeManager.runtimeGeneration(project) !== generation)
          throw new HttpError(403, "runtime_ui_frame_invalid", "The shared frame changed.");
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)),
          "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
        res.end(payload);
      });
      return;
    }
    // A denied method this surface answers itself (`RUNTIME_UI_ANSWERED_METHODS`
    // in `@evimed/domain`): the kernel's own reply for "nothing to do", so the
    // page is not told of a failure it did not have. Never forwarded; anything
    // but a well-formed request for it is refused as the deny list refuses it.
    if (method && req.method === "POST" && Object.hasOwn(RUNTIME_UI_ANSWERED_METHODS, method)) {
      const raw = await readBody(req, Math.min(Number(config.maxJsonBytes), 16384));
      /** @type {any} */ let call = null;
      try { call = JSON.parse(raw.toString("utf8")); } catch { /* refused below */ }
      if (call?.type !== "client-request" || call.method !== method || typeof call.rpcId !== "string" || !call.rpcId || call.rpcId.length > 128) {
        sendDenied(res, method);
        return;
      }
      const payload = JSON.stringify({ type: "server-response", rpcId: call.rpcId, result: RUNTIME_UI_ANSWERED_METHODS[/** @type {keyof typeof RUNTIME_UI_ANSWERED_METHODS} */ (method)] });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store" });
      res.end(payload);
      return;
    }
    let scopedCall = null;
    if (scoped && method) {
      if (req.method !== 'POST') { sendDenied(res, method); return; }
      if (method === RUNTIME_UI_UPLOAD_METHOD) scoped.authorizeUpload(runtimeUrl);
      else {
        const raw = await readBody(req, config.maxJsonBytes);
        req.__openScienceProxyBody = raw;
        try { scopedCall = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'runtime_ui_prompt_invalid', 'A native RPC is required.'); }
        if (!exactFields(scopedCall, ['type', 'rpcId', 'method', 'payload']) || scopedCall.type !== 'client-request'
          || scopedCall.method !== method || typeof scopedCall.rpcId !== 'string' || !scopedCall.rpcId || scopedCall.rpcId.length > 128) {
          throw new HttpError(400, 'runtime_ui_prompt_invalid', 'A native RPC is required.');
        }
        await scoped.authorize(method, scopedCall.payload);
      }
    }
    // The owner's ordinary carrier observes the same durable source fence as a delegated carrier.
    let sourceCall = scopedCall;
    if (sourceDeletion && method && req.method === 'POST' && method !== RUNTIME_UI_UPLOAD_METHOD) {
      if (!sourceCall) {
        const raw = req.__openScienceProxyBody ?? await readBody(req, config.maxJsonBytes);
        req.__openScienceProxyBody = raw;
        try { sourceCall = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'runtime_ui_prompt_invalid', 'A native RPC is required.'); }
        if (sourceCall?.type !== 'client-request' || sourceCall.method !== method || typeof sourceCall.rpcId !== 'string') throw new HttpError(400, 'runtime_ui_prompt_invalid', 'A native RPC is required.');
      }
      await sourceDeletion.authorize(project, method, sourceCall.payload);
    }
    const sourceUploadSession = sourceDeletion && method === RUNTIME_UI_UPLOAD_METHOD ? runtimeUrl.searchParams.get('sessionId') : null;
    const assertSourceAvailable = async () => {
      if (sourceCall) await sourceDeletion?.authorize(project, method, sourceCall.payload);
      if (sourceUploadSession) await sourceDeletion.assertAvailable(project, sourceUploadSession);
    };
    await assertSourceAvailable();
    if (scoped && !method && (!['GET', 'HEAD'].includes(req.method)
      || !['/', '/__evimed_bootstrap.js'].includes(pathname) && !isImmutableRuntimeUiAsset(frame.suffix))) { sendDenied(res, pathname); return; }
    const nativeBody = limit => {
      if (req.__openScienceProxyBody?.length > limit) throw new HttpError(413, 'body_too_large', 'The native request exceeds its limit.');
      return req.__openScienceProxyBody ?? readBody(req, limit);
    };
    let workspaceBody = null;
    let promptBody = null;
    let stopBody = null;
    let admissionSignal=null;
    let modelBody = null;
    let loopxBody = null;
    if (method && RUNTIME_UI_READ_ROUTES.includes(method)) {
      // The changed-files card's two reads: GET, their own query, and a session of this project's runtime.
      if (runtimeUiReadRouteRefusal(method, req.method, runtimeUrl.searchParams) !== null) { sendDenied(res, method); return; }
      await authorizePromptSession(project, { args: { request: { sessionId: runtimeUrl.searchParams.get("sessionId") } } });
    }
    if (method === "loopx.goalbar") {
      if (req.method !== "POST" || config.loopxEnabled === false) { sendDenied(res, method); return; }
      const raw = await nativeBody(Math.min(Number(config.maxJsonBytes), 16384));
      req.__openScienceProxyBody = raw;
      try { loopxBody = JSON.parse(raw.toString("utf8")); } catch { /* refused below */ }
      const payload = loopxBody?.payload;
      if (loopxBody?.type !== "client-request" || loopxBody.method !== method
        || typeof loopxBody.rpcId !== "string" || !loopxBody.rpcId || loopxBody.rpcId.length > 128
        || payload?.v !== "loopx_goalbar_request_v2" || !["read", "watch", "start", "pause"].includes(payload.op)
        || typeof payload.sessionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.sessionId)) {
        throw new HttpError(400, "runtime_ui_prompt_invalid", "A native LoopX GoalBar request is required.");
      }
      await authorizePromptSession(project, { args: { request: { sessionId: payload.sessionId } } });
    }
    if (method === "session/prompt") {
      const raw = await nativeBody(config.maxJsonBytes);
      req.__openScienceProxyBody = raw;
      try { promptBody = JSON.parse(raw.toString("utf8")); } catch { /* Rejected below as an invalid native RPC. */ }
      if (promptBody?.type !== "client-request" || promptBody.method !== "session/prompt") {
        throw new HttpError(400, "runtime_ui_prompt_invalid", "A native prompt RPC is required.");
      }
    }
    if (method === "session/cancel" && req.method === "POST") {
      // The stop is the researcher's own: read once so it can be noted on the run before it is forwarded, and handed
      // on with the request as it was. A body this cannot read is the kernel's to refuse; nothing is noted for it.
      const raw = await nativeBody(Math.min(Number(config.maxJsonBytes), 16384));
      req.__openScienceProxyBody = raw;
      let stop = null;
      try { stop = JSON.parse(raw.toString("utf8")); } catch { /* the kernel refuses a body it cannot read */ }
      if (stop?.type === "client-request" && stop.method === "session/cancel") stopBody=stop;
    }
    if (method === "session/selectModel") {
      if (req.method !== "POST") { sendDenied(res, method); return; }
      const raw = await nativeBody(Math.min(Number(config.maxJsonBytes), 16384));
      req.__openScienceProxyBody = raw;
      try { modelBody = JSON.parse(raw.toString("utf8")); } catch { /* refused below */ }
      if (modelBody?.type !== "client-request" || modelBody.method !== method) { sendDenied(res, method); return; }
      assertNativeModelSelection(config, modelBody.payload);
    }
    if (method === "workspace/create" && req.method === "POST") {
      const raw = await nativeBody(Math.min(Number(config.maxJsonBytes), 16384));
      req.__openScienceProxyBody = raw;
      try { workspaceBody = JSON.parse(raw.toString("utf8")); } catch { /* Remains a denied workspace mutation. */ }
    }
    if (method && (WORKSPACE_PATH_METHODS.has(method) || method === "schedule/create" || method === "schedule/edit") && req.method === "POST") {
      // The path is in the body, so the body is read here and handed on with
      // the request, as the prompt's is. A call this cannot parse carries no
      // path this can check, and is refused rather than forwarded.
      const raw = await nativeBody(Math.min(Number(config.maxJsonBytes), 16384));
      req.__openScienceProxyBody = raw;
      let fileBody = null;
      try { fileBody = JSON.parse(raw.toString("utf8")); } catch { /* refused below */ }
      try {
        await assertWorkspacePath(method, fileBody?.payload, runtimeManager.runtimeWorkspaceRoot(project), project);
        observeFileOpen(project, method, fileBody?.payload);
      } catch {
        // The same JSON refusal the deny list gives, not the notice page a
        // thrown error becomes: the caller is the kernel's own file panel,
        // which reads the code and says so in its own words.
        sendDenied(res, method);
        return;
      }
    }
    const boundWorkspace = method === "workspace/create"
      && isBoundWorkspaceRegistration(workspaceBody, runtimeManager.runtimeWorkspaceRoot(project));
    const snapshot = { url: req.url, headers: { cookie: req.headers.cookie } };
    trackFrame(snapshot, claims, res);
    const revalidate = async () => {
      await resolveFrame(snapshot, null);
      if (boundWorkspace && !isBoundWorkspaceRegistration(workspaceBody, runtimeManager.runtimeWorkspaceRoot(project))) {
        throw new HttpError(403, "runtime_ui_method_denied", "The runtime workspace binding changed.");
      }
    };
    if (pathname === "/__evimed_bootstrap.js" && ["GET", "HEAD"].includes(req.method)) {
      const { installRuntimeUiTransport, installRuntimeUiPolyfills } = await import("@evimed/harness-port/runtime-ui-transport");
      await revalidate();
      // `operator` releases the rows a researcher's page hides (the assembled
      // system prompt, injected context) to an operator diagnosing a run — the
      // same id allowlist the operations page reads. `off` names the frame
      // bodies this deployment switched off.
      const source = runtimeUiBootstrapSource({
        ...(capturePasteRanges ? { sourceEnvelope: true } : {}),
        version: 1, frameId: frame.frameId, projectId: project.id, prefix: frame.prefix,
        ...(!scoped && project.id === "default" && typeof user?.name === "string" ? { displayName: user.name.trim().slice(0, 80) } : {}),
        ...(scoped ? { access: scoped.access() } : { assets: SHARED_UI_ASSET_PREFIX }),
        shellOrigin: runtimeUiOrigins(config).shellOrigin, cwd: runtimeManager.runtimeWorkspaceRoot(project),
        capabilities: await heroCapabilities(),
        managedBrowser: !scoped && config.managedBrowserEnabled ? { provider: "managed", available: managedBrowser?.enabled === true } : null,
        operator: !scoped && Array.isArray(config.operatorUsers) && config.operatorUsers.includes(String(user?.id ?? "")),
        off: Array.isArray(config.runtimeUiFrameOff) ? config.runtimeUiFrameOff : [],
      }, installRuntimeUiTransport, installRuntimeUiPolyfills);
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Content-Length": String(Buffer.byteLength(source)), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
      res.end(req.method === "HEAD" ? undefined : source);
      return;
    }
    // The one settings read a hosted page may make (`RUNTIME_UI_SETTINGS_READ` in `@evimed/domain`, 2026-10-28): the chat's
    // presentation, which the profile sets to the kernel's folded `standard` view. Forwarded only as the exact call, and
    // answered only with the projection `runtimeUiSettingsAnswer` returns; an answer it refuses is refused here, so the
    // kernel's whole configuration document never reaches the page. Scoped frames receive the fixed presentation above,
    // not this kernel document. Everything else in `settings/*` falls through to the deny gate below.
    if (method === RUNTIME_UI_SETTINGS_READ && !scoped) {
      if (req.method !== "POST") { sendDenied(res, method); return; }
      const raw = await nativeBody(Math.min(Number(config.maxJsonBytes), 16384));
      req.__openScienceProxyBody = raw;
      /** @type {any} */ let call = null;
      try { call = JSON.parse(raw.toString("utf8")); } catch { /* refused below */ }
      if (!isRuntimeUiSettingsRead(call)) { sendDenied(res, method); return; }
      try {
        await runtimeManager.proxy(req, res, project, frame.suffix, {
          surface: "ui", uiBasePath: frame.prefix, revalidate, uiAssetPrefix: SHARED_UI_ASSET_PREFIX,
          transformResponse: async (response) => {
            const answer = runtimeUiSettingsAnswer(call, response);
            if (answer === null) throw new HttpError(403, "runtime_ui_method_denied", `${method} answered outside the readable settings.`);
            return Buffer.from(answer);
          },
        });
      } catch (error) {
        // The same JSON refusal the deny list gives, not the notice page a thrown error becomes: the caller is the
        // page's own settings mirror, which keeps the client default on a refusal.
        if (error instanceof HttpError && error.code === "runtime_ui_method_denied" && !res.headersSent) { sendDenied(res, method); return; }
        throw error;
      }
      return;
    }
    if (isDeniedRuntimeUiMethod(method) && !boundWorkspace) {
      // Named in the body so the page's own error surface says which one, and
      // named in the audit row by the proxy's target — the panels that call
      // these are hidden, so a call arriving here is worth seeing.
      sendDenied(res, method);
      return;
    }

    // Where a turn begins on this surface. A run started inside the kernel's
    // application never passes through `/api/agent-runs/dispatch`, so a spend
    // cap that only guarded dispatch would be one the primary surface walks
    // around. It is this method and not the runtime's start, because starting
    // a runtime is what reading a transcript also does, and reading your own
    // finished work is not spending.
    await authorizeMethod(config, project, method, boundWorkspace, usageLedger, runtimeManager, balanceGate, promptBody?.payload);
    if (loopxBody?.payload.op === "start") {
      await authorizeMethod(config, project, "session/prompt", false, usageLedger, runtimeManager, balanceGate,
        { args: { request: { sessionId: loopxBody.payload.sessionId } } });
    }
    let nativeInputRequest = null;
    let originalUpload = null;
    if (method === RUNTIME_UI_UPLOAD_METHOD && req.method === 'POST' && (recordUploadSuccess || recordUploadOwnership) && !scoped) {
      const params = new URL(req.url, 'http://runtime.invalid').searchParams;
      const name = params.get('name'), sessionId = params.get('sessionId');
      if (sessionId && /^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) {
        await authorizePromptSession(project, { args: { request: { sessionId } } });
        const bytes = await nativeBody(config.maxFileBytes);
        req.__openScienceProxyBody = bytes;
        originalUpload = { name, sessionId, bytes };
      }
    }
    const forward = async () => {
      await assertSourceAvailable();
      return runtimeManager.proxy(req, res, project, frame.suffix, {
      surface: "ui",
      admissionSignal,
      goalBarRead: ["read", "watch"].includes(loopxBody?.payload.op) ? loopxBody.payload.op : null,
      controlOnly: method === 'session/cancel' || loopxBody?.payload.op === 'pause',
      uiBasePath: frame.prefix,
      revalidate: async () => { await revalidate(); await assertSourceAvailable(); },
      ...(scoped?.nativeInputs && nativeInputRequest ? {
        beforeForward: () => scoped.beforeInputForward(nativeInputRequest),
        observeResponse: response => scoped.observeHttpInput(nativeInputRequest, promptBody?.rpcId ?? scopedCall?.rpcId, response),
      } : {}),
      // Build assets and revisioned bundles the document names are served
      // from the path every project shares; a file whose URL names its
      // content is kept by the browser, across sessions and projects.
      uiAssetPrefix: scoped ? null : SHARED_UI_ASSET_PREFIX,
      ...(scoped ? { transformResponse: response => scopedCall ? scoped.httpResponse(scopedCall, response) : Promise.resolve(response.body) }
        : loopxBody?.payload.op === "read" ? { transformResponse: response => goalBarReadOnceSessionOpens(project, loopxBody.payload, response.body, response.signal) } : {}),
      immutable: isImmutableRuntimeUiAsset(frame.suffix),
      // A composer attachment is a file, not an RPC: held to the deployment's
      // file ceiling rather than the JSON one, and forwarded as bytes.
      ...(method === RUNTIME_UI_UPLOAD_METHOD ? { fileBody: true } : {}),
      ...(req.method === "POST" && [RUNTIME_UI_UPLOAD_METHOD, "fileUploads/upload"].includes(method) && recordUploadAttempt ? { beforeForward: () => recordUploadAttempt(project) } : {}),
      ...(onGoalBarAction && ["start", "pause"].includes(loopxBody?.payload.op) ? { observeResponse: async response => {
        let answer = null;
        try { answer = JSON.parse(response.body.toString("utf8")); } catch { /* said nothing */ }
        const kind = answer?.result?.value?.result?.kind;
        if (kind === "succeeded" || kind === "applied_with_warning") await onGoalBarAction(project, loopxBody.payload.sessionId, loopxBody.payload.op);
      } } : {}),
      ...(originalUpload ? { observeResponse: async response => {
        if (response.status < 200 || response.status >= 300) return;
        let answer;
        try { answer = JSON.parse(response.body.toString('utf8')); } catch { return; }
        const value = answer?.ok === true ? answer.value : null;
        if (typeof value?.receiptId !== 'string' || !value.receiptId || typeof value.file?.attachmentId !== 'string'
          || value.file.bytes !== originalUpload.bytes.length || typeof value.file.name !== 'string') return;
        await assertSourceAvailable();
        await recordAttachmentOwner(project, originalUpload.sessionId, value.file.attachmentId);
        await keepUploadOriginal(project, { ...originalUpload, name: originalUpload.name ?? value.file.name });
      } } : {}),
      ...(sourceUploadSession ? { beforeForward: async () => {
        await assertSourceAvailable();
        if (recordUploadAttempt) await recordUploadAttempt(project);
      } } : {}),
      ...(sourceDeletion && sourceCall ? { transformResponse: async response => {
        let body = scoped ? await scoped.httpResponse(sourceCall, response)
          : loopxBody?.payload.op === 'read' ? await goalBarReadOnceSessionOpens(project, loopxBody.payload, response.body, response.signal) : response.body;
        let answer;
        try { answer = JSON.parse(body.toString('utf8')); } catch { throw new HttpError(502, 'runtime_ui_response_invalid', 'The native response is unavailable.'); }
        if (answer?.result?.ok) {
          const projected = await sourceDeletion.projectValue(project, method, sourceCall.payload, answer.result.value);
          if (!projected.forward) throw new HttpError(404, 'runtime_session_not_found', 'Conversation not found.');
          body = Buffer.from(JSON.stringify({ ...answer, result: { ...answer.result, value: projected.value } }));
        } else await sourceDeletion.authorize(project, method, sourceCall.payload);
        return body;
      } } : {}),
    });
    };
    const forwardPrompt = async () => {
      await authorizePromptSession(project, promptBody?.payload);
      const preparing = await resolveFrame(snapshot, null);
      await prepareNativePlan(preparing.user, preparing.project, promptBody?.payload);
      nativeInputRequest = promptBody?.payload?.args?.request;
      if (preparing.scoped) await preparing.scoped.prepareInput(nativeInputRequest);
      // Counted inside the admission, so a prompt the plugin fence refuses is
      // not a message that arrived.
      const admitted = async () => {
        await runtimeManager.assertPersonalSkillPromptGeneration(project, promptBody?.payload?.args?.request ?? {});
        const current = await resolveFrame(snapshot, null);
        if (current.scoped) await current.scoped.recordInput(promptBody?.payload?.args?.request);
        await bindNativeResult(current.user, current.project, promptBody?.payload);
        await attend(current.user, current.project, promptBody?.payload?.args?.request);
        await prepareNativeContext(project, promptBody?.payload);
        req.__openScienceProxyBody = Buffer.from(JSON.stringify(promptBody));
        req.headers["content-length"] = String(req.__openScienceProxyBody.length);
        await runtimeManager.start(project);
        return withSessionPromptAdmission(runtimeManager,project,promptBody?.payload?.args?.request?.sessionId,async signal=>{
          admissionSignal=signal;
          await recordNativeActor(current.user,current.project,promptBody?.payload);
          // A journaled input's words reach the run from its receipt; any other is recorded here, as on the owner's own frame.
          if (!current.scoped?.journals(promptBody?.payload?.args?.request)) await recordSteer(project,promptBody?.payload);
          signal.throwIfAborted();return forward();
        });
      };
      const authorized = () => scoped ? scoped.runInput(nativeInputRequest, admitted) : admitted();
      try {
        return await (runtimeManager.pluginService
          ? runtimeManager.pluginService.withAdmission(project, authorized, { prompt: true,
            ...(scoped?.nativeInputs ? { promptDisposition: () => scoped.inputDisposition(nativeInputRequest) } : {}) })
          : authorized());
      } catch (error) {
        if (scoped?.nativeInputs) await scoped.afterInputAdmission(nativeInputRequest, error);
        throw error;
      }
    };
    if (method === "session/prompt") {
      if (authorizeMutation) await authorizeMutation(forwardPrompt);
      else await forwardPrompt();
    } else if(method==='session/cancel' && stopBody) {
      // Record intent even if there is no registered kernel yet. A stop does
      // not enter prompt admission, and receipt failure never prevents cancel.
      await recordStop(project,stopBody.payload);
      await forward();
    } else if (method === "session/selectModel") {
      const select = async () => { await authorizePromptSession(project, modelBody?.payload); return forward(); };
      if (authorizeMutation) await authorizeMutation(select); else await select();
    } else if (loopxBody?.payload.op === 'pause') {
      await recordStop(project,{args:{request:{sessionId:loopxBody.payload.sessionId}}});
      admissionSignal=AbortSignal.timeout(config.runtimeGoalBarActionTimeoutMs);
      await forward();
    } else if (loopxBody?.payload.op === 'start') {
      const start = async () => {
        const current = await resolveFrame(snapshot, null);
        await runtimeManager.start(project);
        return withSessionPromptAdmission(runtimeManager,project,loopxBody.payload.sessionId,async signal=>{
          admissionSignal=signal;
          await recordNativeActor(current.user,current.project,{args:{request:{sessionId:loopxBody.payload.sessionId}}});
          signal.throwIfAborted();return forward();
        },{timeoutMs:config.runtimeGoalBarActionTimeoutMs});
      };
      const admitted = () => runtimeManager.pluginService
        ? runtimeManager.pluginService.withAdmission(project, start, { prompt: true }) : start();
      if (authorizeMutation) await authorizeMutation(admitted); else await admitted();
    } else if (scoped?.nativeInputs && req.method === 'POST' && scoped.inputOperation(method)) {
      nativeInputRequest = await scoped.prepareOperation(method, scopedCall.payload);
      try { await scoped.runOperation(method, scopedCall.payload, forward); }
      catch (error) { await scoped.afterInputAdmission(nativeInputRequest, error); throw error; }
    } else if (scoped && req.method === 'POST') await scoped.withAuthority(forward);
    else await forward();
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status = error instanceof HttpError ? error.status : 502;
      const code = error?.code ?? "runtime_ui_failed";
      if (/^\/__evimed\/f\/[A-Za-z0-9_-]{32}\/__evimed_browser\//.test(req.url ?? "")) {
        const safeCode = /^[a-z][a-z0-9_]{1,79}$/.test(String(code)) ? String(code) : "managed_browser_unavailable";
        const payload = JSON.stringify({ error: errorCodeMessage(safeCode), code: safeCode });
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
        res.end(payload); return;
      }
      if (code === "memory_source_cleanup_busy") {
        sendNotice(res, status, "正在整理记忆", "", { code, shellOrigin });
        return;
      }
      if (code === "runtime_reserved_for_autopilot") {
        sendNotice(res, status, "项目正忙，请稍后再试", "", { code, shellOrigin });
        return;
      }
      if (code === "agent_background_only") {
        sendNotice(res, status, "请在知识库中处理这份资料", "", { code, shellOrigin });
        return;
      }
      // A refusal that knows its amounts (the allowance's) says them; the rest say the dictionary's sentence.
      const detail = error instanceof HttpError && error.readerMessage ? error.readerMessage : noticeDetail(String(code));
      sendNotice(res, status, "对话暂时打不开", detail, { code: String(code), shellOrigin });
    });
  });

  server.on("upgrade", (req, socket, head) => {
    upgradeSockets.add(socket);
    socket.once("close", () => upgradeSockets.delete(socket));
    void (async () => {
      try {
        if (!config.runtimeUiProxyEnabled) return destroyUpgrade(socket, 404, "not_found");
        if (!runtimeUiCookie(req, config.sessionCookieName)) return destroyUpgrade(socket, 401, "unauthorized");
        assertBrowserOrigin(req, config);
        const initial = await resolveFrame(req, null);
        const { project, frame, claims } = initial;
        const scopedCarrier = initial.scoped?.openCarrier();
        let currentActor = initial;
        // Revalidation keeps the handshake login; only a validated renewal may replace its ticket.
        const snapshot = { url: req.url, headers: { cookie: req.headers.cookie } };
        trackFrame(snapshot, claims, socket);
        const revalidate = async () => { currentActor = await resolveFrame(snapshot, null); scopedCarrier?.assertCurrent(); };
        // The carrier's standing recheck (each second and each client frame): the login, membership and claims every time, the
        // delegated runtime context only when its generation or policy moved (`createGeoFrameResolver`). A prompt checks in full.
        const recheckMemo = {};
        const recheck = async () => { currentActor = await resolveFrame(snapshot, null, { recheck: recheckMemo }); scopedCarrier?.assertCurrent(); };
        const authorize = async (endpoint, payload = null, context = null) => {
          if (typeof endpoint !== "string" || (endpoint !== "$events" && runtimeUiMethodFromPath(`/api/${endpoint}`) !== endpoint)) {
            throw new HttpError(400, "runtime_ui_endpoint_invalid", "A valid mux endpoint is required.");
          }
          if (scopedCarrier) await scopedCarrier.authorize(endpoint, payload, context);
          await sourceDeletion?.authorize(project, endpoint, payload);
          await authorizeMethod(config, project, endpoint, false, usageLedger, runtimeManager, balanceGate, payload);
          await assertWorkspacePath(endpoint, payload, runtimeManager.runtimeWorkspaceRoot(project), project);
          observeFileOpen(project, endpoint, payload);
          if (endpoint === "session/selectModel") {
            assertNativeModelSelection(config, payload);
            await authorizePromptSession(project, payload);
          }
          if (currentActor.scoped?.nativeInputs && currentActor.scoped.inputOperation(endpoint)) {
            await currentActor.scoped.prepareOperation(endpoint, payload);
          }
          if (endpoint === "fileUploads/upload" && recordUploadAttempt) await recordUploadAttempt(currentActor.project);
          if (endpoint === "session/prompt") {
            await revalidate();
            // The mux's plugin admission owns the full upstream operation. This
            // short maintenance admission serializes its start with an expiring
            // drain request; the run ledger then keeps accepted work visible.
            const check = async () => authorizePromptSession(project, payload);
            if (authorizeMutation) await authorizeMutation(check);
            else await check();
            await prepareNativePlan(currentActor.user, currentActor.project, payload);
            if (currentActor.scoped) await currentActor.scoped.prepareInput(payload?.args?.request);
          }
        };
        // The mux calls `observe` inside the prompt's admission, right before
        // the frame goes upstream — the same point the HTTP path counts at.
        const prepare = async (endpoint, payload = null) => {
          if (endpoint === "session/prompt") {
            if (currentActor.scoped) await currentActor.scoped.recordInput(payload?.args?.request);
            await bindNativeResult(currentActor.user, currentActor.project, payload);
            await attend(currentActor.user, currentActor.project, payload?.args?.request);
            await prepareNativeContext(project, payload);
          }
        };
        const observe = async (endpoint, payload = null) => {
          if (endpoint === "session/prompt") {
            await recordNativeActor(currentActor.user, currentActor.project, payload);
            if (!currentActor.scoped?.journals(payload?.args?.request)) await recordSteer(project, payload);
          } else if (endpoint === "session/cancel") {
            await recordStop(project, payload);
          }
        };
        await runtimeManager.proxyUpgrade(req, socket, head, project, frame.suffix, { revalidate: recheck, authorize, observe, prepare,
          ...(!initial.scoped && (recordUploadSuccess || recordUploadOwnership || sourceDeletion) ? { projectItem: async (endpoint, payload, value) => {
            // The upstream file-upload service returns {receiptId,file:{attachmentId,name,bytes}} only after storing the bytes.
            // This Remote fallback carries the original base64 in args.request, under the authenticated agent scope.
            if (endpoint === 'fileUploads/upload' && typeof value?.receiptId === 'string' && value.receiptId
              && typeof value.file?.attachmentId === 'string' && typeof value.file.name === 'string') {
              const sessionId = payload?.args?.agentId, request = payload?.args?.request;
              if (typeof sessionId === 'string' && typeof request?.data === 'string'
                && request.data.length <= Math.ceil(config.maxFileBytes / 3) * 4 && /^[A-Za-z0-9+/]*={0,2}$/.test(request.data)) {
                const bytes = Buffer.from(request.data, 'base64');
                if (bytes.length === value.file.bytes && bytes.length <= config.maxFileBytes) {
                  await authorizePromptSession(project, { args: { request: { sessionId } } });
                  await recordAttachmentOwner(project, sessionId, value.file.attachmentId);
                  await keepUploadOriginal(project, { name: request.name ?? value.file.name, sessionId, bytes });
                }
              }
            }
            return sourceDeletion ? sourceDeletion.projectValue(project, endpoint, payload, value) : { forward: true, value };
          } } : {}),
          ...(initial.scoped ? {
            withAuthority: operation => initial.scoped.withAuthority(operation),
            ...(initial.scoped.nativeInputs ? {
              admitInput: (payload, operation) => initial.scoped.runInput(payload?.args?.request, operation),
              beforeSend: (endpoint, payload) => initial.scoped.beforeInputForward(endpoint === 'session/prompt' ? payload?.args?.request : initial.scoped.operationRequest(payload)),
              observeOutcome: (endpoint, payload, outcome) => initial.scoped.observeInput(endpoint === 'session/prompt' ? payload?.args?.request : initial.scoped.operationRequest(payload), outcome),
              admitOperation: (endpoint, payload, operation) => initial.scoped.runOperation(endpoint, payload, operation),
              promptDisposition: payload => initial.scoped.inputDisposition(payload?.args?.request),
              afterInputAdmission: (payload, error) => initial.scoped.afterInputAdmission(payload?.args?.request, error),
            } : {}),
            projectItem: async (endpoint, payload, value, context) => {
              const projected = await scopedCarrier.projectItem(endpoint, payload, value, context);
              return projected.forward && sourceDeletion ? sourceDeletion.projectValue(project, endpoint, payload, projected.value) : projected;
            },
            onStreamClosed: (endpoint, streamId) => scopedCarrier.onStreamClosed(endpoint, streamId),
            onProjectionDiscarded: (endpoint, streamId) => scopedCarrier.onStreamClosed(endpoint, streamId),
          } : {}),
          beforeSend: async (endpoint, payload) => {
            await sourceDeletion?.authorize(project, endpoint, payload);
            if (initial.scoped?.nativeInputs) await initial.scoped.beforeInputForward(endpoint === 'session/prompt' ? payload?.args?.request : initial.scoped.operationRequest(payload));
          },
        });
      } catch (error) {
        destroyUpgrade(socket, error?.status ?? 502, error?.code ?? "runtime_ui_upgrade_failed");
      }
    })();
  });

  return {
    server,
    /**
     * Close one frame's live connections — its multiplexed socket and any
     * request still in flight — and resolve once they have closed, or after
     * `FRAME_RELEASE_WAIT_MS`. Only the caller's own: a frame id never closes
     * another login's connections.
     *
     * The shell releases a frame when it lets that conversation go, and a
     * connection the server still counts holds its runtime's slot
     * (`makeRoomFor`). Closed here, before the release answers, the next
     * project's start finds the slot free — the order the shell now waits for
     * (2026-09-23 UI plan §2.2). The browser closes them as well once the
     * frame leaves the page; this makes the answer mean it has happened.
     * @param {string} frameId @param {string} userId
     * @returns {Promise<number>} how many connections were closed
     */
    async releaseFrame(frameId, userId) {
      const delegated = delegatedPolicies.get(frameId);
      if (delegated?.userId === userId) { delegated.policy.dispose(); delegatedPolicies.delete(frameId); }
      // Browser cleanup may remain unconfirmed. It must never keep the native
      // frame's own transports alive; join both and report the browser failure.
      const browserClosing = Promise.resolve().then(() => managedBrowser?.releaseFrame(userId, frameId))
        .then(() => null, error => error);
      const closing = [];
      for (const connection of frameConnections.get(frameId) ?? []) {
        if (connection.claims.userId !== userId) continue;
        const { transport } = connection;
        closing.push(new Promise((resolve) => { transport.once("close", resolve); }));
        transport.destroy();
      }
      /** @type {NodeJS.Timeout | undefined} */
      let bound;
      await Promise.race([
        Promise.all(closing),
        new Promise((resolve) => { bound = setTimeout(resolve, FRAME_RELEASE_WAIT_MS); bound.unref(); }),
      ]);
      clearTimeout(bound);
      const browserError = await browserClosing;
      if (browserError) throw browserError;
      return closing.length;
    },
    /** Called only after renewal proof, live login, CSRF and project access are validated. */
    refreshFrameBinding(renewed) {
      const delegated = delegatedPolicies.get(renewed.frameId);
      if (delegated?.userId === renewed.claims.userId) delegated.expiresAt = Math.max(delegated.expiresAt, renewed.expiresAt);
      let updated = 0;
      for (const connection of frameConnections.get(renewed.frameId) ?? []) {
        if (!["frameId", "userId", "projectId", "authSessionHash", "audience"].every((key) => connection.claims[key] === renewed.claims[key])) continue;
        if (renewed.expiresAt <= connection.claims.expiresAt) continue;
        const name = `${RUNTIME_UI_FRAME_COOKIE}=`;
        const preserved = String(connection.snapshot.headers.cookie ?? "").split(";").map((value) => value.trim()).filter((value) => !value.startsWith(name));
        connection.snapshot.headers.cookie = [...preserved, renewed.cookie.split(";")[0]].join("; ");
        connection.claims = renewed.claims;
        updated++;
      }
      return updated;
    },
    /**
     * Bound when the deployment serves this surface, and not otherwise. The
     * switch decides, not the port: a port of 0 means "any free one", which is
     * what a test wants and what a production deployment must never be left
     * with -- readiness refuses that pair rather than binding somewhere nobody
     * can reach.
     */
    async listen(port = config.runtimeUiPort, host = config.host) {
      if (!config.runtimeUiProxyEnabled) return null;
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    address() {
      return server.listening ? server.address() : null;
    },
    async close() {
      for (const value of delegatedPolicies.values()) value.policy.dispose();
      delegatedPolicies.clear();
      const browserClosing = Promise.resolve().then(() => managedBrowser?.close()).then(() => null, error => error);
      for (const socket of upgradeSockets) socket.destroy();
      frameConnections.clear();
      if (server.listening) await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      const browserError = await browserClosing;
      if (browserError) throw browserError;
    },
  };
}
