import { syncProjectInstructionsFile } from "./projectInstructions.mjs";
import {withSessionPromptAdmission,runtimePromptAdmissionStatus} from './runtimePromptAdmission.mjs';
import { contextGenerationPaths, prepareContextGeneration, verifyContextGeneration, remediateStartupContext } from './runtimeContextGeneration.mjs';
import { contextPolicyIdentity, sameContextPolicy } from './geoContextItems.mjs';
import {assertExtensionAssessmentAuthority} from './extensionAssessmentAuthority.mjs';
import { RUNTIME_YIELDED_CODE, backgroundRuntimeLimit, isInternalProjectOf, isDataAnalysisProject } from "./internalProjects.mjs";
import { projectLibraryViewDir } from "./libraryScope.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { constants as fsConstants, lstatSync, readdirSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { GENE_EXPRESSION_LIMITS, RUNTIME_LOCK_REASONS, RUN_CONTEXT_PROTOCOL, briefFileForSession, isolatedToolRowIsAdmitted, nativeResearchRowIsAdmitted, runTimeBudgetMinutes, workspaceLayout } from "@evimed/domain";
import { compactionConfigFromEnv, compactionRuntimeEnv, nativeInputText } from "@evimed/harness-port";
import { appendAttendanceReceipt, attendanceInputDigest, attendanceReceiptsFileFor, runContextAuthorityPublicKey, signRunContextAuthority, verifyRunContextAuthority } from "@evimed/harness-port/run-context-authority";
import {
  dockerRuntimeMount,
  dockerWorkspaceMount,
} from "./dockerMounts.mjs";
import { capsuleMethodsDirName, materializeCapsuleMethods, runtimeCapsuleMethodsDir } from "./capsuleMethods.mjs";
import { learnedMethodDirectoryName, learnedMethodFamilyForRuntime, runScopeOf } from "./learnedMethodMount.mjs";
import { KNOWLEDGE_BASE_DIR } from "./researchContext.mjs";
import { supportedDeepSeekModels } from "./modelGateway.mjs";
import { webSearchHasEngine } from "./webSearchGateway.mjs";
import { evidenceAnswerOffered } from "./publicSourceGateway.mjs";
import { startMockDshRuntime } from "./mockDshRuntime.mjs";
import { proxyRuntimeUiMux } from "./runtimeUiMuxProxy.mjs";
import { rebaseRuntimeUiDocument } from "./runtimeUiDocument.mjs";
import { browserSessionCookie, generateBrowserSessionSecret } from "./dshBrowserAuth.mjs";
import { renderCredentialsFile, renderProfilePatch, runtimeEnvironment } from "./dshProfilePatch.mjs";
import { PLUGIN_ID, pluginEntry } from "./pluginService.mjs";
import { runtimeReleasePolicyError } from "./releaseManifest.mjs";
import { RuntimeControllerClient } from "./runtimeControllerClient.mjs";
import { canonicalJson } from "@evimed/domain";
import { CITE_VERSION } from "./pinnedVersions.mjs";
import { SEARCH_TOPICS_RUNTIME_DIR, SEARCH_TOPICS_TOKEN_FILE, SEARCH_TOPICS_NATIVE_PATH, SEARCH_TOPICS_MAX_BYTES,
  searchTopicsRuntimeEnabled, searchTopicsSource, searchTopicsImageVersion, projectSearchTopics, supportsSearchTopicRecommendations, SearchTopicsUnavailable } from './searchTopicsRuntime.mjs';
import { inspectPatientMatchingWorker } from "./patientMatchingLifecycleWorkerIdentity.mjs";
import { patientMatchingGenerationRoot, validatePatientMatchingReference, verifyPatientMatchingGeneration, PATIENT_MATCHING_RUNTIME_ROOT, PATIENT_MATCHING_TOOLS } from "./patientMatchingLifecycleArtifacts.mjs";
import { extensionGenerationRoot, validateExtensionGenerationReference, verifyExtensionGeneration } from "./extensionGenerationService.mjs";
import { PERSONAL_SKILLS_RUNTIME_DIR, personalGenerationRoot, samePersonalPackages, validatePersonalGenerationReference, verifyPersonalSkillGeneration } from "./personalSkillGenerationService.mjs";
// Knowledge-base search reaches the MCP server by this one variable (2026-09-20).
import { kbSearchGatewayProviderUrl } from "./kbSearchGateway.mjs";
// And knowledge-base browsing by its own (2026-10-13), where the knowledge switch is on.
import { kbBrowseGatewayProviderUrl } from "./kbBrowseGateway.mjs";
// So does 「前沿动态」 search (2026-09-22), for an account the module is open to.
import { frontierGatewayProviderUrl } from "./frontierGateway.mjs";
import { frontierAudienceAllows } from "./frontierService.mjs";
import { geoGatewayProviderUrl } from "./geoGateway.mjs";
import { vcrGatewayProviderUrl } from "./vcrGateway.mjs";
import { vcrAudienceAllows } from "./vcrService.mjs";
import { geoAudienceAllows } from "./geoService.mjs";
import { createAgentBayClient } from "./agentbay/client.mjs";
// A cycle, on purpose and safe: the provider module reads this one's exports
// only when a method runs, never while either module is being evaluated.
import { AgentBayRuntimeProvider } from "./agentbay/runtimeProvider.mjs";
import { RUNTIME_CGROUP_PARENT } from "./runtimeHostCapacity.mjs";
import {
  isAllowedWireMethod,
  WORKSPACE_BIND_METHOD,
  mapWireError,
  wireRefusal,
  normalizeTranscript,
  transcriptToLedgerMessages,
  sessionInboxOf,
  sessionListItems,
  subagentAddress,
  subagentListItems,
} from "./dshRuntimeAdapter.mjs";
import {
  HttpError,
  appendJsonLineNoFollow,
  assertNoSymlinkPath,
  assertProjectUsageWithinQuota,
  ensureDir,
  openScopedDirectoryNoFollow,
  randomId,
  safeId,
  readBody,
  readTextFileNoFollow,
  sendJson,
  writeFileAtomicNoFollow,
  writeJsonFileAtomicNoFollow,
  withProjectStorageMutation,
} from "./security.mjs";
import { noteIsolatedFailure } from "./isolatedFailure.mjs";

/**
 * The route a session's current index states for `runId`, or '' when it names another run, none, or cannot be read.
 * @param {Record<string, any>} project @param {string} relative @param {string} runId
 * @returns {Promise<string>}
 */
async function keptRoute(project, relative, runId) {
  try {
    const previous = JSON.parse(await readTextFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative), "") || "null");
    return previous?.runId === runId && typeof previous.capability === "string" ? safeId(previous.capability, "capability id") : "";
  } catch {
    // isolated: an index that cannot be read states no route; the run goes on unrouted, as a run with no index does.
    return "";
  }
}

async function freePort() {
  const { createServer } = await import("node:net");
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RUNTIME_READINESS_PROBE_TIMEOUT_MS = 500;

class RemoteRuntimeProcess extends EventEmitter {
  constructor(client, project, pollMs) {
    super();
    this.client = client;
    this.project = project;
    this.pollMs = Math.max(100, Number(pollMs) || 500);
    this.pid = null;
    this.exitCode = null;
    this.signalCode = null;
    /** What the container said before it died, as reported by the controller.
     *  Read by `waitUntilReady` so the 502 a caller receives names a cause. */
    this.exitOutput = "";
    this.startedAt = Date.now();
    this.consecutiveErrors = 0;
    this.timer = null;
    this.setTimer();
  }

  setTimer() {
    if (this.exitCode != null || this.signalCode != null) return;
    this.timer = setTimeout(() => void this.poll(), this.pollMs);
    this.timer.unref?.();
  }

  markExited(code = 0, signal = null) {
    if (this.exitCode != null || this.signalCode != null) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.exitCode = Number.isSafeInteger(code) ? code : 1;
    this.signalCode = signal;
    this.emit("exit", this.exitCode, this.signalCode);
  }

  async poll() {
    try {
      const status = await this.client.runtimeStatus(this.project);
      this.consecutiveErrors = 0;
      if (status.running) {
        this.setTimer();
        return;
      }
      if (status.state === "missing" && Date.now() - this.startedAt < 3_000) {
        this.setTimer();
        return;
      }
      this.exitOutput = typeof status.output === "string" ? status.output : "";
      this.markExited(status.exitCode ?? 1);
    } catch {
      this.consecutiveErrors += 1;
      this.setTimer();
    }
  }

  async stop(signal = "SIGTERM") {
    if (this.exitCode != null || this.signalCode != null) return;
    await this.client.cleanupRuntime(this.project);
    this.markExited(0, signal);
  }

  kill(signal = "SIGTERM") {
    void this.stop(signal).catch((error) => this.emit("error", error));
    return true;
  }

  unref() {
    this.timer?.unref?.();
  }
}

function incomingResponseHeaders(response) {
  const headers = new Headers();
  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    headers.append(response.rawHeaders[index], response.rawHeaders[index + 1]);
  }
  return headers;
}

function incomingResponseBody(response) {
  let settled = false;
  return new ReadableStream({
    start(controller) {
      const fail = (error) => {
        if (settled) return;
        settled = true;
        controller.error(error instanceof Error ? error : new Error("Runtime response stream failed."));
      };
      response.on("data", (chunk) => {
        if (settled) return;
        controller.enqueue(chunk);
        if ((controller.desiredSize ?? 1) <= 0) response.pause();
      });
      response.once("end", () => {
        if (settled) return;
        settled = true;
        controller.close();
      });
      response.once("error", fail);
      response.once("aborted", () => fail(new DOMException("Runtime response aborted.", "AbortError")));
      response.once("close", () => {
        if (!response.complete) fail(new DOMException("Runtime response closed early.", "AbortError"));
      });
    },
    pull() {
      response.resume();
    },
    cancel(reason) {
      settled = true;
      response.destroy(reason instanceof Error ? reason : undefined);
    },
  });
}

/**
 * The kernel answers HTTP 401 from one place, its admission check (dsh-client-connection `admit`), before any handler has
 * run, and it refuses a correctly signed cookie there while its Connection is being rebuilt, which happens in the first
 * seconds after a cold start. Seen on 2026-10-27: CI's readiness passed on `session/list` and the next `session/create`
 * answered 401 (a rerun passed); release walks: the frame's first document answered 401, then 「打开超时」. Nothing ran, so a
 * request whose body can be sent again is sent again, twice at most, these pauses apart; a streamed body never is. A 401 that
 * outlives them is a credential the kernel does not take, not a race (`kernelAdmissionRetries.persisted`).
 */
export const KERNEL_ADMISSION_RETRY_DELAYS_MS = Object.freeze([250, 750]);
/** What the retries above came to, since this process started (`open_science_runtime_kernel_admission_retries_total`). */
export const kernelAdmissionRetries = { recovered: 0, persisted: 0 };

/**
 * The deadline of a kernel call that names none (2026-12-11, E2 liveness 5; `OPEN_SCIENCE_RUNTIME_CALL_TIMEOUT_MS`, set from the
 * configuration by `RuntimeManager`'s constructor). A call with its own `signal` keeps the bound it brought; one with neither a
 * signal nor `timeoutMs` used to wait for as long as the kernel held the socket.
 */
export const runtimeCallDeadline = { defaultMs: 120_000 };
/** @param {unknown} ms */
export function configureRuntimeCallDeadline(ms) {
  const value = Number(ms);
  if (Number.isFinite(value) && value >= 1000) runtimeCallDeadline.defaultMs = Math.trunc(value);
}

/** @param {any} runtime @param {any} target @param {Record<string, any>} [options] `timeoutMs`: this call's deadline, request and
 *  reply (default: none when a `signal` is given, else `runtimeCallDeadline.defaultMs`; `null` for none)
 *  @param {{ retryDelaysMs?: readonly number[] }} [retry] */
export async function requestRuntime(runtime, target, options = {}, { retryDelaysMs = KERNEL_ADMISSION_RETRY_DELAYS_MS } = {}) {
  const timeoutMs = options.timeoutMs !== undefined ? options.timeoutMs : options.signal ? null : runtimeCallDeadline.defaultMs;
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    const deadline = AbortSignal.timeout(timeoutMs);
    options = { ...options, signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline };
  }
  const body = options.body;
  const replayable = body == null || Buffer.isBuffer(body) || typeof body === "string" || body instanceof Uint8Array;
  for (let attempt = 0; ; attempt += 1) {
    const response = await requestRuntimeOnce(runtime, target, options);
    if (response.status !== 401 || !replayable || attempt >= retryDelaysMs.length || options.signal?.aborted) {
      if (attempt > 0) kernelAdmissionRetries[response.status === 401 ? "persisted" : "recovered"] += 1;
      return response;
    }
    await response.body?.cancel().catch(() => {});
    await delay(retryDelaysMs[attempt], undefined, options.signal ? { signal: options.signal } : undefined);
  }
}

/** What Node's own HTTP client says when the kernel's socket is gone, refused or cut: the container was replaced, killed or has not
 *  bound yet. Closed on purpose: any other failure is not a statement about the runtime's reachability. */
const KERNEL_TRANSPORT_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "EPIPE", "ENOTCONN", "ENOENT", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH",
  "ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED",
]);

/**
 * A kernel call whose connection failed, as the refusal a client can act on.
 *
 * `requestRuntime` rejects with the raw socket error, so a dispatch that met a runtime being replaced (a release recreates the
 * runtime controller, which removes every project runtime) left through the generic handler as `500 internal_error`, and a run
 * refused before its prompt was sent was recorded with the Node code (`ECONNRESET`) as its error code. The same call that answers
 * a timeout 504 answers this 503 `runtime_unavailable`: the next turn starts a runtime again, and a dispatch asked again with the
 * same id finds the run it began. No retry here: whether to ask again is the caller's, and the one that does is told how long to wait.
 *
 * Passed through unchanged: an error that is already ours, and anything raised after the caller's own signal aborted (its
 * deadline turns that into 504). An `AbortError` while the signal is still live is a response the runtime cut short.
 * @param {unknown} error @param {AbortSignal | undefined} [signal]
 * @returns {unknown}
 */
export function kernelTransportRefusal(error, signal = undefined) {
  if (error instanceof HttpError || signal?.aborted || !(error instanceof Error)) return error;
  const code = /** @type {any} */ (error).code;
  const cut = error.name === "AbortError";
  if (!cut && !(typeof code === "string" && KERNEL_TRANSPORT_CODES.has(code))) return error;
  const refusal = new HttpError(503, "runtime_unavailable", "The runtime did not answer; it may have just been replaced.", { retryAfterSeconds: 5 });
  refusal.cause = error;
  return refusal;
}

/** TypeScript infers a destructured parameter as exactly the shape its
 *  defaults name, which rejects every other property a caller passes.
 *  @param {any} runtime
 *  @param {any} target
 *  @param {Record<string, any>} options2
 */
function requestRuntimeOnce(runtime, target, { method = "GET", headers = {}, body, signal } = {}) {
  const url = target instanceof URL ? target : new URL(target, runtime.url);
  if (url.protocol !== "http:") {
    return Promise.reject(new Error("Hosted runtime transport only supports HTTP."));
  }
  const requestOptions = {
    method,
    headers,
  };
  // `Host`, explicitly, on the socket path. `http.request` derives it from the
  // URL only when it dials one; given a `socketPath` it has no host to derive
  // from and sends `Host: localhost`. The kernel derives the browser-session
  // cookie's NAME from the Host it receives, so every call over the socket
  // arrived looking for a cookie named for `localhost`, found none, and
  // answered 401 — with a correctly signed cookie for `dsh.runtime` sitting
  // unread in the request. That is every runtime call this control plane
  // makes: the socket is the only transport a hosted runtime has.
  //
  // Not overridden when a caller already set one in any spelling: the proxy
  // forwards a browser's headers and its choice has to win.
  const hasHostHeader = Object.keys(headers).some((name) => name.toLowerCase() === "host");
  const socketOptions = runtime.socketPath
    ? {
        ...requestOptions,
        headers: hasHostHeader ? headers : { host: url.host, ...headers },
        socketPath: runtime.socketPath,
        path: `${url.pathname}${url.search}`,
      }
    : null;

  return new Promise((resolve, reject) => {
    const request = socketOptions
      ? http.request(socketOptions)
      : http.request(url, requestOptions);
    let response = null;
    const abortRequest = () => {
      const reason = signal?.reason instanceof Error
        ? signal.reason
        : new DOMException("Runtime request aborted.", "AbortError");
      response?.destroy(reason);
      request.destroy(reason);
    };
    request.once("error", (error) => {
      signal?.removeEventListener("abort", abortRequest);
      reject(error);
    });
    if (signal) {
      if (signal.aborted) abortRequest();
      else signal.addEventListener("abort", abortRequest, { once: true });
    }
    request.once("response", (incoming) => {
      response = incoming;
      if (signal) {
        if (signal.aborted) abortRequest();
        incoming.once("close", () => signal.removeEventListener("abort", abortRequest));
      }
      resolve({
        status: incoming.statusCode ?? 502,
        headers: incomingResponseHeaders(incoming),
        body: method === "HEAD" ? null : incomingResponseBody(incoming),
      });
      if (method === "HEAD") incoming.resume();
    });
    if (body == null) {
      request.end();
    } else if (Buffer.isBuffer(body) || typeof body === "string" || body instanceof Uint8Array) {
      request.end(body);
    } else if (typeof body.pipe === "function") {
      body.once("error", (error) => request.destroy(error));
      body.pipe(request);
    } else {
      request.destroy(new TypeError("Unsupported runtime request body."));
    }
  });
}

/** A start refused because every slot of the deployment is taken: a wait, not a failure (`RUNTIME_ROOM_WAIT_CODES`). */
const ROOM_FULL_CODE = "runtime_capacity_full";
/** What a refusal for want of room tells its caller to wait before asking again. */
const ROOM_RETRY_AFTER_SECONDS = 5;
/** A wait that grows is never asked about less often than this. */
const ROOM_RETRY_CEILING_MS = 15_000;
/** A wait nobody has asked about for this long was given up on: the shell asks at least every fifteen seconds, and the slowest worker every five minutes. */
const ROOM_WAIT_GIVE_UP_MS = 10 * 60_000;
/** A wait asked about this recently is one somebody is still in (`open_science_runtime_start_waiting`). */
const ROOM_WAIT_ACTIVE_MS = 2 * 60_000;

/**
 * A start refused while the previous runtime's close is still unconfirmed
 * (`failedRuntimeStops`): what it tells its caller to wait before asking again.
 * The start itself retries the close when it is asked, so this is the pace the
 * shell asks at, not the pace of the retries (`cleanupRetryDelayMs`).
 */
const CLEANUP_RETRY_AFTER_SECONDS = 5;
/** Default first step, and ceiling, of the background retry of an unconfirmed close (`OPEN_SCIENCE_RUNTIME_CLEANUP_RETRY_MS`). */
const DEFAULT_CLEANUP_RETRY_MS = 15_000;
const DEFAULT_CLEANUP_RETRY_MAX_MS = 5 * 60_000;
/** The cause of a failed close, as the ledger and the log keep it: one line, no control characters. */
const CLEANUP_CAUSE_CHARS = 200;

function positiveLimit(value) {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

/** @param {unknown} failure what a provider close threw @returns {string} */
function cleanupCause(failure) {
  const code = /** @type {any} */ (failure)?.code;
  const text = typeof code === "string" && code
    ? code
    : failure instanceof Error ? failure.message : String(failure ?? "");
  return text.replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim().slice(0, CLEANUP_CAUSE_CHARS) || "unknown";
}

function proxyLimitExceeded(scope, limit) {
  return new HttpError(429, "runtime_proxy_limit_exceeded", `Too many active runtime proxy connections for ${scope}; limit is ${limit}.`, {
    retryAfterSeconds: 5,
  });
}

function isHopByHopHeader(header) {
  return [
    "host",
    "connection",
    "content-length",
    "accept-encoding",
    "cookie",
    "authorization",
    "x-open-science-project",
    "x-open-science-csrf",
    "origin",
    "referer",
  ].includes(header);
}

const blockedRuntimeResponseHeaders = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "set-cookie",
  "set-cookie2",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "www-authenticate",
]);

function connectionHeaderTokens(headers) {
  const connection = headers.get("connection");
  if (!connection) return new Set();
  return new Set(
    connection
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Rewrites a redirect a kernel emitted so it can never point a caller at the
 * kernel's own origin.
 *
 * There is no browser-facing pass-through any more, so this is only reached by
 * the control plane's own calls — but a redirect that leaks a kernel origin
 * would leak it into a log or a stored location just as effectively, so the
 * rewrite stays.
 */
function proxiedRuntimeLocation(value, runtime, project, surface = "runtime", uiBasePath = "/") {
  if (!value) return null;
  try {
    const runtimeOrigin = new URL(runtime.url).origin;
    const target = new URL(value, runtime.url);
    if (target.origin !== runtimeOrigin) return null;
    target.searchParams.delete("directory");
    target.searchParams.delete("auth_token");
    // Native redirects retain this document's immutable frame prefix.
    if (surface === "ui") return `${uiBasePath}${target.pathname.slice(1)}${target.search}${target.hash}`;
    return `/api/runtime/${encodeURIComponent(project.id)}${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

/**
 * A kernel application file whose URL names its content: a build asset whose
 * file name carries its hash (`/assets/index-Df-65__b.js`), or a plugin bundle
 * addressed by revision (`/plugins/??…&rev=<12 hex>`, which the kernel itself
 * serves as `immutable`: "versioned code is immutable; mismatched revisions
 * are rejected instead of serving newer bytes"). The bytes behind such a URL
 * never change, so a browser may keep them for a year instead of fetching
 * the whole application again on every session it opens (2026-09-18 plan,
 * session open). A format check of our own kernel's URLs, nothing more.
 * @param {string} suffix the request target below the frame prefix
 */
export function isImmutableRuntimeUiAsset(suffix) {
  const target = String(suffix ?? "");
  const cut = target.indexOf("?");
  const pathname = cut < 0 ? target : target.slice(0, cut);
  const query = cut < 0 ? "" : target.slice(cut + 1);
  if (/^\/assets\/(?:(?:langs|fonts)\/)?[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8,}\.(?:js|mjs|css|woff2?|ttf|otf|svg|png|jpe?g|gif|webp|avif|ico|wasm)$/.test(pathname)) return true;
  if (ROOT_PLUGIN_RUNTIME_ASSET.test(target)) return true;
  return pathname.startsWith("/plugins/") && /(?:^|[?&])rev=[A-Za-z0-9._-]{6,}(?:&|$)/.test(query);
}

/**
 * A plugin's renderer that its client imports from a ROOT path of the application's origin, outside every frame's prefix:
 * the Mermaid bundle's `import("/dsh-mermaid/mermaid-runtime.js?rev=<content hash>")`, about 3.4 MB. The path has no frame
 * to resolve, so it was answered 401 and a reply drew the diagram's code and never the diagram. It is served by the same
 * route as the application's build files (`SHARED_UI_ASSET_PREFIX`): login alone, GET and HEAD, one exact path, a
 * revision that names the content. Exact paths only — a new one is a line here and a test, never a pattern.
 */
export const ROOT_PLUGIN_RUNTIME_ASSET = /^\/dsh-mermaid\/mermaid-runtime\.js\?rev=[A-Za-z0-9._-]{6,64}$/;

/**
 * A plugin's lazy chunk, imported by its own client bundle from beside it: `client.pdf.js` and `client.excel.js` of the document
 * preview. One file of one scoped package at a revision, the same shape as a combo bundle's with a single member. Exact shape only.
 */
export const PLUGIN_CHUNK_ASSET = /^\/plugins\/@[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,128}\/client\.[A-Za-z0-9._-]{1,64}\.js\?rev=[A-Za-z0-9._-]{6,64}$/;

/** What a browser may keep of an immutable kernel file: this account's copy, for a year. */
export const IMMUTABLE_UI_CACHE = "private, max-age=31536000, immutable";

/**
 * Where every frame, of every project, loads the kernel application's files.
 *
 * One address for all of them, because the files are one application: the
 * runtime image is the same for every project, a build asset's name carries
 * its hash and a combo bundle's `rev` is a hash of its bytes
 * (`dsh-client-modules`: `framedHash("combo", …)`), so a URL names exactly one
 * content wherever it is fetched. The previous address carried the project id
 * and the one before it the frame id, and each new address is a download: on
 * 2026-09-19 opening a conversation fetched 4.5 MB again — a 3.1 MB plugin
 * bundle under the frame's path — and switching project fetched it all once
 * more. Not a valid project id (`k` is one character short of none, and the
 * project routes live under `/__evimed/a/`), so it cannot collide with one.
 */
export const SHARED_UI_ASSET_PREFIX = "/__evimed/k/";

/** Bytes of kernel application files the control plane keeps in memory: the
 *  whole application is about 5 MB; this leaves room for a release overlap. */
const SHARED_UI_ASSET_CACHE_BYTES = 64 * 1024 * 1024;
/** The largest single file taken into that cache. */
const SHARED_UI_ASSET_MAX_BYTES = 16 * 1024 * 1024;
/** What a shell may fetch ahead of an opening: one composition's files (six on 2026-10-31, 1.9 MB gzipped), with room for its growth. */
const SHARED_UI_PRELOAD_FILES = 8;
const SHARED_UI_PRELOAD_BYTES = 6 * 1024 * 1024;

function sanitizedRuntimeResponseHeaders(upstreamRes, runtime, project, options = {}) {
  const surface = options.surface ?? "runtime";
  const responseHeaders = {};
  const connectionTokens = connectionHeaderTokens(upstreamRes.headers);
  upstreamRes.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "location") {
      const location = proxiedRuntimeLocation(value, runtime, project, surface, options.uiBasePath);
      if (location) responseHeaders[lower] = location;
      return;
    }
    // Who may frame this application is a decision of the deployment that
    // embeds it, not of the kernel that has no idea it is embedded. Whatever
    // it said is dropped and replaced below, so the two cannot disagree.
    if (surface === "ui" && (lower === "x-frame-options" || lower === "content-security-policy")) return;
    if (blockedRuntimeResponseHeaders.has(lower) || connectionTokens.has(lower)) return;
    responseHeaders[lower] = value;
  });
  if (surface === "ui") {
    const embedder = options.frameAncestors ? String(options.frameAncestors) : "'none'";
    responseHeaders["content-security-policy"] = `frame-ancestors ${embedder}${options.managedBrowser ? "; frame-src 'self' blob:" : ""}`;
    responseHeaders["x-content-type-options"] = "nosniff";
    // A file whose URL names its content is kept, privately, and revalidated
    // by its validators when the browser asks; everything else — the
    // document, the bootstrap, every answer — is fetched fresh, as before.
    // Immutable when the caller knows the URL is (`isImmutableRuntimeUiAsset`)
    // or the kernel says so itself, and only for a successful answer.
    const immutable = upstreamRes.status >= 200 && upstreamRes.status < 300
      && (options.immutable === true || /\bimmutable\b/i.test(String(upstreamRes.headers.get("cache-control") ?? "")));
    if (immutable) {
      responseHeaders["cache-control"] = IMMUTABLE_UI_CACHE;
    } else {
      responseHeaders["cache-control"] = "private, no-store";
      delete responseHeaders.etag;
      delete responseHeaders["last-modified"];
    }
  }
  return responseHeaders;
}

export { rebaseRuntimeUiDocument as rebasedUiDocumentForTest };

/**
 * The one origin allowed to embed the kernel's application: this deployment's
 * own page. Written from the public URL rather than configured separately, so
 * a deployment cannot end up embeddable by a origin it never named.
 *
 * @param {Record<string, any>} config
 */
function frameAncestorsFor(config) {
  const value = String(config?.publicUrl ?? "").trim();
  if (!value) return "'self'";
  try {
    return new URL(value).origin;
  } catch {
    return "'none'";
  }
}

function uiProxyAuditTarget(suffix) {
  const pathname = suffix.split("?")[0] || "/";
  if (pathname === "/" || pathname === "/index.html") return "/";
  // Both segments of a method, not just its namespace. The allow half of this
  // surface is a deny list today, so the audit row is where the set of methods
  // the application actually calls is observed -- and a row naming only
  // `/api/session` cannot tell `session/prompt` from `session/selectModel`.
  if (/^\/api(?:\/|$)/.test(pathname)) return pathname.replace(/^(\/api\/[^/]+\/[^/]+).*$/, "$1");
  return `/asset${pathname.replace(/\/[^/]*$/, "/*")}`;
}

function proxyAuditTarget(suffix) {
  const pathname = suffix.split("?")[0] || "/";
  return pathname
    .replace(/^\/session\/[^/]+/, "/session/:id")
    .replace(/^\/question\/[^/]+/, "/question/:id")
    .replace(/^\/permission\/[^/]+/, "/permission/:id")
    .replace(/^\/auth\/[^/]+/, "/auth/:provider")
    .replace(/^\/provider\/[^/]+\/oauth\//, "/provider/:provider/oauth/");
}

function canRead(method) {
  return method === "GET" || method === "HEAD";
}

function isNonProductionDiagnosticRuntimeRoute(method, pathname, config) {
  if (config.production || !canRead(method)) return false;
  return ["/echo", "/redirect", "/slow-body", "/large-response"].includes(pathname);
}

function isAllowedRuntimeProxyRoute(method, suffix, config) {
  const pathname = suffix.split("?")[0] || "/";
  if (isNonProductionDiagnosticRuntimeRoute(method, pathname, config)) return true;

  if (canRead(method)) {
    return (
      pathname === "/event" ||
      pathname === "/config" ||
      pathname === "/config/providers" ||
      pathname === "/provider" ||
      pathname === "/provider/auth" ||
      pathname === "/agent" ||
      pathname === "/api/agent" ||
      pathname === "/command" ||
      pathname === "/mcp" ||
      pathname === "/session" ||
      pathname === "/session/status" ||
      pathname === "/experimental/session" ||
      pathname === "/question" ||
      pathname === "/permission" ||
      /^\/api\/skill(?:\/|$)/.test(pathname) ||
      /^\/session\/[^/]+\/message$/.test(pathname)
    );
  }

  if (method === "POST") {
    return (
      pathname === "/session" ||
      /^\/session\/[^/]+\/(?:prompt_async|command|abort|shell)$/.test(pathname) ||
      /^\/question\/[^/]+\/(?:reply|reject)$/.test(pathname) ||
      /^\/permission\/[^/]+\/reply$/.test(pathname)
    );
  }

  if (method === "DELETE") {
    return /^\/session\/[^/]+$/.test(pathname);
  }

  return false;
}

function runtimeProxyPayloadError(message) {
  return new HttpError(400, "invalid_runtime_proxy_payload", message);
}

function parseRuntimeProxyJsonBody(req) {
  const body = req.__openScienceProxyBody;
  if (!body || body.length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    throw runtimeProxyPayloadError("Runtime proxy request body must be a JSON object.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw runtimeProxyPayloadError("Runtime proxy request body must be a JSON object.");
  }
  return parsed;
}

function runtimeString(value, label, { optional = false, max = 4096 } = {}) {
  if (value == null && optional) return undefined;
  if (typeof value !== "string") {
    throw runtimeProxyPayloadError(`${label} must be a string.`);
  }
  if (value.length > max) {
    throw runtimeProxyPayloadError(`${label} is too long.`);
  }
  return value;
}

function runtimeArray(value, label, { max = 64 } = {}) {
  if (!Array.isArray(value)) {
    throw runtimeProxyPayloadError(`${label} must be an array.`);
  }
  if (value.length > max) {
    throw runtimeProxyPayloadError(`${label} has too many items.`);
  }
  return value;
}

function validatePromptPayload(body) {
  if ("prompt" in body) runtimeString(body.prompt, "prompt", { max: 256 * 1024 });
  if ("parts" in body) {
    const parts = runtimeArray(body.parts, "parts", { max: 64 });
    for (const part of parts) {
      if (!part || typeof part !== "object" || Array.isArray(part)) {
        throw runtimeProxyPayloadError("prompt parts must be objects.");
      }
      const type = runtimeString(part.type, "part.type", { max: 64 });
      if (type === "text") runtimeString(part.text, "part.text", { max: 256 * 1024 });
    }
  }
}

function validateQuestionReplyPayload(body) {
  const answers = runtimeArray(body.answers, "answers", { max: 64 });
  for (const group of answers) {
    const values = runtimeArray(group, "answers[]", { max: 64 });
    for (const value of values) runtimeString(value, "answer", { max: 1024 });
  }
}

function validateRuntimeProxyPayload(req, suffix) {
  const method = req.method ?? "GET";
  if (method !== "POST") return null;

  const pathname = suffix.split("?")[0] || "/";
  const body = parseRuntimeProxyJsonBody(req);

  if (pathname === "/session") return body;
  if (/^\/session\/[^/]+\/prompt_async$/.test(pathname)) {
    validatePromptPayload(body);
    return body;
  }
  if (/^\/session\/[^/]+\/command$/.test(pathname)) {
    runtimeString(body.command, "command", { max: 128 });
    runtimeString(body.arguments, "arguments", { optional: true, max: 64 * 1024 });
    return body;
  }
  if (/^\/session\/[^/]+\/shell$/.test(pathname)) {
    runtimeString(body.command, "command", { max: 16 * 1024 });
    runtimeString(body.agent, "agent", { optional: true, max: 128 });
    return body;
  }
  if (/^\/session\/[^/]+\/abort$/.test(pathname)) return body;
  if (/^\/question\/[^/]+\/reply$/.test(pathname)) {
    validateQuestionReplyPayload(body);
    return body;
  }
  if (/^\/question\/[^/]+\/reject$/.test(pathname)) return body;
  if (/^\/permission\/[^/]+\/reply$/.test(pathname)) {
    const reply = runtimeString(body.reply, "reply", { max: 16 });
    if (!["once", "always", "reject"].includes(reply)) {
      throw runtimeProxyPayloadError("reply must be once, always, or reject.");
    }
    return body;
  }

  return body;
}

function noWakeRuntimeProxyControl(method, suffix) {
  const pathname = suffix.split("?")[0] || "/";
  if (method === "POST" && /^\/session\/[^/]+\/abort$/.test(pathname)) {
    return { status: 200, body: true };
  }
  if (method === "DELETE" && /^\/session\/[^/]+$/.test(pathname)) {
    return { status: 200, body: true };
  }
  if (
    method === "POST" &&
    (
      /^\/question\/[^/]+\/(?:reply|reject)$/.test(pathname) ||
      /^\/permission\/[^/]+\/reply$/.test(pathname)
    )
  ) {
    return {
      status: 409,
      error: "runtime_not_running",
      message: "Runtime is not running for this project.",
    };
  }
  return null;
}

function abortedRuntimeSession(method, suffix) {
  if (method !== "POST") return null;
  const match = suffix.split("?")[0].match(/^\/session\/([^/]+)\/abort$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    throw runtimeProxyPayloadError("Runtime session id is invalid.");
  }
}

function requestContentLength(req) {
  const raw = req.headers["content-length"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function terminateChild(child, graceMs = 5_000) {
  return new Promise((resolve) => {
    if (!child || child.exitCode != null || child.signalCode != null) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, graceMs);
    child.once("exit", done);
    child.kill("SIGTERM");
  });
}

function waitForProcess(child, timeoutMs = 10_000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ code: null, signal: "SIGKILL", error: null });
    }, timeoutMs);
    child.once("error", (error) => finish({ code: null, signal: null, error }));
    child.once("exit", (code, signal) => finish({ code, signal, error: null }));
  });
}

/** Tail size for a runtime's dying words. Shared with the runtime controller,
 *  which keeps one of these per container. */
export const RUNTIME_EXIT_OUTPUT_BYTES = 4096;

/** Keep the LAST `maxBytes` of a stream, not the first.
 *
 *  `appendCappedOutput` keeps the head, which is right for a short-lived
 *  process whose whole output fits. It is wrong for a runtime container: one
 *  that boots, prints a minute of startup chatter and then dies has its cause
 *  at the end, and a head-keeping buffer throws exactly that away — leaving a
 *  4KB tail full of "SQLite is an experimental feature".
 *  @param {string} current @param {unknown} chunk @param {number} maxBytes
 *  @returns {string} */
export function appendTailOutput(current, chunk, maxBytes) {
  const text = `${current}${Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk)}`;
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength <= maxBytes) return text;
  // Decode from a byte offset that may split a character; `toString` replaces
  // the partial one, which costs a character and keeps the rest readable.
  return bytes.subarray(bytes.byteLength - maxBytes).toString("utf8");
}

export function appendCappedOutput(current, chunk, maxBytes) {
  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
  const existing = Buffer.byteLength(current);
  const remaining = maxBytes - existing;
  if (remaining <= 0) return current;
  return `${current}${buffer.subarray(0, remaining).toString("utf8")}`;
}

function waitForProcessWithOutput(child, timeoutMs = 10_000, maxOutputBytes = 4096) {
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout = appendCappedOutput(stdout, chunk, maxOutputBytes);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = appendCappedOutput(stderr, chunk, maxOutputBytes);
  });
  return waitForProcess(child, timeoutMs).then((result) => ({ ...result, stdout, stderr }));
}

/**
 * Whether the project's directory is still there. Both writers below create the directories they write into, so a runtime that
 * stops after its project — or its whole account — was deleted would recreate the deleted directory just to say it stopped
 * (2026-10-24: a start a closing page asked for landed after the account's own stop, the container exited after the account was
 * gone, and `/data/users/<id>/projects/default/.openscience/` came back). A record for a project nobody has is not kept.
 * @param {{ rootDir: string }} project
 */
async function projectDirectoryExists(project) {
  try {
    return (await fs.lstat(project.rootDir)).isDirectory();
  } catch {
    return false;
  }
}

async function appendRuntimeEvent(project, event, fields = {}, config = null) {
  if (!await projectDirectoryExists(project)) return;
  const file = path.join(project.metaDir, "runtime.jsonl");
  await appendJsonLineNoFollow(project.rootDir, file, {
    createdAt: new Date().toISOString(),
    userId: project.userId,
    projectId: project.id,
    event,
    ...fields,
  }, {
    maxBytes: config?.maxLogFileBytes,
  }).catch(() => {});
}

/** The runtime ledger row writer, for a provider's own events. */
export const appendRuntimeEventForProvider = (project, event, fields = {}, config = null) => appendRuntimeEvent(project, event, fields, config);

function runtimeStateFile(project) {
  return path.join(project.metaDir, "runtime-state.json");
}

/**
 * The moments a runtime start goes through, in order (plan §3.1 #8):
 * `environment` (a container or a cloud session, and room made for it),
 * `sync` (the project's files carried into a remote session — a local
 * container mounts them, so the Docker provider has no such moment and never
 * reports it) and `kernel` (the kernel composing its plugin tree until its
 * first wire call answers). The shell times its wait by them, each moment
 * restarting the allowance, so a slow start that is moving is not a failure.
 * It no longer shows them: since 2026-09-23 the reader sees the
 * conversation's title and 「正在打开…」 (UI plan §2.2).
 */
export const RUNTIME_START_STAGES = Object.freeze(["environment", "sync", "kernel"]);

/** How long a refused start stays on the status the shell polls. Long enough
 *  for a frame that is still waiting to read it; short enough that a refusal
 *  from an earlier visit is not reported against a later one. */
const START_FAILURE_VISIBLE_MS = 60_000;

/** How long a researcher's start waits for a background runtime that is still
 *  coming up or going down before it retires what is there
 *  (`yieldBackgroundRuntimes`): a runtime start is seconds, and a stop that
 *  takes longer than this is the stop's own problem, not a reason to wait on. */
const DEFAULT_BACKGROUND_YIELD_WAIT_MS = 30_000;

/** How long after a background runtime was retired a missing runtime is still
 *  read as that retirement (`recentlyYielded`): the window between the
 *  runtime coming up for a bounded run and the run's prompt reaching it. */
const YIELD_MARK_MS = 120_000;
const CONVERSATION_ADMISSION_WAIT_MS = 110_000;
const CONVERSATION_ADMISSION_RETRY_MS = 1_000;
const CONVERSATION_ADMISSION_REFUSALS = new Set(["memory_source_cleanup_busy", "plugin_apply_in_progress"]);
const MEMORY_REGISTRATION_WINDOW_MS = 180_000;
const MEMORY_REGISTRATION_STEPS = ["listen", "health", "initialize", "tools_list", "tools_registered"];

function publicRuntimeStatus(runtime, fields = {}) {
  return {
    running: Boolean(runtime),
    kind: runtime?.kind ?? null,
    startedAt: runtime?.startedAt ?? null,
    pid: runtime?.pid ?? null,
    exitedAt: runtime?.exitedAt ?? null,
    sandboxMode: runtime?.sandboxMode ?? null,
    networkMode: runtime?.networkMode ?? null,
    containerName: runtime?.containerName ?? null,
    stale: fields.stale ?? false,
    lastEvent: fields.lastEvent ?? null,
    lastUpdatedAt: fields.lastUpdatedAt ?? null,
    skillsCopied: Number.isSafeInteger(fields.skillsCopied) ? fields.skillsCopied : null,
    agentSkillsCopied: Number.isSafeInteger(fields.agentSkillsCopied) ? fields.agentSkillsCopied : null,
    agentsGenerated: Number.isSafeInteger(fields.agentsGenerated) ? fields.agentsGenerated : null,
    capsuleMethodsMounted: Number.isSafeInteger(fields.capsuleMethodsMounted) ? fields.capsuleMethodsMounted : null,
    error: fields.error ?? null,
    provider: fields.provider ?? null,
    startStage: fields.startStage ?? null,
    startError: fields.startError ?? null,
    ...(fields.startWait ? { startWait: fields.startWait } : {}),
    cleanupPending: fields.cleanupPending === true,
    // What a remote runtime's guest reported at start: its kernel release and
    // the Landlock level the kernel's write fence got there (plan §3.1 #9).
    sandbox: runtime?.sandbox ?? null,
  };
}

function publicRuntimeStatusFromState(state, fields = {}) {
  const wasRunning = state?.running === true || state?.event === "starting";
  return {
    running: false,
    kind: typeof state?.kind === "string" ? state.kind : null,
    startedAt: typeof state?.startedAt === "string" ? state.startedAt : null,
    pid: Number.isSafeInteger(state?.pid) ? state.pid : null,
    exitedAt: typeof state?.exitedAt === "string" ? state.exitedAt : null,
    sandboxMode: typeof state?.sandboxMode === "string" ? state.sandboxMode : null,
    networkMode: typeof state?.networkMode === "string" ? state.networkMode : null,
    containerName: typeof state?.containerName === "string" ? state.containerName : null,
    stale: wasRunning,
    lastEvent: typeof state?.event === "string" ? state.event : null,
    lastUpdatedAt: typeof state?.updatedAt === "string" ? state.updatedAt : null,
    skillsCopied: Number.isSafeInteger(state?.skillsCopied) ? state.skillsCopied : null,
    agentSkillsCopied: Number.isSafeInteger(state?.agentSkillsCopied) ? state.agentSkillsCopied : null,
    agentsGenerated: Number.isSafeInteger(state?.agentsGenerated) ? state.agentsGenerated : null,
    capsuleMethodsMounted: Number.isSafeInteger(state?.capsuleMethodsMounted) ? state.capsuleMethodsMounted : null,
    error: typeof state?.error === "string" ? state.error : wasRunning ? "runtime_not_attached" : null,
    provider: fields.provider ?? null,
    startStage: fields.startStage ?? null,
    startError: fields.startError ?? null,
    ...(fields.startWait ? { startWait: fields.startWait } : {}),
    cleanupPending: fields.cleanupPending === true,
    sandbox: state?.sandbox && typeof state.sandbox === "object" ? state.sandbox : null,
  };
}

function runtimeStateWasAttached(state) {
  return state?.running === true || state?.event === "starting";
}

async function readRuntimeState(project) {
  try {
    const raw = await readTextFileNoFollow(project.rootDir, runtimeStateFile(project), "");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 1 || typeof parsed !== "object") return null;
    return parsed;
  } catch (err) {
    if (err?.code === "ENOENT" || err instanceof SyntaxError) return null;
    if (err instanceof HttpError) throw err;
    return null;
  }
}

async function writeRuntimeState(project, event, fields = {}) {
  if (!await projectDirectoryExists(project)) return null;
  const file = runtimeStateFile(project);
  await ensureDir(path.dirname(file));
  const state = {
    version: 1,
    updatedAt: new Date().toISOString(),
    userId: project.userId,
    projectId: project.id,
    event,
    running: fields.running === true,
    kind: fields.kind ?? null,
    startedAt: fields.startedAt ?? null,
    pid: fields.pid ?? null,
    exitedAt: fields.exitedAt ?? null,
    sandboxMode: fields.sandboxMode ?? null,
    networkMode: fields.networkMode ?? null,
    containerName: fields.containerName ?? null,
    skillsCopied: Number.isSafeInteger(fields.skillsCopied) ? fields.skillsCopied : null,
    agentSkillsCopied: Number.isSafeInteger(fields.agentSkillsCopied) ? fields.agentSkillsCopied : null,
    agentsGenerated: Number.isSafeInteger(fields.agentsGenerated) ? fields.agentsGenerated : null,
    // How many capsule methods this launch actually mounted. Recorded because
    // "the feature is dark" is otherwise invisible from outside the container:
    // an unassigned `capsuleService`, a capsule whose entries are all
    // candidates and a working mount all look identical from the API, and the
    // sibling plugin `guidance.mjs` reports the same class of fact through
    // `evimedDiagnostics.degrade` for the same reason.
    capsuleMethodsMounted: Number.isSafeInteger(fields.capsuleMethodsMounted) ? fields.capsuleMethodsMounted : null,
    // What a remote runtime's guest reported at start (plan §3.1 #9): its
    // kernel release and the Landlock level DSH's write fence gets there.
    sandbox: fields.sandbox && typeof fields.sandbox === "object" ? fields.sandbox : null,
    error: fields.error ?? null,
  };
  await writeJsonFileAtomicNoFollow(project.rootDir, file, state);
  return state;
}

async function recordRuntimeState(project, event, fields = {}) {
  await writeRuntimeState(project, event, fields).catch(() => {});
}

async function bufferProxyRequestBody(req, method, limit) {
  if (["GET", "HEAD"].includes(method)) return;
  const length = requestContentLength(req);
  if (length !== null && length > limit) {
    throw new HttpError(413, "runtime_proxy_body_too_large", "Runtime proxy request body is too large.");
  }
  // A policy may already have inspected the body. Keep those exact bytes;
  // rereading the drained stream would silently replace a valid RPC with empty input.
  if (Buffer.isBuffer(req.__openScienceProxyBody)) {
    if (req.__openScienceProxyBody.length > limit) throw new HttpError(413, "runtime_proxy_body_too_large", "Runtime proxy request body is too large.");
    return;
  }
  try {
    req.__openScienceProxyBody = await readBody(req, limit);
  } catch (err) {
    if (err instanceof HttpError && err.code === "body_too_large") {
      throw new HttpError(413, "runtime_proxy_body_too_large", "Runtime proxy request body is too large.");
    }
    throw err;
  }
}

/** One transcript page's byte ceiling. Transcript pages are the one payload
 *  that legitimately dwarfs every other kernel response — see the note at the
 *  session.history call — so they get their own bound instead of a global
 *  raise, which would let every OTHER endpoint balloon unnoticed. */
const HISTORY_PAGE_MAX_BYTES = 64 * 1024 * 1024;

/** How many whole session reads are kept for the next read to resume from. */
const TRANSCRIPT_READS_KEPT = 48;

/**
 * The record types `normalizeTranscript` reads. Every other record (the chunk and delta events between messages, which on a long
 * turn are most of the bytes) only moves its `lastSeq`, so a kept read holds these and the last record of all.
 */
const TRANSCRIPT_RECORD_TYPES = new Set(["turn/start", "user/message", "assistant/message", "tool/call", "tool/result",
  "subagent/descriptor", "subagent/catalog", "session/end-seed", "turn/end"]);

/**
 * A whole read of a session, kept: the records `normalizeTranscript` reads, in order, and the record with the highest sequence when it
 * is of another type (so `lastSeq` comes out the same). `entries()` is what a fresh whole read would hand `normalizeTranscript`.
 * @param {any} runtime the runtime it was read from @param {number} throughSeq the head it was read through
 * @param {readonly Record<string, any>[]} records in sequence order
 */
function keptTranscriptRead(runtime, throughSeq, records) {
  const kept = [];
  /** @type {Record<string, any> | null} */
  let last = null;
  let lastSeq = -Infinity;
  for (const record of records) {
    const event = record?.event ?? record;
    const seq = Number(event?.seq ?? -1);
    if (Number.isFinite(seq) && seq >= lastSeq) { lastSeq = seq; last = record; }
    if (TRANSCRIPT_RECORD_TYPES.has(String(event?.type ?? ""))) kept.push(structuredClone(record));
  }
  const tail = last && !TRANSCRIPT_RECORD_TYPES.has(String((last.event ?? last)?.type ?? "")) ? structuredClone(last) : null;
  return {
    runtime, throughSeq, kept,
    // A copy each time: what reads a transcript may change what it was handed, and a kept read must stay what the kernel wrote.
    /** @returns {Record<string, any>[]} */
    entries: () => structuredClone(tail ? [...kept, tail] : kept),
  };
}

export async function readRuntimeResponseBody(body, limit, onReader, onBytes) {
  const reader = body.getReader();
  onReader?.(reader);
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      onBytes?.(chunk.length, total);
      if (Number.isFinite(limit) && limit > 0 && total > limit) {
        throw new HttpError(413, "runtime_proxy_response_too_large", "Runtime proxy response body is too large.");
      }
      chunks.push(chunk);
    }
  } catch (error) {
    // A read this function abandons must die with it. `releaseLock()` alone
    // detaches the reader and leaves the response paused forever: the socket
    // under it never closes, and on a unix-socket runtime that is one leaked
    // fd on this side and one live `socat` fork inside the container.
    //
    // That was not hypothetical. A run's `session.history` grows with its
    // transcript; once it crossed `maxJsonBytes`, every poll threw 413 here,
    // the caller retried, and each retry parked another connection — measured
    // at 1368 leaked fds on the control plane and 555/665 socat forks in the
    // two containers they belonged to, still open after the containers died,
    // climbing at 87/min near the end. The pids ceiling those forks hit was
    // raised twice (256 -> 1024) before this line existed; the ceiling was
    // never the problem.
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    onReader?.(null);
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export function runtimeContainerName(project) {
  const hash = createHash("sha256").update(project.rootDir ?? project.runtimeDir).digest("hex").slice(0, 10);
  const base = `open-science-${project.userId}-${project.id}-${hash}`
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "-");
  return base.slice(0, 120);
}

function isMissingDockerContainer(stderr) {
  const text = String(stderr ?? "").toLowerCase();
  return (
    text.includes("no such container") ||
    text.includes("does not exist") ||
    text.includes("no container with name or id") ||
    text.includes("no container with name")
  );
}

function compactProcessError(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 512);
}

/** What a dying runtime said, with the parts that are never the answer removed.
 *
 *  A kernel's last words open with Node's experimental warnings and close with
 *  a stack trace repeated once per `cause` level; the sentence that names the
 *  cause sits between them. Compacting the raw text to 512 characters returned
 *  the warnings and cut off before the cause — the first real diagnosis this
 *  produced still had to be read by re-running the container by hand.
 *  @param {unknown} value @returns {string} */
function compactRuntimeOutput(value) {
  const lines = String(value ?? "")
    .split("\n")
    .filter((line) => !/^\s+at /.test(line))
    .filter((line) => !/ExperimentalWarning|--trace-warnings|^\s*\.\.\. \d+ lines/.test(line))
    .filter((line) => line.trim().length > 0);
  // Deduplicated because `cause` chains restate the same message at every level,
  // and three copies of one sentence crowd out everything else.
  return [...new Set(lines.map((line) => line.trim()))].join(" ").slice(0, 1200);
}

/** Why a runtime container died, in the message the caller actually receives.
 *
 *  This used to be the fixed sentence "Runtime exited before it became ready",
 *  which is the one fact the caller could already infer from the status code.
 *  Everything that would identify the cause — the exit status, whatever the
 *  container printed on its way out, the last readiness probe's complaint — was
 *  collected and then dropped. Diagnosing a container that refused to start
 *  meant re-running its `docker run` argv by hand off a `ps` capture, because
 *  the deployment keeps no other copy of it.
 *  @param {{ child?: { exitCode?: number|null, signalCode?: string|null, exitOutput?: string }|null }} runtime
 *  @param {unknown} lastError the last readiness probe failure, if there was one
 *  @returns {string} */
function runtimeExitDiagnosis(runtime, lastError) {
  const child = runtime.child;
  const how = child?.signalCode
    ? `on ${child.signalCode}`
    : `with exit code ${child?.exitCode ?? "unknown"}`;
  const said = compactRuntimeOutput(child?.exitOutput);
  const probe = lastError instanceof Error ? compactProcessError(lastError.message) : "";
  return [
    `Runtime exited ${how} before it became ready.`,
    said ? `Runtime output: ${said}` : "",
    // Only when the container said nothing: a probe error next to a real
    // message is noise, since a container that died mid-probe always produces
    // one and it is always the same connection failure.
    !said && probe ? `Last readiness probe: ${probe}` : "",
  ].filter(Boolean).join(" ");
}

export async function cleanupDockerContainer(plan) {
  if (!plan.containerName) {
    return { cleaned: false, missing: false, failed: false, reason: "no_container_name", code: null, signal: null, error: null };
  }
  const child = spawn(plan.command, ["rm", "-f", plan.containerName], {
    cwd: plan.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: plan.env,
  });
  const result = await waitForProcessWithOutput(child);
  const stderr = compactProcessError(result.stderr);
  const stdout = compactProcessError(result.stdout);
  if (result.error) {
    return {
      cleaned: false,
      missing: false,
      failed: true,
      reason: "spawn_failed",
      code: result.code,
      signal: result.signal,
      error: result.error instanceof Error ? result.error.message : String(result.error),
      stderr,
      stdout,
    };
  }
  if (result.code === 0) {
    return { cleaned: true, missing: false, failed: false, reason: "removed", code: result.code, signal: result.signal, error: null, stderr, stdout };
  }
  if (isMissingDockerContainer(stderr)) {
    return { cleaned: false, missing: true, failed: false, reason: "missing", code: result.code, signal: result.signal, error: null, stderr, stdout };
  }
  return {
    cleaned: false,
    missing: false,
    failed: true,
    reason: "rm_failed",
    code: result.code,
    signal: result.signal,
    error: stderr || stdout || `container cleanup failed with exit code ${result.code}`,
    stderr,
    stdout,
  };
}

function dockerSecurityArgs(config) {
  const args = [];
  if (config.runtimeCapacityMode === "adaptive") args.push("--cgroup-parent", RUNTIME_CGROUP_PARENT);
  if (config.runtimeNoNewPrivileges !== false) {
    args.push("--security-opt", "no-new-privileges");
  }
  if (config.runtimeCapDrop) {
    args.push("--cap-drop", String(config.runtimeCapDrop));
  }
  if (Number.isFinite(config.runtimePidsLimit) && config.runtimePidsLimit > 0) {
    args.push("--pids-limit", String(config.runtimePidsLimit));
  }
  if (config.runtimeReadOnlyRoot !== false) {
    args.push("--read-only");
  }
  if (config.runtimeTmpfs) {
    args.push("--tmpfs", String(config.runtimeTmpfs));
  }
  if (config.runtimeContainerUser) {
    args.push("--user", String(config.runtimeContainerUser));
  }
  return args;
}

// How many consecutive quota measurements must fail before the guard stops a
// runtime. One failure is a busy workspace; three in a row is a workspace the
// server genuinely cannot read.
const quotaCheckFailureTolerance = 3;
/**
 * The seven science connectors, as this server declares them.
 *
 * Exported, and this is not tidiness: nothing in this module calls it, so
 * ESLint reported it as an unused variable and it was deleted on that basis —
 * which broke `hosted_science_connector_chain` in the source audit, because
 * `scripts/ops/audit-hosted-compliance.mjs` reads this file **as text** and
 * requires the roster to be here so that the server and
 * `runtime/mcp/evimed-research/science_connectors.py` cannot silently disagree
 * about which seven exist. A linter sees code references; it cannot see a
 * cross-file audit, so "unused" was true of this module and false of the
 * system. Exporting it gives the roster a real consumer — the test below
 * cross-checks it against the Python source — so the next reader finds a
 * declaration with a purpose rather than one that only survives a grep.
 */
export const SCIENCE_CONNECTORS = Object.freeze([
  "paper-search",
  "biomcp",
  "materials-project",
  "fred",
  "spaceweather",
  "open-meteo",
  "usgs-water",
]);

const evimedWorkloadAudience = "evimed-adapter";
const modelGatewayAudience = "evimed-model-gateway";
const evimedWorkloadTokenFileName = "evimed-workload.token";
const evimedAdapterEnvironment = Object.freeze({
  biomedicalSourceSearch: "EVIMED_BIOMEDICAL_SOURCE_SEARCH_URL",
  literatureSearch: "EVIMED_LITERATURE_SEARCH_URL",
  guidelineSearch: "EVIMED_GUIDELINE_SEARCH_URL",
  clinicalTrialSearch: "EVIMED_CLINICAL_TRIAL_SEARCH_URL",
  patentSearch: "EVIMED_PATENT_SEARCH_URL",
  pharmacyReferenceSearch: "EVIMED_PHARMACY_REFERENCE_SEARCH_URL",
  terminologyLookup: "EVIMED_TERMINOLOGY_SEARCH_URL",
  drugLabelSearch: "EVIMED_DRUG_LABEL_SEARCH_URL",
  researchKnowledgeSearch: "EVIMED_RESEARCH_KNOWLEDGE_SEARCH_URL",
  adrCaseQuery: "EVIMED_ADR_CASE_QUERY_URL",
  adrSignalAnalysis: "EVIMED_ADR_SIGNAL_ANALYSIS_URL",
  offlabelEvidencePacket: "EVIMED_OFFLABEL_EVIDENCE_PACKET_URL",
  comprehensiveDrugEvaluation: "EVIMED_COMPREHENSIVE_DRUG_EVALUATION_URL",
  drugSelectionEvaluation: "EVIMED_DRUG_SELECTION_EVALUATION_URL",
  metaAnalysis: "EVIMED_META_ANALYSIS_URL",
  mendelianRandomization: "EVIMED_MR_ANALYSIS_URL",
  bibliometricAnalysis: "EVIMED_BIBLIOMETRIC_ANALYSIS_URL",
  researchTopicSelection: "EVIMED_RESEARCH_TOPIC_SELECTION_URL",
  peerReview: "EVIMED_PEER_REVIEW_URL",
  drugSafetyAnalysis: "EVIMED_DRUG_SAFETY_ANALYSIS_URL",
});
const evimedRequiredSpecialistAdapters = Object.freeze([
  "adrCaseQuery",
  "adrSignalAnalysis",
  "offlabelEvidencePacket",
  "comprehensiveDrugEvaluation",
  "drugSelectionEvaluation",
  "metaAnalysis",
  "mendelianRandomization",
  "bibliometricAnalysis",
  "researchTopicSelection",
  "peerReview",
  "drugSafetyAnalysis",
]);
const evimedSpecialistEnvironment = Object.freeze({
  mendelianRandomization: {
    root: "EVIMED_MR_AGENT_ROOT",
    python: "EVIMED_MR_AGENT_PYTHON",
  },
  bibliometricAnalysis: {
    root: "EVIMED_BIBLIOMETRIC_AGENT_ROOT",
    python: "EVIMED_BIBLIOMETRIC_AGENT_PYTHON",
  },
  researchTopicSelection: {
    root: "EVIMED_RESEARCH_TOPIC_AGENT_ROOT",
    python: "EVIMED_RESEARCH_TOPIC_AGENT_PYTHON",
  },
  peerReview: {
    root: "EVIMED_PEER_REVIEW_AGENT_ROOT",
    python: "EVIMED_PEER_REVIEW_AGENT_PYTHON",
  },
  drugSafetyAnalysis: {
    root: "EVIMED_DRUG_SAFETY_AGENT_ROOT",
    python: "EVIMED_DRUG_SAFETY_AGENT_PYTHON",
  },
});

function runtimeMcpError(code, message, status = 500) {
  return new HttpError(status, code, message);
}

function workloadTokenError() {
  return runtimeMcpError(
    "evimed_workload_token_invalid",
    "EviMed workload token is invalid for the requested runtime scope.",
    401,
  );
}

function validatedWorkloadSecret(secret) {
  if (
    typeof secret !== "string" ||
    secret !== secret.trim() ||
    /[\r\n\0]/.test(secret) ||
    Buffer.byteLength(secret, "utf8") < 32
  ) {
    throw runtimeMcpError(
      "runtime_mcp_workload_secret_invalid",
      "EviMed workload signing secret must contain at least 32 valid bytes.",
    );
  }
  return secret;
}

function workloadSignature(input, secret) {
  return createHmac("sha256", secret).update(input).digest("base64url");
}

export function issueEviMedWorkloadToken({
  secret,
  userId,
  projectId,
  nowSeconds = Math.floor(Date.now() / 1000),
  ttlSeconds = 300,
  jti = randomId("jwt_"),
}) {
  const signingSecret = validatedWorkloadSecret(secret);
  const issuedAt = Math.floor(Number(nowSeconds));
  const ttl = Math.floor(Number(ttlSeconds));
  if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(ttl) || ttl < 30 || ttl > 900) {
    throw runtimeMcpError("runtime_mcp_workload_ttl_invalid", "EviMed workload token TTL must be 30 to 900 seconds.");
  }
  if (typeof userId !== "string" || !userId || typeof projectId !== "string" || !projectId) {
    throw runtimeMcpError("runtime_mcp_workload_scope_invalid", "EviMed workload token scope is invalid.");
  }
  if (typeof jti !== "string" || !/^[A-Za-z0-9_-]{3,256}$/.test(jti)) {
    throw runtimeMcpError("runtime_mcp_workload_jti_invalid", "EviMed workload token id is invalid.");
  }
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = {
    v: 1,
    aud: evimedWorkloadAudience,
    userId,
    projectId,
    iat: issuedAt,
    exp: issuedAt + ttl,
    jti,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signed = `${header}.${body}`;
  return `${signed}.${workloadSignature(signed, signingSecret)}`;
}

/** TypeScript infers a destructured parameter as exactly the shape its
 *  defaults name, which rejects every other property a caller passes.
 *  @param {any} token
 *  @param {Record<string, any>} options1
 */
export function verifyEviMedWorkloadToken(token, {
  secret,
  audience = evimedWorkloadAudience,
  userId,
  projectId,
  nowSeconds = Math.floor(Date.now() / 1000),
  allowExpired = false,
} = {}) {
  try {
    const signingSecret = validatedWorkloadSecret(secret);
    if (typeof token !== "string" || token.length > 8 * 1024) throw workloadTokenError();
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !part)) throw workloadTokenError();
    const [headerPart, bodyPart, signaturePart] = parts;
    const expectedSignature = workloadSignature(`${headerPart}.${bodyPart}`, signingSecret);
    const actual = Buffer.from(signaturePart);
    const expected = Buffer.from(expectedSignature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw workloadTokenError();
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(bodyPart, "base64url").toString("utf8"));
    if (
      header?.alg !== "HS256" ||
      header?.typ !== "JWT" ||
      Object.keys(header).length !== 2 ||
      payload == null ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      Object.keys(payload).sort().join(",") !== "aud,exp,iat,jti,projectId,userId,v" ||
      payload.v !== 1 ||
      payload.aud !== audience ||
      payload.userId !== userId ||
      payload.projectId !== projectId ||
      !Number.isSafeInteger(payload.iat) ||
      !Number.isSafeInteger(payload.exp) ||
      payload.exp <= payload.iat ||
      payload.exp - payload.iat > 900 ||
      typeof payload.jti !== "string" ||
      !/^[A-Za-z0-9_-]{3,256}$/.test(payload.jti)
    ) throw workloadTokenError();
    const now = Math.floor(Number(nowSeconds));
    if (!Number.isSafeInteger(now) || payload.iat > now + 30 || (!allowExpired && payload.exp <= now)) {
      throw workloadTokenError();
    }
    return payload;
  } catch (error) {
    if (error?.code === "evimed_workload_token_invalid") throw error;
    throw workloadTokenError();
  }
}

function modelGatewayTokenError() {
  return new HttpError(401, "model_gateway_token_invalid", "Model gateway token is invalid or inactive.");
}

function validatedModelGatewaySecret(secret) {
  if (
    typeof secret !== "string" ||
    secret !== secret.trim() ||
    /[\r\n\0]/.test(secret) ||
    Buffer.byteLength(secret, "utf8") < 32
  ) {
    throw new HttpError(
      500,
      "runtime_model_gateway_signing_secret_invalid",
      "Model gateway signing secret must contain at least 32 valid bytes.",
    );
  }
  return secret;
}

export function issueModelGatewayRuntimeToken({
  secret,
  userId,
  projectId,
  budgetScope = null,
  nowSeconds = Math.floor(Date.now() / 1000),
  jti = randomId("mgw_"),
}) {
  const signingSecret = validatedModelGatewaySecret(secret);
  const issuedAt = Math.floor(Number(nowSeconds));
  if (!Number.isSafeInteger(issuedAt)) throw new HttpError(500, "runtime_model_gateway_time_invalid", "Model gateway token time is invalid.");
  if (typeof userId !== "string" || !userId || typeof projectId !== "string" || !projectId) {
    throw new HttpError(500, "runtime_model_gateway_scope_invalid", "Model gateway token scope is invalid.");
  }
  if (typeof jti !== "string" || !/^[A-Za-z0-9_-]{3,256}$/.test(jti)) {
    throw new HttpError(500, "runtime_model_gateway_jti_invalid", "Model gateway token id is invalid.");
  }
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = {
    v: 1,
    aud: modelGatewayAudience,
    userId,
    projectId,
    iat: issuedAt,
    jti,
    ...(budgetScope ? {
      runId: safeId(budgetScope.runId, "bounded run id"),
      dailyLimit: Number(budgetScope.dailyLimit),
      weeklyLimit: Number(budgetScope.weeklyLimit),
      runLimit: Number(budgetScope.runLimit),
    } : {}),
  };
  if (budgetScope && [payload.dailyLimit, payload.weeklyLimit, payload.runLimit].some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new HttpError(500, "runtime_model_gateway_scope_invalid", "Model gateway budget scope is invalid.");
  }
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signed = `${header}.${body}`;
  return `${signed}.${workloadSignature(signed, signingSecret)}`;
}

/** TypeScript infers a destructured parameter as exactly the shape its
 *  defaults name, which rejects every other property a caller passes.
 *  @param {any} token
 *  @param {Record<string, any>} options1
 */
export function verifyModelGatewayRuntimeToken(token, {
  secret,
  userId,
  projectId,
  nowSeconds = Math.floor(Date.now() / 1000),
} = {}) {
  try {
    const signingSecret = validatedModelGatewaySecret(secret);
    if (typeof token !== "string" || token.length > 8 * 1024) throw modelGatewayTokenError();
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !part)) throw modelGatewayTokenError();
    const [headerPart, bodyPart, signaturePart] = parts;
    const expectedSignature = workloadSignature(`${headerPart}.${bodyPart}`, signingSecret);
    const actual = Buffer.from(signaturePart);
    const expected = Buffer.from(expectedSignature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw modelGatewayTokenError();
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(bodyPart, "base64url").toString("utf8"));
    if (
      header?.alg !== "HS256" ||
      header?.typ !== "JWT" ||
      Object.keys(header).length !== 2 ||
      payload == null ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      !["aud,iat,jti,projectId,userId,v", "aud,dailyLimit,iat,jti,projectId,runId,runLimit,userId,v,weeklyLimit"]
        .includes(Object.keys(payload).sort().join(",")) ||
      payload.v !== 1 ||
      payload.aud !== modelGatewayAudience ||
      (userId != null && payload.userId !== userId) ||
      (projectId != null && payload.projectId !== projectId) ||
      typeof payload.userId !== "string" ||
      !payload.userId ||
      typeof payload.projectId !== "string" ||
      !payload.projectId ||
      !Number.isSafeInteger(payload.iat) ||
      typeof payload.jti !== "string" ||
      !/^[A-Za-z0-9_-]{3,256}$/.test(payload.jti)
    ) throw modelGatewayTokenError();
    if (payload.runId != null && (typeof payload.runId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(payload.runId)
      || [payload.dailyLimit, payload.weeklyLimit, payload.runLimit].some((value) => !Number.isFinite(value) || value <= 0))) {
      throw modelGatewayTokenError();
    }
    const now = Math.floor(Number(nowSeconds));
    if (!Number.isSafeInteger(now) || payload.iat > now + 30) throw modelGatewayTokenError();
    return payload;
  } catch (error) {
    if (error?.code === "model_gateway_token_invalid") throw error;
    throw modelGatewayTokenError();
  }
}

export function evimedWorkloadRefreshIntervalMs(config) {
  const ttl = Math.floor(Number(config.evimedWorkloadTokenTtlSeconds ?? 300));
  if (!Number.isSafeInteger(ttl) || ttl < 30 || ttl > 900) {
    throw runtimeMcpError(
      "runtime_mcp_workload_ttl_invalid",
      "EviMed workload token TTL must be 30 to 900 seconds.",
    );
  }
  return Math.floor(ttl * 1000 / 2);
}

/** TypeScript infers a destructured parameter as exactly the shape its
 *  defaults name, which rejects every other property a caller passes.
 *  @param {any} config
 *  @param {any} project
 *  @param {any} tokenFile
 *  @param {Record<string, any>} options3
 */
export async function refreshEviMedWorkloadToken(
  config,
  project,
  tokenFile,
  {
    nowSeconds = Math.floor(Date.now() / 1000),
    jti = randomId("jwt_"),
    writeToken = writeFileAtomicNoFollow,
    ttlSeconds = config.evimedWorkloadTokenTtlSeconds ?? 300,
  } = {},
) {
  const token = issueEviMedWorkloadToken({
    secret: config.evimedWorkloadSigningSecret,
    userId: String(project.userId),
    projectId: String(project.id),
    nowSeconds,
    ttlSeconds,
    jti,
  });
  await writeToken(project.rootDir, tokenFile, `${token}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return {
    token,
    payload: verifyEviMedWorkloadToken(token, {
      secret: config.evimedWorkloadSigningSecret,
      userId: String(project.userId),
      projectId: String(project.id),
      nowSeconds,
    }),
  };
}

/**
 * @param {any} config @param {any} project @param {any} plan
 * @param {{ workloadTokenPath?: string }} [options] `workloadTokenPath` is the
 *   container path of the MCP's workload token file. It is passed in rather
 *   than derived here because it lives under `$DSH_HOME`, which only the
 *   launch plan knows.
 */
function evimedMcpEnvironment(config, project, plan, { workloadTokenPath } = {}) {
  const environment = {
    OPEN_SCIENCE_TENANT_ID: String(project.tenantId ?? project.userId),
    OPEN_SCIENCE_USER_ID: String(project.userId),
    OPEN_SCIENCE_PROJECT_ID: String(project.id),
    OPEN_SCIENCE_WORKSPACE_DIR: String(plan.proxyWorkspaceDir),
  };
  // A remote session reaches every gateway through the public prefix
  // (`plan.gateways`, plan §3.1 #5); a container reaches them by name.
  const gateways = plan.gateways ?? null;
  // Neither a container nor a remote session can see a path on this host.
  const containerized = plan.sandboxMode === "docker" || plan.sandboxMode === "agentbay";
  // The six resource limits of the NCBI Gene Expression Omnibus workflow (not 循证 GEO): the tools enforce in the runtime what
  // only the runtime can see (samples and probes a matrix holds, memory, time), from the same config keys the gateway
  // enforces the two byte limits with.
  for (const spec of Object.values(GENE_EXPRESSION_LIMITS)) environment[`EVIMED_${spec.env}`] = String(config[spec.configKey] ?? spec.default);
  const publicSourceGatewayUrl = gateways ? String(gateways.publicSource ?? "") : publicSourceGatewayProviderUrl(config);
  if (publicSourceGatewayUrl) {
    environment.EVIMED_PUBLIC_SOURCE_GATEWAY_URL = publicSourceGatewayUrl;
    // Open-web search rides the same runtime token as the source gateway, and
    // is only offered when the deployment actually has an engine behind it
    // (`webSearchHasEngine`: DeepSeek's search, with its key). Its URL is the
    // server's own route: the runtime never learns the engine behind it. The
    // decision is made where the key is: a remote session's gateways and the
    // launch plan (`plan.webSearchGatewayUrl`, sent to the isolated controller,
    // which holds no key, since protocol 20) carry the web API's answer, and an
    // empty address means none.
    const webSearchGatewayUrl = String(gateways
      ? gateways.webSearch ?? ""
      : typeof plan.webSearchGatewayUrl === "string" ? plan.webSearchGatewayUrl : webSearchGatewayProviderUrl(config)).trim();
    if (webSearchGatewayUrl) {
      let parsedSearch;
      try {
        parsedSearch = new URL(webSearchGatewayUrl);
      } catch {
        throw runtimeMcpError(
          "runtime_web_search_gateway_url_invalid",
          "The web-search gateway URL must be an absolute HTTP(S) URL.",
        );
      }
      if (!["http:", "https:"].includes(parsedSearch.protocol) || parsedSearch.username || parsedSearch.password) {
        throw runtimeMcpError(
          "runtime_web_search_gateway_url_invalid",
          "The web-search gateway URL must be an HTTP(S) URL without embedded credentials.",
        );
      }
      environment.EVIMED_WEB_SEARCH_GATEWAY_URL = webSearchGatewayUrl;
    }
    // The GEO probe rides the same runtime token. It is offered only when the
    // deployment actually runs a probe host, because a runtime that can call
    // the tool but gets nothing back is worse than one that cannot: a run
    // reads an unreachable channel as a channel where nobody mentions the
    // product. And only to an account the module is on and open to, the GEO
    // gateway's own rule (Q-8, 2026-10-10): the probe host answers one request
    // at a time through the platform's logged-in vendor accounts, so its
    // address is not a thing every runtime gets. The gateway checks the same
    // admission again when the call arrives, for a runtime started before the
    // switch moved.
    if (String(config.geoProbeUrl ?? "").trim() && geoAudienceAllows(config, { id: String(project.userId ?? "") })) {
      const geoProbeGatewayUrl = String(gateways ? gateways.geoProbe ?? "" : config.geoProbeGatewayInternalUrl ?? "").trim();
      let parsedProbe;
      try {
        parsedProbe = new URL(geoProbeGatewayUrl);
      } catch {
        throw runtimeMcpError(
          "runtime_geo_probe_gateway_url_invalid",
          "The GEO probe gateway URL must be an absolute HTTP(S) URL.",
        );
      }
      if (!["http:", "https:"].includes(parsedProbe.protocol) || parsedProbe.username || parsedProbe.password) {
        throw runtimeMcpError(
          "runtime_geo_probe_gateway_url_invalid",
          "The GEO probe gateway URL must be an HTTP(S) URL without embedded credentials.",
        );
      }
      environment.EVIMED_GEO_PROBE_GATEWAY_URL = geoProbeGatewayUrl;
    }
    // Knowledge-base search rides the same runtime token. Absent when the
    // switch is off, so the tool says "disabled" without asking.
    const kbSearchGatewayUrl = gateways ? String(gateways.kbSearch ?? "") : kbSearchGatewayProviderUrl(config);
    if (kbSearchGatewayUrl) environment.EVIMED_KB_SEARCH_GATEWAY_URL = kbSearchGatewayUrl;
    // Browsing the knowledge base as a tree likewise, on the knowledge switch: absent, `kb_browse` says "disabled"
    // without asking and points the run at the search and the files.
    const kbBrowseGatewayUrl = gateways ? String(gateways.kbBrowse ?? "") : kbBrowseGatewayProviderUrl(config);
    if (kbBrowseGatewayUrl) environment.EVIMED_KB_BROWSE_GATEWAY_URL = kbBrowseGatewayUrl;
    if (config.resultsEnabled && config.stateStore === "postgres"
      && (String(config.resultEngineUrl ?? "").trim() || config.vcrEnabled && config.vcrEngineConfigured)) {
      const resultGatewayUrl = new URL(modelGatewayProviderUrl(config));
      resultGatewayUrl.pathname = "/internal/results/v1";
      environment.EVIMED_RESULT_GATEWAY_URL = gateways ? String(gateways.results ?? "") : resultGatewayUrl.href;
    }
    // What a project's datasets mean rides the same token: given an address where the module is on and the product
    // ledger exists, so a run's `dataset_semantics` tool answers `semantics_disabled` without a request elsewhere.
    const semanticsGatewayUrl = gateways ? String(gateways.semantics ?? "") : dataSemanticsGatewayProviderUrl(config);
    if (semanticsGatewayUrl) environment.EVIMED_SEMANTICS_GATEWAY_URL = semanticsGatewayUrl;
    // So does 「前沿动态」 search, and it is absent for the same reason — and
    // also for an account the module is not open to yet (the operators-only
    // dry run): that runtime's tool answers `frontier_disabled` without asking
    // rather than asking to be refused.
    const frontierGatewayUrl = gateways ? String(gateways.frontier ?? "") : frontierGatewayProviderUrl(config);
    if (frontierGatewayUrl && frontierAudienceAllows(config, { id: String(project.userId ?? "") })) {
      environment.EVIMED_FRONTIER_GATEWAY_URL = frontierGatewayUrl;
    }
    // 「循证 GEO」's three tools ride the same token, and are given an address
    // on the same terms as the frontier's: the module on and open to this
    // account. Whether the project is a GEO project is the gateway's answer
    // (`geo_no_project`), not a reason to leave the address out.
    const geoGatewayUrl = gateways ? String(gateways.geo ?? "") : geoGatewayProviderUrl(config);
    if (geoGatewayUrl && geoAudienceAllows(config, { id: String(project.userId ?? "") })) {
      environment.EVIMED_GEO_GATEWAY_URL = geoGatewayUrl;
    }
    // 「虚拟临床研究」's five tools ride the same token on the same terms: the
    // module on and open to this account. Whether this project carries a study
    // is the gateway's answer (`vcr_no_study`), not a reason to withhold the
    // address — a runtime that cannot ask cannot be told no.
    const vcrGatewayUrl = gateways ? String(gateways.vcr ?? "") : vcrGatewayProviderUrl(config);
    if (vcrGatewayUrl && vcrAudienceAllows(config, { id: String(project.userId ?? "") })) {
      environment.EVIMED_VCR_GATEWAY_URL = vcrGatewayUrl;
      // How long a `vcr_simulate` call waits for its own job (config.mjs `vcrStatusWaitSeconds`); with none, the tool's default holds.
      if (config.vcrStatusWaitSeconds != null) environment.EVIMED_VCR_STATUS_WAIT_SECONDS = String(config.vcrStatusWaitSeconds);
    }
  }
  // Keyless-public Unpaywall tier: when the operator configured an email, the
  // runtime MCP may query Unpaywall anonymously (email param) even without a
  // managed gateway credential.
  const unpaywallEmail = String(config.publicSourceCredentials?.unpaywall ?? "").trim();
  if (unpaywallEmail) {
    if (/[\r\n\0]/.test(unpaywallEmail)) {
      throw runtimeMcpError("runtime_unpaywall_email_invalid", "The Unpaywall email must not contain control characters.");
    }
    environment.EVIMED_UNPAYWALL_EMAIL = unpaywallEmail;
  }
  const configured = config.evimedAdapterUrls ?? {};
  const pharmacyReferenceDb = String(config.pharmacyReferenceDb ?? "").trim();
  if (pharmacyReferenceDb) {
    if (!path.isAbsolute(pharmacyReferenceDb) || /[\r\n\0]/.test(pharmacyReferenceDb)) {
      throw runtimeMcpError(
        "runtime_pharmacy_reference_invalid",
        "The pharmacy reference database must be an absolute path.",
      );
    }
    if (containerized) {
      if (!String(configured.pharmacyReferenceSearch ?? "").trim()) {
        throw runtimeMcpError(
          "runtime_pharmacy_reference_adapter_required",
          "Docker runtimes require EVIMED_PHARMACY_REFERENCE_SEARCH_URL; a host database is not container-visible.",
        );
      }
    } else {
      let metadata;
      try {
        metadata = lstatSync(pharmacyReferenceDb);
      } catch {
        throw runtimeMcpError(
          "runtime_pharmacy_reference_invalid",
          "The pharmacy reference database is unavailable.",
        );
      }
      if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size <= 0 || metadata.size > 256 * 1024 * 1024) {
        throw runtimeMcpError(
          "runtime_pharmacy_reference_invalid",
          "The pharmacy reference database must be a bounded regular file.",
        );
      }
      environment.EVIMED_PHARMACY_REFERENCE_DB = pharmacyReferenceDb;
    }
  }
  // The terminology file, for a runtime that can read it. A Docker runtime reaches it through the adapter URL above and is given no path. A file
  // that is not there, or not a bounded regular file, is not an error: term_normalize says it has no terminology file and keeps its built-in table.
  const terminologyDb = String(config.terminologyDb ?? "").trim();
  if (terminologyDb && !containerized && path.isAbsolute(terminologyDb) && !/[\r\n\0]/.test(terminologyDb)) {
    try {
      const metadata = lstatSync(terminologyDb);
      if (!metadata.isSymbolicLink() && metadata.isFile() && metadata.size > 0 && metadata.size <= 1024 * 1024 * 1024) environment.EVIMED_TERMINOLOGY_DB = terminologyDb;
    } catch {
      // not there: the tool reports it
    }
  }
  const metaAgentRoot = String(config.metaAgentRoot ?? "").trim();
  if (metaAgentRoot) {
    if (!path.isAbsolute(metaAgentRoot) || /[\r\n\0]/.test(metaAgentRoot)) {
      throw runtimeMcpError("runtime_meta_agent_root_invalid", "MetaAgent root must be an absolute path.");
    }
    if (containerized) {
      if (!String(configured.metaAnalysis ?? "").trim()) {
        throw runtimeMcpError(
          "runtime_meta_agent_adapter_required",
          "Docker runtimes require EVIMED_META_ANALYSIS_URL; a host MetaAgent path is not container-visible.",
        );
      }
    } else {
      environment.EVIMED_META_AGENT_ROOT = metaAgentRoot;
      const metaAgentPython = String(config.metaAgentPython ?? "").trim();
      if (metaAgentPython) {
        if (!path.isAbsolute(metaAgentPython) || /[\r\n\0]/.test(metaAgentPython)) {
          throw runtimeMcpError("runtime_meta_agent_python_invalid", "MetaAgent Python must be an absolute path.");
        }
        environment.EVIMED_META_AGENT_PYTHON = metaAgentPython;
      }
    }
  }
  for (const [key, names] of Object.entries(evimedSpecialistEnvironment)) {
    const specialist = config.specialistAgents?.[key] ?? {};
    const specialistRoot = String(specialist.root ?? "").trim();
    if (!specialistRoot) continue;
    if (!path.isAbsolute(specialistRoot) || /[\r\n\0]/.test(specialistRoot)) {
      throw runtimeMcpError("runtime_specialist_agent_root_invalid", `${key} root must be an absolute path.`);
    }
    if (containerized) {
      if (!String(configured[key] ?? "").trim()) {
        throw runtimeMcpError(
          "runtime_specialist_agent_adapter_required",
          `Docker runtimes require ${evimedAdapterEnvironment[key]}; a host specialist path is not container-visible.`,
        );
      }
      continue;
    }
    environment[names.root] = specialistRoot;
    const specialistPython = String(specialist.python ?? "").trim();
    if (specialistPython) {
      if (!path.isAbsolute(specialistPython) || /[\r\n\0]/.test(specialistPython)) {
        throw runtimeMcpError("runtime_specialist_agent_python_invalid", `${key} Python must be an absolute path.`);
      }
      environment[names.python] = specialistPython;
    }
  }
  validateEviMedAdapterConfig(config);
  const signingSecret = String(config.evimedWorkloadSigningSecret ?? "");
  if (signingSecret) {
    if (!workloadTokenPath) {
      throw runtimeMcpError("runtime_mcp_workload_token_path_missing", "The MCP workload token path was not supplied.");
    }
    environment.EVIMED_WORKLOAD_TOKEN_FILE = workloadTokenPath;
  }
  // The gateway token travels in a file of its own. The retired kernel wrote a
  // config file the MCP parsed for the same three facts; naming them separately
  // means the MCP never has to parse a kernel's configuration to learn which
  // gateway it is talking to.
  if (config.modelGatewaySigningSecret) {
    environment.EVIMED_MODEL_GATEWAY_TOKEN_FILE = `${runtimeDshHome}/${modelGatewayTokenFileName}`;
  }
  environment.EVIMED_MODEL_GATEWAY_URL = plan.modelGatewayUrl ?? (gateways ? String(gateways.model) : modelGatewayProviderUrl(config));
  environment.EVIMED_MODEL_GATEWAY_MODEL = String(config.deepseekModel ?? "");
  environment.EVIMED_MODEL_GATEWAY_REASONING_EFFORT = String(config.deepseekReasoningEffort ?? "high");
  // Set even when empty, unlike the adapter URLs below. A container that keeps
  // a value from a previous deployment because the new one had nothing to say
  // is the shape of "the lever was moved and nothing happened"; an explicit
  // empty string is the deployment saying "everything is offered".
  environment.EVIMED_DISABLED_TOOLS = String(config.evimedDisabledTools ?? "");
  if (!environment.EVIMED_RESULT_GATEWAY_URL) {
    environment.EVIMED_DISABLED_TOOLS = [...new Set([...environment.EVIMED_DISABLED_TOOLS.split(",").filter(Boolean), "research_calculate"])].join(",");
  }
  // `OPEN_SCIENCE_WEB_READ_ENABLED=false` is the one switch for web reading
  // (plan §3.5): the gateway refuses the mode, and the tool is not offered.
  if (config.webReadEnabled === false) {
    environment.EVIMED_DISABLED_TOOLS = [...new Set([...environment.EVIMED_DISABLED_TOOLS.split(",").filter(Boolean), "web_read"])].join(",");
  }
  // The managed evidence answer is offered only where the gateway will serve it (switch on and credential held): listed
  // otherwise, its first call answered 503 `ai_react_unconfigured` (B2-1, the same shape as `research_calculate` above).
  if (!evidenceAnswerOffered(config)) {
    environment.EVIMED_DISABLED_TOOLS = [...new Set([...environment.EVIMED_DISABLED_TOOLS.split(",").filter(Boolean), "evidence_answer"])].join(",");
  }
  // 「前沿动态」 search is offered only where its gateway address was given
  // above: the module on and the account in its audience. Listed anyway, its
  // schema cost every root request about 1,400 characters (the first
  // request's prefill pays for the whole catalogue) for a tool that could only
  // answer `frontier_disabled`. `OPTIONAL_TOOLS` in the MCP server lets the
  // release audit count it as not offered.
  if (!environment.EVIMED_FRONTIER_GATEWAY_URL) {
    environment.EVIMED_DISABLED_TOOLS = [...new Set([...environment.EVIMED_DISABLED_TOOLS.split(",").filter(Boolean), "frontier_search"])].join(",");
  }
  // 「循证 GEO」's tools likewise: offered only where their gateway address
  // was given above, and the social search only where the deployment has a
  // social channel — a tool that can only answer 「无信号」 is not offered.
  // `OPTIONAL_TOOLS` in the MCP server lets the release audit count them.
  const geoDisabled = !environment.EVIMED_GEO_GATEWAY_URL
    ? [...GEO_RUNTIME_TOOLS]
    : String(config.geoSocialUrl ?? "").trim() ? [] : ["social_posts_search"];
  if (!environment.EVIMED_GEO_PROBE_GATEWAY_URL) geoDisabled.push("geo_visibility_probe");
  if (geoDisabled.length) {
    environment.EVIMED_DISABLED_TOOLS = [...new Set([...environment.EVIMED_DISABLED_TOOLS.split(",").filter(Boolean), ...geoDisabled])].join(",");
  }
  // 「虚拟临床研究」's likewise, and one step further: without the deterministic
  // engine `vcr_simulate` could only ever answer 「引擎未接入」, and a tool that
  // can only refuse is not offered. The other four still work — the study, its
  // evidence and its registry records are the control plane's, not the
  // engine's (plan §10.5).
  // "Without the engine" is the composed engine (URL and both secrets), not the
  // URL alone: with the URL set and a secret missing no client is made
  // (`vcrEngineStatus`), and a tool offered against an engine that will refuse
  // every call is the same refusal one step later.
  const vcrEngineComposed = config.vcrEngineConfigured ?? Boolean(String(config.vcrEngineUrl ?? "").trim());
  const vcrDisabled = !environment.EVIMED_VCR_GATEWAY_URL
    ? [...VCR_RUNTIME_TOOLS]
    // The digitizer runs in the intake container, not on the engine, and judging patients and reading records are local jobs (`vcr_simulate`): they stay offered without one. A computation that does need
    // the engine ends at once saying so (`engine_unavailable`).
    : vcrEngineComposed ? [] : [...VCR_ENGINE_TOOLS];
  if (vcrDisabled.length) {
    environment.EVIMED_DISABLED_TOOLS = [...new Set([...environment.EVIMED_DISABLED_TOOLS.split(",").filter(Boolean), ...vcrDisabled])].join(",");
  }
  for (const [key, envName] of Object.entries(evimedAdapterEnvironment)) {
    const value = String((gateways ? gateways.adapters?.[key] : configured[key]) ?? "").trim();
    if (!value) continue;
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw runtimeMcpError("runtime_mcp_adapter_url_invalid", `${envName} must be an absolute HTTP(S) URL.`);
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw runtimeMcpError(
        "runtime_mcp_adapter_url_invalid",
        `${envName} must be an HTTP(S) URL without embedded credentials.`,
      );
    }
    environment[envName] = value;
  }
  // Patent search likewise: offered only where a patent adapter was given. The
  // owner ruled on 2026-09-03 that the EviMed ecosystem does not use patent
  // evidence for now ("专利查询先关掉"), and production has no adapter, so the
  // tool was listed to every capability-bound session only to answer
  // `adapter_unconfigured`. `OPTIONAL_TOOLS` in the MCP server already counts
  // it as not offered.
  if (!environment.EVIMED_PATENT_SEARCH_URL) {
    environment.EVIMED_DISABLED_TOOLS = [...new Set([...environment.EVIMED_DISABLED_TOOLS.split(",").filter(Boolean), "patent_search"])].join(",");
  }
  return environment;
}

export function validateEviMedAdapterConfig(config) {
  const configured = config.evimedAdapterUrls ?? {};
  const enabledAdapters = Object.entries(evimedAdapterEnvironment)
    .filter(([key]) => String(configured[key] ?? "").trim());
  const missingSpecialistAdapters = config.requireAllSpecialistAdapters
    ? evimedRequiredSpecialistAdapters.filter((key) => !String(configured[key] ?? "").trim())
    : [];
  if (missingSpecialistAdapters.length) {
    const missingEnvironment = missingSpecialistAdapters.map((key) => evimedAdapterEnvironment[key]);
    throw runtimeMcpError(
      "runtime_specialist_adapters_missing",
      `Production specialist release requires: ${missingEnvironment.join(", ")}`,
    );
  }
  if (enabledAdapters.length && config.evimedWorkloadSigningSecretError) {
    throw runtimeMcpError(
      config.evimedWorkloadSigningSecretError,
      "EviMed workload signing secret could not be loaded.",
    );
  }
  const signingSecret = String(config.evimedWorkloadSigningSecret ?? "");
  if (enabledAdapters.length && config.production && !signingSecret) {
    throw runtimeMcpError(
      "runtime_mcp_workload_secret_missing",
      "Production EviMed adapters require a workload signing secret.",
    );
  }
  if (signingSecret) validatedWorkloadSecret(signingSecret);
  const ttl = Math.floor(Number(config.evimedWorkloadTokenTtlSeconds ?? 300));
  if (signingSecret && (!Number.isSafeInteger(ttl) || ttl < 30 || ttl > 900)) {
    throw runtimeMcpError(
      "runtime_mcp_workload_ttl_invalid",
      "EviMed workload token TTL must be 30 to 900 seconds.",
    );
  }
  return {
    enabledAdapters: enabledAdapters.length,
    specialistAdaptersRequired: Boolean(config.requireAllSpecialistAdapters),
    tokenRequired: enabledAdapters.length > 0,
  };
}

/** Resolve only an operator-owned model destination; ancillary routes retain their normal origin. */
export function releaseGateModelGatewayUrl(config, project, profile) {
  if (profile === undefined || profile === null || profile === "") return null;
  if (profile !== "release-gate" || project.userId !== "release-gate" || (project.tenantId && project.tenantId !== "release-gate") || !/^gate-[a-f0-9]{12}$/.test(project.id)) {
    throw new HttpError(403, "runtime_model_gateway_profile_forbidden", "Model gateway profile is not permitted for this project.");
  }
  let url;
  try { url = new URL(String(config.releaseGateModelGatewayInternalUrl ?? "")); } catch {
    throw new HttpError(503, "runtime_model_gateway_profile_unconfigured", "Release gate model gateway is not configured.");
  }
  if (url.protocol !== "http:" || !url.port || url.username || url.password || url.search || url.hash || url.pathname !== "/internal/model/v1") {
    throw new HttpError(503, "runtime_model_gateway_profile_invalid", "Release gate model gateway configuration is invalid.");
  }
  return url.href;
}

function modelGatewayProviderUrl(config) {
  let url;
  try {
    url = new URL(String(config.modelGatewayInternalUrl ?? ""));
  } catch {
    throw new HttpError(500, "runtime_model_gateway_url_invalid", "Model gateway internal URL is invalid.");
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new HttpError(500, "runtime_model_gateway_url_invalid", "Model gateway internal URL is invalid.");
  }
  return url.toString().replace(/\/$/, "");
}

/** @param {any} config */
/**
 * The open-web search gateway, as the runtime is allowed to know it.
 *
 * Empty unless the deployment actually has a metasearch backend: a runtime that
 * can reach the route but gets nothing back is worse than one that cannot,
 * because a run reads an unreachable channel as a channel where nobody said
 * anything. Same rule the MCP environment already applied — this exists because
 * the *container* environment did not apply it and did not carry the variable
 * at all, so `evimed-web` registered its fetch provider and silently never
 * registered its search one.
 *
 * @param {any} config @returns {string}
 */
export function webSearchGatewayProviderUrl(config) {
  if (!webSearchHasEngine(config)) return "";
  return webSearchGatewayEndpointUrl(config);
}

/**
 * The web-search gateway's address as a runtime reaches it, whether or not this process knows of an engine behind it. The
 * runtime controller holds no provider key, so it cannot tell whether DeepSeek's search is there: the web API decides
 * (`webSearchGatewayProviderUrl` over its own configuration) and sends the address it decided on, which the controller
 * accepts only when it is this one (protocol 20).
 * @param {any} config @returns {string}
 */
export function webSearchGatewayEndpointUrl(config) {
  const value = String(config.webSearchGatewayInternalUrl ?? "").trim();
  if (!value) return "";
  let url;
  try { url = new URL(value); } catch {
    throw new HttpError(500, "runtime_web_search_gateway_url_invalid", "Web-search gateway internal URL is invalid.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new HttpError(500, "runtime_web_search_gateway_url_invalid", "Web-search gateway internal URL is invalid.");
  }
  return url.href;
}

/**
 * The runtime tools each module's gateway serves, written once. The launch
 * withholds them by these lists and the availability projection
 * (`deploymentComposition.mjs`) restates the launch from the same lists; two
 * hand-written copies drifted the day `curve_digitize` was added to one.
 */
export const GEO_RUNTIME_TOOLS = Object.freeze(["geo_read", "geo_write", "social_posts_search"]);
export const VCR_RUNTIME_TOOLS = Object.freeze(["vcr_read", "vcr_write", "vcr_simulate", "trial_registry_record", "curve_digitize", "evidence_pool"]);
/** The 虚拟临床研究 tools that need the deterministic engine itself, not only the gateway. */
export const VCR_ENGINE_TOOLS = Object.freeze(["evidence_pool"]);

export function publicSourceGatewayProviderUrl(config) {
  const value = String(config.publicSourceGatewayInternalUrl ?? "").trim();
  if (!value) return "";
  let url;
  try { url = new URL(value); } catch {
    throw new HttpError(500, "runtime_public_source_gateway_url_invalid", "Public-source gateway internal URL is invalid.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/internal/sources/v1/fetch") {
    throw new HttpError(500, "runtime_public_source_gateway_url_invalid", "Public-source gateway internal URL is invalid.");
  }
  return url.href;
}

/** @param {any} config */
export function capsuleGatewayEndpointUrl(config) {
  const url = new URL(modelGatewayProviderUrl(config));
  url.pathname = "/internal/capsules/v1";
  return url.toString().replace(/\/$/, "");
}

/**
 * The recorded-data-meaning gateway, as the runtime may know it: empty when the module is off or there is no
 * product ledger to keep it in.
 * @param {any} config @returns {string}
 */
export function dataSemanticsGatewayProviderUrl(config) {
  if (!config.dataSemanticsEnabled || config.stateStore !== "postgres") return "";
  const url = new URL(modelGatewayProviderUrl(config));
  url.pathname = "/internal/semantics/v1";
  return url.toString().replace(/\/$/, "");
}

/** @param {any} config */
export function capsuleGatewayProviderUrl(config) {
  if (config.stateStore !== "postgres" || !config.evimedWorkloadSigningSecret) return "";
  return capsuleGatewayEndpointUrl(config);
}

/**
 * The memory gateway's base, as a runtime may know it (`memoryGateway.mjs`): the unmodified memory plugin's endpoint is a
 * loopback bridge in the runtime, and the bridge's upstream is this address with the engine's own paths behind it
 * (`<base>/health`, `<base>/api/v1/…`, `<base>/mcp`). Only trusted configuration selects the origin.
 * @param {any} config @returns {string}
 */
export function memoryGatewayEndpointUrl(config) {
  const url = new URL(modelGatewayProviderUrl(config)); url.pathname = "/internal/memory/v1"; url.search = ""; url.hash = ""; return url.href.replace(/\/$/, "");
}

/**
 * Empty when this deployment has no memory engine to reach: OpenViking is not configured, memory is switched off, there is no
 * product database to keep the account's overlay in, or no workload token to know a caller by. Every account's runtime is given
 * the address when it is not empty (`RuntimeManager.memoryGatewayUrlFor`); there is no second engine to choose between.
 * @param {any} config @returns {string}
 */
export function memoryGatewayProviderUrl(config) {
  if (config.memoryEngineEnabled !== true || config.memoryEnabled === false || config.stateStore !== "postgres" || !config.evimedWorkloadSigningSecret) return "";
  return memoryGatewayEndpointUrl(config);
}

/** The name a runtime reads the memory gateway's base under; present and empty when this deployment has no memory engine. */
export const MEMORY_GATEWAY_URL_ENV = "EVIMED_MEMORY_GATEWAY_URL";

/** Only trusted configuration selects the internal origin, never a tool argument. @param {any} config */
export function extensionGatewayEndpointUrl(config) {
  const url = new URL(modelGatewayProviderUrl(config)); url.pathname = "/internal/extensions/v1"; url.search = ""; url.hash = ""; return url.href.replace(/\/$/, "");
}

/** @param {any} config */
export function revisionGatewayEndpointUrl(config) {
  const url = new URL(modelGatewayProviderUrl(config));
  url.pathname = "/internal/revisions/v1/authorize";
  return url.toString().replace(/\/$/, "");
}

/** @param {any} config */
export function revisionGatewayProviderUrl(config) {
  if (config.stateStore !== "postgres" || !config.evimedWorkloadSigningSecret) return "";
  return revisionGatewayEndpointUrl(config);
}

/**
 * The compaction settings a launched runtime receives, derived from this
 * process's environment by the same function the container-side rows use.
 *
 * One derivation for the launch plan and for readiness, so the value an
 * operator reads back is the value a runtime is started with. The gateway's
 * body limit comes from config (which may be overridden in tests), because the
 * byte guard is a share of it and a limit the gateway enforces but the guard
 * never heard of is the 413 the guard exists to avoid.
 * @param {Record<string, any>} config @param {Record<string, string | undefined>} [env]
 */
export function runtimeCompactionSettings(config, env = process.env) {
  return compactionConfigFromEnv({
    ...env,
    ...(Number(config.modelGatewayMaxBodyBytes) > 0
      ? { OPEN_SCIENCE_MODEL_GATEWAY_MAX_BODY_BYTES: String(Math.floor(Number(config.modelGatewayMaxBodyBytes))) }
      : {}),
  });
}

/**
 * The one description of a runtime's deployment settings.
 *
 * The patch and the container environment are two halves of it: rows the host
 * composition owns are written into the patch, and the settings of the plugins
 * a preset mounts travel as environment, because a profile patch cannot reach a
 * preset's rows. Deriving both from this function is what keeps the halves from
 * describing different deployments.
 *
 * Exported for one reason: a test can then hold this half and the `--env` list
 * built in `buildRuntimeLaunchPlan` to the same value. They are the pair whose
 * disagreement this function exists to prevent, and a disagreement is invisible
 * from either side alone.
 *
 * @param {any} config @param {any} project @param {any} plan @param {string} model @param {string} workloadTokenPath
 * @returns {import("./dshProfilePatch.mjs").ProfilePatchInput}
 */
export function dshProfileInput(config, project, plan, model, workloadTokenPath) {
  // The public prefix for a remote session (plan §3.1 #5): the kernel's
  // `baseURL` is then our gateway at an address the session can reach, which
  // is the only thing about the model provider that differs.
  const gateways = plan.gateways ?? null;
  const capsuleGatewayUrl = gateways ? String(gateways.capsule ?? "") : capsuleGatewayProviderUrl(config);
  const mcpEnvironment = evimedMcpEnvironment(config, project, plan, { workloadTokenPath });
  return {
    modelGatewayUrl: plan.modelGatewayUrl ?? (gateways ? String(gateways.model) : modelGatewayProviderUrl(config)),
    model,
    // Rendered into the profile so the kernel asks for what the gateway will
    // send anyway; the gateway is the one that decides.
    reasoningEffort: String(config.deepseekReasoningEffort ?? "high"),
    contextWindow: Number(config.runtimeContextWindow) || Number(config.runMaxTokens) || 400_000,
    maxOutputTokens: Number(config.runtimeMaxOutputTokens) || 65_536,
    sessionsDir: "/runtime/dsh-home/sessions",
    mcpServerPath: "/opt/evimed/mcp/evimed-research/server.py",
    mcpEnvironment,
    // Empty when no sidecar is deployed, and then no row is emitted -- a
    // deployment without one behaves exactly as it did before.
    toolUniverseUrl: String(config.toolUniverseMcpUrl ?? "").trim()
      ? (gateways ? `${String(config.runtimeGatewayPublicUrl).replace(/\/+$/, "")}/tooluniverse/v1/rpc` : String(config.toolUniverseGatewayInternalUrl ?? "")) : "",
    presetSkillsDir: "/opt/evimed/socket/presets/evimed-universal/skills",
    capabilitiesDir: "/opt/evimed/capabilities",
    capabilitySkillsDir: RUNTIME_CAPABILITY_SKILLS_DIR,
    // The same rule the launch plan's `--env` list used, applied to the same
    // plan: the methods the container mounts and the methods the profile names
    // are one directory or the feature is dark in whichever half is wrong.
    capsuleMethodsDir: capsuleMethodsRuntimePath(plan),
    vcrGatewayUrl: mcpEnvironment.EVIMED_VCR_GATEWAY_URL ?? "",
    nativeResearchPlugins: plan.extensionGeneration?.projection?.plugins?.filter(plugin => plugin.executionClass === "managed-native") ?? [],
    extensionProjectionFile: plan.extensionGeneration?.reference ? "/opt/evimed/extensions/projection.json" : "",
    extensionGatewayUrl: plan.extensionGeneration?.reference ? extensionGatewayEndpointUrl(config) : "",
    // The matching port authenticates like every runtime gateway (`assertActiveModelGatewayToken`), so the bundle reads the
    // model-gateway token; the MCP workload token is another credential and was refused 401 (2026-11-10, first production turn).
    ...(plan.patientMatchingGeneration ? { patientMatching: { entrypoint: `${PATIENT_MATCHING_RUNTIME_ROOT}/package/index.mjs`, endpoint: new URL("/internal/patient-matching/v1/port", plan.modelGatewayUrl ?? modelGatewayProviderUrl(config)).href,
      tokenFile: plan.sandboxMode === "docker" ? `${runtimeDshHome}/${modelGatewayTokenFileName}` : path.join(plan.dshHomeDir, modelGatewayTokenFileName) } } : {}),
    personalSkillsDir: plan.personalSkillsRuntimeDir ?? PERSONAL_SKILLS_RUNTIME_DIR,
    disabledPlatformSkills: plan.personalSkillGeneration?.platformSkills?.disabled ?? [],
    capsuleGatewayUrl,
    revisionGatewayUrl: gateways ? String(gateways.revision ?? "") : revisionGatewayProviderUrl(config),
    attendanceAuthority: {
      publicKey: plan.attendancePublicKey ?? (config.modelGatewaySigningSecret ? runContextAuthorityPublicKey(config.modelGatewaySigningSecret) : ""),
      userId: String(project.userId ?? ""), projectId: String(project.id ?? ""),
    },
    publicSourceGatewayUrl: gateways ? String(gateways.publicSource ?? "") : publicSourceGatewayProviderUrl(config),
    webSearchGatewayUrl: gateways ? String(gateways.webSearch ?? "")
      : typeof plan.webSearchGatewayUrl === "string" ? plan.webSearchGatewayUrl : webSearchGatewayProviderUrl(config),
    pluginConfig: plan.pluginConfig,
    modelGatewayTokenFile: config.modelGatewaySigningSecret
      ? (plan.sandboxMode === "docker" ? `${runtimeDshHome}/${modelGatewayTokenFileName}` : path.join(plan.dshHomeDir, modelGatewayTokenFileName))
      : "",
    workloadTokenFile: workloadTokenPath,
    bundleVersion: String(config.socketBundleVersion ?? ""),
    dshVersion: String(config.dshVersion ?? ""),
    limits: {
      deliveryAttemptLimit: config.deliveryAttemptLimit,
      maxChildrenTotal: config.maxChildrenTotal,
      maxConcurrentChildren: config.maxConcurrentChildren,
      // The wall-clock limit of one native sub-agent child, enforced by the run policy (`OPEN_SCIENCE_RUNTIME_CHILD_MAX_MS`).
      childMaxMs: config.runtimeChildMaxMs,
      maxSteps: config.runMaxSteps,
      maxTokens: config.runMaxTokens,
      evidenceStaleMinutes: config.evidenceStaleMinutes,
      screeningBatchSize: config.screeningBatchSize,
    },
    flags: {
      // The browser proxy enforces hosted method restrictions in test deployments too.
      hosted: Boolean(config.production || config.runtimeUiProxyEnabled),
      // Read from config, not written as literals. `requiredEnforcement` in
      // this same object literal already did, which is what makes this a local
      // omission rather than an architectural one: an operator could set
      // OPEN_SCIENCE_RUNTIME_ASK_USER or ..._REVIEW_ENABLED and nothing
      // downstream would ever look at the result.
      askUser: Boolean(config.runtimeAskUserEnabled),
      memorySearchHint: config.memorySearchHintEnabled === true,
      memoryForgetToolHint: config.memoryForgetToolHintEnabled === true,
      memoryPersonMerge: config.memoryPersonMergeEnabled === true,
      memoryForgetTargets: config.memoryForgetTargetsEnabled === true,
      memoryStandingInstructions: config.memoryStandingInstructionsEnabled === true,
      askUserMode: config.runtimeAskUserMode === 'timed' ? 'timed' : 'attended',
      scheduleNewSessionIntervalSeconds: config.scheduleNewSessionIntervalSeconds,
      review: Boolean(config.runtimeReviewEnabled),
      // Not a setting: the capsule is active when a recall endpoint is
      // configured, and the plugin reports its own absence.
      capsule: Boolean(capsuleGatewayUrl),
      // Who this runtime belongs to decides whether the kernel's trajectory
      // panel is mounted. It renders the assembled system prompt, the injected
      // run context and every tool's raw JSON; useful for diagnosing a run,
      // and not something a researcher account should be handed. The same list
      // `/api/me` reads to decide which menu the shell draws.
      operator: Array.isArray(config.operatorUsers) && config.operatorUsers.includes(String(project.userId ?? "")),
      // Per provider (plan §3.1 #9): a remote session may run `partial` when
      // its guest kernel says so and the deployment accepted it by name.
      requiredEnforcement: /** @type {'full'|'partial'} */ (plan.sandboxMode === "agentbay"
        ? config.agentbaySandboxEnforcement ?? "full"
        : config.runtimeSandboxEnforcement),
    },
    // The community client bundles a deployment switched off (rt, plan §3.9).
    disabledClientBundles: [
      ...(config.runtimeAnnotationEnabled === false ? ["annotation"] : []),
      ...(config.runtimeMermaidEnabled === false ? ["mermaid"] : []),
      ...(plan.personalSkillGeneration?.platformSkills?.disabledPlugins ?? []),
    ],
  };
}

/**
 * The skills, the MCP command and the model provider, written as rows of one
 * generated file. They arrive together because the kernel takes them together.
 *
 * Hidden knowledge: what was missing before this existed. `dshProfilePatch.mjs`
 * renders correct, tested YAML; nothing called it. A container built from the
 * image alone boots with no gateway address, no MCP command, and no way to
 * reach the model — every row `renderProfilePatch` exists to generate — so it
 * would start, answer its own health probe, and satisfy nothing a real run
 * needs. This is the seam that makes the render actually reach the container:
 * write the patch and the credentials file to the host path that becomes
 * `$DSH_HOME` once the runtime volume mounts, before the container starts.
 *
 * The model-gateway token and the MCP workload token are two different
 * credentials for two different consumers (the kernel's own LLM calls; the MCP
 * subprocess's HTTP calls to the platform's connectors); the issuance
 * functions they use are not kernel-specific, only where the result is written
 * is.
 *
 * `configured` describes the common profile and MCP bootstrap. Model access is
 * separate: `providerConfigured` and the LLM credential reference follow the
 * provider switch; platform tokens follow their own signing configuration.
 *
 * @param {any} config
 * @param {any} project
 * @param {any} plan
 * `hostHome: false` is a remote runtime's bootstrap (the AgentBay provider):
 * `plan.dshHomeDir` is a path inside the session, never created on this host,
 * and `writeFile` carries each file there. It may keep the browser-session
 * secret a running kernel already holds (`browserSessionSecret`) and give the
 * workload token the provider's own lifetime (`workloadTokenTtlSeconds`).
 *
 * @param {{ nowSeconds?: number, jti?: string, writeFile?: (root: string, file: string, content: string, options?: any) => Promise<any>, budgetScope?: Record<string, any>|null,
 *   hostHome?: boolean, browserSessionSecret?: string, workloadTokenTtlSeconds?: number, modelGatewayIssuedAt?: number }} [options]
 * @returns {Promise<{ configured: boolean, providerConfigured: boolean, workloadTokenFile: string | null, workloadTokenRefreshMs: number | null, token: string | null, payload: Record<string, any> | null, browserSessionSecret: string }>}
 */
export async function syncRuntimeDshProfile(
  config,
  project,
  plan,
  {
    nowSeconds = Math.floor(Date.now() / 1000), jti = randomId("mgw_"), writeFile = writeFileAtomicNoFollow, budgetScope = null,
    hostHome = true, browserSessionSecret: keptBrowserSessionSecret = undefined, workloadTokenTtlSeconds = undefined,
    modelGatewayIssuedAt = nowSeconds,
  } = {},
) {
  const providerConfigured = Boolean(config.deepseekProviderEnabled);
  if (!plan.dshHomeDir || !plan.proxyWorkspaceDir) {
    throw new HttpError(500, "runtime_dsh_profile_plan_invalid", "Runtime launch plan is missing its DSH bootstrap paths.");
  }
  const model = String(config.deepseekModel ?? "").trim();
  if (!supportedDeepSeekModels.has(model)) {
    throw new HttpError(500, "runtime_model_gateway_model_invalid",
      `The managed DeepSeek model must be one of ${[...supportedDeepSeekModels].join(", ")}.`);
  }
  if (config.modelGatewaySigningSecretError) {
    throw new HttpError(500, config.modelGatewaySigningSecretError, "Model gateway signing secret could not be loaded.");
  }
  if (hostHome) {
    await assertNoSymlinkPath(project.rootDir, plan.dshHomeDir, { allowMissingTail: true });
    await fs.mkdir(plan.dshHomeDir, { recursive: true, mode: 0o700 });
    await assertNoSymlinkPath(project.rootDir, plan.dshHomeDir);
    const dshHome = await fs.open(plan.dshHomeDir, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW);
    try {
      await dshHome.chmod(0o700);
    } finally {
      await dshHome.close();
    }
  }

  // Public-source retrieval authenticates with this token too. Disabling
  // DeepSeek must not revoke the platform identity needed by those tools.
  // `modelGatewayIssuedAt` with the same `jti` and scope re-renders a token a
  // running kernel already holds, byte for byte: how a remote session that
  // outlived its control plane keeps the credential it booted with.
  const modelGatewayToken = providerConfigured || config.modelGatewaySigningSecret ? issueModelGatewayRuntimeToken({
    secret: config.modelGatewaySigningSecret,
    userId: String(project.userId),
    projectId: String(project.id),
    nowSeconds: modelGatewayIssuedAt,
    jti,
    budgetScope,
  }) : null;
  // Verified here because the caller needs the payload to register the token as
  // active, and the gateway rejects any token whose jti it has not been told
  // about.
  const modelGatewayPayload = modelGatewayToken ? verifyModelGatewayRuntimeToken(modelGatewayToken, {
    secret: config.modelGatewaySigningSecret,
    userId: String(project.userId),
    projectId: String(project.id),
    nowSeconds,
  }) : null;
  // No signing secret means no workload token, and therefore no row naming one.
  // Decided here rather than downstream because `environmentRows` merges the
  // row unconditionally: a path handed in without a token behind it produces a
  // profile that tells the MCP to read a file nobody wrote.
  const signingSecret = String(config.evimedWorkloadSigningSecret ?? "");
  const workloadTokenRuntimePathForDsh = signingSecret ? dshWorkloadTokenRuntimePath(plan) : null;
  const profileInput = dshProfileInput(config, project, plan, model, workloadTokenRuntimePathForDsh);
  const patch = renderProfilePatch(profileInput);
  await writeFile(project.rootDir, path.join(plan.dshHomeDir, "control-plane-patch.yml"), patch, { encoding: "utf8", mode: 0o600 });
  // The tools the runtime cannot offer, for the kernel's capability catalogue
  // (`EVIMED_DISABLED_TOOLS_FILE`): the MCP server's disabled list plus any
  // managed-job engine with neither an adapter URL nor a local root. The MCP
  // server itself keeps listing unconfigured engines (`adapter_unconfigured` on
  // direct calls), while the catalogue withdraws plugs whose engine is absent.
  const mcpEnv = /** @type {Record<string, string | undefined>} */ (profileInput.mcpEnvironment ?? {});
  const adapterEnv = /** @type {Record<string, string>} */ (evimedAdapterEnvironment);
  const specialistEnv = /** @type {Record<string, { root: string } | undefined>} */ (evimedSpecialistEnvironment);
  const catalogueDisabled = new Set(
    String(mcpEnv.EVIMED_DISABLED_TOOLS ?? "").split(",").map((tool) => tool.trim()).filter(Boolean),
  );
  for (const [tool, key] of [
    ["meta_analysis", "metaAnalysis"],
    ["mendelian_randomization", "mendelianRandomization"],
    ["bibliometric_analysis", "bibliometricAnalysis"],
    ["research_topic_selection", "researchTopicSelection"],
    ["peer_review", "peerReview"],
    ["drug_safety_analysis", "drugSafetyAnalysis"],
  ]) {
    const hasUrl = Boolean(String(mcpEnv[adapterEnv[key]] ?? "").trim());
    const rootEnv = key === "metaAnalysis" ? "EVIMED_META_AGENT_ROOT" : specialistEnv[key]?.root;
    const hasRoot = Boolean(rootEnv && String(mcpEnv[rootEnv] ?? "").trim());
    if (!hasUrl && !hasRoot) catalogueDisabled.add(tool);
  }
  await writeFile(project.rootDir, path.join(plan.dshHomeDir, disabledToolsFileName),
    `${[...catalogueDisabled].join(",")}\n`, { encoding: "utf8", mode: 0o600 });

  // The kernel's browser-session signing secret, chosen here rather than by the
  // kernel. 0.1.2 authenticates every `/api` request, including on loopback,
  // and the kernel's own route to a credential is a launch token printed on
  // stdout — which would mean scraping a container's log for a secret and
  // racing its boot. Seeding it into the credentials file this function already
  // writes lets the control plane mint the cookie before the container exists.
  const browserSessionSecret = keptBrowserSessionSecret ?? generateBrowserSessionSecret();
  // Keep model metadata pinned to the managed gateway even while disabled:
  // This preserves session creation, and omitting the patch would restore the
  // upstream baseURL and DEEPSEEK_API_KEY reference. No LLM credential is
  // installed while the provider is disabled; the gateway also denies calls.
  const credentials = renderCredentialsFile({ token: providerConfigured ? modelGatewayToken : null, browserSessionSecret });
  await writeFile(project.rootDir, path.join(plan.dshHomeDir, ".credentials.yaml"), credentials, { encoding: "utf8", mode: 0o600 });
  // The project's instructions, where the kernel's instruction row reads the user-global chain (`$DSH_HOME/AGENTS.md`):
  // outside `/workspace`, so no tool of the model can write its own standing orders (projectInstructions.mjs).
  await syncProjectInstructionsFile(project, plan.dshHomeDir, { writeFile, hostHome });
  // A route-specific credential, never the model gateway's token. It is rotated with this runtime's bootstrap and
  // read only by the control-plane proxy and this plugin's native handler; the browser is never given it.
  if (plan.searchTopics) await writeFile(project.rootDir, path.join(plan.dshHomeDir, SEARCH_TOPICS_TOKEN_FILE),
    `${randomBytes(48).toString('hex')}\n`, { encoding: 'utf8', mode: 0o600 });

  // The same gateway token, in a file the MCP server can read.
  //
  // The kernel resolves it from `.credentials.yaml`; the research MCP is a
  // separate process that has always taken it from `EVIMED_MODEL_CONFIG_FILE` —
  // which under the OpenCode kernel meant reading `provider.deepseek.options
  // .apiKey` out of `opencode.json`. There is no `opencode.json` under this
  // kernel, so that read fails and every source fetch returns
  // `public_source_gateway_unconfigured`: a runtime that boots cleanly and then
  // cannot retrieve a single source. Written as a bare token rather than as an
  // imitation of the other kernel's config file, because a file whose shape is
  // a lie about who wrote it is worse than a second reader.
  await writeFile(
    project.rootDir,
    path.join(plan.dshHomeDir, modelGatewayTokenFileName),
    modelGatewayToken ? `${modelGatewayToken}\n` : "",
    { encoding: "utf8", mode: 0o600 },
  );

  // Guarded, because a deployment without the workload signing secret is a
  // configuration this runtime supports: `dshProfileInput` omits
  // `EVIMED_WORKLOAD_TOKEN_FILE` when the secret is absent, and
  // `scheduleEviMedWorkloadRefresh` returns on the same condition. Minting
  // unconditionally here made the third site disagree with the other two —
  // `refreshEviMedWorkloadToken` throws on a short secret, so a runtime that
  // was meant to start with no token row could not start at all. The retired
  // kernel's sync guarded this call; the rewrite dropped the guard.
  const workloadTokenFile = signingSecret ? dshWorkloadTokenHostPath(plan) : null;
  if (workloadTokenFile) {
    await refreshEviMedWorkloadToken(config, project, workloadTokenFile, {
      nowSeconds, writeToken: writeFile, ...(workloadTokenTtlSeconds ? { ttlSeconds: workloadTokenTtlSeconds } : {}),
    });
  } else {
    // Clear a previous deployment's token without following a replaced path.
    await writeFile(project.rootDir, dshWorkloadTokenHostPath(plan), "", { encoding: "utf8", mode: 0o600 });
  }

  return {
    configured: true,
    providerConfigured,
    browserSessionSecret,
    workloadTokenFile,
    workloadTokenRefreshMs: workloadTokenFile ? evimedWorkloadRefreshIntervalMs(config) : null,
    // Handed back, not just written to the credentials file. The gateway
    // authenticates on an *active* jti, and only the caller can register one —
    // returning `token: null` here meant `activateModelGatewayRuntime` returned
    // on its first line, no jti was ever registered, and every model call the
    // runtime made came back 401 `model_gateway_token_invalid` while the
    // credentials file on disk held a perfectly valid token.
    token: modelGatewayToken,
    payload: modelGatewayPayload,
  };
}

/** The file `EVIMED_MODEL_GATEWAY_TOKEN_FILE` names inside a DSH runtime: the
 *  model-gateway token on its own, one line, mode 0600. */
export const modelGatewayTokenFileName = "model-gateway.token";

/** The file `EVIMED_DISABLED_TOOLS_FILE` names inside a DSH runtime: one line,
 *  the comma-separated base names of the tools this runtime does not offer. */
export const disabledToolsFileName = "disabled-tools";

/** Host path for the MCP workload token file DSH's `EVIMED_WORKLOAD_TOKEN_FILE` names — the `dsh-home` analogue of `workloadTokenHostPath`. */
function dshWorkloadTokenHostPath(plan) {
  return path.join(plan.dshHomeDir, evimedWorkloadTokenFileName);
}

/** Container-internal path to the same file, read by the MCP subprocess. */
function dshWorkloadTokenRuntimePath(plan) {
  return plan.sandboxMode === "docker"
    ? `${runtimeDshHome}/${evimedWorkloadTokenFileName}`
    : dshWorkloadTokenHostPath(plan);
}

/** What a plugin proof has to have registered, read from the registry entry.
 *
 *  No tool name is written here. There used to be one list, for the case this
 *  file could not derive: `deploy/web/Dockerfile` does not copy
 *  `runtime/skills/community/` into the web image, so a released control plane
 *  derives its registry from `PLUGIN_SUPPORT_SNAPSHOT`, and that snapshot
 *  carried no tools. It carries them now -- `pluginService.test.mjs` holds
 *  every field of the snapshot equal to the record -- so both deployment
 *  shapes state a bundle's tools and the fallback is gone with the copy.
 *
 *  A plugin whose tools this deployment cannot state is still not a plugin
 *  whose proof it can check: it fails the probe it is being asked to certify
 *  rather than passing on an empty expectation.
 *  @param {any} entry @returns {string[]} */
export function expectedPluginTools(entry) {
  if (entry.tools.length) return [...entry.tools];
  throw new HttpError(502, "plugin_probe_invalid", "The runtime did not prove the expected plugin configuration.");
}

/**
 * The settings a kernel proof restates.
 *
 * `evimedPlugins/verify` takes no arguments and has one implementation --
 * `verifyCitationAgent` in `packages/harness-port/src/pluginProbe.mjs` -- and
 * the proof it returns is one fixed shape: a binary version, an enabled bit, a
 * revision, a `timeoutMs` and a tool list. `timeoutMs` is therefore the only
 * per-project setting anything reads back out of a container, so it is the only
 * one a proof can be held to.
 */
const PROVEN_PLUGIN_SETTINGS = Object.freeze(["timeoutMs"]);

/**
 * The settings of one plugin this deployment can hold a proof to -- or no
 * verdict at all.
 *
 * The names come from the registry entry rather than from the comparison
 * itself, so a schema edited in `pluginService.mjs` moves the probe with it.
 * The refusal is the honest half of that: this probe covers exactly the plugins
 * declaring the settings the proof restates, and a plugin declaring others --
 * more, fewer, or different -- gets `plugin_probe_invalid` instead of a
 * verdict. With no `timeoutMs` of its own, the `timeoutMs` the kernel proves
 * belongs to some other registration, and certifying it would report a
 * configuration this plugin was never given.
 *
 * Nothing that used to pass now fails: the line this replaced compared
 * `proof.timeoutMs` against an `expected.settings.timeoutMs` such a plugin does
 * not have, so it already refused every one of them. What is new is that the
 * refusal is stated, carries its own reason, and happens before the kernel is
 * asked to prove something this control plane could not read. Widening it means
 * teaching the kernel's proof first, which is the point.
 *
 * @param {any} entry @returns {string[]}
 */
export function provenPluginSettings(entry) {
  const declared = Object.keys(entry.settings);
  if (declared.length !== PROVEN_PLUGIN_SETTINGS.length || declared.some((name) => !PROVEN_PLUGIN_SETTINGS.includes(name))) {
    throw new HttpError(502, "plugin_probe_invalid",
      `This deployment can prove only ${PROVEN_PLUGIN_SETTINGS.join(", ")}, and this plugin declares ${declared.join(", ") || "no settings"}.`);
  }
  return declared;
}

/**
 * Which part of a kernel proof disagrees with the configuration it was meant to
 * prove, or null when none does.
 *
 * A verdict that only says "invalid" is one nobody can act on: the first
 * production apply of a project configuration (2026-09-27) ended with no
 * record of which comparison failed, or whether one had. The comparisons are
 * the ones the probe always made, in the same order; this names the first that
 * fails, with both values, so the failure line says whether the container ran
 * another build, another revision, another setting or another tool set.
 * @param {any} proof @param {{revision:number,enabled:boolean,settings:Record<string,any>}} expected
 * @param {string} version @param {string[]} settings @param {string[]} tools
 * @returns {string|null}
 */
export function pluginProofMismatch(proof, expected, version, settings, tools) {
  if (!proof || typeof proof !== "object") return "the kernel returned no proof";
  if (proof.binaryVersion !== version) return `binaryVersion ${JSON.stringify(proof.binaryVersion)}, expected ${JSON.stringify(version)}`;
  if (proof.revision !== expected.revision) return `revision ${JSON.stringify(proof.revision)}, expected ${expected.revision}`;
  if (proof.enabled !== expected.enabled) return `enabled ${JSON.stringify(proof.enabled)}, expected ${expected.enabled}`;
  for (const name of settings) {
    if (proof[name] !== expected.settings[name]) return `${name} ${JSON.stringify(proof[name])}, expected ${JSON.stringify(expected.settings[name])}`;
  }
  if (!Array.isArray(proof.tools)) return "the proof lists no tools";
  const proved = JSON.stringify([...proof.tools].sort());
  const wanted = JSON.stringify(expected.enabled ? [...tools].sort() : []);
  return proved === wanted ? null : `tools ${proved}, expected ${wanted}`;
}

/**
 * The source's health as a proof reports it beside the configuration, or null.
 *
 * Never part of the verdict: the proof is what the control plane owns (the
 * comparisons above) and a transport the runtime can use, which the kernel
 * fails on its own; the source behind the gateway -- Crossref, about a quarter
 * of requests timing out from the production host on 2026-09-26 -- is a
 * warning the apply records. Null when the proof carries none: the tools are
 * switched off, or the runtime image predates the field.
 * @param {any} value @returns {{ ok: boolean, code: string | null } | null}
 */
export function pluginUpstreamHealth(value) {
  if (!value || typeof value !== "object" || typeof value.ok !== "boolean") return null;
  const code = typeof value.code === "string" && /^[a-z0-9_]{1,64}$/.test(value.code) ? value.code : null;
  return { ok: value.ok, code: value.ok ? null : code ?? "upstream_unhealthy" };
}

/**
 * One plugin's configuration per launch plan, deliberately.
 *
 * Not generalised to every enabled plugin, because nothing downstream of this
 * function could carry a second one: `runtimeEnvironment` names exactly three
 * per-project variables and they are dsh-cite's (`EVIMED_CITE_ENABLED`,
 * `_TIMEOUT_MS`, `_CONFIG_REVISION`); the only preset row that reads them is
 * `evimed-citation-bridge` in `packages/socket/presets/evimed-universal/agent.cordis.yml`;
 * the privileged controller's `startRuntime` takes one `pluginConfig` and
 * refuses any object whose keys are not exactly `enabled,revision,settings`;
 * and `evimedPlugins/verify` is a parameterless wire method returning a proof
 * with no plugin id in it. A `pluginConfigs` map here would be a plan the
 * container cannot read, a controller call that 400s and a proof that names
 * the wrong bundle.
 *
 * `runtimeManager.test.mjs` pins the narrow fact rather than a count of
 * registered plugins: the environment this plan renders carries dsh-cite's
 * three variables, moves only those three when the one configuration changes,
 * and refuses a configuration shaped like a second bundle's -- which, with
 * `PLUGIN_SETTINGS_SCHEMAS` naming dsh-cite alone, is one with no settings at
 * all. Whether a second bundle may be registered is not this file's to say:
 * `APPLY_PATH_PLUGIN_IDS` in `pluginService.mjs` refuses such a record
 * outright, and `pluginService.test.mjs` is where that is held.
 */
/** @param {any} config @param {any} project @param {number} port
 * @param {{modelGatewayProfile?:string,contextGeneration?:any,disabledPlatformSkills?:string[],disabledClientBundles?:string[],capsuleGatewayUrl?:string,revisionGatewayUrl?:string,publicSourceGatewayUrl?:string,webSearchGatewayUrl?:string,memoryGatewayUrl?:string,
 *   attendancePublicKey?:string,geoSkills?:boolean,pluginConfig?:any,personalSkillGeneration?:any,
 *   personalSkillImageId?:string|null,extensionGeneration?:any,extensionImageId?:string|null,patientMatchingGeneration?:any,installedSearchTopicsVersion?:string}} [options]
 * `attendancePublicKey` is a public Ed25519 verifier, never a runtime signing key. */
export function buildRuntimeLaunchPlan(config, project, port, {
  modelGatewayProfile = "",
  capsuleGatewayUrl = capsuleGatewayProviderUrl(config),
  revisionGatewayUrl = revisionGatewayProviderUrl(config),
  publicSourceGatewayUrl = publicSourceGatewayProviderUrl(config),
  webSearchGatewayUrl = webSearchGatewayProviderUrl(config),
  // The account's memory engine, as an address: the memory gateway's base for an account on the native engine, empty for
  // one on the legacy path. Never a default — only the caller that read the account's engine knows it.
  memoryGatewayUrl = "",
  // API/direct callers derive the public verifier; the isolated controller receives only this public value.
  attendancePublicKey = config.modelGatewaySigningSecret ? runContextAuthorityPublicKey(config.modelGatewaySigningSecret) : "",
  // Whether the project is a 「循证 GEO」 project, and so mounts the GEO method pack as a skill root (`EVIMED_GEO_SKILLS`).
  // Never a default either way: only the caller that read the project's kind knows it, and a runtime launched without it
  // carries no pack (the catalogue it would put in front of the model is 51 skills shorter).
  geoSkills = false,
  pluginConfig = { revision: 0, enabled: true, settings: { timeoutMs: 15000 } },
  personalSkillGeneration = null,
  personalSkillImageId = null,
  disabledPlatformSkills = [],
  disabledClientBundles = [],
  extensionGeneration = null,
  extensionImageId = null,
  patientMatchingGeneration = null,
  contextGeneration = null,
  installedSearchTopicsVersion = undefined,
} = {}) {
  const modelGatewayUrl = releaseGateModelGatewayUrl(config, project, modelGatewayProfile);
  const sandboxMode = config.runtimeSandboxMode;
  if (sandboxMode === "docker") {
    // Unix only. The kernel's web host binds loopback inside the container, so
    // a published port maps to an interface nothing listens on, and the
    // entrypoint that seeds the profile is the same script that runs the socat
    // bridge — a TCP runtime skipped it and died during boot saying it had no
    // profile. `loadConfig` refuses anything else; this refuses it again for
    // the hand-built configs that reach this function without it.
    const transport = String(config.runtimeTransport ?? "unix").trim().toLowerCase();
    if (transport !== "unix") {
      throw new HttpError(400, "invalid_runtime_transport", "Unsupported runtime transport.");
    }
    const networkMode = String(config.runtimeNetworkMode ?? "").trim();
    if (!config.allowRuntimeHostNetwork && runtimeNetworkUsesHostOrContainer(networkMode)) {
      throw new HttpError(
        403,
        "runtime_network_forbidden",
        "Host or shared-container networking is disabled for hosted runtimes.",
      );
    }
    if (
      config.production &&
      runtimeNetworkRequiresEgressOptIn(networkMode, config.runtimeInternalNetworkName) &&
      !config.allowRuntimeNetworkEgress
    ) {
      throw new HttpError(
        403,
        "runtime_network_egress_forbidden",
        "Runtime container network egress requires OPEN_SCIENCE_ALLOW_RUNTIME_NETWORK_EGRESS=true in production.",
      );
    }
    if (
      config.production &&
      runtimeNetworkRequiresEgressOptIn(networkMode, config.runtimeInternalNetworkName) &&
      !config.runtimeNetworkEgressPolicyAck
    ) {
      throw new HttpError(
        403,
        "runtime_network_egress_policy_unconfirmed",
        "Runtime container network egress requires OPEN_SCIENCE_RUNTIME_NETWORK_EGRESS_POLICY_ACK=true in production.",
      );
    }
    // The release manifest is our own evidence about the deployment, not a
    // condition of anyone's work (owner ruling 2026-10-04: a receipt may label,
    // log or fail a readiness check; it may not refuse a user's operation). A
    // production launch whose image, kernel, socket bundle or skill roots
    // disagree with the manifest used to answer 503 here and in the controller,
    // so one stale record stopped every researcher from starting a runtime. It
    // now goes ahead and the plan carries the finding: the caller logs one
    // event per launch and counts it, and `readinessRelease` fails the
    // readiness check, which is what stops `host-release-switch.sh`.
    const releaseProvenance = runtimeReleasePolicyError(config);
    const sharedPaths = contextGeneration ? contextGenerationPaths(config, project, contextGeneration.reference ?? contextGeneration) : null;
    const runtimeRoot = sharedPaths?.stateDirectory ?? containerRuntimeRoot(project);
    const xdgConfigDir = path.join(runtimeRoot, "xdg-config");
    // Written by the control plane before either side builds a plan; read here
    // so the hosted controller, which builds its own, reaches the same answer.
    const capsuleMethodsDir = sharedPaths ? path.join(sharedPaths.directory, "methods") : capsuleMethodsHostDir(project);
    const capsuleMethodCount = mountedCapsuleMethodCount(capsuleMethodsDir);
    // A directory with nothing in it is mounted too: a launch keeps one, so that the methods a later refresh writes
    // (`refreshCapsuleMethods`) are in front of the runtime that is already up and not only of the next one.
    const capsuleMethodsLive = capsuleMethodsDirectoryPresent(capsuleMethodsDir);
    const capsuleMethodsRuntimeDir = capsuleMethodsRuntimePath({ capsuleMethodCount, capsuleMethodsLive });
    if (sharedPaths && (personalSkillGeneration || extensionGeneration)) throw new HttpError(409, "runtime_context_unverified", "Shared runtimes cannot mount personal extension generations.");
    if (sharedPaths && patientMatchingGeneration) throw new HttpError(409, "runtime_context_unverified", "Shared runtimes cannot mount matching code.");
    const matchingReference = patientMatchingGeneration ? validatePatientMatchingReference(project, patientMatchingGeneration.reference) : null;
    const extensionReference = extensionGeneration ? validateExtensionGenerationReference(project, extensionGeneration) : null;
    if (extensionReference && !/^sha256:[a-f0-9]{64}$/.test(String(extensionImageId))) throw new HttpError(400, "extension_contract_invalid", "An immutable extension runtime image is required.");
    if (extensionImageId && personalSkillImageId && extensionImageId !== personalSkillImageId) throw new HttpError(400, "extension_contract_invalid", "Runtime generation images must agree.");
    const personalReference = validatePersonalGenerationReference(project, personalSkillGeneration);
    if (personalReference && !/^sha256:[a-f0-9]{64}$/.test(String(personalSkillImageId))) throw new HttpError(400, "extension_contract_invalid", "An immutable personal-skill runtime image is required.");
    const topicsVersion = installedSearchTopicsVersion ?? searchTopicsImageVersion(config, personalSkillImageId ?? extensionImageId ?? config.runtimeContainerImage);
    const topicsSource = supportsSearchTopicRecommendations(topicsVersion) ? searchTopicsSource(config, { prepareMount: true }) : null;
    const searchTopics = topicsSource ? { ...topicsSource, version: topicsVersion } : null;
    const legacyControlDir = path.join(runtimeRoot, "control");
    const isolatedControlMount = Boolean(config.runtimeDataVolume)
      || Buffer.byteLength(path.join(legacyControlDir, RUNTIME_SOCKET_FILE_NAME), "utf8") + 1 > UNIX_SOCKET_PATH_LIMIT;
    const controlDir = isolatedControlMount
      ? path.join(
          config.dataDir,
          ".runtime-sockets",
          createHash("sha256")
            .update(`${project.userId}\0${project.id}`, "utf8")
            .digest("hex")
            .slice(0, 24),
        )
      : legacyControlDir;
    const socketPath = path.join(controlDir, RUNTIME_SOCKET_FILE_NAME);
    assertConnectableSocketPath(socketPath, isolatedControlMount);
    const containerName = runtimeContainerName(project);
    const readOnlyViews = readOnlyWorkspaceViews(config, project, {projectOnly:Boolean(sharedPaths)});
    return {
      sandboxMode,
      modelGatewayProfile,
      modelGatewayUrl,
      // The web-search gateway's address as this plan's maker decided it (empty: no open-web search), read by the runtime's
      // tool environment and its profile so both say what the web API decided (protocol 20).
      webSearchGatewayUrl,
      containerName,
      networkMode,
      // `{ code, field? }` when the deployment disagrees with its release
      // manifest, otherwise null. A finding, never a refusal (see above).
      releaseProvenance,
      command: config.runtimeContainerBin,
      args: [
        "run",
        // No `--rm`. Docker deletes the container the instant it dies, so by
        // the time anything polls `docker inspect` there is no corpse: the
        // exit code, the OOM flag and the last output are gone before the
        // question is asked. That is the mechanism behind an `exited` ledger
        // record carrying a pid, a name and a timestamp and nothing about why
        // — a run 19 minutes long that ended with no explanation available
        // even from `docker events`, whose history this host does not retain.
        //
        // `cleanupDockerContainer` already removes it explicitly with `rm -f`,
        // so the container is still cleaned; it is cleaned AFTER it has been
        // asked what happened.
        "--init",
        "--name",
        containerName,
        "--label",
        "open-science.web.runtime=true",
        "--label",
        `open-science.user=${project.userId}`,
        "--label",
        `open-science.project=${project.id}`,
        ...dockerSecurityArgs(config),
        "--network",
        networkMode,
        "--cpus",
        String(config.runtimeCpuLimit),
        "--memory",
        String(config.runtimeMemoryLimit),
        "--mount",
        dockerWorkspaceMount(config, project),
        // Nested over the workspace mount, so the same directory is reachable
        // only through the read-only view (see `readOnlyWorkspaceViews`).
        ...(readOnlyViews.knowledgeBase
          ? ["--mount", `${dockerRuntimeMount(config, readOnlyViews.knowledgeBase, RUNTIME_KNOWLEDGE_BASE_DIR)},readonly`]
          : []),
        ...(readOnlyViews.library
          ? ["--mount", `${dockerRuntimeMount(config, readOnlyViews.library, RUNTIME_LIBRARY_DIR)},readonly`]
          : []),
        "--mount",
        dockerRuntimeMount(config, runtimeRoot),
        ...(searchTopics ? ['--mount', `${dockerRuntimeMount(config, searchTopics.directory, SEARCH_TOPICS_RUNTIME_DIR)},readonly`] : []),
        // Only when the directory exists. `--mount type=bind` refuses a source
        // that does not exist -- `docker run` fails before the kernel starts --
        // and a project that was never launched by this control plane has none, so
        // the mount is conditional on the same fact the plugin's directory name is.
        ...(capsuleMethodsLive
          ? [
              "--mount",
              `${dockerRuntimeMount(config, capsuleMethodsDir, runtimeCapsuleMethodsDir)},readonly`,
            ]
          : []),
        ...(matchingReference ? ["--mount", `${dockerRuntimeMount(config, path.join(patientMatchingGenerationRoot(config, matchingReference), "selected"), PATIENT_MATCHING_RUNTIME_ROOT)},readonly`] : []),
        ...(extensionReference ? ["--mount", `${dockerRuntimeMount(config, path.join(extensionGenerationRoot(config, extensionReference), "selected"), "/opt/evimed/extensions")},readonly`] : []),
        ...(personalReference ? ["--mount", `${dockerRuntimeMount(config, path.join(personalGenerationRoot(config, personalReference), 'skills'), PERSONAL_SKILLS_RUNTIME_DIR)},readonly`] : []),
        ...(isolatedControlMount
          ? [
              "--mount",
              dockerRuntimeMount(config, controlDir, "/runtime-control"),
            ]
          : []),
        "--workdir",
        "/workspace",
        "--env",
        "XDG_CONFIG_HOME=/runtime/xdg-config",
        "--env",
        "XDG_DATA_HOME=/runtime/xdg-data",
        "--env",
        "XDG_CACHE_HOME=/runtime/xdg-cache",
        "--env",
        "XDG_STATE_HOME=/runtime/xdg-state",
        "--env",
        "HOME=/runtime/home",
        // The kernel decides only the entrypoint and the socket name. Everything
        // above it — the mounts, the capability drops, the network policy, the
        // read-only root — is EviMed's isolation, and none of it was ever about
        // which agent ran inside.
        "--env",
        `OPEN_SCIENCE_RUNTIME_PORT=${port}`,
        "--env",
        `OPEN_SCIENCE_RUNTIME_SOCKET=${isolatedControlMount ? "/runtime-control" : "/runtime/control"}/${RUNTIME_SOCKET_FILE_NAME}`,
        // Telemetry has no redaction rules; it is disabled in the
        // image, in the patch and here, because any one of the three
        // being undone is a leak of message bodies.
        "--env",
        "DSH_TELEMETRY_DISABLED=1",
        "--env",
        "DSH_PERMISSION_MODE=workspace-write",
        "--env",
        `DSH_HOME=${runtimeDshHome}`,
        '--env', `EVIMED_SEARCH_TOPICS_ENABLED=${searchTopics ? '1' : '0'}`,
        ...(searchTopics ? ['--env', `EVIMED_SEARCH_TOPICS_FILE=${SEARCH_TOPICS_RUNTIME_DIR}/topics.json`,
          '--env', `EVIMED_SEARCH_TOPICS_TOKEN_FILE=${runtimeDshHome}/${SEARCH_TOPICS_TOKEN_FILE}`] : []),
        // The kernel's temp root, off the 64 MiB tmpfs.
        //
        // `--tmpfs /tmp:...size=64m` is a security bound, and both
        // spill writers resolve their directory from `os.tmpdir()`:
        // `dsh-spill-local` writes the FULL text of every tool
        // result over `maxInlineBytes` there, and
        // `dsh-subprocess-local` writes captured bash output there.
        // Neither is ever pruned and the container is long-lived
        // per project, so exhaustion accumulates across a whole
        // session history.
        //
        // What happens when it fills is the part that matters:
        // `spill-policy` catches the failed write, logs a warning
        // INSIDE the container — where nothing reads it, since the
        // container's logs die with it and telemetry is off — and
        // returns, which keeps the full untruncated text inline.
        // The inline cap stops applying, silently, and every
        // oversized tool result goes into the model's context whole.
        //
        // `/runtime` is a per-project rw mount, quota-accounted and
        // deleted with the project. `dsh-sandbox`'s `writableRoots()`
        // follows `os.tmpdir()`, but only for the in-process file fence;
        // the Landlock launcher the bash tool runs every command under
        // grants /tmp, the workspace and /dev/null whatever TMPDIR says
        // (dsh-sandbox-local, `landlockProfileArgs`, measured on the
        // image 2026-10-31). A command therefore inherits a TMPDIR it
        // cannot write to — `Rscript -e` died on it — and the image's
        // evimed-tool-env.sh (BASH_ENV, exported by the serve script)
        // points it at /tmp for the commands and leaves this one to the
        // kernel.
        "--env",
        `TMPDIR=${runtimeTmpDir}`,
        // Where a model's command may keep a cache. Everything under
        // /runtime is read-only to it by the same sandbox — the XDG
        // directories above too, kernel configuration included, and that
        // stays — so matplotlib warned about its config directory in every
        // run and `import umap` raised "cannot cache function" until the
        // model set these itself (Neuroscience_003). /tmp is the one
        // writable place that is neither the workspace nor a deliverable,
        // and is a 64 MiB tmpfs: both caches are small and rebuilt when
        // the container is.
        "--env",
        "MPLCONFIGDIR=/tmp/matplotlib",
        "--env",
        "NUMBA_CACHE_DIR=/tmp/numba-cache",
        // The authority the control plane will send as `Host`. DSH
        // refuses every `/api` request whose Host is neither
        // loopback nor a declared trusted host — not just browser
        // requests — so a container that declares a different one
        // accepts nothing, while looking perfectly healthy.
        "--env",
        `OPEN_SCIENCE_RUNTIME_AUTHORITY=${RUNTIME_AUTHORITY}`,
        // Whether this deployment keeps the account's memory in an engine, as the one thing the runtime needs to act on it: the
        // memory gateway's base (the memory plugin's bridge forwards there, and the platform's own recall and note tools stand
        // aside), empty when there is no engine. Always sent, so "no engine" is a value the runtime reads rather than a name it
        // failed to find.
        "--env",
        `${MEMORY_GATEWAY_URL_ENV}=${memoryGatewayUrl}`,
        "--env",
        `EVIMED_MEMORY_RUNTIME_LOCK_ISOLATION_ENABLED=${config.memoryRuntimeLockIsolationEnabled === true ? "1" : "0"}`,
        ...(sharedPaths ? ["--env", `OPENVIKING_PENDING_DIR=${sharedPaths.pendingDirectory}`] : []),
        // Every deployment-owned setting of the plugins the preset
        // mounts. A profile patch cannot reach a preset's rows —
        // DSH reports the target as unmatched on stderr and drops
        // it — so the rows read these with `!!js`, and a name
        // missing here leaves a plugin on its schema default while
        // the deployment believes it configured one.
        ...Object.entries(runtimeEnvironment({
          presetSkillsDir: "/opt/evimed/socket/presets/evimed-universal/skills",
          capabilitiesDir: "/opt/evimed/capabilities",
          capabilitySkillsDir: RUNTIME_CAPABILITY_SKILLS_DIR,
          capsuleMethodsDir: capsuleMethodsRuntimeDir,
          extensionProjectionFile: extensionReference ? "/opt/evimed/extensions/projection.json" : "",
          extensionGatewayUrl: extensionReference ? extensionGatewayEndpointUrl(config) : "",
          vcrGatewayUrl: vcrAudienceAllows(config, { id: String(project.userId ?? "") }) ? vcrGatewayProviderUrl(config) : "",
          personalSkillsDir: PERSONAL_SKILLS_RUNTIME_DIR,
          disabledPlatformSkills,
          disabledClientBundles: [...new Set([...disabledClientBundles, ...(config.runtimeAnnotationEnabled === false ? ['annotation'] : []), ...(config.runtimeMermaidEnabled === false ? ['mermaid'] : [])])],
          capsuleGatewayUrl,
          attendanceAuthority: { publicKey: attendancePublicKey, userId: String(project.userId ?? ""), projectId: String(project.id ?? "") },
          revisionGatewayUrl,
          publicSourceGatewayUrl,
          webSearchGatewayUrl,
          pluginConfig,
          disabledToolsFile: `${runtimeDshHome}/${disabledToolsFileName}`,
          // The API owns issuance; the isolated controller owns this argv and
          // deliberately has no signing keys. Both processes name the same
          // fixed files. Bootstrap writes them empty when signing is absent.
          modelGatewayTokenFile: `${runtimeDshHome}/${modelGatewayTokenFileName}`,
          workloadTokenFile: `${runtimeDshHome}/${evimedWorkloadTokenFileName}`,
          bundleVersion: String(config.socketBundleVersion ?? ""),
          // Derived once, out here, from the same definitions the preset row
          // reads inside the container. A compaction knob that is not on this
          // list does nothing and says nothing.
          compaction: compactionRuntimeEnv(runtimeCompactionSettings(config)),
          // The socket plugins this deployment runs without; every switch is
          // sent either way (`SOCKET_PLUGIN_SWITCHES`).
          disabledPlugins: config.runtimeDisabledSocketPlugins ?? [],
          loopxEnabled: config.loopxEnabled !== false && !isDataAnalysisProject(project),
          geoSkills: geoSkills === true,
          // The kernel clock's zone for a turn that carries no browser zone.
          timeZone: config.runtimeTimeZone,
          // `retainTokens` is a port-level option with no row to read it, so it
          // never crosses the boundary. Sending it would put a name on the
          // container's env that nothing reads, which is the same defect as a
          // row reading a name nobody sends, pointing the other way.
          flags: {
            hosted: Boolean(config.production || config.runtimeUiProxyEnabled),
            // Same two settings as `dshProfileInput`; see there.
            askUser: Boolean(config.runtimeAskUserEnabled),
            memorySearchHint: config.memorySearchHintEnabled === true,
      memoryForgetToolHint: config.memoryForgetToolHintEnabled === true,
      memoryPersonMerge: config.memoryPersonMergeEnabled === true,
      memoryForgetTargets: config.memoryForgetTargetsEnabled === true,
            memoryStandingInstructions: config.memoryStandingInstructionsEnabled === true,
            askUserMode: config.runtimeAskUserMode === 'timed' ? 'timed' : 'attended',
      scheduleNewSessionIntervalSeconds: config.scheduleNewSessionIntervalSeconds,
            review: Boolean(config.runtimeReviewEnabled),
            capsule: Boolean(capsuleGatewayUrl),
            operator: Array.isArray(config.operatorUsers) && config.operatorUsers.includes(String(project.userId ?? "")),
            requiredEnforcement: /** @type {'full'|'partial'} */ (config.runtimeSandboxEnforcement),
          },
          limits: {
            maxConsecutiveJobWakes: config.runtimeMaxConsecutiveJobWakes,
            deliveryAttemptLimit: config.deliveryAttemptLimit,
            maxChildrenTotal: config.maxChildrenTotal,
            maxConcurrentChildren: config.maxConcurrentChildren,
            childMaxMs: config.runtimeChildMaxMs,
            maxSteps: config.runMaxSteps,
            maxTokens: config.runMaxTokens,
            evidenceStaleMinutes: config.evidenceStaleMinutes,
            screeningBatchSize: config.screeningBatchSize,
          },
        }))
          .flatMap(([key, value]) => ["--env", `${key}=${value}`]),
        extensionImageId ?? (personalReference ? personalSkillImageId : config.runtimeContainerImage),
        "open-science-dsh-serve",
      ],
      cwd: project.workspaceDir,
      env: process.env,
      proxyWorkspaceDir: "/workspace",
      // The other half of the `--env` above, for the profile patch (`dshProfileInput` reads the plan).
      memoryGatewayUrl,
      contextGeneration,
      attendancePublicKey,
      geoSkills: geoSkills === true,
      runtimeUrl: `http://${RUNTIME_AUTHORITY}`,
      socketPath,
      socketTrustRoot: isolatedControlMount || sharedPaths ? config.dataDir : project.rootDir,
      xdgConfigDir,
      // Host path for `/runtime/dsh-home` (see `runtimeDshHome`): the control
      // plane writes the generated profile patch and credentials file here,
      // host-side, before the container ever starts.
      dshHomeDir: path.join(runtimeRoot, "dsh-home"),
      searchTopics,
      // The count this argv was built from, so `dshProfileInput` derives the
      // other half of the deployment -- the directory the profile names -- from
      // the same number that decided whether anything is mounted at all.
      capsuleMethodCount,
      capsuleMethodsLive,
      readOnlyViews,
      runtimeDirs: [
        runtimeRoot,
        controlDir,
        xdgConfigDir,
        path.join(runtimeRoot, "xdg-data"),
        path.join(runtimeRoot, "xdg-cache"),
        path.join(runtimeRoot, "xdg-state"),
        path.join(runtimeRoot, "home"),
        path.join(runtimeRoot, "dsh-home"),
        path.join(runtimeRoot, "tmp"),
        ...(sharedPaths ? [sharedPaths.pendingHostDirectory] : []),
      ],
    };
  }

  // Every other sandbox mode is refused, `host` included.
  //
  // The kernel's EviMed composition — the `evimed-universal` preset, the
  // research MCP, the capability trees — is baked into the runtime image at
  // `/opt/evimed`, and the generated profile patch names those paths. A kernel
  // started from a host binary finds none of them: it boots, serves, answers
  // its own health probe and can satisfy nothing a real run needs, which is a
  // failure that looks exactly like nothing having happened. The previous
  // kernel had a host mode and this is where it was built; it is refused by
  // name rather than left as a launch that silently produces an empty runtime.
  throw new HttpError(
    400,
    "invalid_runtime_sandbox",
    "The agent runtime runs only from the runtime image: set OPEN_SCIENCE_RUNTIME_SANDBOX_MODE=docker.",
  );
}

/**
 * `$DSH_HOME` inside a runtime container. It sits on the project's own data
 * volume, so session logs, attachments and plugin storage are backed up,
 * exported and deleted with the project rather than with the container.
 */
/**
 * Fold one process-count sample into a runtime's record, and say whether it is
 * worth reporting.
 *
 * Separated from the cgroup read so the decision can be tested against the real
 * function rather than a copy of it: a test that reimplements the rule proves
 * the test, and this rule exists because three runs died at a ceiling nothing
 * announced.
 *
 * Four fifths — far enough from the ceiling to act on, close enough not to fire
 * on an ordinary run. Reported once per runtime, because the monitor wakes on a
 * fixed cycle and a line per wake buries the ledger in one repeated sentence.
 *
 * @param {Record<string, any>} runtime mutated: `peakPids`, `pidPressureReported`
 * @param {number} current @param {number} limit
 * @returns {boolean} whether this sample should be recorded as pressure
 */
/** Docker's own size grammar, as a number of bytes. `runtimeMemoryLimit` is a
 *  string like "4g" because that is what `docker run --memory` takes, and a
 *  comparison against it needs the number.
 *  @param {unknown} value @returns {number} bytes, or 0 when unreadable */
export function parseByteSize(value) {
  const text = String(value ?? "").trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/.exec(text);
  if (!match) return 0;
  const scale = { "": 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[match[2]] ?? 1;
  const bytes = Number(match[1]) * scale;
  // `Number.isFinite` is the load-bearing half: the pattern puts no bound on
  // digit count, so a long enough literal overflows to Infinity, and an
  // infinite ceiling makes the pressure check silently unreachable — every real
  // reading is below it. `> 0` is belt: the pattern accepts no sign, so a zero
  // already maps to zero. Both kept, and only the first has a case.
  return Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
}

export function recordPidSample(runtime, current, limit) {
  if (!Number.isFinite(current) || !Number.isFinite(limit) || limit <= 0) return false;
  runtime.peakPids = Math.max(Number(runtime.peakPids ?? 0), current);
  if (current * 5 < limit * 4) return false;
  if (runtime.pidPressureReported) return false;
  runtime.pidPressureReported = true;
  return true;
}

export const runtimeDshHome = "/runtime/dsh-home";

/** Where the kernel spills, so the 64 MiB `--tmpfs /tmp` stays a security
 *  bound rather than a capacity one. Both spill writers resolve from
 *  `os.tmpdir()`, so one variable moves both. */
export const runtimeTmpDir = "/runtime/tmp";

/**
 * Where the active capsules' work-style methods are mounted, read-only
 * (defined beside the mount budget, which measures a learned method's card
 * with this path).
 *
 * Under `/runtime` because that is where the runtime's own state already lives,
 * and a container path is a naming choice: the mount decides what is really
 * there. `--mount type=bind,...,readonly` is the only way in, so the run reads
 * its methods and can never write one -- a method the model could edit is a
 * method the user never approved.
 */
export { runtimeCapsuleMethodsDir };

/** Host directory of the container's `/runtime` mount. */
function containerRuntimeRoot(project) {
  return path.join(project.runtimeDir, "container-runtime");
}

/**
 * Host directory the control plane materializes the project's methods into.
 *
 * Beside the container's runtime root, not inside it. Inside it, the same
 * directory would also be reachable at `/runtime/capsule-methods` through the
 * read-write `/runtime` mount, and on a launch that mounts nothing -- a project
 * whose capsules hold no approved method -- nothing would shadow it: the design
 * says read-only and the run would have a writable path to it. Outside that
 * root there is exactly one way in, and it is the read-only bind.
 */
export function capsuleMethodsHostDir(project) {
  return path.join(project.runtimeDir, capsuleMethodsDirName);
}

/**
 * How many methods this project has mounted, read from the directory rather
 * than passed in.
 *
 * The privileged runtime controller builds its own launch plan from a payload
 * whose field list is fixed by `RUNTIME_CONTROLLER_PROTOCOL_VERSION`, so a
 * count carried as an argument would be present on the direct-Docker path and
 * absent on the hosted one -- the deployment that has capsules would be the
 * deployment where they never load, and nothing would say so. The control plane
 * writes this directory before either side builds a plan (it owns the database;
 * the controller does not), exactly as it already writes the profile patch and
 * the credentials both sides rely on.
 *
 * `withFileTypes` reports a symlink as a symlink, so only real directories
 * count.
 *
 * @param {string} directory @returns {number}
 */
function mountedCapsuleMethodCount(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length;
  } catch {
    // No directory is the ordinary case: a project with no capsule has never
    // had one written.
    return 0;
  }
}

/**
 * Whether the methods directory exists as a real directory, however few methods are in it. A link is not one.
 * @param {string} directory @returns {boolean}
 */
function capsuleMethodsDirectoryPresent(directory) {
  try {
    return lstatSync(directory).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The directory the capsule plugin is told to read, from one rule.
 *
 * Two values, not three: the container path when something was materialized,
 * and the empty string when nothing was -- the plugin's schema default and its
 * documented "no capsule is mounted" value. There is no host-path form because
 * there is no host-run form: `buildRuntimeLaunchPlan` refuses every sandbox mode
 * but `docker` by name (`invalid_runtime_sandbox`), so a branch for one would be
 * a branch no launch can reach and a claim that a mode still exists.
 *
 * @param {{ capsuleMethodCount?: number, capsuleMethodsLive?: boolean, capsuleMethodsRuntimeDir?: string }} plan
 * @returns {string}
 */
export function capsuleMethodsRuntimePath(plan) {
  // A remote session keeps its methods where its launcher installs them
  // read-only (`capsuleMethodsRuntimeDir`); a container mounts them here.
  return plan.capsuleMethodCount || plan.capsuleMethodsLive ? (plan.capsuleMethodsRuntimeDir ?? runtimeCapsuleMethodsDir) : "";
}

/** Where a runtime sees the project's knowledge base: inside its workspace,
 *  where the source pipeline has always written it, but read-only. */
export const RUNTIME_KNOWLEDGE_BASE_DIR = `/workspace/${KNOWLEDGE_BASE_DIR}`;

/** Where a runtime sees the library entries that apply to its project (plan §3.2 #4). */
export const RUNTIME_LIBRARY_DIR = "/workspace/library";

// The host directory behind it is `projectLibraryViewDir` (`libraryScope.mjs`), which `libraryService.mjs` writes: a real copy of
// exactly the entries that apply to the project, kept per project under the account's data directory. It is the project's, no
// longer the account's — until 2026-10-28 the whole account folder was mounted, so a document limited to one project would have
// been readable from every other project's workspace.

/** A real directory, not a symlink to one: a mount source the run could have
 *  redirected would be a way out of the project. */
function realDirectory(target) {
  try {
    const stat = lstatSync(target);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * The two read-only views a runtime gets into its workspace, as host paths, or
 * null for a view this launch does not mount.
 *
 * The knowledge base is the project's source material (plan §3.2 #3, §3.1 #4):
 * a run reads it and cites it, and a run that could rewrite it could make a
 * quotation true after the fact — the verbatim-quote gate reads the same
 * bytes. It is the base project's directory, mounted whenever it exists —
 * also when the active workspace is a sub-directory of the project (since
 * 2026-10-23: a conversation in a sub-workspace reads and cites the same
 * sources, and `runtimeUploadRelativePath` maps an upload into this view the
 * same way).
 *
 * The library is the project's own view of it (`projectLibraryViewDir`), mounted when that directory exists; a launch makes it
 * (`RuntimeManager.ensureLibraryView`), so one made empty is in front of a runtime that is already up when an entry later
 * applies to the project. A launch over a shared, sealed project context
 * (`projectOnly`, a 「循证 GEO」 project's context generation) never gets a library. Both sides of the controller boundary decide from
 * the filesystem, the way the capsule methods mount does, so the privileged
 * controller and the API build the same argv from the same facts.
 *
 * @param {Record<string, any>} config @param {Record<string, any>} project
 * @param {{projectOnly?:boolean}} [options] shared launches cannot add a library
 * @returns {{ knowledgeBase: string | null, library: string | null }}
 */
export function readOnlyWorkspaceViews(config, project, {projectOnly=false} = {}) {
  const knowledgeBase = project.baseDir ? path.join(project.baseDir, KNOWLEDGE_BASE_DIR) : null;
  const library = !projectOnly && config.dataDir && project.userId && project.id ? projectLibraryViewDir(config, project.userId, project.id) : null;
  return {
    knowledgeBase: knowledgeBase && realDirectory(knowledgeBase) ? knowledgeBase : null,
    library: library && realDirectory(library) ? library : null,
  };
}

/** `sockaddr_un.sun_path` is a fixed 108-byte field on Linux, NUL included, so
 *  a socket path at or past that length cannot be connected to. Not a limit
 *  anything reports usefully: the container binds its own short path inside the
 *  mount and comes up healthy — its log even says `dsh web: http://127.0.0.1:
 *  <port>` — while the control plane's connect fails with ENAMETOOLONG inside a
 *  readiness probe whose errors were being discarded. The observable result was
 *  a runtime that starts, serves, and is unreachable.
 *
 *  Volume-backed layouts and long bind paths use a short hashed directory.
 *  Its prefix still depends on where the operator put the data directory. */
const UNIX_SOCKET_PATH_LIMIT = 108;

/** @param {string} socketPath @param {boolean} isolatedControlMount */
function assertConnectableSocketPath(socketPath, isolatedControlMount) {
  const bytes = Buffer.byteLength(socketPath, "utf8") + 1; // the terminating NUL counts
  if (bytes <= UNIX_SOCKET_PATH_LIMIT) return;
  throw new HttpError(
    500,
    "runtime_socket_path_too_long",
    `The runtime control socket path needs ${bytes} bytes and the kernel allows ${UNIX_SOCKET_PATH_LIMIT}. ` +
      (isolatedControlMount
        ? "Shorten OPEN_SCIENCE_DATA_DIR."
        : "Shorten OPEN_SCIENCE_DATA_DIR, or set OPEN_SCIENCE_RUNTIME_DATA_VOLUME, which places the socket in a short hashed directory instead of under the project."),
  );
}

/**
 * The one agent kernel. Named rather than spelled out at each site so that a
 * ledger record, a socket name and an authority cannot drift apart.
 */
export const RUNTIME_KERNEL_NAME = "dsh";
/**
 * Where the image keeps the capability skill bodies delegation injects.
 *
 * Named once because a paired evaluation declares it as part of an arm and
 * readiness reports it, so the two have to be the same string; it was written
 * out twice here and nowhere else, which is how a declared arm and a running
 * deployment come to disagree with nothing able to notice.
 */
export const RUNTIME_CAPABILITY_SKILLS_DIR = "/opt/evimed/capability-skills";
/**
 * The authority the control plane sends as `Host` over the unix transport.
 *
 * There is no real hostname on a unix socket, so this is a label — but it is a
 * label DSH enforces: its `/api` fence refuses any request whose `Host` is
 * neither loopback nor one of the container's declared trusted hosts, and that
 * applies to every request, not only ones carrying browser markers. So the same
 * value has to reach both sides, and it is written once here.
 */
export const RUNTIME_AUTHORITY = `${RUNTIME_KERNEL_NAME}.runtime`;

/**
 * The control socket's file name.
 *
 * It carries the kernel's name so a container restarted after a kernel change
 * cannot be reached through a previous kernel's socket: two kernels speak
 * different protocols, and a stale socket that still accepts connections is a
 * runtime that looks alive and answers nothing the caller understands.
 */
export const RUNTIME_SOCKET_FILE_NAME = `${RUNTIME_KERNEL_NAME}.sock`;

/** The one agent composition. A second one would be a design change (§9.2). */
export const EVIMED_AGENT_PRESET = "evimed-universal";

export function runtimeNetworkUsesHostOrContainer(mode) {
  const value = String(mode ?? "").trim().toLowerCase();
  return value === "host" || value.startsWith("container:");
}

/** TypeScript infers a destructured parameter as exactly the shape its
 *  defaults name, which rejects every other property a caller passes.
 *  @param {any} mode
 *  @param {any} internalNetworkName
 */
export function runtimeNetworkRequiresEgressOptIn(mode, internalNetworkName = "") {
  const value = String(mode ?? "").trim().toLowerCase();
  if (!value || value === "none") return false;
  const internal = String(internalNetworkName ?? "").trim().toLowerCase();
  if (internal && value === internal) return false;
  return true;
}

/**
 * Where a project's runtime runs, behind one interface (plan §3.1 #1).
 *
 * The manager owns a runtime's lifecycle — admission, the ledger rows, the
 * readiness wait, the tokens it activates, the reaper — and asks its provider
 * only for what differs between a container on this host and a session in the
 * cloud: preparing the environment, writing the kernel's bootstrap files,
 * launching the kernel, stopping it, and what to read or clean up around it.
 * `OPEN_SCIENCE_RUNTIME_PROVIDER` picks one; `docker` is the default and what
 * production runs until an operator switches.
 *
 * @typedef {object} RuntimeProvider
 * @property {'docker'|'agentbay'} name
 * @property {(project: Record<string, any>, input: { port: number, pluginConfig: any, capsuleMethodsMounted: number, personalSkillGeneration?: any, extensionGeneration?: any, patientMatchingGeneration?:any, memoryGatewayUrl?: string, geoSkills?: boolean, modelGatewayProfile?: string, contextGeneration?:any }) => Promise<Record<string, any>>} prepare
 *   the launch plan: `sandboxMode`, `runtimeUrl`, `socketPath`, `proxyWorkspaceDir`, `containerName`, …
 * @property {(project: Record<string, any>, plan: Record<string, any>, options: { budgetScope?: any }) => Promise<Record<string, any>>} bootstrap
 *   writes the profile patch, the credentials and the tokens where the kernel reads them
 * @property {(project: Record<string, any>, plan: Record<string, any>, input: { port: number, password: string }) => Promise<any>} launch
 *   starts the kernel; returns the process handle whose `exit` the manager watches
 * @property {(project: Record<string, any>, plan: Record<string, any>, child: any) => Promise<void>} close
 * @property {(project: Record<string, any>, runtime: Record<string, any>) => Promise<boolean>} [confirmGone] whether the provider can
 *   say, from its own state, that this runtime no longer exists: the one fact that settles a close whose answer was lost
 *   (`RuntimeManager.resolveFailedStop`). Absent or false means "not known", never "still there".
 * @property {(project: Record<string, any>, plan: Record<string, any>) => void} afterExit
 * @property {(project: Record<string, any>, runtime: Record<string, any>) => Promise<void>} sampleResources
 * @property {(project: Record<string, any>, state: Record<string, any>) => Promise<{ cleaned: boolean, missing: boolean, failed?: boolean, reason?: string, error?: string | null, reattached?: boolean, skipped?: boolean }>} cleanupOrphan
 * @property {(project: Record<string, any>, runtime: Record<string, any>) => Promise<any>} writeWorkloadToken
 * @property {(project: Record<string, any>) => Promise<void>} [beforeDelivery] brings the host copy up to date before the gate reads it
 * @property {(project: Record<string, any>, relative: string, content: string) => Promise<void>} [mirrorWrite] a control-plane write the running kernel must see
 * @property {(project: Record<string, any>, plan: Record<string, any>) => Promise<void>} [abandon] lets go of what a failed launch prepared outside this process
 * @property {(project: Record<string, any>) => string[]} [acceptedWorkloadTokens] the workload tokens a runtime whose token file is not on this host may present
 * @property {(runtime: Record<string, any>) => boolean} [tolerateTokenRefreshFailure] whether a failed renewal can wait for the next one
 * @property {(project: Record<string, any>) => string | null} [mirrorUploadIdentity] exact active remote identity
 * @property {(project: Record<string, any>, relative: string, content: Buffer) => Promise<any>} [mirrorUploadReceipt] internal verified replica receipt
 * @property {(project: Record<string, any>, relative: string, content: Buffer) => Promise<boolean>} [mirrorUpload] a researcher's upload the running kernel should see now
 * @property {(child: any) => Record<string, any> | null} [describe] what the runtime's own machine reported at start
 * @property {() => Promise<Record<string, any>>} [readiness] the provider's readiness, when it is not the Docker controller's
 * @property {() => Promise<void> | void} [preflight] what the provider cannot start without, checked before anything is written
 */

/**
 * The runtime as a container on this host, started through the runtime
 * controller (or directly, outside production). Today's code, moved here from
 * the manager unchanged in behaviour.
 */
export class DockerRuntimeProvider {
  /** @param {any} manager */
  constructor(manager) {
    this.manager = manager;
    /** @type {'docker'} */
    this.name = "docker";
  }

  get config() { return this.manager.config; }

  /** A daemon that is not there, refused before the launch writes anything. */
  async preflight() {
    if (this.config.runtimeSandboxMode === "docker") {
      await this.manager.assertDockerSupport();
    }
  }

  /** The web process has no Docker socket in a hosted stack. The controller
   * verifies the configured immutable image and rechecks the selected pin at launch.
   * @param {string} imageId */
  async assertPersonalImage(imageId) {
    if (this.manager.runtimeController) {
      if ((await this.manager.inspectRuntimeImage())?.imageId !== imageId) throw new HttpError(503, 'runtime_image_unavailable', 'The pinned personal-skill runtime image is unavailable.');
      return;
    }
    const checked = spawnSync(this.config.runtimeContainerBin, ['image', 'inspect', '--format', '{{.Id}}', imageId],
      { encoding: 'utf8', timeout: 5000, maxBuffer: 65536 });
    if (checked.status !== 0 || checked.stdout.trim() !== imageId) throw new HttpError(503, 'runtime_image_unavailable', 'The pinned personal-skill runtime image is unavailable.');
  }

  /** @param {Record<string, any>} project @param {{ port: number, pluginConfig: any, capsuleMethodsMounted: number, personalSkillGeneration?:any, extensionGeneration?:any, patientMatchingGeneration?:any, memoryGatewayUrl?: string, geoSkills?: boolean, modelGatewayProfile?: string, contextGeneration?:any }} input */
  async prepare(project, { port, pluginConfig, capsuleMethodsMounted, personalSkillGeneration = null, extensionGeneration = null, patientMatchingGeneration = null, memoryGatewayUrl = "", geoSkills = false, modelGatewayProfile = "", contextGeneration = null }) {
    const manager = this.manager;
    if (contextGeneration) contextGeneration = await verifyContextGeneration(this.config, project, contextGeneration.reference);
    // Before the plan, for the same reason as the capsule methods: the
    // read-only view of the knowledge base is mounted when the directory
    // exists, and a project whose first source arrives while its runtime runs
    // must not find it writable then.
    await manager.ensureKnowledgeBaseDir(project);
    // The same for the project's directory of the library: brought to the entries that apply to it, and made if it is not there, so
    // an entry that later applies reaches a runtime that is already up. A shared context never mounts one.
    if (!contextGeneration) await manager.ensureLibraryView(project);
    if (extensionGeneration) await manager.prepareGeneration(project, extensionGeneration);
    if (patientMatchingGeneration) await manager.preparePatientMatchingGeneration(project, patientMatchingGeneration);
    const personal = personalSkillGeneration?.reference ? await verifyPersonalSkillGeneration(this.config, project, personalSkillGeneration.reference,
      personalSkillGeneration.identity.baseRuntimeImageDigest) : null;
    if (personal) await this.assertPersonalImage(personal.identity.baseRuntimeImageDigest);
    let installedSearchTopicsVersion;
    if (manager.runtimeController && searchTopicsRuntimeEnabled(this.config)) {
      // A lazily pulled image has no local label yet. Launch still handles Docker availability.
      const image = await manager.inspectRuntimeImage().catch(() => null);
      installedSearchTopicsVersion = String(image?.searchTopicsVersion ?? "");
    }
    const plan = buildRuntimeLaunchPlan(this.config, project, port, { pluginConfig, personalSkillGeneration: personal?.reference ?? null,
      personalSkillImageId: personal?.identity.baseRuntimeImageDigest ?? null, disabledPlatformSkills: personal?.platformSkills?.disabled ?? [], disabledClientBundles: personal?.platformSkills?.disabledPlugins ?? [], extensionGeneration: extensionGeneration?.reference ?? null,
      extensionImageId: extensionGeneration?.identity.baseRuntimeImageDigest ?? null, patientMatchingGeneration, memoryGatewayUrl, geoSkills, modelGatewayProfile, contextGeneration,
      installedSearchTopicsVersion });
    plan.personalSkillGeneration = personal ? { ...personalSkillGeneration, platformSkills: personal.platformSkills } : personalSkillGeneration;
    plan.extensionGeneration = extensionGeneration;
    plan.patientMatchingGeneration = patientMatchingGeneration;
    plan.pluginConfig = pluginConfig;
    if (plan.releaseProvenance) await manager.recordUnverifiedRelease(project, plan.releaseProvenance);
    await Promise.all(plan.runtimeDirs.map((dir) => fs.mkdir(dir, { recursive: true, mode: 0o700 })));
    let socketStat = null;
    if (plan.socketPath) {
      await assertNoSymlinkPath(plan.socketTrustRoot ?? project.rootDir, path.dirname(plan.socketPath));
      socketStat = await fs.lstat(plan.socketPath).catch((error) => {
        if (error?.code === "ENOENT") return null;
        throw error;
      });
      if (socketStat?.isSymbolicLink()) {
        throw new HttpError(403, "runtime_socket_symlink", "Runtime sockets must not be symbolic links.");
      }
    }
    if (plan.sandboxMode === "docker") {
      const cleanup = await manager.cleanupDocker(plan, project);
      if (cleanup.cleaned) {
        await appendRuntimeEvent(project, "cleaned_orphan", {
          kind: RUNTIME_KERNEL_NAME,
          sandboxMode: plan.sandboxMode,
          containerName: plan.containerName,
        }, this.config);
      } else if (cleanup.failed) {
        await appendRuntimeEvent(project, "cleanup_failed", {
          kind: RUNTIME_KERNEL_NAME,
          sandboxMode: plan.sandboxMode,
          containerName: plan.containerName,
          error: cleanup.error,
        }, this.config);
        await recordRuntimeState(project, "failed", {
          running: false,
          kind: RUNTIME_KERNEL_NAME,
          startedAt: null,
          pid: null,
          exitedAt: null,
          sandboxMode: plan.sandboxMode,
          networkMode: this.config.runtimeNetworkMode,
          containerName: plan.containerName ?? null,
          skillsCopied: 0,
          agentSkillsCopied: 0,
          agentsGenerated: 0,
          capsuleMethodsMounted,
          error: "runtime_cleanup_failed",
        });
        throw new HttpError(502, "runtime_cleanup_failed", "Runtime container cleanup failed before startup.");
      }
    }
    if (plan.socketPath && socketStat) await fs.rm(plan.socketPath, { force: true });
    return plan;
  }

  /** The kernel's bootstrap files, written host-side into the directory the
   *  container mounts as `$DSH_HOME` before it starts. */
  bootstrap(project, plan, { budgetScope = null } = {}) {
    return syncRuntimeDshProfile(this.config, plan.contextGeneration ? {...project, rootDir:this.config.dataDir} : project, plan, { budgetScope });
  }

  async launch(project, plan, { port, password }) {
    const manager = this.manager;
    let child;
    if (plan.sandboxMode === "docker" && manager.runtimeController) {
      const started = await manager.runtimeController.startRuntime(
        project,
        port,
        password,
        capsuleGatewayProviderUrl(this.config),
        revisionGatewayProviderUrl(this.config),
        publicSourceGatewayProviderUrl(this.config),
        plan.pluginConfig,
        plan.personalSkillGeneration?.reference ?? null,
        plan.extensionGeneration?.reference ?? null,
        String(plan.memoryGatewayUrl ?? ""),
        plan.geoSkills === true,
        plan.modelGatewayProfile,
        plan.contextGeneration?.reference ?? null,
        String(plan.attendancePublicKey ?? ""),
        plan.patientMatchingGeneration?.reference ?? null,
        webSearchGatewayProviderUrl(this.config),
      );
      // An optional part of the start the controller left out and said so (`degraded: [{ feature, code }]`, protocol 16): the runtime
      // runs without it, and the run is told (`runtimeStartDegraded`).
      plan.degraded = Array.isArray(started?.degraded)
        ? started.degraded.filter((/** @type {any} */ item) => typeof item?.feature === "string").map((/** @type {any} */ item) => ({ feature: item.feature, code: typeof item.code === "string" ? item.code : null }))
        : [];
      child = new RemoteRuntimeProcess(
        manager.runtimeController,
        project,
        this.config.runtimeControllerPollMs,
      );
    } else {
      child = spawn(plan.command, plan.args, {
        cwd: plan.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: plan.env,
      });
      // The unsandboxed path needs the same last words as the controller path,
      // and gets them the same way: a small tail, both streams, read by
      // `runtimeExitDiagnosis`. Piping rather than ignoring also means a
      // runtime that writes faster than anyone reads no longer blocks — these
      // handlers drain it.
      const local = /** @type {any} */ (child);
      local.exitOutput = "";
      const collect = (chunk) => {
        local.exitOutput = appendTailOutput(local.exitOutput, chunk, RUNTIME_EXIT_OUTPUT_BYTES);
      };
      child.stdout?.on("data", collect);
      child.stderr?.on("data", collect);
    }
    return child;
  }

  async close(project, plan, child) {
    if (plan.sandboxMode === "docker" && this.manager.runtimeController) {
      await /** @type {any} */ (child).stop();
    } else {
      if (plan.sandboxMode === "docker") await cleanupDockerContainer(plan);
      await terminateChild(child);
    }
    if (plan.socketPath) await fs.rm(plan.socketPath, { force: true }).catch(() => {});
  }

  /** The controller no longer sees this project's container. A controller that cannot be asked, or a host that runs Docker
   *  directly (whose `close()` does not throw on a container it could not remove), says nothing. */
  async confirmGone(project) {
    if (!this.manager.runtimeController) return false;
    try {
      return (await this.manager.runtimeController.runtimeStatus(project))?.state === "missing";
    } catch {
      return false;
    }
  }

  /** Removed here, after the exit record has been written. `close()` cleans up
   *  when the manager stops a runtime, but a container that dies on its own
   *  never reaches it — that was `--rm`'s job, and `--rm` is what deleted the
   *  evidence before anyone could read it. The order is the whole point: ask,
   *  then remove. */
  afterExit(project, plan) {
    if (plan.sandboxMode === "docker" && !this.manager.runtimeController) {
      void cleanupDockerContainer(plan).catch(() => {
        // isolated: a container that cannot be removed is a leak worth a
        // metric, not a reason to fail a run that has already ended.
      });
    }
  }

  sampleResources(project) {
    return this.manager.sampleDockerResources(project);
  }

  /** One stale container, named by the state a previous control plane left. */
  async cleanupOrphan(project, state) {
    if (state.sandboxMode !== "docker" || typeof state.containerName !== "string" || !state.containerName) {
      return { cleaned: false, missing: false, failed: false, reason: "not_docker", skipped: true };
    }
    const plan = {
      command: this.config.runtimeContainerBin,
      containerName: state.containerName,
      cwd: project.workspaceDir,
      env: process.env,
    };
    return this.manager.cleanupDocker(plan, project);
  }

  /** Docker's token lives in a host file the container mounts: rewritten in
   *  place, which is the whole renewal (`refreshEviMedWorkloadToken`). */
  writeWorkloadToken(project, runtime) {
    return this.manager.workloadTokenWriter(this.config, runtime.contextGeneration ? {...project, rootDir:this.config.dataDir} : project, runtime.workloadTokenFile);
  }
}

/**
 * The provider a configuration names.
 * @param {any} manager
 * @param {{ agentbay?: (manager: any) => RuntimeProvider }} [factories]
 * @returns {RuntimeProvider}
 */
export function createRuntimeProvider(manager, { agentbay = null } = {}) {
  const name = String(manager.config.runtimeProvider ?? "docker");
  if (name === "agentbay") {
    if (!agentbay) throw new HttpError(503, "runtime_provider_unavailable", "The AgentBay runtime provider is not available in this build.");
    return agentbay(manager);
  }
  return new DockerRuntimeProvider(manager);
}

export class RuntimeManager {
  /** @type {any} */ #assessmentAuthority;
  constructor(config, {
    assessmentAuthority = null,
    agentRegistry = null,
    workloadTokenWriter = refreshEviMedWorkloadToken,
    setWorkloadTimer = setTimeout,
    clearWorkloadTimer = clearTimeout,
    onRuntimeStop = async () => {},
    onRuntimeStopping = async () => {},
    onSessionAbort = async () => {},
    readPromptStop = null,
    onRuntimeStart = () => {},
    hasRunningRuns = async () => false,
    runtimeCreationMutation = async operation => operation(),
    agentbayClient = null,
  } = {}) {
    assertExtensionAssessmentAuthority(assessmentAuthority);this.#assessmentAuthority=assessmentAuthority;
    this.config = config;
    if (config?.runtimeCallTimeoutMs !== undefined) configureRuntimeCallDeadline(config.runtimeCallTimeoutMs);
    /** @type {any} */ this.sourceDeletion = null;
    this.sourceMaintenance = new Set();
    this.runtimeCreationMutation = runtimeCreationMutation;
    /** @type {any} */ this.pluginService = null;
    /** @type {any} Server-owned database for the short per-session prompt fence. */ this.promptAdmissionDatabase=null;
    /** @type {any} Immutable personal methods, assigned only by the composition root. */
    this.personalSkillGenerations = null;
    /** @type {any} */ this.rebasePersonalComposite = null;
    /** What an optional part of a start could not do, counted by code (principle 15), and the last one per project. */
    /** @type {Map<string, number>} */ this.startFindingCounts = new Map();
    /** @type {Map<string, { code: string, cause: string|null, at: number }>} */ this.lastStartFindings = new Map();
    /** @type {any} */ this.markPersonalCompositeEffective = null;
    this.personalSkillOverrides = new Map();
    /** @type {any} Cold selection reauthorizes current account/project/config state in the composition root. */
    this.extensionGenerationResolver = null;
    this.patientMatchingGenerationResolver = null;
    this.patientMatchingGenerationOverrides = new Map();
    this.extensionGenerationOverrides = new Map();
    /** Deployment-owned descriptor tuples; no development artifact defaults. */
    this.extensionArtifacts = new Map();
    this.extensionNativeBundles = new Map();
    /**
     * The account's memory capsules — the seam this manager reads a project's
     * approved work-style methods through.
     *
     * The composition root must assign it: `server.mjs` builds the
     * `CapsuleService` and owns the product database, and this class must not
     * reach for either. One line, beside the plugin service it already writes:
     * `runtimeManager.capsuleService = capsuleService;`. Nothing else in this
     * file sets it, so an unassigned field is a deployment whose capsules are
     * never mounted — which is why `startKernel` records the mounted count on
     * the runtime ledger row rather than leaving that state invisible.
     *
     * Null is a supported value, not a bug: a deployment without a product
     * database has no capsules, and a runtime there starts with no methods
     * mounted instead of failing to start.
     *
     * @type {any}
     */
    this.capsuleService = null;
    /** @type {any} Persistent policy/selection/receipt dependencies, assigned by the composition root. */
    this.contextPolicies = null;
    /** @type {any} */ this.contextItems = null;
    /** @type {any} */ this.contextDocuments = null;
    this.contextSharedProjects = new Set();
    this.contextRefreshes = new Map();
    /** Whether a control-plane project is a 「循证 GEO」 project (`GeoStore.projectByControlProject`): decides whether its runtime
     *  mounts the GEO method pack; assigned by the composition root, null where the module is off.
     *  @type {((userId: string, projectId: string) => Promise<boolean>) | null} */
    this.geoProjectOf = null;
    /** @type {any} the learning ledger, assigned by the composition root beside `capsuleService` */
    this.learningService = null;
    /** How close a method is to a question (`methodSimilarity.mjs`), which the mount ranks the library by; assigned by the composition root. @type {{ nearest: Function, pairs: Function } | null} */
    this.methodSimilarity = null;
    /** The personal library's per-project directories (`LibraryService.ensureProjectView`), assigned by the composition root; a launch asks for its project's. @type {{ ensure: (userId: string, projectId: string) => Promise<unknown> } | null} */
    this.libraryViews = null;
    /** @type {any} the learning loop's counters (`learningMetrics.mjs`), assigned beside `learningService` */
    this.learningMetrics = null;
    /**
     * The researcher's 「记忆」 switches as `memoryPausedFor` reads them —
     * `(userId, projectId, sessionId | null) => Promise<{ learning, recall, trial }>` —
     * assigned beside `capsuleService` by the composition root, which owns the research-memory
     * store. What a run is handed out of the capsules (the resident profile) and what a launch
     * mounts (the learned and capsule method cards) is recalled memory too, and the memory page
     * promises 「本项目不使用记忆」 over all of it (2026-10-10 review M-1, L-5). Null is a
     * supported value: a deployment without the store has nothing to pause.
     * @type {((userId: string, projectId: string, sessionId: string | null) => Promise<{ learning: boolean, recall: boolean, trial: boolean }>) | null}
     */
    this.memoryPause = null;
    /** What the mounted-method byte budget did across launches
     *  (`open_science_mounted_method_*`): launches, bytes it spent on what the
     *  methods put in front of the model, and methods it left out. */
    this.methodMounts = { launches: 0, promptBytes: 0, leftOut: 0, refreshes: 0, refreshFailures: 0 };
    /** The rewrites of a live runtime's methods in flight, by project key: two at once would write one directory twice. */
    this.methodRefreshes = new Map();
    /**
     * What the control plane gave each conversation when its first prompt arrived (`refreshCapsuleMethods`): the learned methods, by
     * id, name, mounted digest and why. The run ledger's receipt for a conversation that planned and delegated nothing, which leaves no
     * run-state file the control plane can scope to its turn. Bounded: only a conversation still being prompted needs one.
     * The platform's official methods it was offered, and the ones the person's own methods kept out of its mount, ride beside them (`official`,
     * `officialLeftOut`: the receipt of the tier, `selectOfficialMethods`).
     * @type {Map<string, { offeredAt: number, learned: {id: string, name: string, digest: string, reason: string}[], official: {id: string, name: string, digest: string}[], officialLeftOut: any[] }>}
     */
    this.sessionMethods = new Map();
    /** Launches that went ahead although the deployment disagrees with its
     *  release manifest (`open_science_runtime_release_unverified_launches_total`),
     *  by the finding's code. The launch is never refused for it; readiness is
     *  what fails (`buildRuntimeLaunchPlan`). */
    this.unverifiedReleaseLaunches = new Map();
    /** The runtime controller's own report on its release manifest from the
     *  last health call (`{ ok, code? }`), or null before one / without a
     *  controller. Read by `readinessRuntime`; it decides nothing else. */
    this.controllerReleaseManifest = null;
    this.controllerHostCapacity = null;
    this.pluginOverrides = new Map();
    this.agentRegistry = agentRegistry;
    this.runtimeControllerMode = config.runtimeControllerMode ?? "direct";
    // The privileged Docker controller exists only for the Docker provider: an
    // AgentBay deployment has no container on this host to control.
    this.runtimeController = this.runtimeControllerMode === "socket" && String(config.runtimeProvider ?? "docker") === "docker"
      ? new RuntimeControllerClient(config)
      : null;
    /** @type {RuntimeProvider} */
    this.provider = createRuntimeProvider(this, {
      agentbay: (manager) => new AgentBayRuntimeProvider(manager, { client: agentbayClient ?? createAgentBayClient(config) }),
    });
    this.runtimes = new Map();
    /** Whole session reads kept for the next read to resume from (`sessionTranscript`, E8-26). @type {Map<string, ReturnType<typeof keptTranscriptRead>>} */
    this.transcriptReads = new Map();
    /** How the session reads were served: whole walks, resumed walks, unchanged heads (no page read). */
    this.transcriptReadStats = { whole: 0, incremental: 0, unchanged: 0 };
    this.runtimeStops = new Map();
    /**
     * Runtimes whose provider close was not confirmed, by project key. The
     * entry is the project's slot and its refusal (`runtime_cleanup_required`)
     * until the close is confirmed, and it settles itself: a start retries the
     * close (`settleFailedStop`) and a timer retries it with a growing pause
     * (`reconcileFailedStops`), each first asking the provider whether the
     * runtime is already gone. Until 2026-10-07 nothing did, and the entry —
     * kept in memory only — stood until the process restarted: six hours of
     * 503 for one project, from one proxy request that died ten seconds
     * before the close that failed.
     *
     * `attempts` counts failed closes including the first; `nextAt` is when the
     * timer tries again; `cause` is what the last close threw, one line.
     * @type {Map<string, { runtime: any, project: any, generation: string | null, failedAt: number, attempts: number, lastAttemptAt: number, nextAt: number, cause: string }>}
     */
    this.failedRuntimeStops = new Map();
    /** Retries of those closes in flight, by project key: a conversation opens with about thirty requests, and they share one. */
    this.cleanupRetries = new Map();
    /** What the retries came to (`open_science_runtime_cleanup_retries_total`). */
    this.cleanupRetryStats = { recovered: 0, failed: 0, confirmedGone: 0 };
    // Which learned methods the last launch of each project mounted, by project key.
    this.lastMountedLearnedMethods = new Map();
    // And which capsule methods, by project key: what the conversation panel
    // lists as mounted, instead of selecting every capsule again per read.
    this.lastMountedCapsuleMethods = new Map();
    this.starts = new Map();
    // Read-only controller probes are safe to abandon on account deletion. A launch or cleanup must still
    // settle under its own controller deadline before stop can release the project.
    this.startChecks = new Map();
    /**
     * A kernel between its launch and its registration, by project key: the token file it was given, so the plugins that call a gateway
     * while the kernel boots (the memory plugin's MCP client connects as it is mounted) are not refused as a runtime nobody knows. Measured on
     * 2026-10-27: every start drew two to five 401s (`open_science_workload_token_refusals_total{reason="runtime"}`) before the record existed.
     * @type {Map<string, { workloadTokenFile: string | null }>}
     */
    this.startingWorkloads = new Map();
    /**
     * Accounts whose deletion has begun, by id, with when: no runtime of theirs starts, and one that was starting when the deletion began closes
     * what it made instead of registering it (`retireOwner`). Kept for an hour, longer than any start.
     * @type {Map<string, number>}
     */
    this.retiredOwners = new Map();
    /** Cold callers enroll before policy/database reads; every waiter reauthorizes its own result. */
    this.coldStartAttempts = new Map();
    /** @type {AsyncLocalStorage<{key:string,promise:Promise<any>|null,attempt:any,open:boolean}>} */
    this.runtimeStartScope = new AsyncLocalStorage();
    this.runtimeActivity = new Map();
    this.runtimeQuotaMonitors = new Map();
    this.runtimeQuotaStops = new Map();
    /** Background quota measurements in flight, by project key. */
    this.backgroundQuotaChecks = new Map();
    /** Kernel application files by request suffix, oldest first (see `sharedUiAsset`). */
    this.sharedUiAssets = new Map();
    this.sharedUiAssetBytes = 0;
    this.evimedWorkloadRefreshTimers = new Map();
    this.activeModelGatewayTokens = new Map();
    this.pendingModelGatewayScopes = new Map();
    this.workloadTokenWriter = workloadTokenWriter;
    this.setWorkloadTimer = setWorkloadTimer;
    this.clearWorkloadTimer = clearWorkloadTimer;
    /** @type {(project: any, status: any, errorCode?: string, options?: { by?: 'user' | 'platform' | null, detachedWhileIdle?: boolean }) => any} */
    this.onRuntimeStop = onRuntimeStop;
    /** @type {(project: Record<string, any>, options?: { by?: 'user' | 'platform' | null, event?: string | null, idleOnly?: boolean }) => Promise<void>} */
    this.onRuntimeStopping = onRuntimeStopping;
    /** @type {(project: any, sessionId: any) => any} */
    this.onSessionAbort = onSessionAbort;
    this.readPromptStop=readPromptStop;
    /** @type {(project: any, runtime: any) => any} */
    this.onRuntimeStart = onRuntimeStart;
    /**
     * Whether the run ledger still holds a `running` run of this project.
     * Asked before a runtime yields its slot (`makeRoomFor`): a stop closes
     * such a run as cancelled, and between the kernel going idle and the
     * monitor finishing a run there is a window in which the kernel alone
     * would call a run that just delivered fair game.
     * @type {(project: Record<string, any>) => Promise<boolean>}
     */
    this.hasRunningRuns = hasRunningRuns;
    this.lastOrphanCleanup = null;
    /** Where each pending start is, by project key (`RUNTIME_START_STAGES`). */
    this.startProgress = new Map();
    /** @type {Map<string, Map<symbol, string>>} */
    this.startAdmissionWaits = new Map();
    /** Pending starts an opening has asked for or joined, by project key:
     *  read when that start makes room (`makeRoomFor`), so an opening that
     *  finds a warm-up's start under way still counts as one. */
    this.openingStarts = new Set();
    /** Pending starts a run's dispatch is waiting on (`startWhenRoom`), by project key: the only starts another
     *  researcher's long-idle runtime gives way to while a parked tab still holds it (`makeRoomFor`). */
    this.dispatchStarts = new Set();
    /** Pending starts only a speculative warm-up has asked for, by project
     *  key: `makeRoomFor` retires nothing for them. Any other caller that
     *  joins takes its key out. */
    this.speculativeStarts = new Set();
    /** The last start of each project that was refused, by project key, for
     *  the status the waiting shell polls: `{ code, status, at }`. */
    this.startFailures = new Map();
    /** Background runtimes retired because a researcher's start found the
     *  deployment at its ceiling (`makeRoomFor`): how many, and the last time
     *  (`open_science_runtime_background_yielded_total`). */
    this.backgroundYields = { total: 0, failed: 0, lastAt: /** @type {string | null} */ (null) };
    /** Bounded starts in a researcher's own projects refused for the account's background share (`assertBackgroundShare`). */
    this.backgroundShareRefusals = 0;
    /** Projects whose start found every slot taken and has not started since,
     *  by project key (`noteRoomRefusal`): when it began, when it last asked
     *  and whose it is. */
    this.roomWaits = /** @type {Map<string, { since: number, lastAt: number, audience: "researcher" | "background" }>} */ (new Map());
    /** The waits that ended, by whose they were: how many started and how many
     *  were given up on, the seconds they spent and the longest one
     *  (`open_science_runtime_start_*`). */
    this.roomWaitStats = {
      researcher: { started: 0, gaveUp: 0, seconds: 0, maxSeconds: 0 },
      background: { started: 0, gaveUp: 0, seconds: 0, maxSeconds: 0 },
    };
    /** Workload tokens this process refused, by what the check was doing when it did
     *  (`noteWorkloadTokenRefusal`). */
    this.workloadTokenRefusals = { token: 0, runtime: 0, superseded: 0, unreadable: 0 };
    /** Attendance receipts that could not be written, by where the prompt came from (`open_science_attendance_receipt_write_failures_total`). */
    this.attendanceReceiptWriteFailures = { native: 0, dispatch: 0 };
    /** One read-modify-write of a session's receipts file at a time in this process; a race elsewhere costs one receipt, which fails safe. */
    this.attendanceWrites = new Map();
    /** When each retired background runtime was retired, by project key: what
     *  names a prompt refused behind that stop (`dispatchAdmittedPrompt`) as the
     *  platform's own doing rather than a fault. Dropped when the project's next
     *  runtime comes up, and ignored once it is old (`YIELD_MARK_MS`). */
    this.yieldedRuntimes = new Map();
  }

  /** The runtime provider this deployment runs (`OPEN_SCIENCE_RUNTIME_PROVIDER`). */
  providerName() {
    return String(this.config.runtimeProvider ?? "docker");
  }

  /** @param {Record<string, any>} project @param {string} stage one of `RUNTIME_START_STAGES` */
  noteStartStage(project, stage) {
    this.startProgress.set(this.key(project), { stage, at: Date.now() });
  }

  async withRuntimeStartAdmission(project, operation, waitMs = undefined) {
    const key = this.key(project);
    const ticket = Symbol();
    const began = Date.now();
    let reason = null;
    const endWait = async (error = null) => {
      if (!reason) return;
      const waits = this.startAdmissionWaits.get(key);
      waits?.delete(ticket);
      if (waits?.size === 0) this.startAdmissionWaits.delete(key);
      const observed = reason;
      reason = null;
      await this.recordStartupStep(project, "admission", began, error, { reason: observed });
    };
    try {
      return await this.pluginService.withAdmission(project, async () => {
        await endWait();
        return operation();
      }, {
        waitMs,
        waitForSummaries: this.config.memoryDeferredSummaryRebuildEnabled === true,
        onWait: code => {
          const waits = this.startAdmissionWaits.get(key) ?? new Map();
          waits.set(ticket, code);
          this.startAdmissionWaits.set(key, waits);
          reason = code;
        },
      });
    } catch (error) {
      await endWait(error);
      throw error;
    }
  }

  async recordStartupStep(project, step, began, error = null, fields = {}) {
    const reason = error?.code ?? error?.name;
    const code = error ? (/^[a-z][a-z0-9_.-]{0,63}$/i.test(reason ?? "") ? reason : "runtime_start_step_failed") : null;
    const entry = { step, elapsedMs: Math.max(0, Date.now() - began), code, ...fields };
    process.stderr.write(`runtime startup ${project.userId}/${project.id}: ${JSON.stringify(entry)}\n`);
    await appendRuntimeEvent(project, "startup_step", entry, this.config);
  }

  async observeStartupStep(project, step, startupId, operation) {
    if (!startupId) return operation();
    const began = Date.now();
    let failure = null;
    try { return await operation(); }
    catch (error) { failure = error; throw error; }
    finally { await this.recordStartupStep(project, step, began, failure, { startupId }); }
  }

  /** Observe the exact generation without extending admission, waking a kernel or blocking chat. */
  observeMemoryRegistration(project, runtime, { windowMs = MEMORY_REGISTRATION_WINDOW_MS, pollMs = 5_000 } = {}) {
    const { startupId } = runtime;
    if (!startupId || !runtime.memoryGatewayUrl) return;
    const began = Date.now();
    const key = this.key(project);
    let last = "";
    const check = async () => {
      if (this.runtimes.get(key) !== runtime || runtime.closedByManager || runtime.exitedAt) return;
      /** @type {Record<string, {attempts:number,elapsedMs:number,sinceBridgeMs:number,code:string|null,lastFailure:string|null}>} */
      const steps = {};
      let failure = null;
      let ready = false;
      try {
        const snapshot = await this.callKernel(runtime, project, "evimedPlugins/memoryRegistration", {}, AbortSignal.timeout(3_000));
        if (!snapshot) failure = { code: "memory_bridge_missing" };
        for (const step of MEMORY_REGISTRATION_STEPS) {
          const value = snapshot?.steps?.[step];
          if (!value || ![value.attempts, value.elapsedMs, value.sinceBridgeMs].every(number => Number.isSafeInteger(number) && number >= 0)) continue;
          const diagnostic = code => typeof code === "string" && /^[a-z0-9_.-]{1,64}$/i.test(code) ? code : null;
          steps[step] = { attempts: value.attempts, elapsedMs: value.elapsedMs, sinceBridgeMs: value.sinceBridgeMs,
            code: diagnostic(value.code), lastFailure: diagnostic(value.lastFailure) };
        }
        ready = snapshot?.registered === true && steps.tools_registered?.code === null;
      } catch (error) {
        failure = error;
      }
      if (this.runtimes.get(key) !== runtime || runtime.closedByManager || runtime.exitedAt) return;
      const expired = Date.now() - began >= windowMs;
      const state = ready ? "registered" : expired ? "timed_out" : "waiting";
      const fingerprint = JSON.stringify({ state, steps, code: failure?.code });
      if (last !== fingerprint) {
        last = fingerprint;
        await this.recordStartupStep(project, "memory_registration", began,
          failure ?? (expired && !ready ? { code: "memory_tools_registration_timeout" } : null), { startupId, state, steps });
      }
      if (!ready && !expired) setTimeout(observe, Math.min(pollMs, windowMs - (Date.now() - began))).unref();
    };
    const observe = () => { void this.independentWork(check).catch(() => {}); };
    observe();
  }

  runtimeStartupId(project, { nativeTurn = null, startedAt = null } = {}) {
    const runtime = this.runtimes.get(this.key(project));
    if (nativeTurn && !(Date.parse(startedAt ?? "") >= Date.parse(runtime?.startedAt ?? ""))) return null;
    return runtime?.startupId ?? null;
  }

  usesRuntimeController() {
    return this.runtimeController != null;
  }

  /**
   * Whether the researcher has paused recall for this project — for the whole
   * account, for the project, or (given a conversation) for that conversation
   * as a 「试用一次」 of someone else's capsule. Without `memoryPause` there is no
   * store to pause and the answer is no. A store that cannot be read throws:
   * what to do about that is the caller's (a launch refuses, a profile
   * withholds).
   * @param {Record<string, any>} project @param {string | null} [sessionId]
   * @returns {Promise<boolean>}
   */
  async recallPausedFor(project, sessionId = null) {
    if (typeof this.memoryPause !== "function") return false;
    return (await this.memoryPause(String(project.userId), String(project.id), sessionId))?.recall === true;
  }

  /**
   * The memory gateway's base for this project's runtime, or empty when the deployment has no memory engine to reach. An account's
   * memory is the engine's own: there is no account that is not on it, so the answer is the deployment's (`memoryGatewayProviderUrl`).
   * @param {any} _project @returns {Promise<string>}
   */
  async memoryGatewayUrlFor(_project) {
    return memoryGatewayProviderUrl(this.config);
  }

  /**
   * Whether this project's runtime mounts the GEO method pack: the project is a 「循证 GEO」 project and the module is open
   * to the account that owns it, the same admission the module's tools are given an address on. A lookup that fails reads as
   * no — the pack is 51 skills of instruction text, a capability run without it says so and carries on with its own short
   * method, and a conversation that waits on a store it could do without is the worse outcome.
   * @param {any} project @returns {Promise<boolean>}
   */
  async geoSkillsFor(project) {
    if (typeof this.geoProjectOf !== "function") return false;
    if (!geoAudienceAllows(this.config, { id: String(project.userId ?? "") })) return false;
    try { return (await this.geoProjectOf(String(project.userId), String(project.id))) === true; }
    catch { return false; }
  }

  /**
   * Let go of this account's idle runtimes that were launched with methods mounted, for the projects whose recall the
   * researcher has since paused. The methods are mounted at a launch (`syncCapsuleMethods`) and a live runtime keeps them
   * in its prompt for as long as it lives, so a pause turned on under one would otherwise wait for that runtime's next
   * launch — up to its idle timeout — with the researcher's methods still in every conversation (2026-10-10 review L-5).
   * Only a runtime nothing is using goes (`idleVerdict`: no session mid-turn, no run in the ledger; and no open connection,
   * which `stopIdleRuntime` keeps); the next dispatch starts one that mounts none. A runtime that is working, or tab-held,
   * keeps its mount until it stops. Returns the ids of the projects released.
   * @param {string} userId @returns {Promise<string[]>}
   */
  async releasePausedMethodRuntimes(userId) {
    /** @type {string[]} */
    const released = [];
    for (const runtime of [...this.runtimes.values()]) {
      const project = runtime?.project;
      if (!project || String(project.userId) !== String(userId) || !(Number(runtime.capsuleMethodsMounted) > 0)) continue;
      try {
        if (!(await this.recallPausedFor(project))) continue;
        if (await this.idleVerdict(project) !== "idle") continue;
        if (await this.stopIdleRuntime(project, { event: "memory_paused" })) released.push(String(project.id));
      } catch { /* a runtime that cannot be asked about is left to its idle timer */ }
    }
    return released;
  }

  /** Persistent floor precedes every method/startup read, including owner and unattended starts. */
  async contextPolicyFor(project) {
    const key = this.key(project);
    const policy = this.contextPolicies ? await this.contextPolicies.forProject(project) : null;
    if (!this.contextPolicies && this.contextDocuments?.list) {
      for (const deleted of [false,true]) {
        const saved = await this.contextDocuments.list(project.userId,'geo-plan-context',{projectId:project.id,filter:{recordType:'geo-native-context-policy'},fields:{recordType:true},limit:1,deleted});
        if (saved.items.length) this.contextSharedProjects.add(key);
      }
    }
    if (policy?.kind === 'geo-project') {
      if (policy.ownerId !== project.userId || policy.controlProjectId !== project.id || !policy.namespace?.id) throw new HttpError(409, 'runtime_context_unverified', 'The shared context policy is invalid.');
      this.contextSharedProjects.add(key); return policy;
    }
    if (policy?.kind !== 'owned' && (this.contextSharedProjects.has(key) || this.runtimes.get(key)?.contextGeneration
      || await this.geoProjectOf?.(String(project.userId), String(project.id)))) throw new HttpError(409, 'runtime_context_unverified', 'The persistent shared context policy is unavailable.');
    // An owned verdict of the policy resolver is authoritative: a GEO project whose last member left is its owner's again
    // (owner ruling 2026-10-25). A runtime launched with the shared context is replaced once idle (`ensureContextPolicyGeneration`).
    this.contextSharedProjects.delete(key);
    return policy ?? {kind:'owned',ownerId:project.userId,controlProjectId:project.id};
  }

  /**
   * The learned-method library's experiment switches as the mount reads them (`materializeCapsuleMethods`), each off by default so the
   * same commit runs with and without it (plan 2026-11-04 §5.4).
   * @returns {{ pyramid: boolean, minSimilarity: number, officialRelevance: boolean, officialInLoop: boolean, cardEvidence: boolean, taskOutcomes: boolean, skipPendingRetirements: boolean }}
   */
  methodSelectionSwitches() {
    return {
      pyramid: this.config?.methodPyramidEnabled === true,
      minSimilarity: Number(this.config?.methodMountMinSimilarity ?? 0) || 0,
      officialRelevance: this.config?.methodOfficialRelevanceEnabled === true,
      officialInLoop: this.config?.methodOfficialInLoopEnabled === true,
      taskOutcomes: this.config?.methodTaskOutcomesEnabled === true,
      cardEvidence: this.config?.methodCardEvidenceEnabled === true,
      skipPendingRetirements: this.config?.methodPendingRetirementMountEnabled === true,
    };
  }

  async prepareSharedContext(project, policy) {
    const paused = await this.recallPausedFor(project);
    return prepareContextGeneration(this.config, project, policy, (directory, trustRoot) => materializeCapsuleMethods({
      capsules:paused ? null : this.capsuleService, learning:paused ? null : this.learningService,
      learnedFamily:learnedMethodFamilyForRuntime({projectId:String(project.id),boundedRunId:this.boundedRuntimeScope(project)?.runId ?? null}),
      contextPolicy:policy,contextItems:this.contextItems,project:{...project,rootDir:trustRoot},directory,keepDirectory:true,
      // Shared mounts deliberately have no global keep and no actor/session-dependent ranking.
      maxPromptBytes:this.config.mountedMethodPromptBytes,
      methodSelection:this.methodSelectionSwitches(),
    }));
  }

  async assertSharedDesired(project, generation) {
    const policy = await this.contextPolicyFor(project);
    await verifyContextGeneration(this.config,project,generation.reference,policy);
    const desired = await this.prepareSharedContext(project,policy);
    if (desired.digest !== generation.digest) throw new HttpError(409,'runtime_context_unverified','Shared context authority changed before forwarding.');
  }

  /** Called under shared prompt admission: validation only, never an exclusive-lock upgrade or a steer exception. */
  async assertContextPolicyGeneration(project, _request = {}) {
    try {
      const policy = await this.contextPolicyFor(project);
      if (policy.kind !== 'geo-project') return null;
      const runtime = this.runtimes.get(this.key(project)), receipt = runtime?.contextLaunchReceipt;
      if (!runtime?.contextGeneration || !receipt || receipt.generation !== this.runtimeGeneration(project)
        || receipt.digest !== runtime.contextGeneration.digest || receipt.policy.policyRef !== policy.referenceId
        || canonicalJson(receipt.policy) !== canonicalJson(contextPolicyIdentity(policy))) throw new HttpError(409,'runtime_context_unverified','The runtime has no current shared context launch proof.');
      const durable = await this.historicalContextReceipt(project,receipt.referenceId);
      if (!durable || canonicalJson(durable)!==canonicalJson(receipt)) throw new HttpError(409,'runtime_context_unverified','The successful context receipt is unavailable or changed.');
      await this.assertSharedDesired(project,runtime.contextGeneration);
      if (this.runtimes.get(this.key(project)) !== runtime) throw new HttpError(409,'runtime_context_unverified','The runtime changed during context verification.');
      return structuredClone(receipt);
    } catch (error) { error.definitivelyRejected = true; throw error; }
  }

  /** Fresh proof for accepted-input producers; a runtime epoch alone is insufficient. */
  async launchedContextReceipt(project) { return this.assertContextPolicyGeneration(project); }

  /** Historical consumption proves the successfully launched bytes, not today's authority. */
  async historicalContextReceipt(project, referenceId) {
    if (!/^gcr_[a-f0-9]{64}$/.test(referenceId) || !this.contextDocuments) return null;
    const row = await this.contextDocuments.get(project.userId,'geo-plan-context',referenceId);
    const receipt = row?.payload;
    if (row?.projectId !== project.id || receipt?.recordType !== 'geo-runtime-context-launch' || receipt.version !== 1
      || receipt.referenceId !== referenceId || receipt.policy?.ownerId !== project.userId || receipt.policy.controlProjectId !== project.id
      || receipt.state !== 'launched' || typeof receipt.generation !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.digest)) return null;
    const {referenceId: _ignored, ...identity} = receipt;
    if (`gcr_${createHash('sha256').update(canonicalJson(identity)).digest('hex')}` !== referenceId) return null;
    return structuredClone(receipt);
  }

  assertStartupRunning(runtime) {
    if(runtime.spawnError)throw new HttpError(502,'runtime_spawn_failed','The runtime failed before startup completed.');
    if(runtime.exitedAt||runtime.closedByManager||runtime.child?.exitCode!=null||runtime.child?.signalCode!=null)
      throw new HttpError(502,'runtime_exited','The runtime exited before startup completed.');
  }

  async recordContextLaunch(project, runtime, plan, generation, remediation) {
    if (!this.contextDocuments || !runtime.modelGatewayTokenJti) throw new HttpError(409,'runtime_context_unverified','Durable shared launch proof is unavailable.');
    const database=this.contextDocuments.database;
    if(!database?.transaction||!database?.withTransactionClient)throw new HttpError(409,'runtime_context_unverified','Transactional shared launch proof is unavailable.');
    this.assertStartupRunning(runtime);
    const mounts = [];
    for (let index=0;index<plan.args.length;index+=1) if(plan.args[index]==='--mount') mounts.push(plan.args[index+1]);
    const identity = {recordType:'geo-runtime-context-launch',version:1,state:'launched',generation:runtime.modelGatewayTokenJti,
      digest:generation.digest,policy:structuredClone(generation.manifest.policy),reference:structuredClone(generation.reference),
      contextDirectory:generation.directory,contextFiles:structuredClone(generation.manifest.files),items:structuredClone(generation.manifest.identities),
      pendingDirectory:generation.pendingDirectory,pendingHostDirectory:generation.pendingHostDirectory,stateDirectory:generation.stateDirectory,
      mounts,remediation,
      restrictions:{personalSkills:"excluded-until-shared-byte-authorization",personalExtensions:"excluded-until-shared-byte-authorization"},
      previousState:{directory:containerRuntimeRoot(project),action:'retained-outside-runtime',historicalTargets:'exact-target-refusal-without-migration-proof'}};
    const referenceId=`gcr_${createHash('sha256').update(canonicalJson(identity)).digest('hex')}`;
    const receipt={...identity,referenceId};
    await database.transaction(client=>database.withTransactionClient(client,async()=>{
      this.assertStartupRunning(runtime);
      await this.contextDocuments.put(project.userId,'geo-plan-context',referenceId,receipt,{projectId:project.id,expectedRevision:0,transactionClient:client});
      // An exit observed while the database write was pending rolls back the
      // new proof. Previously successful launch history is never rewritten.
      this.assertStartupRunning(runtime);
    }));
    return receipt;
  }

  /** An enclosing admission/transaction owns its client and locks until return.
   * It may validate context but cannot detach for an exclusive replacement. */
  contextTransactionHeld(project) {
    const admission = this.pluginService?.admission?.getStore?.();
    return Boolean(admission?.open && admission.projectKey === `${project.userId}:${project.id}`)
      || Boolean(this.pluginService?.database?.transactionScope?.());
  }

  /** Prepare before admission. Only the existing exclusive plugin fence may replace an idle generation. */
  async ensureContextPolicyGeneration(project) {
    // Check before joining an outside refresh: its exclusive fence could itself
    // be waiting for the transaction this caller still owns.
    if (this.contextTransactionHeld(project)) {
      await this.assertContextPolicyGeneration(project); return {adopted:false};
    }
    const key=this.key(project), previous=this.contextRefreshes.get(key) ?? Promise.resolve();
    const task=previous.catch(()=>{}).then(async()=>{
      const policy=await this.contextPolicyFor(project);
      if(!this.runtimes.has(key)) return {adopted:false};
      // A runtime launched with a shared context in a project that is its owner's again carries no one else's context: work
      // in it goes on, and it is replaced by an owned launch at an idle moment.
      const returned=policy.kind!=='geo-project';
      if(returned && !this.runtimes.get(key)?.contextGeneration) return {adopted:false};
      const desired=returned ? null : await this.prepareSharedContext(project,policy), runtime=this.runtimes.get(key);
      if(desired && runtime?.contextLaunchReceipt && runtime.contextGeneration?.digest===desired.digest
        && runtime.contextLaunchReceipt.generation===this.runtimeGeneration(project)) {
        await verifyContextGeneration(this.config,project,runtime.contextGeneration.reference,policy); return {adopted:false};
      }
      const refresh=async()=>{
        if(this.runtimes.get(key)!==runtime || this.starts.has(key) || this.runtimeStops.has(key) || this.boundedRuntimeScope(project)
          || await this.idleVerdict(project)!=='idle' || await this.pluginRuntimeBusy(project)
          || this.pluginService && await this.pluginService.hasPendingPrompts(project)) return {adopted:false,pending:true};
        const guard=async()=>this.runtimes.get(key)===runtime && await this.idleVerdict(project)==='idle'
          && (!this.pluginService || !await this.pluginService.hasPendingPrompts(project));
        let replaced=false;
        await this.startAdmitted(project,{replaceRuntime:async()=>{
          // Reauthorize after taking the fence and again in startKernel, before startup reads.
          if(!sameContextPolicy(policy,await this.contextPolicyFor(project))) return false;
          replaced=await this.stopIdleRuntime(project,{event:'shared_context_updated',evenIfConnected:true,guard});return replaced;
        }});
        return replaced?{adopted:true}:{adopted:false,pending:true};
      };
      if(!this.pluginService) {
        if(returned) return {adopted:false};
        throw new HttpError(409,'runtime_context_unverified','The shared context replacement fence is unavailable.');
      }
      const operation=()=>this.pluginService.database.transaction(async client=>{
        const locked=await client.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',[`plugin-project:${project.userId}:${project.id}`]);
        if(!locked.rows[0]?.acquired)return{adopted:false,pending:true};
        await this.pluginService.scope(project.userId,project,client);
        // Reuse the fence client: selecting methods or recording the launch must work with a one-connection pool.
        return this.pluginService.database.withTransactionClient(client,refresh);
      });
      const outcome=await (typeof this.pluginService.database.withoutTransactionClient==='function'?this.pluginService.database.withoutTransactionClient(operation):operation());
      // Only a shared launch makes work wait for its cutover; the owner's own runtime is replaced at a later idle moment.
      return returned && outcome?.pending ? {adopted:false} : outcome;
    });
    this.contextRefreshes.set(key,task);
    try{return await task;}finally{if(this.contextRefreshes.get(key)===task)this.contextRefreshes.delete(key);}
  }

  /**
   * Materialize the methods this project's runs may read: the approved
   * work-style entries of its active capsules, and the learned methods the
   * distillation loop has admitted.
   *
   * The whole point of a work-style pack: it is exported, signed, encrypted,
   * transferred, imported and approved, and until this ran it was never
   * executed, because the directory the plugin loads methods from was the empty
   * string at every launch site. The learned half had the same shape of hole
   * one layer up — a selector with no caller — and it is closed here.
   *
   * Reads `this.capsuleService` and `this.learningService`, which only the
   * composition root assigns; either being null simply drops that source.
   *
   * The researcher's recall pause (the account's, or 「本项目不使用记忆」) is read
   * here too, because methods are 记忆 as the memory page defines it: while it
   * holds, nothing is mounted and the directory an earlier launch wrote is
   * cleared (2026-10-10 review L-5). It is read at every launch and at the first
   * prompt of each conversation (`refreshCapsuleMethods`), so a pause set while a
   * runtime is up takes effect for the next conversation — the same moment a
   * disabled capsule's methods leave (`CapsuleService.disable`) — and an idle
   * runtime is let go when the pause is turned on (`releasePausedMethodRuntimes`).
   * A conversation that is already running keeps the methods it began with, and
   * so does a 「试用一次」 conversation inside a runtime that has them: a prompt
   * section is not taken back from a conversation that has it.
   * A pause that cannot be read refuses the launch, as every other failure of
   * the mount does: mounting nothing quietly is what this method exists to end.
   *
   * `query`, `scopeId` and `launch` say what the mount is for: the first message of the conversation about to be prompted and the
   * scope of its run (`selectLearnedMethods`), and whether this is a runtime start (`launch`, the default) or the rewrite of one that
   * is already up (`refreshCapsuleMethods`). A launch has no message to rank by.
   *
   * `keep` names the learned methods this runtime was already given: they stay on disk while they are approved (`selectLearnedMethods`).
   *
   * @param {any} project
   * @param {{ query?: string | null, scopeId?: string | null, launch?: boolean, keep?: Iterable<string> | null }} [options]
   * @returns {Promise<{ directory: string, count: number, bytes: number, promptBytes: number, leftOut: number,
   *   learned: {id: string, name: string, digest: string, reason: string}[], learnedBytes: number, version: string,
   *   rank: { mode: string | null, topScore: number | null },
   *   capsule: {id: string, directoryName: string, capsuleId: string, factKind: string, content: string}[],
   *   official?: {id: string, name: string, digest: string, directoryName: string}[], officialLeftOut?: any[] }>}
   */
  async syncCapsuleMethods(project, { query = null, scopeId = undefined, launch = true, keep = null } = {}) {
    const policy = await this.contextPolicyFor(project);
    if (policy.kind === "geo-project") return (await this.prepareSharedContext(project, policy)).mounted;
    const paused = await this.recallPausedFor(project);
    const mounted = await materializeCapsuleMethods({
      // Under a pause every source is dropped, which is also what clears the directory.
      capsules: paused ? null : this.capsuleService,
      learning: paused ? null : this.learningService ?? null,
      // Which learned methods this runtime may carry: none in the platform's
      // own learning, sources and frontier projects, GEO methods in a runtime
      // reserved for a GEO run, research methods everywhere else (L-G7).
      learnedFamily: learnedMethodFamilyForRuntime({
        projectId: String(project.id),
        boundedRunId: this.boundedRuntimeScope(project)?.runId ?? null,
      }),
      // What the mount is for: the first message of the conversation and the scope of its run, ranked by the control plane's
      // similarity (`methodSimilarity.mjs`). A launch has neither, and mounts what was approved most recently.
      ...(scopeId === undefined ? {} : { scopeId }),
      query,
      similarity: this.methodSimilarity ?? null,
      keep,
      project,
      directory: capsuleMethodsHostDir(project),
      // The directory outlives a launch with nothing to mount: the runtime mounts it empty, and the next selection reaches it.
      keepDirectory: true,
      // What the methods may put in front of the model, in bytes of what is
      // injected (`OPEN_SCIENCE_MOUNTED_METHOD_PROMPT_BYTES`).
      maxPromptBytes: this.config.mountedMethodPromptBytes,
      // The learned-method library's experiment switches, all off by default (`materializeCapsuleMethods`).
      methodSelection: this.methodSelectionSwitches(),
    });
    // What the learned half put in the room, for the loop's own counters.
    try { this.learningMetrics?.observeMount?.({ methods: mounted.learned?.length ?? 0, bytes: mounted.learnedBytes ?? 0, reasons: (mounted.learned ?? []).map((method) => method.reason), mode: mounted.rank?.mode ?? null }); } catch { /* a counter never fails a launch */ }
    // And what the budget spent and could not carry, for its own counter.
    if (launch) this.methodMounts.launches += 1;
    this.methodMounts.promptBytes += Number(mounted.promptBytes) || 0;
    this.methodMounts.leftOut += Number(mounted.leftOut) || 0;
    return mounted;
  }

  /**
   * Bring the methods a live runtime carries to what they should be now, without restarting it: for the conversation that is about
   * to start in it, when a method is approved or retired, and when a capsule is enabled or disabled (`CapsuleService`). A runtime
   * used to be given its methods once, at its start, and kept them for as long as it lived — a method learnt at noon waited for the
   * next launch, and one retired stayed in every prompt until then.
   *
   * What changes is the directory the runtime mounts (`syncCapsuleMethods`, in place), and what the capsule plugin reads when a
   * conversation's first prompt arrives (`packages/socket/plugins/capsule.mjs`): so a conversation that is already running keeps
   * the methods it began with, and the next one is given the new ones. `query` is the first message of that next conversation
   * and `scopeId` its run's scope; with a `sessionId`, a session that has been prepared in this runtime is not prepared again
   * (the plugin reads once per session, so a second rewrite for the same one would change what the directory holds under the
   * conversations around it for nothing). What the runtime was given before stays on disk while it is approved, so that a conversation
   * that began earlier can still read the file its card names.
   *
   * Ordinary refresh is optional: a failure leaves its current methods and says why. Shared refresh instead validates the
   * immutable generation during admission, propagating any safety refusal; exclusive replacement happens before admission.
   * An ordinary runtime outside this host keeps its launch-time selection.
   *
   * Called with no `query`, `scopeId` or `sessionId` (a method changed, a capsule was enabled; nobody is starting a conversation) it rewrites
   * for the conversation the runtime was last rewritten for, so what an open conversation was shown is not undone by the change.
   *
   * @param {{ userId: string, projectId?: string | null, query?: string | null, scopeId?: string | null, sessionId?: string | null, force?: boolean }} input
   *   `projectId` absent: every live runtime of the account
   * @returns {Promise<{ refreshed: number, skipped: string[] }>}
   */
  /**
   * Put a project's saved instructions in front of the conversations its running runtime starts next: the file in the
   * runtime's DSH home is rewritten now instead of at the next bootstrap. A shared-context runtime (a shared 循证 GEO
   * project) and a runtime that was never bootstrapped here take them at their next bootstrap.
   * @param {any} project @returns {Promise<"written" | "removed" | "emptied" | "not_bootstrapped">}
   */
  async refreshProjectInstructions(project) {
    const dshHomeDir = path.join(containerRuntimeRoot(project), "dsh-home");
    const exists = await fs.stat(dshHomeDir).then((stat) => stat.isDirectory(), () => false);
    if (!exists) return "not_bootstrapped";
    await assertNoSymlinkPath(project.rootDir, dshHomeDir);
    return syncProjectInstructionsFile(project, dshHomeDir);
  }

  async refreshCapsuleMethods({ userId, projectId = null, query = null, scopeId = undefined, sessionId = null, force = false }) {
    /** @type {string[]} */
    const skipped = [];
    let refreshed = 0;
    for (const runtime of [...this.runtimes.values()]) {
      const project = runtime?.project;
      if (!project || String(project.userId) !== String(userId)) continue;
      if (projectId !== null && String(project.id) !== String(projectId)) continue;
      const key = this.key(project);
      const policy = await this.contextPolicyFor(project);
      if (policy.kind === "geo-project") {
        if (!this.contextTransactionHeld(project)) {
          const result = await this.ensureContextPolicyGeneration(project);
          if (result.pending) { skipped.push("runtime_context_pending"); continue; }
        }
        // Shared refresh under admission validates on the owned client. A stale
        // generation is a refusal, never an optional refresh failure.
        await this.assertContextPolicyGeneration(project); refreshed += 1; continue;
      }
      if (runtime.kind !== RUNTIME_KERNEL_NAME || runtime.sandboxMode !== "docker") { skipped.push("not_a_live_container"); continue; }
      // The platform's own projects carry no researcher's method.
      if (learnedMethodFamilyForRuntime({ projectId: String(project.id), boundedRunId: this.boundedRuntimeScope(project)?.runId ?? null }) === null) { skipped.push("internal_project"); continue; }
      const run = async () => {
        if (this.runtimes.get(key) !== runtime || this.runtimeStops.has(key)) return "not_running";
        if (sessionId) {
          const seen = (runtime.methodSessions ??= new Set());
          if (seen.has(sessionId) && !force) return "session_prepared";
          seen.add(sessionId);
          // Bounded: a runtime that lives a day sees many conversations, and only the recent ones can still be prompted for the first time.
          while (seen.size > 512) seen.delete(/** @type {string} */ (seen.values().next().value));
        }
        // What this runtime was given before stays readable while it is approved: a conversation that began earlier was shown cards
        // naming those files, and another beginning now must not take them from it.
        const served = (runtime.servedMethodDirectories ??= new Set());
        const wanted = query === null && scopeId === undefined && !sessionId ? runtime.methodMountFor ?? { query: null, scopeId: undefined } : { query, scopeId };
        if (query !== null || scopeId !== undefined) runtime.methodMountFor = { query, scopeId };
        const mounted = await this.syncCapsuleMethods(project, { ...wanted, launch: false, keep: served });
        for (const method of mounted.learned ?? []) served.add(learnedMethodDirectoryName(method.id));
        for (const method of mounted.official ?? []) served.add(method.directoryName);
        if (sessionId) {
          const given = `${key}\u0000${sessionId}`;
          this.sessionMethods.delete(given);
          this.sessionMethods.set(given, { offeredAt: Date.now(), learned: mounted.learned ?? [], official: mounted.official ?? [], officialLeftOut: mounted.officialLeftOut ?? [] });
          while (this.sessionMethods.size > 2048) this.sessionMethods.delete(/** @type {string} */ (this.sessionMethods.keys().next().value));
        }
        runtime.capsuleMethodsMounted = mounted.count;
        runtime.mountedMethodPromptBytes = mounted.promptBytes;
        runtime.methodsVersion = mounted.version;
        this.lastMountedLearnedMethods.set(key, mounted.learned ?? []);
        this.lastMountedCapsuleMethods.set(key, mounted.capsule ?? []);
        return null;
      };
      const previous = this.methodRefreshes.get(key) ?? Promise.resolve(null);
      const next = previous.catch(() => null).then(run);
      this.methodRefreshes.set(key, next);
      try {
        const reason = await next;
        if (reason) skipped.push(reason);
        else { refreshed += 1; this.methodMounts.refreshes += 1; }
      } catch (error) {
        this.methodMounts.refreshFailures += 1;
        skipped.push(typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "refresh_failed");
      } finally {
        if (this.methodRefreshes.get(key) === next) this.methodRefreshes.delete(key);
      }
    }
    return { refreshed, skipped };
  }

  /**
   * The learned methods the control plane gave one conversation when its first prompt arrived, or none: what a finished run is
   * counted against when the runtime left no receipt of its own for it (`recordMethodUse`).
   * @param {Record<string, any>} project @param {string} sessionId
   * @returns {{id: string, name: string, digest: string, reason: string}[]}
   */
  methodsGivenTo(project, sessionId) {
    return this.sessionMethods.get(`${this.key(project)}\u0000${sessionId}`)?.learned ?? [];
  }

  /** A recovered native turn can only use a receipt that already existed when it began.
   * @param {Record<string,any>} project @param {string} sessionId @param {string | null} [startedAt] */
  methodReceiptFor(project, sessionId, startedAt = null) {
    const held = this.sessionMethods.get(`${this.key(project)}\u0000${sessionId}`);
    if (!held || (startedAt !== null && !(Date.parse(startedAt) >= held.offeredAt))) return null;
    return [...held.learned, ...held.official.map(method => ({ ...method, reason: "similarity" }))];
  }

  /**
   * The platform's official methods the control plane offered one conversation when its first prompt arrived, and what the person's own
   * methods kept out (`leftOut`, each with the method it yielded to): the tier's receipt for a conversation that left none of its own.
   * @param {Record<string, any>} project @param {string} sessionId
   * @returns {{ offered: {id: string, name: string, digest: string}[], leftOut: any[] }}
   */
  officialGivenTo(project, sessionId) {
    const held = this.sessionMethods.get(`${this.key(project)}\u0000${sessionId}`);
    return { offered: held?.official ?? [], leftOut: held?.officialLeftOut ?? [] };
  }

  activateModelGatewayRuntime(project, runtime) {
    if (!runtime?.modelGatewayToken || !runtime?.modelGatewayTokenJti) return null;
    const payload = verifyModelGatewayRuntimeToken(runtime.modelGatewayToken, {
      secret: this.config.modelGatewaySigningSecret,
      userId: String(project.userId),
      projectId: String(project.id),
    });
    if (payload.jti !== runtime.modelGatewayTokenJti) throw modelGatewayTokenError();
    for (const [jti, active] of this.activeModelGatewayTokens) {
      if (active.userId === payload.userId && active.projectId === payload.projectId) {
        this.activeModelGatewayTokens.delete(jti);
      }
    }
    this.activeModelGatewayTokens.set(payload.jti, {
      userId: payload.userId,
      projectId: payload.projectId,
      runtime,
    });
    return payload;
  }

  deactivateModelGatewayRuntime(runtime) {
    if (!runtime?.modelGatewayTokenJti) return;
    const active = this.activeModelGatewayTokens.get(runtime.modelGatewayTokenJti);
    if (active?.runtime === runtime) this.activeModelGatewayTokens.delete(runtime.modelGatewayTokenJti);
  }

  assertActiveModelGatewayToken(token, { nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
    const payload = verifyModelGatewayRuntimeToken(token, {
      secret: this.config.modelGatewaySigningSecret,
      nowSeconds,
    });
    const active = this.activeModelGatewayTokens.get(payload.jti);
    if (
      !active ||
      active.userId !== payload.userId ||
      active.projectId !== payload.projectId ||
      active.runtime?.modelGatewayToken !== token
    ) throw modelGatewayTokenError();
    return payload;
  }

  /**
   * Why a workload token was refused, counted by reason
   * (`open_science_workload_token_refusals_total`). The refusal itself is one
   * code and one 401 whatever the reason — what a caller can learn about the
   * check is exactly what it could — but the 53 refusals of the first week of
   * 0.1.7 could not be told apart afterwards: a token superseded by a rewrite
   * while its request was in flight, a runtime that was already going down, a
   * forged one. Counts only; never the token.
   * @param {"token" | "runtime" | "superseded" | "unreadable"} reason
   */
  noteWorkloadTokenRefusal(reason) {
    this.workloadTokenRefusals[reason] = (this.workloadTokenRefusals[reason] ?? 0) + 1;
  }

  /**
   * An account's deletion has begun: from now on no runtime of it starts, and a start already under way closes its runtime instead of registering
   * it. The deletion stops the runtimes it can see after this; `undo` takes it back when the deletion failed before the account was gone.
   * @param {string} userId @param {{ undo?: boolean }} [options]
   */
  retireOwner(userId, { undo = false } = {}) {
    if (undo) { this.retiredOwners.delete(String(userId)); return; }
    const now = Date.now();
    for (const [id, at] of this.retiredOwners) if (now - at > 3_600_000) this.retiredOwners.delete(id);
    this.retiredOwners.set(String(userId), now);
  }

  /** @param {any} project */
  assertOwnerNotRetired(project) {
    if (this.retiredOwners.has(String(project?.userId ?? ""))) throw new HttpError(410, "account_deleted", "This account is being deleted; its runtime does not start.");
  }

  /** Verify the current bounded token file and recheck liveness after I/O.
   * @param {unknown} token */
  async assertActiveEviMedWorkloadToken(token) {
    /** What the check was doing when it refused: the token itself, the runtime it names,
     *  whether it is the token the file holds, or reading that file.
     *  @type {"token" | "runtime" | "superseded" | "unreadable"} */
    let reason = "token";
    try {
      if (typeof token !== "string" || token.length > 8192) throw workloadTokenError();
      const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
      if (typeof claims.userId !== "string" || typeof claims.projectId !== "string") throw workloadTokenError();
      const payload = verifyEviMedWorkloadToken(token, { secret: this.config.evimedWorkloadSigningSecret,
        userId: claims.userId, projectId: claims.projectId });
      const key = this.key({ userId: payload.userId, id: payload.projectId });
      const registered = this.runtimes.get(key);
      reason = "runtime";
      // A kernel still booting is the one its token file was written for: it is accepted on that file, for as long as its start lasts.
      const starting = !registered && this.starts.has(key) ? this.startingWorkloads.get(key) ?? null : null;
      /** @type {any} */
      const runtime = registered ?? starting;
      // An account whose deletion has begun is served no more: a kernel booting for it is closed when its start ends (`retireOwner`), and until
      // then its token must not reach the gateways (memory, models, sources) that would write for an account on its way out.
      const stillCurrent = () => !this.retiredOwners.has(String(payload.userId)) && (starting
        ? this.starts.has(key) && this.startingWorkloads.get(key) === starting && !this.runtimes.has(key)
        : this.runtimes.get(key) === runtime && !runtime.closedByManager && !runtime.exitedAt);
      if (!runtime?.workloadTokenFile || !stillCurrent()) throw workloadTokenError();
      if (typeof this.provider.acceptedWorkloadTokens === "function") {
        reason = "superseded";
        // A remote runtime's token file is in its session, not on this host:
        // the provider holds what it installed there (and the one it is
        // installing, and the one that one replaces until it expires).
        const actual = Buffer.from(token);
        const accepted = this.provider.acceptedWorkloadTokens({ userId: payload.userId, id: payload.projectId })
          .some((candidate) => {
            const expected = Buffer.from(String(candidate));
            return expected.length === actual.length && timingSafeEqual(expected, actual);
          });
        if (!accepted || !stillCurrent()) throw workloadTokenError();
        return {
          ...payload,
          runtimeGeneration: typeof runtime.modelGatewayTokenJti === "string" ? runtime.modelGatewayTokenJti : null,
        };
      }
      reason = "unreadable";
      const handle = await fs.open(runtime.workloadTokenFile, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
      let current;
      try {
        if (!(await handle.stat()).isFile()) throw workloadTokenError();
        const buffer = Buffer.alloc(8193);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        current = buffer.subarray(0, bytesRead).toString("utf8").trim();
      } finally { await handle.close(); }
      const actual = Buffer.from(token);
      const expected = Buffer.from(current);
      // A valid, signed, unexpired token that is not the one the file holds now:
      // superseded by a rewrite (every half lifetime) while its request was in flight.
      // The presenters ask once more with a fresh read (`workloadRequest.mjs`);
      // the rule here is unchanged.
      reason = "superseded";
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw workloadTokenError();
      reason = "runtime";
      if (!stillCurrent()) throw workloadTokenError();
      return {
        ...payload,
        runtimeGeneration: typeof runtime.modelGatewayTokenJti === "string" ? runtime.modelGatewayTokenJti : null,
      };
    } catch {
      this.noteWorkloadTokenRefusal(reason);
      throw workloadTokenError();
    }
  }

  assertDockerControlBoundary() {
    const mode = this.runtimeControllerMode;
    if (this.config.runtimeCapacityMode === "adaptive" && !this.runtimeController) {
      throw new HttpError(503, "runtime_controller_required", "Adaptive capacity requires the isolated Docker runtime controller.");
    }
    if (!["direct", "socket"].includes(mode)) {
      throw new HttpError(503, "runtime_controller_mode_invalid", "Runtime controller mode is invalid.");
    }
    if (
      this.config.production &&
      this.config.runtimeSandboxMode === "docker" &&
      mode !== "socket" &&
      !this.config.allowDirectDockerControl
    ) {
      throw new HttpError(
        503,
        "runtime_controller_required",
        "Production Docker runtimes require the isolated runtime controller.",
      );
    }
  }

  startCheckSignal() {
    const startup = this.runtimeStartScope.getStore();
    return startup?.open ? this.startChecks.get(startup.key)?.signal : undefined;
  }

  async controllerHealth() {
    if (!this.runtimeController) return null;
    const health = await this.runtimeController.health(this.startCheckSignal());
    // What the controller says about its own release manifest is evidence: it
    // is kept for the readiness check (`controllerReleaseManifest`) and never
    // refuses the call that asked.
    this.controllerReleaseManifest = health.releaseManifest ?? null;
    if (this.config.production && health.releaseId !== this.config.releaseId) {
      throw new HttpError(
        503,
        "runtime_controller_release_mismatch",
        "Runtime controller release does not match the Web API release.",
      );
    }
    // Where the control socket lives is decided by this, on both sides, and a
    // disagreement is not a capacity question: the caller makes one directory
    // and the controller mounts another, so the container is created and never
    // starts. Compared here, with the other things both sides must agree on,
    // rather than discovered as a timeout.
    if (String(health.runtimeDataVolume ?? "") !== String(this.config.runtimeDataVolume ?? "")) {
      throw new HttpError(
        503,
        "runtime_controller_data_volume_mismatch",
        "Runtime controller and Web API disagree about the runtime data volume.",
      );
    }
    const expectedGlobal = positiveLimit(this.config.maxRunningRuntimes);
    const expectedPerUser = positiveLimit(this.config.maxRunningRuntimesPerUser);
    const capacityMode = this.config.runtimeCapacityMode ?? "fixed";
    if (
      (health.runtimeCapacityMode ?? "fixed") !== capacityMode ||
      health.maxRunningRuntimes !== expectedGlobal ||
      health.maxRunningRuntimesPerUser !== expectedPerUser
    ) {
      throw new HttpError(
        503,
        "runtime_controller_limit_mismatch",
        "Runtime controller capacity limits do not match the Web API.",
      );
    }
    this.controllerHostCapacity = health.hostCapacity ?? null;
    if (capacityMode === "adaptive" && (!["available", "pressure"].includes(health.hostCapacity?.status)
      || health.hostCapacity.cgroupParent !== RUNTIME_CGROUP_PARENT
      || health.hostCapacity.memoryReserveBytes !== this.config.runtimeHostMemoryReserveMiB * 1024 ** 2
      || health.hostCapacity.diskReserveBytes !== this.config.runtimeHostDiskReserveMiB * 1024 ** 2
      || health.hostCapacity.startMemoryBytes !== this.config.runtimeStartMemoryMiB * 1024 ** 2
      || health.hostCapacity.startDiskBytes !== this.config.runtimeStartDiskMiB * 1024 ** 2)) {
      throw new HttpError(503, "runtime_controller_limits_invalid", "The controller's host capacity measurements or resource settings are unavailable or inconsistent.");
    }
    return health;
  }

  async assertDockerSupport() {
    this.assertDockerControlBoundary();
    if (!this.runtimeController && !this.config.runtimeDataVolume) return null;
    const info = await this.dockerInfo();
    if (this.config.runtimeDataVolume && (!Number.isSafeInteger(info.major) || info.major < 26)) {
      throw new HttpError(503, "runtime_volume_subpath_unsupported", "Docker Engine 26 or newer is required for project volume subpath mounts.");
    }
    return info;
  }

  async dockerInfo() {
    if (this.runtimeController) {
      await this.controllerHealth();
      return this.runtimeController.dockerInfo(this.startCheckSignal());
    }
    const result = spawnSync(
      this.config.runtimeContainerBin,
      ["info", "--format", "{{.ServerVersion}}"],
      { encoding: "utf8", timeout: 5_000 },
    );
    if (result.status !== 0) {
      throw new HttpError(503, "runtime_docker_unavailable", "Docker is unavailable for hosted runtime control.");
    }
    const version = result.stdout.trim();
    const major = Number(version.match(/^(\d+)/)?.[1]);
    if (!Number.isSafeInteger(major)) {
      throw new HttpError(503, "runtime_docker_version_invalid", "Docker returned an invalid server version.");
    }
    return { version, major };
  }

  /** An optional part of a start that degraded instead of failing it: counted, kept per project, and said on stderr by code.
   * @param {Record<string, any>} project @param {string} code @param {any} [error] */
  noteStartFinding(project, code, error = null) {
    const cause = typeof error?.code === "string" ? error.code : null;
    this.startFindingCounts.set(code, (this.startFindingCounts.get(code) ?? 0) + 1);
    this.lastStartFindings.set(this.key(project), { code, cause, at: Date.now() });
    process.stderr.write(`runtime start degraded: ${code}${cause ? ` (${cause})` : ""}\n`);
  }

  /**
   * The runtime image identity a personal-skill or extension generation is bound to. AgentBay exposes an immutable image
   * identifier, not OCI bytes, so there it is the digest of the provider-qualified identifier; every other provider answers
   * what the image inspection answers. Only the generation callers use it: every other reader of the image (循证进化's
   * kernel proof, a result's lineage, the document renderer) keeps `inspectRuntimeImage`'s own answer.
   */
  async generationImageIdentity() {
    if (this.config.runtimeProvider === 'agentbay') {
      const providerImageId = String(this.config.agentbayImageId ?? '');
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(providerImageId)) throw new HttpError(503, 'runtime_image_unavailable', 'The AgentBay image identity is unavailable.');
      return { imageId: `sha256:${createHash('sha256').update(JSON.stringify({ provider: 'agentbay', imageId: providerImageId })).digest('hex')}`, providerImageId };
    }
    return this.inspectRuntimeImage();
  }

  async inspectPatientMatchingWorker() {
    return this.runtimeController ? this.runtimeController.inspectPatientMatchingWorker() : inspectPatientMatchingWorker(this.config);
  }

  async inspectRuntimeImage() {
    if (this.runtimeController) return this.runtimeController.inspectRuntimeImage(this.startCheckSignal());
    if (this.config.runtimeSandboxMode !== 'docker') return null;
    const result = spawnSync(this.config.runtimeContainerBin, ['image', 'inspect', '--format', '{{.Id}}', this.config.runtimeContainerImage], { encoding: 'utf8', timeout: 5000, maxBuffer: 65536 });
    if (result.status !== 0 || !/^sha256:[a-f0-9]{64}$/.test(result.stdout.trim())) throw new HttpError(503, 'runtime_image_unavailable', 'The runtime image is unavailable.');
    return { imageId: result.stdout.trim(), ...(this.config.searchTopicsEnabled === true
      ? { searchTopicsVersion: searchTopicsImageVersion(this.config, result.stdout.trim()) } : {}) };
  }

  async cleanupDocker(plan, project) {
    if (!this.runtimeController) return cleanupDockerContainer(plan);
    try {
      return await this.runtimeController.cleanupRuntime(project);
    } catch (error) {
      if (error?.code === "runtime_cleanup_failed") {
        return {
          cleaned: false,
          missing: false,
          failed: true,
          reason: "rm_failed",
          error: "Runtime controller container cleanup failed.",
        };
      }
      throw error;
    }
  }

  key(project) {
    return `${project.userId}:${project.id}`;
  }
  /** Independent resources retain their existing generation/owner rechecks;
   * they must not inherit a transaction that ends after startup/admission.
   * @param {()=>any} work */
  independentWork(work) {
    const database = this.pluginService?.database;
    return typeof database?.withoutTransactionClient === 'function' ? database.withoutTransactionClient(work) : work();
  }

  /**
   * The optional parts the project's running runtime started without (`[{ feature, code }]`), for the run's notices; empty for a
   * runtime that started whole or is not running.
   * @param {Record<string, any>} project @returns {{ feature: string, code: string | null }[]}
   */
  runtimeStartDegraded(project) {
    const runtime = this.runtimes.get(this.key(project));
    return runtime && !runtime.closedByManager && !runtime.exitedAt && Array.isArray(runtime.degraded) ? runtime.degraded : [];
  }

  runtimeGeneration(project) {
    const runtime = this.runtimes.get(this.key(project));
    return runtime && !runtime.closedByManager && !runtime.exitedAt && typeof runtime.modelGatewayTokenJti === "string"
      ? runtime.modelGatewayTokenJti
      : null;
  }

  boundedRuntimeScope(project) {
    const key = this.key(project);
    return this.runtimes.get(key)?.modelGatewayScope ?? this.pendingModelGatewayScopes.get(key) ?? null;
  }

  /**
   * What holds a project's runtime back from the person while a bounded run works in it: one of `RUNTIME_LOCK_REASONS`, said by
   * whoever reserved it (`reserveBoundedRuntimeSession`'s `reason`). A reservation that said nothing is the platform's own.
   * @param {Record<string, any>} project
   */
  boundedLockReason(project) {
    const key = this.key(project);
    const live = this.runtimes.get(key);
    const said = live?.modelGatewayScope ? (live.boundedReason ?? live.modelGatewayScope.reason) : this.pendingModelGatewayScopes.get(key)?.reason;
    return RUNTIME_LOCK_REASONS.includes(said) ? said : "platform-task";
  }

  /** The 423 a held runtime answers with: the one code every client knows, and the reason it is held in its declared detail. */
  lockedRuntimeError(project) {
    return new HttpError(423, "runtime_reserved_for_autopilot", "This project runtime is completing bounded proactive research.",
      { reason: this.boundedLockReason(project) });
  }

  assertBoundedStartOwnership(project, ownedScope = null) {
    // Ownership fences creation/adoption, not reads of an already running
    // runtime in the same workspace (including dispatch baseline capture).
    const scope = this.pendingModelGatewayScopes.get(this.key(project));
    if (scope && scope !== ownedScope) throw this.lockedRuntimeError(project);
  }

  assertInteractiveRuntimeAvailable(project) {
    if (this.runtimeStops.has(this.key(project))) throw new HttpError(409, "runtime_busy", "The runtime is stopping; retry shortly.");
    if (this.failedRuntimeStops.has(this.key(project))) throw this.cleanupRequired();
    if (this.boundedRuntimeScope(project)) throw this.lockedRuntimeError(project);
  }

  async reserveBoundedRuntimeSession(project, budgetScope) {
    const key = this.key(project);
    if (this.failedRuntimeStops.has(key)) await this.settleFailedStop(project);
    const scope = {
      runId: safeId(budgetScope?.runId, "bounded run id"),
      dailyLimit: Number(budgetScope?.dailyLimit), weeklyLimit: Number(budgetScope?.weeklyLimit), runLimit: Number(budgetScope?.runLimit),
      // Why the project's conversation is refused while this works: what the person is told (`RUNTIME_LOCK_REASONS`).
      reason: RUNTIME_LOCK_REASONS.includes(budgetScope?.reason) ? budgetScope.reason : "platform-task",
    };
    if ([scope.dailyLimit, scope.weeklyLimit, scope.runLimit].some((value) => !Number.isFinite(value) || value <= 0)) {
      throw new HttpError(400, "runtime_model_gateway_scope_invalid", "A bounded runtime needs positive spending limits.");
    }
    const warm = this.runtimes.get(key);
    const busy = () => new HttpError(409, "runtime_busy", "The project runtime is already in use; proactive research will retry later.");
    if (this.starts.has(key) || this.runtimeStops.has(key) || this.runtimeQuotaStops.has(key)
      || this.pendingModelGatewayScopes.has(key) || warm?.modelGatewayScope || this.activeProxyCountForProject(project) > 0) {
      throw busy();
    }
    // Asked before the reservation below and with no await between them, so two
    // steps of one account reserving at once cannot both pass it.
    this.assertBackgroundShare(project);
    // Reserve admission before awaiting the idle proof. A disconnected warm
    // container is a cache, not a running research task; the scheduled episode
    // must not wait for its twelve-hour cache timeout. Connected, working or
    // unreadable runtimes keep their ownership and are retried later.
    this.pendingModelGatewayScopes.set(key, scope);
    try {
      if (warm) {
        const existingProject = warm.project ?? project;
        if (await this.idleVerdict(existingProject) !== "idle" || this.runtimes.get(key) !== warm
          || this.activeProxyCountForProject(project) > 0) throw busy();
        if (!(await this.stopIdleRuntime(existingProject, { event: "yielded" }))) throw busy();
      }
      const runtime = await this.start(project, { boundedScope: scope });
      if (runtime.modelGatewayScope?.runId !== scope.runId || runtime.workspaceDir !== project.workspaceDir) {
        throw new HttpError(500, "runtime_model_gateway_scope_invalid", "Bounded runtime startup did not preserve its workspace and budget binding.");
      }
      return { id: randomId("session_"), kernel: RUNTIME_KERNEL_NAME };
    } catch (error) {
      if (this.pendingModelGatewayScopes.get(key) === scope) this.pendingModelGatewayScopes.delete(key);
      throw error;
    }
  }

  /** The captured cleanup identity, including a provider close not yet confirmed. */
  boundedRuntimeCleanupTarget(project) {
    const key = this.key(project);
    const live = this.runtimes.get(key);
    const failed = this.failedRuntimeStops.get(key);
    const runtime = live ?? failed?.runtime;
    return runtime?.modelGatewayScope ? { runId: runtime.modelGatewayScope.runId,
      generation: live ? this.runtimeGeneration(project) : failed?.generation ?? null } : null;
  }

  async endBoundedRuntime(project, runId, expectedGeneration = null) {
    // Two-argument legacy callers retain their scope check. A fenced caller
    // must never turn an unknown generation into permission to stop anything.
    if (arguments.length >= 3 && (typeof expectedGeneration !== "string" || !expectedGeneration)) return false;
    const target = this.boundedRuntimeCleanupTarget(project);
    const scope = target ?? this.boundedRuntimeScope(project);
    if (scope?.runId !== runId || (expectedGeneration && target?.generation !== expectedGeneration)) return false;
    this.pendingModelGatewayScopes.delete(this.key(project));
    return (await this.stop(project, { expectedGeneration })) !== false;
  }

  /** Keep cold caller enrollment separate from the effectful startup promise.
   * A queued policy read must not turn a cold waiter into a new warm admission.
   * @param {Record<string, any>} project
   * @param {any} options
   * @param {(attempt: any) => Promise<any>} operation
   */
  async startRequest(project, options, operation) {
    const key = this.key(project), pending = this.coldStartAttempts.get(key);
    const held = this.contextTransactionHeld(project);
    if (pending && (held || options.replaceRuntime)) throw new HttpError(409, "runtime_busy", "The runtime is starting; retry after its admission completes.");
    if (!pending && (held || options.replaceRuntime || this.runtimes.has(key))) return operation(null);
    this.assertBoundedStartOwnership(project, options.boundedScope ?? null);
    const identity = canonicalJson({ userId: project.userId, id: project.id, workspaceDir: project.workspaceDir,
      rootDir: project.rootDir ?? null, baseDir: project.baseDir ?? null, accountCreatedAt: project.accountCreatedAt ?? null });
    if (pending && (pending.identity !== identity || pending.boundedScope !== (options.boundedScope ?? null))) {
      throw new HttpError(409, "runtime_busy", "The pending runtime belongs to a different workspace or reservation.");
    }
    if (options.opening) this.openingStarts.add(key);
    if (options.dispatch) this.dispatchStarts.add(key);
    if (!options.speculative) this.speculativeStarts.delete(key);
    else if (!pending && !options.opening) this.speculativeStarts.add(key);
    let attempt = pending;
    if (!attempt) {
      attempt = { identity, boundedScope: options.boundedScope ?? null, promise: null };
      attempt.promise = Promise.resolve().then(() => operation(attempt)).finally(() => {
        if (this.coldStartAttempts.get(key) === attempt) this.coldStartAttempts.delete(key);
        if (!this.starts.has(key)) {
          this.startProgress.delete(key);
          this.openingStarts.delete(key);
          this.dispatchStarts.delete(key);
          this.speculativeStarts.delete(key);
        }
      });
      this.coldStartAttempts.set(key, attempt);
    }
    // Each caller owns both checks; neither a pending promise nor another
    // actor's successful launch is a reusable authorization decision.
    const [authorization, outcome] = await Promise.allSettled([this.contextPolicyFor(project), attempt.promise]);
    if (authorization.status === "rejected") throw authorization.reason;
    if (outcome.status === "rejected") throw outcome.reason;
    const policy = authorization.value, runtime = outcome.value;
    const current = await this.contextPolicyFor(project);
    const authorityChanged = !sameContextPolicy(policy, current) || runtime?.workspaceDir !== project.workspaceDir;
    const runtimeGone = this.runtimes.get(key) !== runtime || this.runtimeStops.has(key) || this.runtimeQuotaStops.has(key);
    // A background runtime a researcher's start retired as soon as it came up
    // (`yieldBackgroundRuntimes`) is gone by the time its own caller gets here.
    // Said as the yield it is, the name its owner reads as "ask again later"
    // (`RUNTIME_YIELDED_CODE`); it was refused as an authority change and so
    // counted as the work's failure (`backgroundRuntimeYield.test.mjs`, 2026-10-25).
    if (!authorityChanged && runtimeGone && this.recentlyYielded(key)) {
      const error = new HttpError(409, RUNTIME_YIELDED_CODE, "The runtime was released to a researcher's start; this work resumes later.");
      error.definitivelyRejected = true;
      throw error;
    }
    if (authorityChanged || runtimeGone) {
      throw new HttpError(409, "runtime_context_unverified", "The runtime or project authority changed during startup.");
    }
    this.assertBoundedStartOwnership(project, options.boundedScope ?? null);
    if (current.kind === "geo-project") await this.assertContextPolicyGeneration(project);
    return runtime;
  }

  /**
   * @param {Record<string, any>} project
   * @param {{ opening?: boolean, speculative?: boolean, dispatch?: boolean, boundedScope?: any, modelGatewayProfile?: string, admissionWaitMs?: number }} [options] `opening`: the researcher is
   *   opening a conversation in this project (the shell's own start of its
   *   frame) rather than a request of a surface that is already open — see
   *   `makeRoomFor`. It shapes only a start this call begins; one already
   *   under way is joined as it is.
   *   `boundedScope`: the private reservation object owned by the workflow;
   *   ordinary starts cannot adopt its workspace or spending authority.
   *   `speculative`: the shell guessing a project will be opened (a pointer
   *   over it in the sidebar) — a start that takes free room only. It must
   *   not retire the researcher's other idle runtime: on 2026-09-24 opening
   *   one project's group in the sidebar stopped the warm runtime of another,
   *   and the click into that other one was refused (429) and not usable in
   *   60 s. A caller that is not speculative joining the start lifts it.
   *   `dispatch`: a run is about to be sent here (`startWhenRoom` says so); see `makeRoomFor`.
   */
  async start(project, options = {}) {
    return this.startRequest(project, options, attempt => this.startPrepared(project, options, attempt));
  }

  /** @param {Record<string, any>} project @param {any} options @param {any} attempt */
  async startPrepared(project, options, attempt) {
    const key = this.key(project);
    // An opening joins the already registered boot before any policy read can yield.
    if (this.starts.has(key)) {
      if (options.opening) this.openingStarts.add(key);
      if (options.dispatch) this.dispatchStarts.add(key);
      if (!options.speculative) this.speculativeStarts.delete(key);
    }
    // Never retain a database admission connection while a shutdown needs one.
    for (let pending; (pending = this.runtimeStops.get(key));) {
      try { await pending; }
      catch (error) {
        if (this.failedRuntimeStops.has(key)) {
          // The stop that failed is the one this start was waiting behind: settle it now rather than refuse.
          await this.settleFailedStop(project, "The previous runtime needs a confirmed cleanup before replacement.");
          continue;
        }
        throw error;
      }
    }
    await this.runtimeQuotaStops.get(key);
    if (this.failedRuntimeStops.has(key)) await this.settleFailedStop(project, "The previous runtime needs a confirmed cleanup before replacement.");
    this.assertBoundedStartOwnership(project, options.boundedScope ?? null);
    const context = await this.ensureContextPolicyGeneration(project);
    if (context.pending) throw new HttpError(409, "runtime_context_pending", "Shared context replacement awaits completed work.");
    return this.startAdmittedPrepared(project, options, true, attempt);
  }

  /** @param {Record<string, any>} project @param {{ opening?: boolean, speculative?: boolean, dispatch?: boolean, boundedScope?: any, modelGatewayProfile?: string, replaceRuntime?: (()=>Promise<boolean|void>) | null }} [options] @param {boolean} [withPluginAdmission] */
  async startAdmitted(project, options = {}, withPluginAdmission = false) {
    return this.startRequest(project, options, attempt => this.startAdmittedPrepared(project, options, withPluginAdmission, attempt));
  }

  /** @param {Record<string, any>} project @param {any} options @param {boolean} withPluginAdmission @param {any} attempt */
  async startAdmittedPrepared(project, { opening = false, speculative = false, dispatch = false, boundedScope = null, replaceRuntime = null, modelGatewayProfile = "", admissionWaitMs = undefined }, withPluginAdmission, attempt) {
    const key = this.key(project);
    const contextPolicy = await this.contextPolicyFor(project);
    if (this.sourceMaintenance.has(key)) throw new HttpError(409, "runtime_busy", "Source cleanup is in progress.");
    if (this.runtimeStops.has(key) || this.runtimeQuotaStops.has(key)) throw new HttpError(409, "runtime_busy", "The runtime is stopping; retry shortly.");
    if (this.failedRuntimeStops.has(key)) throw this.cleanupRequired();
    this.assertBoundedStartOwnership(project, boundedScope);
    const existing = this.runtimes.get(key);
    // A running runtime is returned without measuring the project. Every
    // proxied request of the session page comes through here, and the walk
    // below used to run on each of them, inside the plugin admission's
    // database transaction: opening one conversation is about thirty requests,
    // and on a project of 3,552 entries they queued behind one another's walks
    // and pool connections until each took 4–6 s (2026-09-19, live, runtime
    // already warm: 29 s to a usable composer). A running runtime is watched by
    // its quota monitor (`runtimeQuotaCheckIntervalMs`), which is what stops it
    // when the project goes over, whoever wrote the bytes.
    if (existing && existing.workspaceDir === project.workspaceDir && !replaceRuntime) {
      if (contextPolicy.kind === "geo-project") await this.assertContextPolicyGeneration(project);
      // What is registered when the admission is granted, not what was read before it: the admission waits behind a plugin
      // apply, and an apply replaces the runtime (`replacePluginRuntime`). The record read before the wait then names a kernel
      // that is gone, and a request sent with its cookie reaches the new kernel on the same socket and is refused for good
      // (2026-10-28: a new account's first frame document answered 401 for its whole minute, then 「打开超时」).
      const warm = () => {
        const current = this.runtimes.get(key);
        if (current && current.workspaceDir === project.workspaceDir) { this.scheduleIdleStop(project); return current; }
        const pending = this.starts.get(key);
        if (pending) return pending;
        throw new HttpError(409, "runtime_busy", "The runtime was replaced while this request waited; retry shortly.");
      };
      return withPluginAdmission && this.pluginService ? this.withRuntimeStartAdmission(project, warm, admissionWaitMs) : warm();
    }
    this.assertOwnerNotRetired(project);
    if (opening) this.openingStarts.add(key);
    if (dispatch) this.dispatchStarts.add(key);
    const pending = this.starts.get(key);
    if (pending) {
      if (this.contextTransactionHeld(project)) throw new HttpError(409, "runtime_busy", "The runtime is starting outside this transaction.");
      if (!speculative) this.speculativeStarts.delete(key);
      return pending;
    }
    if (!attempt && speculative && !opening) this.speculativeStarts.add(key);

    let creationSkipped = false;
    /** The runtime this start registered, if it got that far: what `closeRejectedStart` closes when the start fails afterwards. */
    let created = null;
    // Register before either admission can wait. Concurrent cold readers join
    // without retaining another pool connection behind the same container boot.
    const create = () => this.runtimeCreationMutation(async () => {
      if (replaceRuntime) {
        if (await replaceRuntime() === false) {
          creationSkipped = true;
          return this.runtimes.get(key) ?? null;
        }
      } else if (existing && existing.workspaceDir !== project.workspaceDir) {
        this.assertInteractiveRuntimeAvailable(project);
        await this.stop(project);
      }
      this.noteStartStage(project, "environment");
      // Measured, and room made, inside the pending start: registered before
      // the first wait, it is what a second caller arriving meanwhile joins
      // instead of beginning a second container. Its own entry in `starts` is
      // not counted against the ceilings it checks.
      await this.enforceProjectQuota(project);
      await this.makeRoomFor(project, { opening: this.openingStarts.has(key), speculative: this.speculativeStarts.has(key), dispatch: this.dispatchStarts.has(key) });
      this.enforceRuntimeCapacity(project, { starting: true });
      const modelGatewayScope = this.pendingModelGatewayScopes.get(key) ?? null;
      if (this.config.runtimeMode === "kernel") {
        let runtime;
        const boot = async () => {
          const candidate = await this.startKernel(project, modelGatewayScope, modelGatewayProfile);
          this.runtimes.set(key, candidate);
          try { if (candidate.patientMatchingGeneration) await this.probePatientMatchingGeneration(project, candidate.patientMatchingGeneration); }
          catch (error) { await this.closeRejectedStart(project, candidate, error); throw error; }
          return candidate;
        };
        try { runtime = await boot(); }
        catch (error) {
          // A failed optional native bundle cannot take the ordinary assistant away. Explicit lifecycle applies
          // own their rollback and do not enter this fallback.
          const optionalMatching = !this.patientMatchingGenerationOverrides.has(key) && this.patientMatchingGenerationResolver;
          const matching = optionalMatching && await optionalMatching(project).catch(() => null);
          // A retag between selection and controller admission makes the second lookup queue a refresh and return null.
          if (!matching && !(optionalMatching && error.code === 'patient_matching_release_invalid')) throw error;
          this.noteStartFinding(project, 'patient_matching_start_failed', error);
          this.patientMatchingGenerationOverrides.set(key, null);
          try { runtime = await boot(); }
          finally { this.patientMatchingGenerationOverrides.delete(key); }
        }
        finally { if (!runtime) this.startingWorkloads.delete(key); }
        if (attempt) { attempt.runtime = runtime; attempt.generation = typeof runtime.modelGatewayTokenJti === "string" ? runtime.modelGatewayTokenJti : null; }
        created = runtime;
        this.runtimes.set(key, runtime);
        this.startingWorkloads.delete(key);
        // The account's deletion began while this kernel booted: the start fails and its runtime is closed (`closeRejectedStart`).
        this.assertOwnerNotRetired(project);
        this.yieldedRuntimes.delete(key);
        this.pendingModelGatewayScopes.delete(key);
        this.scheduleEviMedWorkloadRefresh(project, runtime);
        this.scheduleIdleStop(project);
        this.scheduleQuotaMonitor(project);
        return runtime;
      }

      if (this.config.production && !this.config.allowMockRuntime) {
        throw new HttpError(503, "runtime_mock_forbidden", "Mock runtime is not allowed in production mode.");
      }

      // The fake speaks the kernel's protocol. A fake that spoke any other
      // would make every test in the suite exercise a code path production
      // does not have.
      this.noteStartStage(project, "kernel");
      const mock = await startMockDshRuntime();
      const runtime = {
        kind: "mock",
        mountedMethodPromptBytes: 0,
        url: mock.url,
        close: mock.close,
        // The mock authenticates exactly as the real 0.1.2 kernel does,
        // including on loopback, and it mints its own browser-session cookie
        // for us. Leaving it off the record here would answer 401 to every
        // call, which arrives at a caller as a bare 502 — the whole suite
        // failing on a missing credential and reporting a protocol mismatch.
        cookie: mock.cookie ?? null,
        sandboxMode: "mock",
        networkMode: null,
        workspaceDir: project.workspaceDir,
        proxyWorkspaceDir: project.workspaceDir,
        startedAt: new Date().toISOString(),
        pid: null,
        exitedAt: null,
        project,
        modelGatewayScope,
      };
      if (attempt) { attempt.runtime = runtime; attempt.generation = null; }
      created = runtime;
      this.runtimes.set(key, runtime);
      this.yieldedRuntimes.delete(key);
      this.pendingModelGatewayScopes.delete(key);
      this.scheduleIdleStop(project);
      await appendRuntimeEvent(project, "started", {
        kind: "mock",
        sandboxMode: "mock",
        networkMode: null,
      }, this.config);
      await recordRuntimeState(project, "started", {
        running: true,
        kind: runtime.kind,
        startedAt: runtime.startedAt,
        pid: runtime.pid,
        exitedAt: runtime.exitedAt,
        sandboxMode: runtime.sandboxMode,
        networkMode: runtime.networkMode,
        containerName: null,
      });
      this.scheduleQuotaMonitor(project);
      return runtime;
    });
    const startupScope = { key, promise: /** @type {Promise<any>|null} */ (null), attempt, open: true };
    // A start that fails after `create` registered its runtime — the
    // admission's COMMIT is the usual place — closes that runtime before it
    // settles, so whoever waits for this promise (every joined caller, and a
    // stop) sees the failure only once the close is done. The close failing
    // is on the record as `cleanup_failed` with its retry entry; the start
    // still fails with its own cause.
    const started = Promise.resolve().then(() => this.runtimeStartScope.run(startupScope, async () => {
      try { return await (withPluginAdmission && this.pluginService ? this.withRuntimeStartAdmission(project, create, admissionWaitMs) : create()); }
      finally { startupScope.open = false; }
    })).catch(async (error) => {
      if (created) await this.closeRejectedStart(project, created, error).catch(() => {});
      throw error;
    });
    startupScope.promise = started;
    this.starts.set(key, started);
    this.startChecks.set(key, new AbortController());
    try {
      const runtime = await started;
      if (creationSkipped) return runtime;
      // A caller already inside its own transaction (a dispatch inside its
      // admission, an apply's generation transaction) runs this start in place
      // with a nested admission (`startRequest`), so the COMMIT that decides
      // whether the start happened is that caller's and comes after this
      // returns. If it fails, the runtime it created is closed the same way.
      if (runtime === created) this.pluginService?.database?.afterRollback?.((/** @type {unknown} */ error) => this.closeRejectedStart(project, runtime, error));
      this.startFailures.delete(key);
      this.noteRoomFound(project);
      if (runtime === created) this.observeMemoryRegistration(project, runtime);
      try {
        this.onRuntimeStart(project, runtime);
      } catch (error) {
        // A live-stream attachment failure must not fail the run itself; request/response calls never depend on it.
        noteIsolatedFailure("evimed_runtime_start_hook_failures_total", error);
      }
      return runtime;
    } catch (error) {
      // Kept for the waiting shell. The start that failed is usually the one a
      // frame document triggered, and a refusal served into a frame is a page
      // the shell cannot read the status of: on 2026-09-15 a 429 for the one
      // runtime slot this deployment had was shown as "cold starts sometimes
      // take longer", and the retry looped forever. The status it polls says
      // what happened instead.
      // A guess refused for want of room is no answer to anyone waiting: the
      // frame that opens this project next makes its own room.
      if (!(this.speculativeStarts.has(key) && (error?.code === ROOM_FULL_CODE || error?.code === "runtime_limit_exceeded"))) {
        this.startFailures.set(key, {
          code: typeof error?.code === "string" ? error.code : "runtime_start_failed",
          status: Number.isSafeInteger(error?.status) ? error.status : 502,
          at: Date.now(),
        });
      }
      throw error;
    } finally {
      if (this.starts.get(key) === started) {
        this.starts.delete(key);
        this.startChecks.delete(key);
        this.startProgress.delete(key);
        this.openingStarts.delete(key);
        this.dispatchStarts.delete(key);
        this.speculativeStarts.delete(key);
      }
    }
  }

  async startKernel(project, modelGatewayScope = null, modelGatewayProfile = "") {
    const key = this.key(project);
    const startupId = this.config.memoryEngineEnabled === true ? randomId("startup_") : null;
    const observe = (step, operation) => this.observeStartupStep(project, step, startupId, operation);
    const contextPolicy = await this.contextPolicyFor(project);
    if (contextPolicy.kind === "geo-project" && this.config.runtimeProvider === "agentbay") throw new HttpError(409, "runtime_context_provider_unsupported", "The selected provider cannot prove an immutable shared context mount.");
    const contextGeneration = contextPolicy.kind === "geo-project" ? await this.prepareSharedContext(project, contextPolicy) : null;
    const port = await freePort();
    // Only the controller protocol still carries this: its `startRuntime` field
    // is validated on the privileged side and the launch plan no longer uses
    // it. The retired kernel's HTTP server authenticated with it; this one
    // authenticates with the browser-session cookie minted in
    // `syncRuntimeDshProfile`, so nothing inside the container reads a password.
    const password = randomId("pw_");
    // What the provider cannot start without, refused before anything is
    // written: Docker's daemon, AgentBay's settings.
    await observe("provider_preflight", () => this.provider.preflight?.());
    let pluginConfig = this.pluginOverrides?.get(key) ?? (this.pluginService
      ? (await observe("plugin_config", () => this.pluginService.get(project.userId, project))).desired
      : { revision: 0, enabled: true, settings: { timeoutMs: 15000 } });
    // Before the plan, because the plan reads the result: both this side and
    // the privileged controller decide whether to mount the directory by
    // looking at it. Rebuilt every launch, so a method retired between two runs
    // is gone from the next one.
    const mountedMethods = contextGeneration?.mounted ?? await observe("capsule_methods", () => this.syncCapsuleMethods(project));
    const capsuleMethodsMounted = mountedMethods.count;
    let personalSkillGeneration = this.personalSkillOverrides.get(key) ?? null;
    // An exclusive composite apply already froze its personal reference/pins.
    // First-boot personal reconciliation would write a new document revision
    // after that freeze and invalidate the worker's post-replacement guard.
    if (!contextGeneration && !this.personalSkillOverrides.has(key) && !this.extensionGenerationOverrides.has(key) && this.personalSkillGenerations) {
      try { personalSkillGeneration = await observe("personal_skills", () => this.personalSkillGenerations.prepareForRuntime(project)); }
      catch {
        // Preparation failed before current identity compatibility could be
        // established. Ordinary research starts without optional personal bytes
        // (and without the project's optional choices, which the generation
        // state records as not in effect).
        personalSkillGeneration = null;
      }
    }
    let extensionGeneration = this.extensionGenerationOverrides.get(key) ?? null;
    if (!contextGeneration && !this.extensionGenerationOverrides.has(key) && this.extensionGenerationResolver) {
      try {
        extensionGeneration = await observe("extension_generation", async () => {
          const resolved = await this.extensionGenerationResolver(project);
          if (resolved) await this.prepareGeneration(project, resolved);
          return resolved;
        });
      }
      catch { extensionGeneration = null; }
    }
    // The installed plugin composite re-stamped with the personal generation this start mounts. Optional, like the rest of
    // this preparation: it runs only where the project's selected plugins are functionally the installed ones
    // (`whenUnchanged`; any other difference is the plugin apply worker's), never for a shared 循证 GEO context (which
    // mounts neither half), and any failure starts the project with the personal generation alone and is recorded.
    // A null personal generation is the ordinary baseline (`rebasePersonal`): an installed composite stamped with personal
    // skills the project no longer selects is re-stamped without them rather than unmounted.
    const rebaseComposite = async () => {
      if (contextGeneration || this.extensionGenerationOverrides.has(key) || !this.rebasePersonalComposite) return null;
      try { return (await observe("composite_rebase", () => this.rebasePersonalComposite(project, personalSkillGeneration, { whenUnchanged: true }))) ?? null; }
      catch (error) { this.noteStartFinding(project, "extension_composite_rebase_failed", error); return null; }
    };
    if (!extensionGeneration && personalSkillGeneration) extensionGeneration = await rebaseComposite();
    if (contextGeneration) { personalSkillGeneration = null; extensionGeneration = null; }
    if (extensionGeneration && !this.extensionGenerationOverrides.has(key)
      && !samePersonalPackages(extensionGeneration.projection.personal, personalSkillGeneration)) {
      // A fresh personal apply/removal must never be overwritten by an older
      // composite stamp. "Fresh" is a change of the skills themselves: a
      // generation's reference embeds the runtime image, so after a release the
      // reference of every project's personal skills differs from the one the
      // composite was stamped with while the skills are what they were — and
      // comparing references unmounted the installed extension of every project
      // that also has personal skills (2026-10-04). Rebased where it can be;
      // otherwise the extension waits and the personal generation starts alone.
      extensionGeneration = await rebaseComposite();
    }
    if (extensionGeneration) {
      const legacy = extensionGeneration.projection.plugins.find(plugin => plugin.compatibility === 'legacy-citation-v1');
      if (legacy) pluginConfig = { revision: legacy.configRevision, enabled: legacy.enabled, settings: legacy.settings };
      const personalRef = extensionGeneration.projection.personal.reference;
      if (personalRef) {
        const selected = await observe("personal_skills_verify", () => this.verifyPersonalSkillGeneration(project, personalRef, extensionGeneration.identity.baseRuntimeImageDigest));
        personalSkillGeneration = selected;
      }
      else personalSkillGeneration = null;
    }
    // What the learned half contributed, kept on the runtime so the run ledger
    // can say which revision of which method was in the room. A digest recorded
    // at mount time is the only record that survives the container.
    this.lastMountedLearnedMethods.set(this.key(project), mountedMethods.learned ?? []);
    this.lastMountedCapsuleMethods.set(this.key(project), mountedMethods.capsule ?? []);
    // The provider's own preparation: a container's plan, directories and
    // orphan cleanup, or a cloud session with the project's files carried in.
    // The memory gateway's address, read once per launch: empty when the deployment has no memory engine.
    const memoryGatewayUrl = await observe("memory_gateway_plan", () => this.memoryGatewayUrlFor(project));
    // And whether the project is a 「循证 GEO」 one: the method pack is mounted for it alone (`geoSkillsFor`).
    const geoSkills = await this.geoSkillsFor(project);
    const remediation = contextGeneration ? await remediateStartupContext(this.config, project, contextPolicy) : [];
    let patientMatchingGeneration = this.patientMatchingGenerationOverrides.get(key) ?? null;
    if (!contextGeneration && !this.patientMatchingGenerationOverrides.has(key) && this.patientMatchingGenerationResolver) {
      try { patientMatchingGeneration = await this.patientMatchingGenerationResolver(project); if (patientMatchingGeneration) await this.preparePatientMatchingGeneration(project, patientMatchingGeneration); }
      catch (error) {
        this.noteStartFinding(project, "patient_matching_generation_unavailable", error);
        if (patientMatchingGeneration && error.code === 'patient_matching_release_invalid') {
          await this.patientMatchingGenerationResolver(project).catch(() => null);
        }
        patientMatchingGeneration = null;
      }
    }
    const plan = await observe("provider_prepare", () => this.provider.prepare(project, { port, pluginConfig, capsuleMethodsMounted, personalSkillGeneration, extensionGeneration, patientMatchingGeneration, memoryGatewayUrl, geoSkills, modelGatewayProfile, contextGeneration }));

    // Nothing is copied into a project any more: the image carries the skill
    // roots and the agent packages read-only, shared across every project. The
    // three counters below stay in the ledger because a record written before
    // this change carries them, and a reader that stops finding a field cannot
    // tell "zero" from "an older record".
    const skillsCopied = 0;
    const agentSkillsCopied = 0;
    const agentsGenerated = 0;
    let mcpSync = {
      copied: 0,
      configured: 0,
      workloadTokenFile: null,
      workloadTokenRefreshMs: null,
    };
    let modelGatewaySync = { configured: 0, token: null, payload: null };
    // Declared beside the other sync results rather than inside the `try`
    // below: the runtime record that mints the cookie from it is built after
    // that block closes, and a `let` inside it is simply not in scope there.
    // Tests never caught it because they take the mock path, which carries its
    // own cookie; lint did.
    /** @type {string | null} */
    let browserSessionSecret = null;
    try {
      // The kernel takes the general skills, the specialist packages and the
      // MCP command as rows of one generated file (`renderProfilePatch`)
      // rather than as separate managed config trees copied per project — the
      // general skills and the MCP source are baked into the image instead
      // (read-only, shared across every project), so there is nothing to copy
      // here. The retired kernel needed three copying passes at this point;
      // they are gone with it.
      const dshSync = await observe("profile_bootstrap", () => this.provider.bootstrap(project, plan, { budgetScope: modelGatewayScope }));
      if (dshSync.workloadTokenFile) this.startingWorkloads.set(key, { workloadTokenFile: dshSync.workloadTokenFile });
      mcpSync = {
        copied: 0,
        configured: dshSync.configured ? 1 : 0,
        workloadTokenFile: dshSync.workloadTokenFile,
        workloadTokenRefreshMs: dshSync.workloadTokenRefreshMs,
      };
      modelGatewaySync = {
        configured: dshSync.providerConfigured ? 1 : 0,
        token: dshSync.token ?? null,
        payload: dshSync.payload ?? null,
      };
      browserSessionSecret = dshSync.browserSessionSecret ?? null;
    } catch (error) {
      await appendRuntimeEvent(project, "bootstrap_failed", {
        kind: RUNTIME_KERNEL_NAME,
        sandboxMode: plan.sandboxMode,
        networkMode: this.config.runtimeNetworkMode,
        containerName: plan.containerName ?? null,
        error: error?.code ?? "runtime_bootstrap_failed",
      }, this.config);
      await recordRuntimeState(project, "failed", {
        running: false,
        kind: RUNTIME_KERNEL_NAME,
        startedAt: null,
        pid: null,
        exitedAt: null,
        sandboxMode: plan.sandboxMode,
        networkMode: this.config.runtimeNetworkMode,
        containerName: plan.containerName ?? null,
        skillsCopied,
        agentSkillsCopied,
        agentsGenerated,
        capsuleMethodsMounted,
        mcpServersCopied: mcpSync.copied,
        mcpServersConfigured: mcpSync.configured,
        error: "runtime_bootstrap_failed",
      });
      // Carry the specific cause. Bootstrap has half a dozen distinct failures —
      // a config entry that does not look platform-managed, a skill directory
      // that will not copy, a missing model config — and collapsing them all to
      // runtime_bootstrap_failed left the real code only in a ledger file inside
      // a Docker volume. A project that could not start its runtime reported the
      // same sentence whatever was wrong with it.
      const cause = typeof error?.code === "string" && error.code ? error.code : "runtime_bootstrap_failed";
      throw new HttpError(
        error?.status === 409 ? 409 : 500,
        cause,
        `Runtime configuration bootstrap failed before startup (${cause}).`,
      );
    }
    await appendRuntimeEvent(project, "starting", {
      kind: RUNTIME_KERNEL_NAME,
      sandboxMode: plan.sandboxMode,
      networkMode: this.config.runtimeNetworkMode,
      cpuLimit: this.config.runtimeCpuLimit,
      memoryLimit: this.config.runtimeMemoryLimit,
      containerName: plan.containerName ?? null,
      skillsCopied,
      agentSkillsCopied,
      agentsGenerated,
      capsuleMethodsMounted,
      mcpServersCopied: mcpSync.copied,
      mcpServersConfigured: mcpSync.configured,
    }, this.config);
    await recordRuntimeState(project, "starting", {
      running: false,
      kind: RUNTIME_KERNEL_NAME,
      startedAt: null,
      pid: null,
      exitedAt: null,
      sandboxMode: plan.sandboxMode,
      networkMode: this.config.runtimeNetworkMode,
      containerName: plan.containerName ?? null,
      skillsCopied,
      agentSkillsCopied,
      agentsGenerated,
      capsuleMethodsMounted,
      mcpServersCopied: mcpSync.copied,
      mcpServersConfigured: mcpSync.configured,
    });
    this.noteStartStage(project, "kernel");
    let child;
    try {
      if (contextGeneration) await this.assertSharedDesired(project, contextGeneration);
      this.assertOwnerNotRetired(project);
      child = await observe("provider_launch", () => this.independentWork(() => this.provider.launch(project, plan, { port, password })));
      for (const item of plan.degraded ?? []) this.noteStartFinding(project, `${String(item.feature).replace(/[^a-z0-9]+/gi, "_")}_not_mounted`, { code: item.code });
      // The personal generation was not mounted, so it is not recorded as mounted for this runtime.
      if ((plan.degraded ?? []).some((/** @type {any} */ item) => item.feature === "personal-skills")) personalSkillGeneration = null;
    } catch (error) {
      // A provider that holds something outside this process — a cloud
      // session — lets it go and says why; the Docker provider has nothing to
      // abandon and fails exactly as it always did.
      if (typeof this.provider.abandon === "function") {
        await this.provider.abandon(project, plan).catch(() => {});
        await appendRuntimeEvent(project, "failed", {
          kind: RUNTIME_KERNEL_NAME,
          sandboxMode: plan.sandboxMode,
          containerName: plan.containerName ?? null,
          error: typeof error?.code === "string" ? error.code : "runtime_launch_failed",
        }, this.config);
        await recordRuntimeState(project, "failed", {
          running: false, kind: RUNTIME_KERNEL_NAME, startedAt: null, pid: null, exitedAt: null,
          sandboxMode: plan.sandboxMode, networkMode: plan.networkMode ?? null, containerName: plan.containerName ?? null,
          capsuleMethodsMounted, error: typeof error?.code === "string" ? error.code : "runtime_launch_failed",
        });
      }
      throw error;
    }
    const runtimeUrl = plan.runtimeUrl ?? `http://127.0.0.1:${port}`;
    const browserSessionAuthority = new URL(runtimeUrl).host;
    const runtime = {
      pluginConfig: plan.pluginConfig,
      searchTopics: plan.searchTopics ? { ...plan.searchTopics, tokenFile: path.join(plan.dshHomeDir, SEARCH_TOPICS_TOKEN_FILE),
        tokenRoot: plan.contextGeneration ? this.config.dataDir : project.rootDir } : null,
      contextGeneration: plan.contextGeneration ?? null,
      contextLaunchReceipt: null,
      personalSkillGeneration,
      degraded: plan.degraded ?? [],
      personalSkillsRuntimeDir: plan.personalSkillsRuntimeDir ?? PERSONAL_SKILLS_RUNTIME_DIR,
      builtinPlugins: { annotation: this.config.runtimeAnnotationEnabled !== false && !(personalSkillGeneration?.platformSkills?.disabledPlugins ?? []).includes('annotation'),
        mermaid: this.config.runtimeMermaidEnabled !== false && !(personalSkillGeneration?.platformSkills?.disabledPlugins ?? []).includes('mermaid') },
      extensionGeneration,
      patientMatchingGeneration,
      patientMatchingProven: false,
      // The memory gateway address this runtime was launched with (empty when the deployment has no memory engine).
      memoryGatewayUrl: String(plan.memoryGatewayUrl ?? ""),
      startupId,
      // Whether it was launched with the GEO method pack mounted.
      geoSkills: plan.geoSkills === true,
      // The kernel that is actually running, from one binding. This was once
      // the literal `opencode` written out in twelve places, so every `exited`,
      // `cleaned_orphan` and state record a DSH container produced was labelled
      // with a kernel that had not run it — harmless on its own, and
      // kernel-blind for any reader that branches on it.
      kind: RUNTIME_KERNEL_NAME,
      url: runtimeUrl,
      socketPath: plan.socketPath ?? null,
      // Bound to the authority the kernel will actually receive in the `Host`
      // header, which is the URL's host even when the connection is dialled
      // over a unix socket. The kernel derives its cookie name from what it
      // received, so a cookie minted for anything else is not a weaker
      // credential — it is a different cookie the kernel never looks for.
      // Every HTTP request and mux reconnect reads this field. A startup-only
      // cookie expires after 24 hours even while its runtime remains healthy.
      // Renew with the same kernel secret, retaining the bounded lifetime and
      // authority binding without rotating credentials or interrupting a turn.
      get cookie() {
        return browserSessionSecret
          ? browserSessionCookie({ secret: browserSessionSecret, authority: browserSessionAuthority })
          : null;
      },
      sandboxMode: plan.sandboxMode,
      networkMode: plan.networkMode ?? this.config.runtimeNetworkMode,
      workspaceDir: project.workspaceDir,
      proxyWorkspaceDir: plan.proxyWorkspaceDir ?? project.workspaceDir,
      // What a remote session's guest reported: kernel release, Landlock.
      sandbox: this.provider.describe?.(child) ?? null,
      child,
      startedAt: new Date().toISOString(),
      pid: child.pid,
      containerName: plan.containerName ?? null,
      skillsCopied,
      agentSkillsCopied,
      agentsGenerated,
      capsuleMethodsMounted,
      mountedMethodPromptBytes: mountedMethods.promptBytes,
      // The conversations the methods were already rewritten for (`refreshCapsuleMethods`), and the version of the selection now there.
      methodSessions: new Set(),
      servedMethodDirectories: new Set((mountedMethods.learned ?? []).map((method) => learnedMethodDirectoryName(method.id))),
      methodsVersion: mountedMethods.version ?? null,
      workloadTokenFile: mcpSync.workloadTokenFile,
      workloadTokenRefreshMs: mcpSync.workloadTokenRefreshMs,
      modelGatewayToken: modelGatewaySync.token,
      modelGatewayTokenJti: modelGatewaySync.payload?.jti ?? null,
      modelGatewayScope: modelGatewaySync.payload?.runId ? {
        runId: modelGatewaySync.payload.runId,
        dailyLimit: modelGatewaySync.payload.dailyLimit,
        weeklyLimit: modelGatewaySync.payload.weeklyLimit,
        runLimit: modelGatewaySync.payload.runLimit,
      } : null,
      // The reason the reservation gave (the signed scope carries no such word): read by `boundedLockReason`.
      boundedReason: modelGatewayScope?.reason ?? null,
      exitedAt: null,
      spawnError: null,
      project,
      close: async () => this.provider.close(project, plan, child),
    };
    // Keep the credential out of generic runtime enumeration/serialization.
    Object.defineProperty(runtime, "cookie", { enumerable: false });
    /** @type {any} */ (child).once("error", (err) => this.independentWork(() => {
      runtime.spawnError = err;
      runtime.exitedAt = new Date().toISOString();
      const current = this.runtimes.get(key);
      if (current === runtime) this.runtimes.delete(key);
      this.deactivateModelGatewayRuntime(runtime);
      this.clearIdleTimer(key);
      this.clearQuotaMonitor(key);
      this.clearEviMedWorkloadRefresh(key);
      this.runtimeActivity.delete(key);
      void this.notifyRuntimeStop(project, runtime, "failed");
      void recordRuntimeState(project, "failed", {
        running: false,
        kind: runtime.kind,
        startedAt: runtime.startedAt,
        pid: runtime.pid,
        exitedAt: runtime.exitedAt,
        sandboxMode: runtime.sandboxMode,
        networkMode: runtime.networkMode,
        containerName: runtime.containerName,
        skillsCopied: runtime.skillsCopied,
        agentSkillsCopied: runtime.agentSkillsCopied,
        agentsGenerated: runtime.agentsGenerated,
        capsuleMethodsMounted: runtime.capsuleMethodsMounted,
        error: err instanceof Error ? err.message : String(err),
      });
    }));
    // `(code, signal)`, not `()`.
    //
    // Node hands the exit status to this callback and it was discarded, so the
    // ledger's `exited` record carried a pid, a container name and a timestamp
    // and nothing about why. A 19-minute run ended with no explanation
    // available anywhere: the container was started `--rm` so docker had
    // already deleted it, and this host's `docker events` does not retain
    // history. The status was in the argument list the whole time.
    /** @type {any} */ (child).once("exit", (/** @type {number|null} */ code, /** @type {string|null} */ signal) => this.independentWork(() => {
      runtime.exitedAt = new Date().toISOString();
      runtime.exitCode = typeof code === "number" ? code : null;
      runtime.exitSignal = signal ?? null;
      runtime.exitOutput = String(/** @type {any} */ (child).exitOutput ?? "");
      const current = this.runtimes.get(key);
      if (current === runtime) this.runtimes.delete(key);
      this.deactivateModelGatewayRuntime(runtime);
      this.clearIdleTimer(key);
      this.clearQuotaMonitor(key);
      this.clearEviMedWorkloadRefresh(key);
      this.runtimeActivity.delete(key);
      if (runtime.closedByManager) return;
      void this.notifyRuntimeStop(project, runtime, "failed");
      void appendRuntimeEvent(project, "exited", {
        kind: runtime.kind,
        sandboxMode: runtime.sandboxMode,
        pid: runtime.pid,
        containerName: runtime.containerName,
        exitedAt: runtime.exitedAt,
        // Why, not just when. 137 with a signal is a kill; 137 without one is
        // usually the kernel's OOM killer, and the two lead to opposite fixes.
        exitCode: runtime.exitCode,
        exitSignal: runtime.exitSignal,
        // The container's last words, already bounded by the tail buffer. A
        // run whose kernel refused to start says so here and nowhere else.
        exitOutput: runtime.exitOutput ? String(runtime.exitOutput).slice(-RUNTIME_EXIT_OUTPUT_BYTES) : "",
        // What the run reached before it stopped. 137 is SIGKILL and says
        // nothing about who sent it: the cgroup OOM killer and an operator's
        // `docker kill` produce the same code, and the peaks are what tell
        // them apart. Both ceilings killed a run on consecutive attempts.
        peakPids: runtime.peakPids ?? null,
        peakMemoryBytes: runtime.peakMemoryBytes ?? null,
      }, this.config);
      // Removed here, after the record above has been written.
      //
      // `close()` cleans up when the manager stops a runtime, but a container
      // that dies on its own never reaches it — that was `--rm`'s job, and
      // `--rm` is what deleted the evidence before anyone could read it. The
      // order is the whole point: ask, then remove.
      this.provider.afterExit(project, plan);
      void recordRuntimeState(project, "exited", {
        running: false,
        kind: runtime.kind,
        startedAt: runtime.startedAt,
        pid: runtime.pid,
        exitedAt: runtime.exitedAt,
        sandboxMode: runtime.sandboxMode,
        networkMode: runtime.networkMode,
        containerName: runtime.containerName,
        skillsCopied: runtime.skillsCopied,
        agentSkillsCopied: runtime.agentSkillsCopied,
        agentsGenerated: runtime.agentsGenerated,
        capsuleMethodsMounted: runtime.capsuleMethodsMounted,
      });
    }));
    try {
      await observe("kernel_ready", () => this.waitUntilReady(runtime));
      this.assertStartupRunning(runtime);
      if (runtime.workloadTokenFile) {
        await observe("workload_token_refresh", () => this.provider.writeWorkloadToken(project, runtime));
        this.assertStartupRunning(runtime);
      }
      if (contextGeneration) {
        await this.assertSharedDesired(project, contextGeneration);
      }
      this.assertStartupRunning(runtime);
      this.activateModelGatewayRuntime(project, runtime);
      this.assertStartupRunning(runtime);
      await appendRuntimeEvent(project, "started", {
        kind: runtime.kind,
        sandboxMode: runtime.sandboxMode,
        networkMode: runtime.networkMode,
        pid: runtime.pid,
        containerName: runtime.containerName,
        skillsCopied: runtime.skillsCopied,
        agentSkillsCopied: runtime.agentSkillsCopied,
        agentsGenerated: runtime.agentsGenerated,
        capsuleMethodsMounted: runtime.capsuleMethodsMounted,
      }, this.config);
      await recordRuntimeState(project, "started", {
        running: true,
        kind: runtime.kind,
        startedAt: runtime.startedAt,
        pid: runtime.pid,
        exitedAt: runtime.exitedAt,
        sandboxMode: runtime.sandboxMode,
        networkMode: runtime.networkMode,
        containerName: runtime.containerName,
        skillsCopied: runtime.skillsCopied,
        agentSkillsCopied: runtime.agentSkillsCopied,
        agentsGenerated: runtime.agentsGenerated,
        capsuleMethodsMounted: runtime.capsuleMethodsMounted,
        sandbox: runtime.sandbox,
      });
      // Publish durable success only after activation and startup publication.
      // A failed activation must leave no positive historical proof.
      if (contextGeneration) {
        await this.assertSharedDesired(project, contextGeneration);
        runtime.contextLaunchReceipt = await this.recordContextLaunch(project, runtime, plan, contextGeneration, remediation);
      }
    } catch (err) {
      this.deactivateModelGatewayRuntime(runtime);
      await runtime.close();
      await appendRuntimeEvent(project, "failed", {
        kind: runtime.kind,
        sandboxMode: runtime.sandboxMode,
        containerName: runtime.containerName,
        error: err instanceof Error ? err.message : String(err),
      }, this.config);
      await recordRuntimeState(project, "failed", {
        running: false,
        kind: runtime.kind,
        startedAt: runtime.startedAt,
        pid: runtime.pid,
        exitedAt: runtime.exitedAt,
        sandboxMode: runtime.sandboxMode,
        networkMode: runtime.networkMode,
        containerName: runtime.containerName,
        skillsCopied: runtime.skillsCopied,
        agentSkillsCopied: runtime.agentSkillsCopied,
        agentsGenerated: runtime.agentsGenerated,
        capsuleMethodsMounted: runtime.capsuleMethodsMounted,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
    return runtime;
  }

  /**
   * The project's knowledge-base directory, created empty when missing, so the
   * launch can mount it read-only (`readOnlyWorkspaceViews`). A failure leaves
   * the launch without that view rather than without a runtime.
   * @param {Record<string, any>} project
   */
  async ensureKnowledgeBaseDir(project) {
    if (!project.baseDir) return;
    const opened = await openScopedDirectoryNoFollow(project.baseDir, path.join(project.baseDir, KNOWLEDGE_BASE_DIR), { create: true })
      .catch(() => null);
    await opened?.handle.close();
  }

  /**
   * The project's directory of the library, made and brought to the entries that apply to it (`LibraryService.ensureProjectView`),
   * so the launch can mount it read-only (`readOnlyWorkspaceViews`). Without the library (a deployment with no product
   * store) there is none. A view that could not be brought right is removed there, and the launch goes ahead without it.
   * @param {Record<string, any>} project
   */
  async ensureLibraryView(project) {
    if (!this.libraryViews || !project?.userId || !project?.id) return;
    await this.libraryViews.ensure(String(project.userId), String(project.id));
  }

  async waitUntilReady(runtime) {
    // Not the per-call connect timeout: starting is not calling. See the note
    // on `runtimeReadyTimeoutMs` in config.mjs.
    //
    // The longer allowance is for a container, which is where composing a
    // plugin tree takes a minute. A host runtime starts a process that either
    // binds a port or does not, and giving it three minutes to do so would turn
    // "the binary is missing" into a three-minute wait.
    const timeoutMs = runtime.sandboxMode === "docker" || runtime.sandboxMode === "agentbay"
      ? (this.config.runtimeReadyTimeoutMs ?? this.config.runtimeProxyConnectTimeoutMs)
      : this.config.runtimeProxyConnectTimeoutMs;
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      const probeController = new AbortController();
      const probeTimeoutMs = Math.min(
        RUNTIME_READINESS_PROBE_TIMEOUT_MS,
        Math.max(1, deadline - Date.now()),
      );
      const probeTimer = setTimeout(() => {
        probeController.abort(new DOMException("Runtime readiness probe timed out.", "TimeoutError"));
      }, probeTimeoutMs);
      probeTimer.unref?.();
      try {
        // The probe is one real wire call, so it answers the question the
        // caller actually has — is the protocol up — rather than whether
        // something is listening.
        //
        // The retired kernel was probed on `/config`, which DSH does not serve
        // at all: the probe got a permanent 404, accepting anything under 500
        // hid that, and it hid the real race too — DSH binds its port before
        // mounting `/api`, so the first session call after readiness could
        // still come back `runtime_wire_protocol_mismatch`.
        //
        // 0.1.2 removed `host.describe` with the rest of ApiProxy and renamed
        // every method from dotted to slashed. `session/list` is the probe now,
        // and because 0.1.2 authenticates on loopback where 0.1.1 did not, it
        // also proves the browser-session cookie. A probe that only found a
        // listening port would pass against a kernel that refuses every call.
        const target = `${runtime.url}/api/session/list`;
        const res = await requestRuntime(runtime, target, {
          method: "POST",
          headers: {
            ...(runtime.cookie ? { cookie: runtime.cookie } : {}),
            "content-type": "application/json",
          },
          body: Buffer.from(JSON.stringify({
            type: "client-request",
            rpcId: randomId("rpc_"),
            method: "session/list",
            payload: { args: { _request: {} } },
          }), "utf8"),
          signal: probeController.signal,
        });
        const status = res.status;
        await res.body?.cancel().catch(() => {});
        if (status === 404) {
          lastError = new Error("runtime is listening but its /api routes are not mounted yet");
        } else if (status === 401) {
          // Distinct from "not up yet" on purpose: retrying will never fix it,
          // and before the cookie existed this arrived as a three-minute
          // timeout with nothing said about authentication.
          lastError = new Error("runtime refused the probe as unauthenticated (HTTP 401); its browser-session cookie is missing or was minted for another authority");
        } else if (status < 500) {
          return;
        } else {
          lastError = new Error(`runtime returned HTTP ${status}`);
        }
      } catch (err) {
        lastError = err;
      } finally {
        clearTimeout(probeTimer);
      }
      if (runtime.child?.exitCode != null || runtime.child?.signalCode != null) {
        throw new HttpError(502, "runtime_exited", runtimeExitDiagnosis(runtime, lastError));
      }
      if (runtime.spawnError) {
        throw new HttpError(502, "runtime_spawn_failed", runtime.spawnError.message);
      }
      await sleep(100);
    }
    throw new HttpError(
      504,
      "runtime_start_timeout",
      lastError instanceof Error ? lastError.message : "Runtime did not become ready in time.",
    );
  }

  async status(project) {
    const key = this.key(project);
    const runtime = this.runtimes.get(key);
    const provider = this.providerName();
    // The previous runtime's close is not confirmed yet (`failedRuntimeStops`): a start is refused until it
    // is, and the shell that is about to ask can say so first.
    const cleanupPending = this.failedRuntimeStops.has(key);
    const waits = [...(this.startAdmissionWaits.get(key)?.values() ?? [])];
    const startWait = waits.includes("memory_source_cleanup_busy") ? "memory_source_cleanup_busy" : waits.at(-1);
    if (runtime) {
      return publicRuntimeStatus(runtime, {
        stale: false,
        lastEvent: "started",
        lastUpdatedAt: runtime.startedAt,
        skillsCopied: runtime.skillsCopied,
        agentSkillsCopied: runtime.agentSkillsCopied,
        agentsGenerated: runtime.agentsGenerated,
        capsuleMethodsMounted: runtime.capsuleMethodsMounted,
        provider,
        startWait,
      });
    }
    // Where a start is, or why the last one did not happen, for the shell that
    // is waiting on it. A refusal is reported only while it is recent and no
    // start is under way: a start that followed it is the newer answer.
    const startStage = this.starts.has(key) ? this.startProgress.get(key)?.stage ?? "environment" : null;
    const failure = startStage ? null : this.startFailures.get(key);
    const startError = failure && Date.now() - failure.at < START_FAILURE_VISIBLE_MS
      ? { code: failure.code, status: failure.status, at: new Date(failure.at).toISOString() }
      : null;
    const fields = { provider, startStage, startError, cleanupPending, startWait };
    const state = await readRuntimeState(project);
    if (state) return publicRuntimeStatusFromState(state, fields);
    return publicRuntimeStatus(null, fields);
  }

  runtimeWorkspaceRoot(project) {
    const runtime = this.runtimes.get(this.key(project));
    return runtime?.proxyWorkspaceDir ?? project.workspaceDir;
  }

  /**
   * The same root, asked by the run ledger right before the delivery gate
   * reads a finished run's files: a provider whose runtime writes somewhere
   * other than the host copy brings that copy up to date first (plan §3.1
   * #4). A sync that fails or does not finish leaves the gate the host copy
   * as it is — the gate still runs, and the Context's own upload is the net.
   * @param {Record<string, any>} project
   */
  async workspaceRootForDelivery(project) {
    await this.provider.beforeDelivery?.(project)?.catch?.(() => {});
    return this.runtimeWorkspaceRoot(project);
  }

  /**
   * A control-plane write into the workspace that a running remote kernel
   * must see too. The host copy is already written; this carries it over.
   * @param {Record<string, any>} project @param {string} relative @param {string} content @param {boolean} required
   */
  async mirrorWorkspaceWrite(project, relative, content, required = false) {
    if (typeof this.provider.mirrorWrite !== "function") return;
    try {
      await this.provider.mirrorWrite(project, relative, content);
    } catch (error) {
      if (required) throw error;
      noteIsolatedFailure("evimed_runtime_mirror_write_failures_total", error);
    }
  }

  /**
   * A researcher's upload that a running remote kernel should see now; the
   * host copy is already written. Workspace files and the base project's knowledge
   * view are mapped separately, including when the active workspace is a subdirectory.
   * @param {Record<string, any>} project @param {string} file absolute host path @param {Buffer} content
   */
  async mirrorWorkspaceUpload(project, file, content) {
    if (typeof this.provider.mirrorUpload !== "function") return false;
    const relative = this.runtimeUploadRelativePath(project, file);
    if (!relative) return false;
    try { return await this.provider.mirrorUpload(project, relative, content); }
    catch { return false; }
  }

  runtimeUploadRelativePath(project, file) {
    const baseKnowledge = project.baseDir ? path.join(project.baseDir, KNOWLEDGE_BASE_DIR) : null;
    const knowledgeRelative = baseKnowledge ? path.relative(path.resolve(baseKnowledge), path.resolve(file)) : null;
    const workspaceRelative = path.relative(path.resolve(project.workspaceDir), path.resolve(file));
    const within = relative => relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    return within(knowledgeRelative) ? `${KNOWLEDGE_BASE_DIR}/${knowledgeRelative.split(path.sep).join("/")}`
      : within(workspaceRelative) ? workspaceRelative.split(path.sep).join("/") : null;
  }

  runtimeReplicaIdentity(project) {
    if (typeof this.provider.mirrorUploadIdentity === "function") return this.provider.mirrorUploadIdentity(project);
    return this.runtimes.get(this.key(project))?.containerName ?? null;
  }

  /** Internal replica receipt. The public boolean wrapper retains its existing contract. */
  async mirrorWorkspaceUploadReceipt(project, file, content) {
    const sha256 = createHash("sha256").update(content).digest("hex");
    const provider = this.providerName();
    const relative = this.runtimeUploadRelativePath(project, file);
    const base = { provider, sha256, relativePath: relative, runtimeIdentity: null };
    if (!relative) return { ...base, state: "retryable-failure", code: "runtime_replica_path_unmapped" };
    if (provider === "docker" && typeof this.provider.mirrorUpload !== "function") return { ...base, state: "not-needed", code: "local-bind-mount" };
    const transfer = async () => {
      if (typeof this.provider.mirrorUploadReceipt === "function") {
        try { return { ...base, ...await this.provider.mirrorUploadReceipt(project, relative, content) }; }
        catch { return { ...base, state: "retryable-failure", code: "runtime_replica_upload_failed" }; }
      }
      const runtime = this.runtimes.get(this.key(project));
      if (!runtime) return { ...base, state: "deferred", code: "runtime_replica_not_active" };
      const runtimeIdentity = runtime.containerName ?? runtime.id ?? null;
      if (typeof this.provider.mirrorUpload !== "function") return { ...base, runtimeIdentity, state: "retryable-failure", code: "runtime_replica_unsupported" };
      try {
        const accepted = await this.provider.mirrorUpload(project, relative, content);
        if (this.runtimes.get(this.key(project)) !== runtime) return { ...base, runtimeIdentity, state: "retryable-failure", code: "runtime_replica_changed" };
        return { ...base, runtimeIdentity, state: accepted ? "acknowledged" : "retryable-failure",
          ...(accepted ? {} : { code: "runtime_replica_upload_failed" }) };
      } catch { return { ...base, runtimeIdentity, state: "retryable-failure", code: "runtime_replica_upload_failed" }; }
    };
    // Replica delivery is derived work. Bound the account/source fence even if a provider
    // loses its response; late writes target immutable content, and never publish an acknowledgment.
    const timeoutMs = Math.min(5000, Math.max(1, Number(this.config.runtimeProxyConnectTimeoutMs) || 5000));
    let timer;
    try {
      return await Promise.race([transfer(), new Promise(resolve => {
        timer = setTimeout(() => resolve({ ...base, runtimeIdentity: this.runtimeReplicaIdentity(project),
          state: "retryable-failure", code: "runtime_replica_timeout" }), timeoutMs);
      })]);
    } finally { clearTimeout(timer); }
  }

  /** Every call into a runtime container needs a deadline. Without one, a socket
   *  that accepts and never answers parks the caller forever, and every guard
   *  built on counting polls stops counting. The connect timeout is the right
   *  scale here: these are local reads of a container's own state, not model
   *  work.
   *  @param {(signal: AbortSignal) => Promise<any>} operation
   *  @param {string} code @param {string} message */
  async withRuntimeDeadline(operation, code, message) {
    const timeoutMs = positiveLimit(this.config.runtimeProxyConnectTimeoutMs) ?? 30_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(message)), timeoutMs);
    timer.unref?.();
    try {
      return await operation(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        process.stderr.write(`${code}: no answer within ${timeoutMs}ms\n`);
        throw new HttpError(504, code, message);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The whole run, as the ledger reads it.
   *
   * The history arrives as a session event log, is normalized by
   * `sessionTranscript`, then projected into the message shape the ledger has
   * always read. The projection is a migration step with a stated end (see
   * `transcriptToLedgerMessages`), not a permanent compatibility layer.
   */
  async sessionMessages(project, sessionId, { wake = true, parentSessionId = null } = {}) {
    const transcript = await this.sessionTranscript(project, sessionId, { wake, parentSessionId });
    return transcriptToLedgerMessages(transcript);
  }

  /**
   * The exact session's used and pending model policy, without activating it.
   * @param {Record<string, any>} project @param {string} sessionId
   * @returns {Promise<Record<string, any> | null>}
   */
  async sessionModelSelection(project, sessionId) {
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) return null;
    this.beginProxy(project);
    try {
      const projection = await this.withRuntimeDeadline(
        (signal) => this.callKernel(runtime, project, "session/projections", { request: { sessionId: safeId(sessionId, "session id") } }, signal),
        "runtime_history_unavailable", "Runtime model selection did not answer in time.",
      );
      return projection?.values?.modelSelection ?? null;
    } finally { this.endProxy(project); }
  }

  /** @param {Record<string,any>} project @param {string} parentSessionId */
  async subagentCatalogue(project, parentSessionId) {
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) return [];
    this.beginProxy(project);
    try {
      return await this.withRuntimeDeadline(
        (signal) => this.callKernel(runtime, project, "session/projections", { request: { sessionId: parentSessionId } }, signal),
        "runtime_history_unavailable",
        "Runtime subagent catalogue did not answer in time.",
      ).then(subagentListItems);
    } finally {
      this.endProxy(project);
    }
  }

  /**
   * The address a direct child of `parentSessionId` must be read at, or null
   * when the kernel's catalogue does not list it. Never composed from a guess:
   * the kernel checks the mode against the child's descriptor.
   *
   * @param {Record<string, any>} project @param {string} parentSessionId @param {string} childSessionId
   */
  async subagentAddressFor(project, parentSessionId, childSessionId) {
    const rows = await this.subagentCatalogue(project, parentSessionId);
    const row = rows.find((item) => (item?.id ?? item?.childSessionId) === childSessionId);
    return row ? subagentAddress(parentSessionId, row) : null;
  }

  /**
   * The run as `@evimed/domain` describes it: the kernel's event log,
   * normalized into the one vocabulary every caller reads.
   *
   * A subagent session cannot be read at its own id — the kernel refuses it with
   * "subagent Sessions require their durable parent address" — so a caller that
   * knows the session's parent passes `parentSessionId` and the address is
   * resolved here, from the kernel's own child catalogue. Resolved in ONE place
   * on purpose: the first fix composed the address inside the transcript
   * collector only, and the delivery gate's own reader of delegated sessions
   * kept asking at the bare id, swallowed the refusal, and so never saw a single
   * source file a child had preserved. Every clinical-evidence run that
   * delegated its full-text retrieval was refused for "a path no evidence tool
   * reported preserving" that a child had in fact preserved.
   */
  async sessionTranscript(project, sessionId, { wake = true, address = null, parentSessionId = null, currentTurn = false, maxPages = 200, beforeSeq: requestedBeforeSeq = undefined } = {}) {
    const runtime = wake ? await this.start(project) : this.runtimes.get(this.key(project));
    if (!runtime) {
      throw new HttpError(409, "runtime_not_running", "Runtime is not running for session history monitoring.");
    }
    // Before this call's own proxy slot is taken: the catalogue read takes one
    // of its own, and a nested pair would count double against the capacity.
    if (!address && parentSessionId) {
      address = await this.subagentAddressFor(project, parentSessionId, sessionId);
    }
    this.beginProxy(project);
    try {
      // Pages, not one flat array, because they are joined with `flat()` at the
      // end rather than spread into `unshift`. Spreading passes every element
      // as a call argument, and the comment below records pages of 130k chunk
      // events: `entries.unshift(...pageEntries)` threw `Maximum call stack
      // size exceeded` on exactly such a page, every poll, so a finished run
      // sat `running` forever while the monitor logged the same line each time.
      // The engine's argument limit is not a number this code should be near.
      // 0.1.2 makes the caller name the sequence it is reading through, and a
      // number past the end returns NOTHING rather than the tail — so asking
      // for "everything" with a large constant would read as an empty run,
      // which is the exact failure this whole transcript path exists to make
      // impossible. The head sequence is published per session by
      // `session/list` as `projections.asOfSeq`.
      const listed = await this.withRuntimeDeadline(
        (signal) => this.callKernel(runtime, project, "session/list", { _request: {} }, signal),
        "runtime_history_unavailable",
        "Runtime session list did not answer in time.",
      );
      const head = sessionListItems(listed)
        .find((item) => String(item?.sessionId) === String(sessionId));
      const throughSeq = Number(head?.projections?.asOfSeq ?? NaN);
      if (!Number.isFinite(throughSeq)) {
        // A session the kernel has not created yet has produced nothing, and
        // that is the baseline every run starts from rather than a failure —
        // the paging loop below has always treated `runtime_session_not_found`
        // exactly this way, and reading the head sequence first must not turn
        // the same fact into an error one step earlier. It did: every dispatch
        // began by reading a transcript for a session that does not exist yet,
        // so the whole ledger answered 502 before any gate ran.
        //
        // The adapter's own `transcript()` throws on the same condition on
        // purpose, and the two are not in conflict: it is read once a run has
        // finished, where "the kernel never heard of this session" really is an
        // error, while this path is read from the first moment of a run.
        return normalizeTranscript(sessionId, []);
      }
      // What an earlier whole read of this session left (E8-26): the run monitor reads every session's whole history every 500 ms,
      // which re-read the same pages each time. A whole read that reached the session's start is kept, and a later one reads only
      // the records after it - the log is append-only, a record at or below a head the kernel published never changes - and joins
      // them on. Only the default whole read (no `currentTurn`, no `beforeSeq`, the default page bound), only on the same runtime,
      // and only when the earlier read was not truncated: every other read walks the pages exactly as before.
      const cacheable = !currentTurn && requestedBeforeSeq === undefined && maxPages === 200;
      const cacheKey = cacheable ? JSON.stringify([project.userId, project.id, String(sessionId), address ?? null]) : null;
      const cached = cacheKey ? this.transcriptReads.get(cacheKey) : undefined;
      const resume = cached && cached.runtime === runtime && cached.throughSeq <= throughSeq ? cached : null;
      if (resume && resume.throughSeq === throughSeq) {
        this.transcriptReadStats.unchanged += 1;
        return { ...normalizeTranscript(sessionId, resume.entries()), exhausted: true };
      }
      /** @type {Record<string, any>[][]} */
      const pages = [];
      /** @type {number | undefined} */
      let beforeSeq = requestedBeforeSeq;
      // Whether the walk backwards reached the start of the session. See the
      // note on the adapter's copy: this is the only truthful truncation
      // signal, and deriving one by comparing sequence numbers instead
      // reported every finished run as truncated.
      let exhausted = false;
      // 200 pages x 25 messages bounds a transcript at 5000 messages -- the
      // page shrink above must not quietly shrink the whole readable run.
      for (let page = 0; page < Math.max(1, Math.min(200, currentTurn ? 20 : maxPages)); page += 1) {
        let value;
        try {
          value = await this.withRuntimeDeadline(
            (signal) => this.callKernel(runtime, project, "session/page", {
              request: {
                // A subagent session cannot be read at its own id. The kernel
                // refuses it by name — `session/agent-busy`, "subagent Sessions
                // require their durable parent address" — and wants
                // `{kind:'subagent', parentSessionId, childSessionId, mode}`
                // instead. Every delegated child read as `child_unreadable`
                // until 2026-09-16 for exactly this, which made every run that
                // delegated report `completeness: partial` and dropped every
                // cell of a paired evaluation. The address is the one the
                // kernel's own child catalogue publishes, never one composed
                // here, because `mode` has to match the descriptor.
                address: address ?? { kind: "session", sessionId },
                throughSeq,
              // The kernel pages by MESSAGE, but each page carries every
              // assistant/chunk delta between its messages. A real run's
              // single 74-step turn put 130k chunk events under 49 messages:
              // one 200-message page weighed 24MB, every read of it threw 413
              // against maxJsonBytes, and the ledger went blind mid-run — no
              // progress events, no turn/end, a finished run left running.
              // Small pages bound the per-read weight; the raised byte cap
              // below absorbs the worst single page.
                maxMessages: 25,
                ...(beforeSeq == null ? {} : { beforeSeq }),
              },
            }, signal, { maxBytes: HISTORY_PAGE_MAX_BYTES }),
            "runtime_history_unavailable",
            "Runtime session history did not answer in time.",
          );
        } catch (error) {
          // A session the kernel has not created yet has produced nothing. That
          // is the baseline every run starts from, not a failure — treating it
          // as one would make the first read of every run an error.
          if (error?.code === "runtime_session_not_found") break;
          throw error;
        }
        const pageEntries = Array.isArray(value?.records) ? value.records : [];
        pages.unshift(pageEntries);
        // Invocation proof needs only the open turn. Older history may be arbitrarily
        // long; its absence is not truncation of this authenticated turn.
        if (currentTurn && pageEntries.some(entry => entry?.event?.type === 'turn/start')) {
          const normalized = normalizeTranscript(sessionId, pages.flat());
          const turn = normalized.turns.at(-1);
          if (turn) return { ...normalized, messages: normalized.messages.filter(message => message.turnStartSeq === turn.startSeq), turns: [turn], exhausted: false, truncated: false, currentTurn: true };
        }
        if (!value?.hasMore || !pageEntries.length) { exhausted = true; break; }
        const firstSeq = Number(pageEntries[0]?.event?.seq ?? NaN);
        if (!Number.isFinite(firstSeq)) break;
        // Everything after the earlier read's head is in hand: the rest is that read's.
        if (resume && firstSeq <= resume.throughSeq + 1) { exhausted = true; break; }
        beforeSeq = firstSeq;
      }
      const fresh = resume ? pages.flat().filter((entry) => Number(entry?.event?.seq ?? -1) > resume.throughSeq) : pages.flat();
      if (resume && exhausted) {
        this.transcriptReadStats.incremental += 1;
        const joined = keptTranscriptRead(runtime, throughSeq, [...resume.entries(), ...fresh]);
        this.#keepTranscriptRead(/** @type {string} */ (cacheKey), joined);
        return { ...normalizeTranscript(sessionId, joined.entries()), exhausted };
      }
      this.transcriptReadStats.whole += 1;
      if (cacheKey && exhausted) this.#keepTranscriptRead(cacheKey, keptTranscriptRead(runtime, throughSeq, fresh));
      return { ...normalizeTranscript(sessionId, fresh), exhausted };
    } finally {
      this.endProxy(project);
    }
  }

  /**
   * Keeps one whole read of a session for the next (`sessionTranscript`), the most recent first out when the bound is reached.
   * @param {string} key @param {ReturnType<typeof keptTranscriptRead>} read
   */
  #keepTranscriptRead(key, read) {
    this.transcriptReads.delete(key);
    this.transcriptReads.set(key, read);
    while (this.transcriptReads.size > TRANSCRIPT_READS_KEPT) this.transcriptReads.delete(this.transcriptReads.keys().next().value);
  }

  /**
   * Running state under the DSH kernel.
   *
   * There is no `session.status` method — the kernel publishes running-state
   * flips on its host event stream instead. `session.list` carries the same bit
   * per session and is a request rather than a subscription, which is what a
   * monitor poll needs. A session the kernel has never heard of is `idle`, not
   * an error: that is the state every run starts in.
   * @param {Record<string, any>} project @param {string} sessionId @param {{ wake?: boolean }} options
   * @returns {Promise<'idle'|'busy'>}
   */
  async sessionStatus(project, sessionId, { wake = true } = {}) {
    const runtime = wake ? await this.start(project) : this.runtimes.get(this.key(project));
    if (!runtime) {
      throw new HttpError(409, "runtime_not_running", "Runtime is not running for session status monitoring.");
    }
    this.beginProxy(project);
    try {
      const value = await this.withRuntimeDeadline(
        (signal) => this.callKernel(runtime, project, "session/list", { _request: {} }, signal),
        "runtime_status_unavailable",
        "Runtime session status did not answer in time.",
      );
      const items = sessionListItems(value);
      const entry = items.find((item) => String(item?.sessionId) === String(sessionId));
      return entry?.running ? "busy" : "idle";
    } finally {
      this.endProxy(project);
    }
  }

  /**
   * Whether a conversation is clear for the control plane to send a prompt into: no turn running and nothing queued behind it
   * (`sessionInboxOf`). `null` when the kernel does not say — the caller then does not take the conversation.
   * @param {Record<string, any>} project @param {string} sessionId
   * @returns {Promise<{ running: boolean, queued: number } | null>}
   */
  async sessionInbox(project, sessionId) {
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) return null;
    // Worker observation is bounded by proxy capacity, but is not runtime use:
    // preserve both lastUseAt and the already scheduled idle deadline.
    this.enforceProxyCapacity(project);
    const key=this.key(project);
    const activity=this.runtimeActivity.get(key) ?? {activeProxies:0,idleTimer:null,lastUseAt:Date.parse(runtime.startedAt ?? '') || 0};
    this.runtimeActivity.set(key,activity);
    activity.passiveProxies=(activity.passiveProxies ?? 0)+1;
    try {
      const value = await this.withRuntimeDeadline(
        (signal) => this.callKernel(runtime, project, "session/list", { _request: {} }, signal),
        "runtime_status_unavailable",
        "Runtime session list did not answer in time.",
      );
      return sessionInboxOf(sessionListItems(value).find((item) => String(item?.sessionId) === String(sessionId)));
    } finally {
      activity.passiveProxies=Math.max(0,activity.passiveProxies-1);
    }
  }

  /** Authenticated sequence heads for declared direct children of one root.
   * Candidate ids come from the run projection; the kernel catalogue must
   * independently confirm their parent before they can count as activity.
   *
   * With `discoverSince`, also every direct child the kernel lists under this
   * parent that was created after that moment, marked `discovered`: the
   * kernel's own `origin: 'subagent'` and `parentSessionId` are what make it
   * this run's child, so no model-written record has to name it first.
   * @param {Record<string, any>} project @param {string} parentSessionId
   * @param {readonly string[]} childSessionIds
   * @param {{ discoverSince?: number }} [options]
   * @returns {Promise<{ sessionId: string, asOfSeq: number, running: boolean, discovered?: boolean }[]>}
   */
  async childSessionActivity(project, parentSessionId, childSessionIds, { discoverSince } = {}) {
    const runtime = this.runtimes.get(this.key(project));
    const discovering = Number.isFinite(discoverSince);
    if (!runtime || !Array.isArray(childSessionIds) || (childSessionIds.length === 0 && !discovering)) return [];
    const parent = safeId(parentSessionId, "parent session id");
    const candidates = childSessionIds.slice(0, 64).map((value) => safeId(value, "child session id"));
    this.beginProxy(project);
    try {
      const value = await this.withRuntimeDeadline(
        (signal) => this.callKernel(runtime, project, "session/list", { _request: {} }, signal),
        "runtime_history_unavailable",
        "Runtime child session status did not answer in time.",
      );
      return childSessionHeads(sessionListItems(value), parent, candidates, discovering ? { discoverSince } : {});
    } finally {
      this.endProxy(project);
    }
  }

  /** Cancel one DSH session without stopping other interactive work in the project. */
  async cancelRuntimeSession(project, sessionId) {
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) return false;
    this.beginProxy(project);
    try {
      await this.withRuntimeDeadline(
        (signal) => this.callKernel(runtime, project, "session/cancel", { request: { sessionId: safeId(sessionId, "session id") } }, signal),
        "runtime_cancel_unavailable",
        "Runtime session cancellation did not answer in time.",
      );
      return true;
    } finally {
      this.endProxy(project);
    }
  }

  /**
   * Sends a prompt to a session, creating it if the kernel has not seen it yet.
   *
   * The research context does not travel with the prompt: this protocol has no
   * `system` field, and inventing a side channel for it would have broken the
   * runtime's own invariant that everything the model sees is in the log. It is
   * written into the session-scoped workspace before dispatch. The brief index
   * commits that write with this request's id, and the socket injects every new
   * revision as a first-class logged message before the corresponding step.
   *
   * @param {Record<string, any>} project @param {string} sessionId
   * `mode` is the kernel's own delivery vocabulary. `queue` hands the message
   * to `agent.followup`, which the agent reads after the turn it is in; `steer`
   * hands it to `agent.steer`, which the running turn reads at its next
   * boundary. Both are accepted while the agent is busy — that was verified on
   * the pinned kernel rather than read from its documentation.
   *
   * @param {Record<string, any>} project @param {string} sessionId
   * `routedCapability` is the capability the context in `system` says the turn was routed to (`prepared.routedCapability`),
   * or null when it was routed to none; the index states it, and that is where the runtime reads it. A dispatch that writes
   * no context (a steer) leaves it out, and the index keeps what the context on disk was routed to.
   *
   * @param {{ text: string, system?: string | null, routedCapability?: string | null, memoryContext?: string | null, agent?: string | null, model?: string | null, runId?: string | null, requestId?: string, strictContext?: boolean, researchTeam?: boolean, allowBounded?: boolean, unattended?: boolean, mode?: 'queue' | 'steer', recordPromptActor?:(request:any)=>Promise<void>, beforePrompt?: ((context?:{signal:AbortSignal})=>Promise<void>) | null }} input
   * `unattended`: whether nobody is in this turn to answer a question, signed into the turn's attendance receipt. Stated by every
   * caller from the same decision its research context gets (`attended`); a person-initiated path says `false`.
   * @returns {Promise<void>}
   */
  async dispatchPrompt(project, sessionId, input) {
    try {
      const context = await this.ensureContextPolicyGeneration(project);
      if (context.pending) { const error = new HttpError(409, "runtime_context_pending", "Shared context replacement awaits completed work."); error.definitivelyRejected = true; throw error; }
      return this.pluginService ? await this.pluginService.withAdmission(project, () => this.dispatchAdmittedPrompt(project, sessionId, input), { prompt: true })
        : await this.dispatchAdmittedPrompt(project, sessionId, input);
    } catch (error) {
      if (["plugin_apply_in_progress", "runtime_prompt_admission_busy", "memory_context_publication_busy"].includes(error?.code)) error.definitivelyRejected = true;
      throw error;
    }
  }

  async dispatchAdmittedPrompt(project, sessionId, { text, system = null, routedCapability = undefined, memoryContext = null, runId = null, requestId = randomId("req_"), strictContext = false, researchTeam = false, allowBounded = false, unattended = undefined, mode = "queue", recordPromptActor = null, beforePrompt = null, timeBudgetMinutes = undefined }) {
    // Background work whose runtime a researcher's start just took says so, so
    // its owner waits and asks again instead of counting a failed attempt
    // (`RUNTIME_YIELDED_CODE`). Nothing was sent: the prompt is refused whole.
    const yielded = this.recentlyYielded(this.key(project));
    if (this.runtimeStops.has(this.key(project))) {
      const error = yielded
        ? new HttpError(409, RUNTIME_YIELDED_CODE, "The runtime was released to a researcher's start; this work resumes later.")
        : new HttpError(409, "runtime_busy", "The runtime is stopping; retry shortly.");
      error.definitivelyRejected = true;
      throw error;
    }
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) {
      const error = yielded
        ? new HttpError(409, RUNTIME_YIELDED_CODE, "The runtime was released to a researcher's start; this work resumes later.")
        : new HttpError(409, "runtime_prompt_rejected", "Runtime was not available to accept the prompt.");
      error.definitivelyRejected = true;
      throw error;
    }
    if (!allowBounded) this.assertInteractiveRuntimeAvailable(project);
    const capturedGeneration = this.runtimeGeneration(project);
    const sharedContext = (await this.contextPolicyFor(project)).kind === 'geo-project';
    await this.assertPersonalSkillPromptGeneration(project, { sessionId, mode });
    const send = async (method, args, signal) => {
      await this.assertContextPolicyGeneration(project);
      if (this.runtimes.get(this.key(project)) !== runtime || this.runtimeGeneration(project) !== capturedGeneration) {
        const error = new HttpError(409,'runtime_context_unverified','The runtime changed before forwarding.');
        error.definitivelyRejected = true; throw error;
      }
      try { return await this.callKernel(runtime,project,method,args,signal); }
      catch (error) { throw kernelTransportRefusal(error, signal); }
    };
    // The methods this conversation is given are chosen by what it asks: the directory the runtime mounts is rewritten for the
    // first message of a session (`refreshCapsuleMethods`), before the prompt that makes the plugin read it. Ordinary refresh
    // may keep its previous methods on failure; shared context validation must refuse instead.
    if (mode !== "steer" && typeof text === "string" && text.trim()) {
      const refresh = this.refreshCapsuleMethods({ userId: project.userId, projectId: project.id, sessionId, query: text,
        ...(routedCapability === undefined ? {} : { scopeId: runScopeOf(routedCapability) }) });
      if (sharedContext) await refresh;
      else await refresh.catch(() => null);
    }
    if (typeof system === "string" && system.trim()) {
      await this.writeRunContextFile(project, system, { sessionId, required: strictContext });
    }
    // Written even when empty: on the shared path a dispatch that recalled
    // nothing must not leave the previous dispatch's memories for a child to
    // inherit.
    if (typeof memoryContext === "string") {
      await this.writeRunMemoryFile(project, memoryContext, { sessionId, required: strictContext });
      // Only where the researcher's own context belongs: a dispatch into the project's workspace that also passes its
      // memory. A verification, a source reading or a learning run works in a directory of its own and passes none on
      // purpose. The capsule's profile is part of that context now (`ResidentProfiles`), so the workspace-level file the
      // socket still reads at every run's start is emptied here: a profile left from before would be handed over again.
      await this.withdrawCapsuleProfileFile(project);
    }
    // Signed attendance follows the dispatch's own decision, the one the research context gets (`attended`). Every caller states it
    // (`dispatchAttendance.test.mjs` holds each call site to that); a caller that does not is treated as nobody being in the turn —
    // except a steer of a run, which keeps the attendance that run's index was signed with (`writeRunBriefIndex`).
    let dispatchedUnattended = unattended !== false;
    if (typeof runId === "string" && runId) {
      const authority = await this.writeRunBriefIndex(project, runId, {
        sessionId,
        required: strictContext,
        contextRevision: requestId,
        capability: routedCapability,
        unattended,
        researchTeam,
        // A steer continues the turn whose clock the runtime already holds: it states no budget and is not given a default.
        timeBudgetMinutes: mode === "steer" ? 0 : timeBudgetMinutes,
      });
      dispatchedUnattended = authority?.unattended ?? dispatchedUnattended;
    }
    await this.writePromptAttendance(project, { sessionId, requestId, content: [{ type: "text", text }] }, { runId, unattended: dispatchedUnattended, origin: "dispatch" });
    await this.enforceProjectQuota(project);
    this.beginProxy(project);
    try {
      await this.withRuntimeDeadline(
        (signal) => send("session/create", {
          request: {
            sessionId,
            cwd: runtime.proxyWorkspaceDir ?? project.workspaceDir,
            agentPreset: EVIMED_AGENT_PRESET,
          },
        }, signal).catch((error) => {
          // No prompt has been sent yet, so a lost connection here is a refusal and not an unknown outcome: the run ends with
          // our code and the session is free to be asked again, instead of reading as running until its monitor gives up.
          if (error?.code === "runtime_unavailable") error.definitivelyRejected = true;
          throw error;
        }),
        "runtime_prompt_rejected",
        "The runtime did not create the session in time.",
      );
      const promptRequest = {
        requestId: safeId(requestId, "runtime request id"),
        sessionId,
        mode: mode === "steer" ? "steer" : "queue",
        content: [{ type: "text", text }],
      };
      let promptSent=false;
      try {
        await withSessionPromptAdmission(this,project,sessionId,async signal=>{
          // Bind the authenticated actor under the same fence as native input.
          if(recordPromptActor) await recordPromptActor(promptRequest);
          signal.throwIfAborted();
          let acknowledgement;
          await withProjectStorageMutation(project,async()=>{
            signal.throwIfAborted();
            // Proof reads precede the final ledger read. Session admission stays
            // excluded through acknowledgement. With memory isolation the project
            // ledger protects the final stop/continuation checks, then releases
            // before send's async context/source authorization and wire submission.
            // The session fence remains held through acknowledgement; gateway
            // source receipts can append without waiting for that acknowledgement.
            if(runId && this.readPromptStop && await this.readPromptStop(project,sessionId,runId)) {
              throw Object.assign(new HttpError(409,'runtime_prompt_rejected','The researcher stopped this pending input.'),{definitivelyRejected:true});
            }
            if(beforePrompt) {
              try {await beforePrompt({signal});}
              catch(error) {error.definitivelyRejected=true;throw error;}
            }
            signal.throwIfAborted();
            promptSent=true;
            const pending = this.withRuntimeDeadline(
              // main's guarded `send` keeps the context-policy generation check on the admitted path.
              wireSignal=>send("session/prompt",{request:promptRequest},AbortSignal.any([wireSignal,signal])),
              "runtime_prompt_acceptance_unknown",
              "Runtime prompt acceptance could not be confirmed.",
            );
            if (this.config.memoryRuntimeLockIsolationEnabled === true) {
              acknowledgement = pending;
              void pending.catch(() => {});
            } else await pending;
          });
          if (acknowledgement) await acknowledgement;
        });
      } catch(error) {
        if(!promptSent) error.definitivelyRejected=true;
        throw error;
      }
    } finally {
      this.endProxy(project);
    }
  }

  /**
   * Materializes the research context into the workspace, under the session it
   * is for. There is no project-wide context: every session of a project would
   * read it, and the one that did not write it would read another's.
   *
   * Failure is not a reason to refuse a dispatch: the run still has the brief
   * itself, and losing the knowledge slices degrades the answer rather than
   * invalidating the run. A call that names no session is a mistake and is
   * refused here, not skipped with the failures.
   * @param {Record<string, any>} project @param {string} context
   * @param {{ sessionId?: string, required?: boolean }} [options] `sessionId` is not optional in practice: it is refused when absent
   * @returns {Promise<void>}
   */
  async writeRunContextFile(project, context, { sessionId, required = false } = {}) {
    const session = safeId(sessionId, "session id");
    const write = async () => {
      const relative = `.evimed-brief/sessions/${session}/context.md`;
      const file = path.join(project.workspaceDir, relative);
      await writeFileAtomicNoFollow(project.workspaceDir, file, context, { encoding: "utf8", mode: 0o444 });
      await this.mirrorWorkspaceWrite(project, relative, context, required);
    };
    if (required) return write();
    try {
      await write();
    } catch (error) { noteIsolatedFailure("evimed_run_context_write_failures_total", error); }
  }

  /**
   * Empties the workspace-level capsule profile (`workspaceLayout.capsuleProfileFile`, `.evimed-capsule/profile.md`).
   *
   * Hidden knowledge: that file was the capsule's resident profile — written at every dispatch and read by the socket at
   * every run's start. One file per project is read by every conversation of the project, so it could not be given to a
   * conversation once: it was handed again at every follow-up, and two conversations dispatched together took each other's.
   * The profile is now one block in the conversation's own context (`ResidentProfiles`, `capsuleProfile.mjs`), handed over
   * when the conversation needs it. The socket still reads this file if it holds anything, and the workspaces of every
   * project already hold the last profile that was written, so it is emptied rather than left to be handed over a second
   * time. Nothing is written for a project that never had one. Isolated like the other context files: a profile left
   * behind is a duplicate, not an invalid run.
   *
   * @param {Record<string, any>} project
   * @returns {Promise<{ withdrawn: boolean, error?: string }>}
   */
  async withdrawCapsuleProfileFile(project) {
    try {
      const file = path.join(project.workspaceDir, workspaceLayout.capsuleProfileFile);
      const present = await fs.lstat(file).catch(() => null);
      if (!present) return { withdrawn: false };
      if (present.size === 0) return { withdrawn: false };
      await writeFileAtomicNoFollow(project.workspaceDir, file, "", { encoding: "utf8", mode: 0o444 });
      await this.mirrorWorkspaceWrite(project, workspaceLayout.capsuleProfileFile, "");
      return { withdrawn: true };
    } catch (error) {
      noteIsolatedFailure("evimed_capsule_profile_write_failures_total", error);
      return { withdrawn: false, error: typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "capsule_profile_write_failed" };
    }
  }

  /**
   * Materializes the recalled memories beside the research context.
   *
   * The context already carries them, for the root. This copy is for the
   * socket's delegation: a child never sees `context.md`, and until this file
   * existed the only memory a child got was whatever its parent paraphrased
   * into the brief excerpt. Same isolation rule as the context file — losing
   * it degrades the child's context rather than invalidating the run.
   * @param {Record<string, any>} project @param {string} memoryContext
   * @param {{ sessionId?: string, required?: boolean }} [options] `sessionId` is not optional in practice: it is refused when absent
   * @returns {Promise<void>}
   */
  async writeRunMemoryFile(project, memoryContext, { sessionId, required = false } = {}) {
    const session = safeId(sessionId, "session id");
    const write = async () => {
      const relative = `.evimed-brief/sessions/${session}/memory.md`;
      const file = path.join(project.workspaceDir, relative);
      await writeFileAtomicNoFollow(project.workspaceDir, file, memoryContext, { encoding: "utf8", mode: 0o444 });
      await this.mirrorWorkspaceWrite(project, relative, memoryContext, required);
    };
    if (required) return write();
    try {
      await write();
    } catch (error) { noteIsolatedFailure("evimed_run_memory_write_failures_total", error); }
  }

  /**
   * Writes the run's own id into the workspace.
   *
   * The `evimed-run-policy` plugin has no other way to learn it: the wire
   * protocol's `session.create`/`session.prompt` carry a session id, never the
   * ledger's run id, so absent this file the plugin's own `runId` stays empty
   * and every write it makes to the run-mirror tables (`runMirror`, `planIndex`,
   * `gateRuns`) is gated on that id and silently never happens — which in turn
   * means `.evimed-run/state.json`, the projection the control plane and the
   * browser read for evidence, plan and gate state, is never produced either.
   * Failure here is isolated for the same reason `writeRunContextFile`'s is:
   * the run still has its ledger entry, and losing the projection degrades
   * what a live viewer sees rather than invalidating the run.
   *
   * `capability` is the capability the dispatch's context was routed to. The
   * index is the one place the runtime reads it: the context embeds recalled
   * memories and knowledge text, so a sentence in it proves nothing. `null`
   * says the context was routed nowhere; left out, the index keeps what the
   * run's previous index said, because a steer writes an index and no context.
   *
   * `timeBudgetMinutes` is the wall-clock budget the turn is told it has (`RUN_TIME_BUDGET_MINUTES`): the dispatch's own, or — when
   * it states none (`undefined`) and nobody attends the dispatch — the deployment's (`runTimeBudgetMinutes`, 0 = none). `0` says
   * none outright, as a steer does, and a value outside the range is no budget. Optional and additive: an index without the field
   * is a run without a budget, which is what every index was before it. It is context for the model, not authority, so it is not
   * one of the signed claims.
   * @param {Record<string, any>} project @param {string} runId
   * @param {{ sessionId?: string, required?: boolean, contextRevision?: string | null, capability?: string | null, unattended?: boolean, researchTeam?: boolean, timeBudgetMinutes?: number }} [options] `sessionId` is not optional in practice: it is refused when absent
   * @returns {Promise<{unattended:boolean}|undefined>}
   */
  async writeRunBriefIndex(project, runId, { sessionId, required = false, contextRevision = null, capability = undefined, unattended = undefined, researchTeam = false, timeBudgetMinutes = undefined } = {}) {
    const session = safeId(sessionId, "session id");
    const write = async () => {
      const relative = `.evimed-brief/sessions/${session}/index.json`;
      const routed = typeof capability === "string" && capability ? safeId(capability, "capability id")
        : capability === undefined ? await keptRoute(project, relative, runId) : "";
      let withoutReader = unattended === true;
      const signingSecret = this.config.modelGatewaySigningSecret;
      const publicKey = signingSecret ? runContextAuthorityPublicKey(signingSecret) : "";
      const raw = await readTextFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative), "");
      let previous = null;
      try { previous = raw ? JSON.parse(raw) : null; } catch { /* An altered workspace index grants no authority. */ }
      const previousAuthority = publicKey ? verifyRunContextAuthority(previous, {
        publicKey, userId: String(project.userId), projectId: String(project.id), sessionId: session,
      }) : null;
      // Not stated: the run's own earlier signed index decides (a steer continues the turn it steers); with none, nobody is assumed
      // to be attending. A person-initiated path always says `unattended: false`.
      if (unattended === undefined) withoutReader = previousAuthority?.protocol === RUN_CONTEXT_PROTOCOL && previousAuthority.runId === runId
        ? previousAuthority.unattended === true : true;
      const budgetMinutes = runTimeBudgetMinutes(timeBudgetMinutes)
        || (timeBudgetMinutes === undefined && withoutReader ? runTimeBudgetMinutes(this.config.runTimeBudgetMinutes) : 0);
      // The signed research-team identity belongs to the session and survives a later index revision.
      const index = {
        // The hand-off revision this index was written under; the runtime image reads an index under its own revision and
        // refuses any other by name (`RUN_CONTEXT_PROTOCOL`).
        protocol: RUN_CONTEXT_PROTOCOL,
        runId,
        sessionId: session,
        ...(typeof contextRevision === "string" && contextRevision ? { contextRevision } : {}),
        ...(routed ? { capability: routed } : {}),
        ...(withoutReader ? { unattended: true } : {}),
        ...(researchTeam || previousAuthority?.researchTeam ? { researchTeam: true } : {}),
        ...(budgetMinutes ? { timeBudgetMinutes: budgetMinutes } : {}),
      };
      const signed = signingSecret && contextRevision ? { ...index, attendanceAuthority: signRunContextAuthority(index, {
        signingSecret, userId: String(project.userId), projectId: String(project.id),
        ...(previousAuthority ? { issuedAtMs: Math.max(Date.now(), previousAuthority.issuedAtMs + 1) } : {}),
      }) } : index;
      const text = `${JSON.stringify(signed, null, 2)}\n`;
      await writeFileAtomicNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative), text, {
        encoding: "utf8", mode: 0o444,
      });
      await this.mirrorWorkspaceWrite(project, relative, text, required);
      return { unattended: withoutReader };
    };
    if (required) return write();
    try {
      return await write();
    } catch (error) { noteIsolatedFailure("evimed_run_brief_index_write_failures_total", error); }
  }

  /** Authenticate the exact prompt before it can be claimed by a runtime, independently of optional enrichment.
   * Remote providers receive the same bytes before the prompt is forwarded.
   *
   * Best effort, never a refusal of the prompt (review F5): a receipt only ever lifts a restriction, and a turn whose receipt is
   * missing is treated as unattended by the runtime's run policy (a native turn is still recognised by its route snapshot). So a full
   * disk, a read-only remount, a remote mirror that did not answer or a request id that names no file costs at most one attended
   * turn treated as unattended, and is counted (`open_science_attendance_receipt_write_failures_total{origin}`).
   *
   * The receipt binds the exact input (`inputDigest`, SHA-256 of the text the kernel will hand the runtime), so a request id used
   * again with other words proves nothing (review F7), and it is kept in the session's one bounded receipts file (the latest
   * `ATTENDANCE_RECEIPTS_KEPT`), so receipts never accumulate per request (review F8).
   * @param {Record<string,any>} project @param {{sessionId:string,requestId:string,content?:unknown}} request
   * @param {{unattended:boolean,runId?:string|null,origin?:"native"|"dispatch"}} options
   * @returns {Promise<boolean>} whether the receipt was written */
  async writePromptAttendance(project, request, { unattended, runId = null, origin = "dispatch" }) {
    const signingSecret = this.config.modelGatewaySigningSecret;
    if (!signingSecret) return false;
    const lock = `${this.key(project)}\u0000${String(request?.sessionId ?? "")}`;
    const write = async () => {
      const relative = attendanceReceiptsFileFor(request.sessionId);
      const index = { protocol: RUN_CONTEXT_PROTOCOL, sessionId: request.sessionId, contextRevision: request.requestId,
        runId: runId || `native_${createHash("sha256").update(request.requestId).digest("hex").slice(0, 32)}`, unattended,
        inputDigest: attendanceInputDigest(nativeInputText(request.content)) };
      const receipt = { ...index, attendanceAuthority: signRunContextAuthority(index, {
        signingSecret, userId: String(project.userId), projectId: String(project.id),
      }) };
      const file = path.join(project.workspaceDir, relative);
      let previous = null;
      try { previous = JSON.parse(await readTextFileNoFollow(project.workspaceDir, file, "") || "null"); } catch { /* An unreadable file is replaced. */ }
      const text = `${JSON.stringify(appendAttendanceReceipt(previous, receipt))}\n`;
      await writeFileAtomicNoFollow(project.workspaceDir, file, text, { encoding: "utf8", mode: 0o444 });
      await this.mirrorWorkspaceWrite(project, relative, text, true);
    };
    const pending = (this.attendanceWrites.get(lock) ?? Promise.resolve()).catch(() => {}).then(write);
    this.attendanceWrites.set(lock, pending);
    try {
      await pending;
      return true;
    } catch {
      const key = origin === "native" ? "native" : "dispatch";
      this.attendanceReceiptWriteFailures[key] = (this.attendanceReceiptWriteFailures[key] ?? 0) + 1;
      return false;
    } finally {
      if (this.attendanceWrites.get(lock) === pending) this.attendanceWrites.delete(lock);
    }
  }

  /**
   * Lets a conversation go from a dispatch to what is typed into it next (R19 phase 2).
   *
   * The runtime's run policy keeps a session's run — its plan, its route, the method it was handed, the deliverables it still owes —
   * until another dispatch's revision replaces it, and it reads the dispatch's brief and context again in a process that has not
   * seen them. A step that ran in the study's own conversation would therefore be the run of the next question: found live, a person
   * stopped the evidence step and asked how far it had got, and the answer was the step finished — its plan's reminder arrived at
   * the end of the question's turn and the model resumed the work that had been stopped.
   *
   * The way a dispatch's context is replaced is a newer revision, so this is one: it routes nowhere, belongs to a run of the
   * conversation's own (`native_…`, which is what a conversation typed in the kernel's window is), and carries no brief, no context
   * and no memory — except a `note`, a fact the platform knows of the run that ended, for the model to read before the next turn.
   * The session binding is not touched: the next turn is the conversation's analyst again. Isolated, like every context write: a
   * revision that was not written leaves the conversation as the dispatch left it.
   * @param {Record<string, any>} project @param {string} sessionId @param {{ note?: string }} [options]
   * @returns {Promise<boolean>} whether the revision was written
   */
  async releaseDispatchedSession(project, sessionId, { note = "" } = {}) {
    try {
      const session = safeId(sessionId, "session id");
      await this.writeRunContextFile(project, note, { sessionId: session, required: true });
      await this.writeRunMemoryFile(project, "", { sessionId: session, required: true });
      const brief = briefFileForSession(session);
      await writeFileAtomicNoFollow(project.workspaceDir, path.join(project.workspaceDir, brief), "", { encoding: "utf8", mode: 0o444 });
      await this.mirrorWorkspaceWrite(project, brief, "", true);
      await this.writeRunBriefIndex(project, `native_${createHash("sha256").update(session).digest("hex").slice(0, 32)}`, {
        // The conversation goes back to the person who owns it.
        sessionId: session, required: true, contextRevision: randomId("release_"), capability: null, unattended: false,
      });
      return true;
    } catch (error) {
      noteIsolatedFailure("evimed_session_release_failures_total", error);
      return false;
    }
  }

  /**
   * Writes the capability a conversation was bound to (`workspaceLayout.sessionBindingFile`), so a turn typed into the
   * kernel's own window — which no dispatch precedes — is a session of that capability from its first request: its tools
   * in the request, its method in the first step. Before this file the binding was a label on the composer and in the
   * ledger only, and a study's conversation planned its work without the engine's tools (2026-10-07). Isolated: a session
   * without the file still learns its capability when its plan names it, one request late.
   * @param {Record<string, any>} project @param {string} sessionId @param {string} capabilityId
   * @returns {Promise<boolean>} whether the file was written
   */
  async writeSessionBinding(project, sessionId, capabilityId) {
    try {
      const relative = workspaceLayout.sessionBindingFile(safeId(sessionId, "session id"));
      const text = `${JSON.stringify({ capability: safeId(capabilityId, "capability id") })}\n`;
      await writeFileAtomicNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative), text, { encoding: "utf8", mode: 0o444 });
      await this.mirrorWorkspaceWrite(project, relative, text);
      return true;
    } catch (error) {
      noteIsolatedFailure("evimed_session_binding_write_failures_total", error);
      return false;
    }
  }

  /**
   * Writes the binding file of every specialist conversation of a project that has none — the conversations bound before
   * the file existed. Called when the kernel's window opens, the last moment the control plane sees before a typed turn.
   * @param {Record<string, any>} project @param {{ sessionId: string, mode?: string, agentId?: string | null }[]} sessions
   * @returns {Promise<number>} how many were written
   */
  async syncSessionBindings(project, sessions) {
    let written = 0;
    for (const session of (sessions ?? []).filter((item) => item?.mode === "specialist" && item.agentId).slice(0, 200)) {
      try {
        const file = path.join(project.workspaceDir, workspaceLayout.sessionBindingFile(safeId(session.sessionId, "session id")));
        if (await fs.lstat(file).catch(() => null)) continue;
      } catch {
        continue;
      }
      if (await this.writeSessionBinding(project, session.sessionId, String(session.agentId))) written += 1;
    }
    return written;
  }

  /**
   * Start, in the background of a sign-in, the runtime of the project this
   * account used last (plan §3.1 #8), so the project the reader opens next is
   * already running when they reach it.
   *
   * "Last" is read from each project's own runtime state file — the time its
   * runtime last changed state — because nothing else in the control plane
   * remembers which project an account used: the browser's remembered project
   * is wiped on sign-out, which is exactly the moment before this runs. A
   * project that never had a runtime is older than any that did, and among
   * those `default` wins, which is where a first sign-in lands.
   *
   * Returns the id it started, or null. The caller does not wait on it: a warm
   * start is a head start, never a precondition, and the start it triggers is
   * the same admitted, capped start any request would make.
   *
   * @param {Record<string, any>[]} projects the account's open projects
   * @returns {Promise<string | null>}
   */
  async warmMostRecent(projects) {
    if (!this.config.runtimeWarmOnSignIn || !Array.isArray(projects) || projects.length === 0) return null;
    let chosen = null;
    let chosenAt = -1;
    for (const project of projects) {
      const state = await readRuntimeState(project).catch(() => null);
      const at = Date.parse(String(state?.updatedAt ?? "")) || (project.id === "default" ? 0.5 : 0);
      if (at > chosenAt) {
        chosen = project;
        chosenAt = at;
      }
    }
    if (!chosen) return null;
    await this.start(chosen);
    return String(chosen.id);
  }

  /** Reserve a control-plane session id without starting it in DSH. The caller
   * can then place session-bound context before the first session/create. */
  async reserveRuntimeSession(project) {
    await this.start(project);
    return { id: randomId("session_"), kernel: RUNTIME_KERNEL_NAME };
  }

  /**
   * Last call before a deliberate stop takes the container away.
   *
   * `notifyRuntimeStop` is the wrong moment for anything that has to *read* the
   * runtime: by then this manager has already dropped the runtime from its map
   * and closed the container, so `sessionTranscript` refuses. That ordering is
   * correct — the finish pipeline it drives makes model calls, and holding a
   * container open for those would be worse — but it left the run transcripts
   * of every stopped run unreadable.
   *
   * So this fires one step earlier: the runtime is still in the map and the
   * container is still answering. Only deliberate stops call it. A crashed or
   * exited container is genuinely unreadable and says so.
   *
   * The hook is awaited, so it owes the caller its own bound; a stop must not
   * wait on it indefinitely. Failure is isolated: a stop that cannot pre-read
   * still has to stop.
   * @param {Record<string, any>} project
   * @param {'user' | 'platform' | null} [by] who asked for the stop (`stop`'s `by`)
   * @param {string | null} [event] stop reason (`stopIdleRuntime`'s `event`)
   * @param {boolean} [idleOnly] a running ledger entry will veto this stop
   * @returns {Promise<void>}
   */
  async notifyRuntimeStopping(project, by = null, event = null, idleOnly = false) {
    try {
      await this.onRuntimeStopping(project, { by, event, idleOnly });
    } catch (error) {
      noteIsolatedFailure("evimed_runtime_stopping_notify_failures_total", error);
    }
  }

  /**
   * @param {Record<string, any>} project @param {Record<string, any>} runtime
   * @param {string} status
   * @param {string} [errorCode] why the runs it held end, when it is not the
   *   plain cancel (`RUNTIME_YIELDED_CODE`)
   * @param {'user' | 'platform' | null} [by] who asked for the stop (`stop`'s `by`): the runs it held end
   *   `canceledBy` that, and when nobody says, the platform
   */
  notifyRuntimeStop(project, runtime, status, errorCode, by = null) {
    if (!runtime.stopNotification) {
      runtime.stopNotification = Promise.resolve()
        .then(() => this.onRuntimeStop(project, status, errorCode, { by, ...(runtime.detachedWhileIdle ? { detachedWhileIdle: true } : {}) }))
        .catch(() => {});
    }
    return runtime.stopNotification;
  }

  /** Who is waiting for room now, and every wait that ended, for `/api/ops/metrics`. */
  roomWaitsSnapshot() {
    const now = Date.now();
    this.settleRoomWaits(now);
    const waiting = { researcher: 0, background: 0 };
    for (const wait of this.roomWaits.values()) if (now - wait.lastAt < ROOM_WAIT_ACTIVE_MS) waiting[wait.audience] += 1;
    return {
      researcher: { ...this.roomWaitStats.researcher, waiting: waiting.researcher },
      background: { ...this.roomWaitStats.background, waiting: waiting.background },
    };
  }

  statsAll() {
    const proxy = {
      active: this.activeProxyCount(),
      limits: this.proxyConnectionLimits(),
    };
    return {
      running: this.runtimes.size,
      starting: this.starts.size,
      proxy,
      promptAdmissions:runtimePromptAdmissionStatus(this),
      quota: {
        monitored: this.runtimeQuotaMonitors.size,
        intervalMs: positiveLimit(this.config.runtimeQuotaCheckIntervalMs),
      },
      limits: {
        maxGlobal: positiveLimit(this.config.maxRunningRuntimes),
        maxPerUser: positiveLimit(this.config.maxRunningRuntimesPerUser),
      },
      // The platform's own work among the runtimes above, as the ceiling counts
      // it (running and starting), the share it may hold while nobody needs
      // the room, and how often a researcher's start took one back.
      workloadTokenRefusals: { ...this.workloadTokenRefusals },
      kernelAdmissionRetries: { ...kernelAdmissionRetries },
      attendanceReceiptWriteFailures: { ...this.attendanceReceiptWriteFailures },
      background: {
        active: this.backgroundRuntimeCount(),
        limit: backgroundRuntimeLimit(positiveLimit(this.config.maxRunningRuntimes), positiveLimit(this.config.maxRunningRuntimesPerUser)),
        yielded: this.backgroundYields.total,
        yieldFailures: this.backgroundYields.failed,
        // Background work in researchers' own projects, and the starts it was told to wait for their share.
        inResearcherProjects: [...new Set([...this.runtimes.keys(), ...this.pendingModelGatewayScopes.keys()])]
          .filter((key) => !this.isBackgroundKey(key) && (this.pendingModelGatewayScopes.has(key) || this.runtimes.get(key)?.modelGatewayScope)).length,
        shareRefusals: this.backgroundShareRefusals,
        lastYieldedAt: this.backgroundYields.lastAt,
      },
      roomWaits: this.roomWaitsSnapshot(),
      cleanup: this.cleanupSnapshot(),
      methodMounts: { ...this.methodMounts, maxPromptBytes: positiveLimit(this.config.mountedMethodPromptBytes) },
      unverifiedReleaseLaunches: [...this.unverifiedReleaseLaunches].map(([code, launches]) => ({ code, launches })),
    };
  }

  /**
   * One structured event on the project's runtime ledger, and one count, for a
   * launch that proceeded although the deployment disagrees with its release
   * manifest. The finding is the manifest check's own code and, when there is
   * one, the field that differs (never a value). Nothing here can fail a launch.
   *
   * @param {Record<string, any>} project @param {{ code: string, field?: string }} finding
   */
  async recordUnverifiedRelease(project, finding) {
    this.unverifiedReleaseLaunches.set(finding.code, (this.unverifiedReleaseLaunches.get(finding.code) ?? 0) + 1);
    await appendRuntimeEvent(project, "release_provenance_unverified", {
      code: finding.code,
      ...(finding.field ? { field: finding.field } : {}),
      releaseId: String(this.config.releaseId ?? ""),
    }, this.config);
  }

  /**
   * Whether this start may take a slot, else why not.
   *
   * Two refusals, because they ask different things of the person (2026-10-05):
   * `runtime_limit_exceeded` is the researcher's own ceiling — their other
   * conversations hold the room, so waiting would not help and the sentence
   * says what does — and `runtime_capacity_full` is the deployment's: every
   * slot of a host shared with other products is taken, which is a place in
   * line (the shell retries by itself, a run's dispatch waits, a worker
   * defers). The researcher's own ceiling is asked first for exactly that
   * reason: a start held by it would otherwise be told to wait for a slot it
   * could not take once one was free.
   *
   * @param {Record<string, any>} project
   * @param {{ starting?: boolean }} [options] `starting`: this project's own
   *   start is already registered in `starts` and is not one of the others
   */
  enforceRuntimeCapacity(project, { starting = false } = {}) {
    const own = starting && this.starts.has(this.key(project)) ? 1 : 0;
    const maxGlobal = positiveLimit(this.config.maxRunningRuntimes);
    const maxPerUser = positiveLimit(this.config.maxRunningRuntimesPerUser);
    const background = this.isBackgroundProject(project.userId, project.id);
    // A background project is never one of the researcher's slots
    // (`runtimeCountForUser`), so it is not held to their ceiling either.
    if (maxPerUser != null && !background && this.runtimeCountForUser(project.userId) - own >= maxPerUser) {
      throw new HttpError(429, "runtime_limit_exceeded", `Too many running runtimes for this user; limit is ${maxPerUser}.`, {
        retryAfterSeconds: 5,
      });
    }
    if (maxGlobal != null && this.runtimeCount() - own >= maxGlobal) {
      throw this.roomFull(project, `Every runtime slot of the server is taken; limit is ${maxGlobal}.`, ROOM_RETRY_AFTER_SECONDS);
    }
    // Background work holds at most its share of the deployment, so a
    // researcher opening a project always finds room (`backgroundRuntimeLimit`).
    const maxBackground = background ? backgroundRuntimeLimit(maxGlobal, maxPerUser) : null;
    if (maxBackground != null && this.backgroundRuntimeCount() - own >= maxBackground) {
      throw this.roomFull(project, `Background work is holding its share of runtimes (${maxBackground}); it waits so researchers keep theirs.`, 60);
    }
  }

  /**
   * Background work in a researcher's own projects — a 虚拟临床研究 or 循证 GEO
   * step: a run reserved a bounded runtime for — holds at
   * most one slot less than their ceiling, so a conversation they open always
   * has one (owner, 2026-10-08). That day two background analysis runs of one
   * account held both of its slots, and its third study's conversation waited
   * for them. The platform's internal projects are not the account's slots and
   * are not counted (`backgroundRuntimeLimit` holds those). A ceiling of one
   * leaves the background its one slot: no share of it would let a programme
   * run at all.
   *
   * Refused as a place in line (`runtime_capacity_full`): every worker defers
   * on it and asks again on its next pass, which is when a finished step has
   * given its slot back.
   * @param {Record<string, any>} project
   */
  assertBackgroundShare(project) {
    if (this.isBackgroundProject(project.userId, project.id)) return;
    const maxPerUser = positiveLimit(this.config.maxRunningRuntimesPerUser);
    if (maxPerUser == null) return;
    const share = Math.max(1, maxPerUser - 1);
    if (this.backgroundRuntimeCountForUser(project.userId, this.key(project)) < share) return;
    this.backgroundShareRefusals += 1;
    throw this.roomFull(project, `Background work already holds this account's share of runtimes (${share} of ${maxPerUser}); it waits so the researcher keeps one.`, 60, { background: true });
  }

  /**
   * How many of an account's own projects have a runtime started, or being
   * reserved, for a bounded run (`assertBackgroundShare`).
   * @param {string} userId @param {string} [except] a project key that is not one of them
   */
  backgroundRuntimeCountForUser(userId, except = "") {
    const prefix = `${userId}:`;
    let count = 0;
    for (const key of new Set([...this.runtimes.keys(), ...this.pendingModelGatewayScopes.keys()])) {
      if (key === except || !key.startsWith(prefix) || this.isBackgroundKey(key)) continue;
      if (this.pendingModelGatewayScopes.has(key) || this.runtimes.get(key)?.modelGatewayScope) count += 1;
    }
    return count;
  }

  /**
   * The refusal of a start that found no room, and the first line of its wait
   * on the operator's books (`noteRoomRefusal`).
   * @param {Record<string, any>} project @param {string} message @param {number} retryAfterSeconds
   * @param {{ background?: boolean }} [options] `background`: the start is background work whatever project it is in
   */
  roomFull(project, message, retryAfterSeconds, { background = false } = {}) {
    this.noteRoomRefusal(project, { background });
    return new HttpError(429, ROOM_FULL_CODE, message, { retryAfterSeconds });
  }

  /**
   * A start that found no room, noted as the beginning of a wait. The shell
   * asks again on its own, a dispatch waits in `startWhenRoom`, a worker defers
   * — all of them arrive here again for the same project, which is what makes
   * the wait observable without anyone telling this class they are waiting: it
   * began at the first refusal and ends at the project's next start
   * (`noteRoomFound`), or is given up on when nobody asked again
   * (`settleRoomWaits`). A warm-up that guessed at a project is no wait.
   * @param {Record<string, any>} project
   */
  noteRoomRefusal(project, { background = false } = {}) {
    const key = this.key(project);
    if (this.speculativeStarts.has(key)) return;
    const now = Date.now();
    this.settleRoomWaits(now);
    const wait = this.roomWaits.get(key);
    if (wait) wait.lastAt = now;
    else this.roomWaits.set(key, { since: now, lastAt: now, audience: background || this.isBackgroundProject(project.userId, project.id) ? "background" : "researcher" });
  }

  /** A project's runtime came up: whatever wait it had is over. @param {Record<string, any>} project */
  noteRoomFound(project) {
    const key = this.key(project);
    const wait = this.roomWaits.get(key);
    if (!wait) return;
    this.roomWaits.delete(key);
    this.recordRoomWait(wait, "started", Date.now() - wait.since);
  }

  /** Waits nobody has asked about for `ROOM_WAIT_GIVE_UP_MS` ended without a start: the person left. @param {number} now */
  settleRoomWaits(now) {
    for (const [key, wait] of this.roomWaits) {
      if (now - wait.lastAt < ROOM_WAIT_GIVE_UP_MS) continue;
      this.roomWaits.delete(key);
      this.recordRoomWait(wait, "gave_up", wait.lastAt - wait.since);
    }
  }

  /** @param {{ audience: "researcher" | "background" }} wait @param {"started" | "gave_up"} outcome @param {number} ms */
  recordRoomWait(wait, outcome, ms) {
    const seconds = Math.max(0, ms) / 1000;
    const stats = this.roomWaitStats[wait.audience];
    if (outcome === "started") stats.started += 1;
    else stats.gaveUp += 1;
    stats.seconds += seconds;
    stats.maxSeconds = Math.max(stats.maxSeconds, seconds);
  }

  /**
   * `start`, waiting for room when the deployment is full.
   *
   * For a caller that has someone waiting on the answer and cannot ask again
   * itself — a run's dispatch, which has already reserved the run. Retries only
   * `runtime_capacity_full`, at the refusal's own `retryAfterSeconds` widening
   * to fifteen seconds, for at most `runtimeStartWaitMs`; every other refusal,
   * and the researcher's own ceiling, is the caller's at once. Outside
   * `start`, so no database admission connection is held while it sleeps.
   *
   * @param {Record<string, any>} project @param {Record<string, any>} [options] as for `start`
   * @param {{ sleep?: (ms: number) => Promise<void>, now?: () => number }} [hooks] a test's clock
   */
  /** What `ScheduleWakes` acts through. A woken runtime asks for nothing the idle rules do not already allow. */
  scheduleWakeFace() {
    return {
      liveProjects: () => [...this.runtimes.values()].map((runtime) => runtime.project).filter(Boolean),
      isRunning: (project) => this.runtimes.has(this.key(project)),
      listTasks: async (project) => {
        const runtime = this.runtimes.get(this.key(project));
        if (!runtime) return null;
        const reply = await this.callKernel(runtime, project, "schedule/list", { request: { limit: 500 } }, AbortSignal.timeout(10_000));
        return reply?.ok === false ? null : reply?.value ?? reply;
      },
      start: (project) => this.start(project, { dispatch: true }),
      idle: async (project) => (this.runtimeActivity.get(this.key(project))?.activeProxies ?? 0) === 0 && await this.idleVerdict(project) === "idle",
      rest: (project) => this.stopIdleRuntime(project, { event: "schedule_rest" }),
    };
  }

  async startWhenRoom(project, options = {}, { sleep: pause = sleep, now = Date.now } = {}) {
    const maxWaitMs = Number(this.config.runtimeStartWaitMs);
    const budget = Number.isFinite(maxWaitMs) && maxWaitMs > 0 ? maxWaitMs : 0;
    const began = now();
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.start(project, { ...options, dispatch: true });
      } catch (error) {
        const left = began + budget - now();
        if (error?.code !== ROOM_FULL_CODE || left <= 0) throw error;
        const hint = Number.isFinite(error.retryAfterSeconds) ? error.retryAfterSeconds * 1000 : ROOM_RETRY_AFTER_SECONDS * 1000;
        await pause(Math.min(left, Math.min(ROOM_RETRY_CEILING_MS, hint * (1 + attempt * 0.5))));
      }
    }
  }

  /**
   * Room for this project's runtime, made from idle runtimes nothing needs.
   *
   * A project is a container, so a researcher who moves between three
   * projects meets the per-user ceiling on the third and used to be refused
   * with 「已达本部署上限」 — while the first project's runtime sat idle behind
   * a tab they had already left. DSH's own client moves between workspaces
   * freely because one kernel serves them all; the equivalent here is to
   * retire the least recently used runtime of the same user that nothing
   * needs: no open connection (a tab still showing it), no session mid-turn
   * (the kernel is asked, as the idle sweep does), no bounded run holding it.
   *
   * Since runtimes stay warm for hours (`runtimeIdleTimeoutMs`, 2026-09-22),
   * a deployment at its global ceiling is also asked of other researchers'
   * runtimes, but only those idle past `runtimeIdleYieldAfterMs` — the
   * thirty minutes the idle reaper used to wait anyway — least recently used
   * first; for a run's `dispatch`, those a parked tab still holds after
   * those no tab does. A warm runtime is a convenience to its owner, never a
   * reason another researcher's run cannot start. When nothing qualifies the
   * ceiling refuses exactly as before.
   *
   * An `opening` — the researcher opening a conversation in this project —
   * may also take their own idle runtime that a tab still holds open; see
   * the second pass below. A `speculative` start takes free room only and
   * retires nothing (see `start`).
   *
   * Before any of that, a deployment at its global ceiling retires the
   * platform's own background runtimes (`yieldBackgroundRuntimes`): they are
   * the one thing nobody is waiting on, and with one slot the learning loop
   * held it for ten minutes while a researcher's start was refused
   * (2026-10-04). Never the other way round.
   * @param {Record<string, any>} project
   * @param {{ opening?: boolean, speculative?: boolean, dispatch?: boolean }} [options]
   */
  async makeRoomFor(project, { opening = false, speculative = false, dispatch = false } = {}) {
    // Background work waits for room; it never takes a researcher's idle
    // runtime to make some. The capacity check refuses it and its job defers.
    if (this.isBackgroundProject(project.userId, project.id)) return;
    const maxGlobal = positiveLimit(this.config.maxRunningRuntimes);
    const maxPerUser = positiveLimit(this.config.maxRunningRuntimesPerUser);
    const own = this.key(project);
    // This project's own pending start is not one of the others.
    const self = () => (this.starts.has(own) ? 1 : 0);
    const globalFull = () => maxGlobal != null && this.runtimeCount() - self() >= maxGlobal;
    const userFull = () => maxPerUser != null && this.runtimeCountForUser(project.userId) - self() >= maxPerUser;
    const full = () => globalFull() || userFull();
    if (!full() || speculative) return;
    if (globalFull()) await this.yieldBackgroundRuntimes(own, globalFull);
    if (!full()) return;
    const prefix = `${project.userId}:`;
    const lastUse = (/** @type {string} */ key) => Number(this.runtimeActivity.get(key)?.lastUseAt ?? 0);
    // Unset, the thirty minutes `loadConfig` defaults to: a manager built from
    // a partial config must not read "no age" as "any age".
    const configuredYield = Number(this.config.runtimeIdleYieldAfterMs);
    const yieldAfterMs = this.config.runtimeIdleYieldAfterMs != null && Number.isFinite(configuredYield)
      ? Math.max(0, configuredYield) : 30 * 60_000;
    /** @param {[string, any]} entry */
    const eligible = ([key, runtime]) => key !== own && Boolean(runtime.project) && !runtime.modelGatewayScope
      && !this.isBackgroundKey(key);
    /** @param {[string, any]} left @param {[string, any]} right */
    const byAge = ([a], [b]) => lastUse(a) - lastUse(b);
    const mine = [...this.runtimes.entries()].filter((entry) => eligible(entry) && entry[0].startsWith(prefix)).sort(byAge);
    // Idle since its last recorded use, else since it started; a runtime this
    // manager knows neither of is not known to be idle, and keeps its slot.
    /** @param {[string, any]} entry */
    const idleSince = ([key, runtime]) => {
      const used = Number(this.runtimeActivity.get(key)?.lastUseAt ?? 0);
      if (used > 0) return used;
      const started = Date.parse(String(runtime?.startedAt ?? ""));
      return Number.isFinite(started) ? started : Date.now();
    };
    const others = [...this.runtimes.entries()]
      .filter((entry) => eligible(entry) && !entry[0].startsWith(prefix) && Date.now() - idleSince(entry) >= yieldAfterMs)
      .sort((left, right) => idleSince(left) - idleSince(right));
    /** Whether a tab holds this runtime: a connection proxied to it right now. */
    const connected = (/** @type {string} */ key) => (this.runtimeActivity.get(key)?.activeProxies ?? 0) > 0;
    /**
     * Stop one runtime if nothing needs it: no session mid-turn, no run the
     * ledger still holds, and — unless `evenIfConnected` — no open connection.
     * @param {[string, any]} entry @param {boolean} evenIfConnected
     */
    const yieldIfIdle = async ([key, runtime], evenIfConnected) => {
      if (this.runtimes.get(key) !== runtime || (!evenIfConnected && connected(key))) return;
      let busy;
      try {
        busy = await this.runtimeBusy(runtime.project);
      } catch {
        // Unknown is not idle — the idle sweep's rule.
        return;
      }
      if (busy || this.runtimes.get(key) !== runtime || (!evenIfConnected && connected(key))) return;
      // The ledger's view too: a run it still calls running is closed as
      // cancelled by the stop, whatever the kernel says (see `hasRunningRuns`).
      if (await this.hasRunningRuns(runtime.project).catch(() => true) || this.runtimes.get(key) !== runtime) return;
      await this.stopIdleRuntime(runtime.project, { event: "yielded", evenIfConnected }).catch(() => {});
    };
    for (const entry of mine) {
      await yieldIfIdle(entry, false);
      if (!full()) return;
    }
    // Another researcher's runtime makes room only for the global ceiling;
    // the per-user one is this researcher's own to spend — so an opening held
    // by its own ceiling goes straight to its own runtimes below.
    if (!(opening && userFull())) {
      for (const entry of others) {
        if (!globalFull()) break;
        await yieldIfIdle(entry, false);
        if (!full()) return;
      }
      // Then, for a run's dispatch only, those a parked tab still holds. An open connection is not use
      // (`noteRuntimeUse`): the tab's one socket was counted when it opened, and past the yield age nobody has asked
      // that runtime for anything since. Release 5, live (2026-10-05): two researchers' tabs left open held two of the
      // deployment's four slots for two hours while a dispatch waited out its whole allowance and was refused. Not for
      // any other start: an opening has sent nothing yet, and the parked frame's own reconnect must not take a slot
      // back from the next parked tab, or the tabs would retire each other in turn.
      if (dispatch) {
        for (const entry of others) {
          if (!globalFull()) break;
          if (!connected(entry[0])) continue;
          await yieldIfIdle(entry, true);
          if (!full()) return;
        }
      }
    }
    if (!opening) return;
    // Last, for an opening only: the researcher's own idle runtime that a tab
    // still holds. The shell keeps the last project's conversation connected
    // but hidden, and refusing on that connection made a project switch a 429
    // and a retry seven seconds later (2026-09-23 UI plan §2.2). Idle still
    // means idle — a turn under way or a run the ledger holds keeps its
    // runtime — and another researcher's is never taken this way. Not for
    // other starts: a frame reconnecting to a runtime that just yielded must
    // not take one back, or two open tabs would retire each other in turn.
    for (const entry of mine) {
      if (!connected(entry[0])) continue;
      await yieldIfIdle(entry, true);
      if (!full()) return;
    }
  }

  /**
   * Retire the platform's own background runtimes until the deployment is under
   * its global ceiling again, for a researcher's start that found it reached.
   *
   * Newest first: the runtime that has been up the shortest has done the least
   * work. One still coming up or already going down is waited for (at most
   * `runtimeBackgroundYieldWaitMs`) rather than skipped, because it holds its
   * slot all the same and refusing the researcher for the seconds it takes is
   * the failure this exists to remove. A retired runtime's runs end as
   * `runtime_yielded` and are never counted as the work's failure: the learning
   * job and the source job wait and resume, the paired evaluation excludes the
   * cell (`RUNTIME_YIELDED_CODE`). A researcher's runtime is never retired here,
   * whatever the background work needs.
   * @param {string} own the starting project's key, which is not one of the others
   * @param {() => boolean} stillFull whether the global ceiling is still reached
   * @returns {Promise<void>}
   */
  async yieldBackgroundRuntimes(own, stillFull) {
    const background = (/** @type {string} */ key) => key !== own && this.isBackgroundKey(key);
    const settling = [...this.starts, ...this.runtimeStops].filter(([key]) => background(key)).map(([, work]) => work);
    if (settling.length) {
      const configured = Number(this.config.runtimeBackgroundYieldWaitMs);
      const waitMs = this.config.runtimeBackgroundYieldWaitMs != null && Number.isFinite(configured)
        ? Math.max(0, configured) : DEFAULT_BACKGROUND_YIELD_WAIT_MS;
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      try {
        await Promise.race([Promise.allSettled(settling), new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]);
      } finally {
        clearTimeout(timer);
      }
    }
    const startedAt = (/** @type {any} */ runtime) => {
      const at = Date.parse(String(runtime?.startedAt ?? ""));
      return Number.isFinite(at) ? at : 0;
    };
    const retiring = [...this.runtimes.entries()]
      .filter(([key, runtime]) => background(key) && Boolean(runtime.project))
      .sort(([, left], [, right]) => startedAt(right) - startedAt(left));
    for (const [key, runtime] of retiring) {
      if (!stillFull()) return;
      if (this.runtimes.get(key) !== runtime) continue;
      await this.retireBackgroundRuntime(runtime.project);
    }
  }

  /**
   * Stop one background runtime for a researcher's start, even with a run in it
   * and a connection open: those are the work being asked to wait.
   * @param {Record<string, any>} project
   * @returns {Promise<boolean>} whether this call retired it
   */
  async retireBackgroundRuntime(project) {
    const key = this.key(project);
    this.yieldedRuntimes.set(key, Date.now());
    let stopped = false;
    try {
      stopped = await this.stopIdleRuntime(project, { event: "yielded_to_researcher", evenIfConnected: true, errorCode: RUNTIME_YIELDED_CODE });
    } catch {
      // isolated: a stop that could not be confirmed leaves the runtime in
      // `failedRuntimeStops`, which still counts against the ceiling, and the
      // researcher's start is refused with that runtime's own code.
      this.backgroundYields.failed += 1;
    }
    if (!stopped) {
      this.yieldedRuntimes.delete(key);
      return false;
    }
    this.backgroundYields.total += 1;
    this.backgroundYields.lastAt = new Date().toISOString();
    return true;
  }

  /**
   * Whether this project's runtime was retired for a researcher's start a
   * moment ago, so that what a caller then finds missing is the platform's
   * doing and not a fault (`dispatchAdmittedPrompt`).
   * @param {string} key
   */
  recentlyYielded(key) {
    const at = this.yieldedRuntimes.get(key);
    if (at == null) return false;
    if (Date.now() - at > YIELD_MARK_MS) {
      this.yieldedRuntimes.delete(key);
      return false;
    }
    return true;
  }

  /**
   * The same question asked by the owner of bounded work whose launch failed:
   * was this project's runtime taken back for a researcher's start just now?
   * Then what went wrong is the wait, and the work asks again instead of
   * counting a failure (`RUNTIME_YIELDED_CODE`).
   * @param {Record<string, any>} project
   */
  wasYielded(project) {
    return this.recentlyYielded(this.key(project));
  }

  runtimeKeys() { return new Set([...this.runtimes.keys(), ...this.starts.keys(), ...this.runtimeStops.keys(), ...this.failedRuntimeStops.keys()]); }

  runtimeCount() {
    return this.runtimeKeys().size;
  }

  /**
   * Whether a project's runtime is the platform's own background work, which takes no slot of its owner's and
   * is held to the background share instead — a question of limits, so the name alone does not answer it: an
   * ordinary account's `acceptance-x` takes its slot like any other project (`isInternalProjectOf`).
   * @param {unknown} userId @param {unknown} projectId @returns {boolean}
   */
  isBackgroundProject(userId, projectId) { return isInternalProjectOf(this.config, userId, projectId); }

  /** @param {string} key `<user>:<project>`, the runtime table's key @returns {boolean} */
  isBackgroundKey(key) {
    const split = key.indexOf(":");
    return split > 0 && this.isBackgroundProject(key.slice(0, split), key.slice(split + 1));
  }

  /** Running and starting runtimes of the platform's own background projects. */
  backgroundRuntimeCount() {
    const background = (/** @type {string} */ key) => this.isBackgroundKey(key);
    return [...this.runtimeKeys()].filter(background).length;
  }

  runtimeCountForUser(userId) {
    const prefix = `${userId}:`;
    // The platform's own background projects (`internalProjects.mjs`) do not
    // take one of the researcher's slots: a lesson being distilled must never
    // be why they cannot open a second project. The global ceiling still
    // counts them.
    const counted = (/** @type {string} */ key) => key.startsWith(prefix) && !this.isBackgroundKey(key);
    return [...this.runtimeKeys()].filter(counted).length;
  }

  /** Read-only source identity from the privileged storage boundary, never a fabricated session/delete RPC. */
  async captureConversationSource(project, sessionId) {
    if (this.config.runtimeProvider === 'agentbay' || !this.runtimeController?.captureConversationSource) {
      throw new HttpError(503, 'source_deletion_unavailable', 'Source deletion is unavailable for this runtime provider.');
    }
    const runtime = this.runtimes.get(this.key(project));
    const generation = this.runtimeGeneration(project);
    const frozen = await this.runtimeController.captureConversationSource(project, sessionId, runtime?.contextGeneration?.reference ?? null);
    if (this.runtimeGeneration(project) !== generation) throw new HttpError(409, 'runtime_busy', 'The runtime changed while resolving its source.');
    return { ...frozen, generation };
  }

  /** Caller owns the project's exclusive plugin admission; starts also observe the local generation freeze. */
  async purgeConversationSource(project, frozen, guard) {
    const pending = reason => ({ sourceRemoved: false, reason });
    if (this.config.runtimeProvider === 'agentbay' || !this.runtimeController?.purgeConversationSource) return pending('provider_unavailable');
    const key = this.key(project);
    if (this.sourceMaintenance.has(key)) return pending('runtime_busy');
    this.sourceMaintenance.add(key);
    try {
      const runtime = this.runtimes.get(key), generation = this.runtimeGeneration(project);
      const idle = async (stopping = false) => {
        await guard();
        if (this.runtimes.get(key) !== runtime || this.runtimeGeneration(project) !== generation
          || this.starts.has(key) || this.failedRuntimeStops.has(key)
          || await this.idleVerdict(project) !== 'idle' || await this.hasRunningRuns(project) !== false
          || await this.pluginRuntimeBusy(project, { ignoreStopping: stopping }) !== false
          || !this.pluginService || await this.pluginService.hasPendingPrompts(project) !== false) return false;
        return true;
      };
      if (this.runtimeStops.has(key) || !await idle()) return pending('runtime_busy');
      // Source cleanup also requires the generation and admission checks above and in the final guard.
      if (runtime && !await this.stopIdleRuntime(project, { event: 'source_conversation_deleted', evenIfConnected: true, guard: () => idle(true) })) return pending('stop_unconfirmed');
      await guard();
      if (this.runtimes.has(key) || this.starts.has(key) || this.runtimeStops.has(key) || this.failedRuntimeStops.has(key)) return pending('stop_unconfirmed');
      return this.runtimeController.purgeConversationSource(project, frozen);
    } finally { this.sourceMaintenance.delete(key); }
  }

  async pluginRuntimeBusy(project, { ignoreStopping = false } = {}) {
    if (this.starts.has(this.key(project)) || !ignoreStopping && this.runtimeStops.has(this.key(project)) || this.failedRuntimeStops.has(this.key(project)) || this.boundedRuntimeScope(project)) return true;
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) return false;
    const value = await this.callKernel(runtime, project, "evimedPlugins/status", {}, AbortSignal.timeout(10000));
    if (typeof value?.busy !== "boolean") throw new HttpError(502, "plugin_probe_invalid", "Kernel activity proof is unavailable.");
    return value.busy;
  }

  runtimePluginConfig(project) { return this.runtimes.get(this.key(project))?.pluginConfig ?? null; }

  /** Inventory can verify the configured publisher's mount before its first publication. */
  async searchTopicsInstalled(project, publisherFile) {
    if (!publisherFile || !searchTopicsRuntimeEnabled(this.config)) return false;
    const runtime = this.runtimes.get(this.key(project));
    if (runtime) return supportsSearchTopicRecommendations(runtime.searchTopics?.version) && runtime.searchTopics?.file === publisherFile;
    try {
      const version = this.runtimeController
        ? (await this.runtimeController.inspectRuntimeImage())?.searchTopicsVersion
        : searchTopicsImageVersion(this.config);
      return supportsSearchTopicRecommendations(version);
    } catch { return false; }
  }

  /** The native plugin is reached with its own credential, over the project's existing private transport. */
  async searchTopicsFor(project, request) {
    const source = searchTopicsSource(this.config);
    if (!source || !await this.searchTopicsInstalled(project, source.file)) {
      const active = this.runtimes.get(this.key(project));
      throw new SearchTopicsUnavailable(active && !active.searchTopics ? 'topics_plugin_not_mounted' : 'topics_runtime_not_ready');
    }
    const runtime = await this.start(project);
    // A concurrent restart can replace the instance observed above.
    if (runtime?.searchTopics?.file !== source.file || !supportsSearchTopicRecommendations(runtime.searchTopics.version)) {
      throw new SearchTopicsUnavailable('topics_plugin_not_mounted');
    }
    this.beginProxy(project);
    try {
      return await this.withRuntimeDeadline(async signal => {
        const token = (await readTextFileNoFollow(runtime.searchTopics.tokenRoot, runtime.searchTopics.tokenFile, '')).trim();
        if (!/^[a-f0-9]{96}$/.test(token)) throw new Error('Missing topic credential');
        const target = new URL(SEARCH_TOPICS_NATIVE_PATH, runtime.url);
        target.searchParams.set('category', request.category);
        target.searchParams.set('limit', String(request.limit));
        const response = await requestRuntime(runtime, target, { method: 'GET', headers: { authorization: `Bearer ${token}` }, signal }, { retryDelaysMs: [] });
        if (response.status !== 200 || !String(response.headers.get('content-type') ?? '').startsWith('application/json') || !response.body) {
          await response.body?.cancel().catch(() => {});
          throw new Error('Topic route did not answer');
        }
        const reader = response.body.getReader(), chunks = [];
        let bytes = 0;
        try {
          for (let current = await reader.read(); !current.done; current = await reader.read()) {
            const { value } = current;
            bytes += value.byteLength;
            if (bytes > SEARCH_TOPICS_MAX_BYTES) throw new Error('Topic response exceeds limit');
            chunks.push(Buffer.from(value));
          }
        } finally { await reader.cancel().catch(() => {}); }
        if (this.runtimes.get(this.key(project)) !== runtime) throw new Error('Topic runtime changed');
        const text = Buffer.concat(chunks).toString('utf8');
        if (text.includes(token)) throw new Error('Topic response reflected its credential');
        return projectSearchTopics(JSON.parse(text), request);
      }, 'evimed_search_topics_unavailable', 'Search topic recommendations are temporarily unavailable.');
    } catch {
      throw new SearchTopicsUnavailable('topics_native_read_failed');
    } finally { this.endProxy(project); }
  }

  /** A stale mount may serve only explicit steering into its already running
   * native session. New queued turns wait for exclusive idle apply; missing
   * optional methods on a safe baseline never prevent ordinary research.
   * @param {any} project @param {{sessionId?:any,mode?:any}} request */
  async assertPersonalSkillPromptGeneration(project, { sessionId, mode } = {}) {
    await this.assertContextPolicyGeneration(project);
    await this.assertExtensionPromptGeneration(project, { sessionId, mode });
    const runtime = this.runtimes.get(this.key(project));
    const pins = runtime?.personalSkillGeneration?.pins ?? [];
    if (!this.personalSkillGenerations || !pins.length) return;
    try {
      const state = await this.personalSkillGenerations.current(project);
      const wanted = state?.payload.desired?.pins ?? [];
      if (pins.every(pin => wanted.some(item => item.skillId === pin.skillId && item.revision === pin.revision && item.digest === pin.digest))) return;
      if (mode === "steer" && typeof sessionId === "string") {
        const listed = await this.callKernel(runtime, project, "session/list", { _request: {} }, AbortSignal.timeout(10000));
        if (sessionListItems(listed).some(item => item.sessionId === sessionId && item.running === true)) return;
      }
      throw new HttpError(409, "extension_contract_invalid", "Personal skills changed; a new turn must wait for current work to finish.");
    } catch (error) {
      // No prompt has reached the kernel; release any newly reserved receipt.
      error.definitivelyRejected = true;
      throw error;
    }
  }

  /** Shared prompt admission never upgrades its lock: stale composites await the existing exclusive idle worker.
   * @param {any} project @param {{sessionId?:any,mode?:any}} request */
  async assertExtensionPromptGeneration(project, { sessionId, mode } = {}) {
    const runtime = this.runtimes.get(this.key(project)), captured = runtime?.extensionGeneration;
    if (!captured?.reference) return;
    try {
      const wanted = this.extensionGenerationResolver ? await this.extensionGenerationResolver(project) : null;
      if (wanted?.reference?.generationHash === captured.reference.generationHash) return;
      if (mode === 'steer' && typeof sessionId === 'string') {
        const listed = await this.callKernel(runtime, project, 'session/list', { _request: {} }, AbortSignal.timeout(10000));
        if (sessionListItems(listed).some(item => item.sessionId === sessionId && item.running === true)) return;
      }
      throw new HttpError(409, 'extension_contract_invalid', 'Extensions changed; a new turn must wait for idle apply.');
    } catch (error) { error.definitivelyRejected = true; throw error; }
  }

  /** Verify a frozen personal skill generation on disk. @param {any} project @param {any} reference @param {string|null} [expectedImage] */
  verifyPersonalSkillGeneration(project, reference, expectedImage = null) {
    return verifyPersonalSkillGeneration(this.config, project, reference, expectedImage);
  }

  /** Prepare only exact immutable manifest/projection bytes on the current installed image. @param {any} project @param {any} candidate */
  async prepareGeneration(project, candidate) {
    if (!candidate?.identity || !candidate.projection || this.config.runtimeProvider === 'agentbay') throw new HttpError(503, 'product_state_unavailable', 'Extension runtime projection is unavailable.');
    const image = await this.inspectRuntimeImage();
    if (image?.imageId !== candidate.identity.baseRuntimeImageDigest) throw new HttpError(409, 'extension_contract_invalid', 'The extension runtime image changed.');
    if (candidate.reference) {
      const physical = await verifyExtensionGeneration(this.config, project, candidate.reference, {assessmentAuthority:this.#assessmentAuthority});
      if (canonicalJson(physical) !== canonicalJson(candidate)) throw new HttpError(400, 'extension_contract_invalid', 'The extension manifest changed.');
    } else if (candidate.projection.plugins.some(plugin => plugin.compatibility !== 'legacy-citation-v1')) throw new HttpError(400, 'extension_contract_invalid', 'A baseline cannot select extension tools.');
    const external = candidate.projection.plugins.filter(plugin => plugin.compatibility !== 'legacy-citation-v1');
    this.assertSelectedBridge(external);
    const personal = candidate.projection.personal;
    if (personal.reference) { const selected = await verifyPersonalSkillGeneration(this.config, project, personal.reference, candidate.identity.baseRuntimeImageDigest);
      if (canonicalJson(selected.pins) !== canonicalJson(personal.pins)) throw new HttpError(400, 'extension_contract_invalid', 'Personal generation pins changed.');
    } else if (personal.pins.length) throw new HttpError(400, 'extension_contract_invalid', 'Personal generation pins require selected bytes.');
    return { joined: true, manifestDigest: 'sha256:' + createHash('sha256').update(canonicalJson(candidate)).digest('hex') };
  }
  /** One isolated tool and the fixed native research rows must be exactly what the deployment admitted: the
   * descriptor's artifact digest, package integrity, coordinate and the class's permission profile. Which repository that
   * is, is the deployment's protected allow-list and not a name written here. @param {any[]} external projection rows that are not the citation baseline */
  assertSelectedBridge(external) {
    const isolated = external.filter(plugin => plugin.executionClass !== 'managed-native');
    const native = external.filter(plugin => plugin.executionClass === 'managed-native');
    if (isolated.length > 1 || native.length > 5 || new Set(external.map(plugin => plugin.extensionId)).size !== external.length
      || isolated.some(plugin => !isolatedToolRowIsAdmitted(plugin, this.extensionArtifacts.get(plugin.extensionId)))
      || native.some(plugin => !nativeResearchRowIsAdmitted(plugin, this.extensionNativeBundles.get(plugin.extensionId)))) {
      throw new HttpError(400, 'extension_contract_invalid', 'The selected bridge is unsupported.');
    }
  }
  currentGeneration(project) { return this.runtimes.get(this.key(project))?.extensionGeneration ?? null; }
  /** First-party projection, deliberately separate from third-party doc bridge admission. */
  currentPatientMatchingGeneration(project) { const runtime = this.runtimes.get(this.key(project)); return runtime?.patientMatchingProven ? runtime.patientMatchingGeneration ?? null : null; }
  /** Cancel only a task already authorized by the matching host, without stopping unrelated conversation work.
   * @param {any} project @param {string} taskId */
  async cancelPatientMatchingTask(project, taskId) {
    if (!/^matchTask_[A-Za-z0-9]{1,100}$/.test(taskId)) throw new HttpError(400, 'patient_matching_task_invalid', 'Invalid matching task.');
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime || !this.currentPatientMatchingGeneration(project)) return { cancelled: false };
    return this.callKernel(runtime, project, 'patientMatching/cancel', { taskId }, AbortSignal.timeout(10000));
  }
  async preparePatientMatchingGeneration(project, candidate) {
    if (this.config.runtimeProvider === 'agentbay' || this.config.runtimeSandboxMode !== 'docker') throw new HttpError(503, 'patient_matching_unavailable', 'Patient matching requires an immutable native code mount.');
    const manifest = await verifyPatientMatchingGeneration(this.config, project, candidate.reference);
    if (canonicalJson(manifest) !== canonicalJson(candidate) || (await this.inspectRuntimeImage())?.imageId !== manifest.runtimeImageDigest) throw new HttpError(409, 'patient_matching_release_invalid', 'Patient matching runtime identity changed.');
    return manifest;
  }
  /** Only the lifecycle worker holding the exclusive idle project fence calls replacement. */
  async replacePatientMatchingGeneration(project, candidate) {
    if (candidate) await this.preparePatientMatchingGeneration(project, candidate);
    if (await this.pluginRuntimeBusy(project)) throw new HttpError(409, 'plugin_runtime_busy', 'The runtime has active or queued native work.');
    const key = this.key(project); this.patientMatchingGenerationOverrides.set(key, candidate);
    let replacedGeneration;
    try {
      const runtime = await this.startAdmitted(project, { replaceRuntime: async () => {
        replacedGeneration = this.runtimeGeneration(project);
        if (this.runtimes.has(key)) await this.stop(project);
      } });
      // A start joined in flight belongs to its caller. Only the generation this replacement created is ours to release.
      return { joined: true, replacedGeneration, runtimeGeneration: replacedGeneration === undefined ? null : runtime?.modelGatewayTokenJti ?? null };
    }
    finally { this.patientMatchingGenerationOverrides.delete(key); }
  }
  /** The kernel's web host answers before an enabled bundle has registered its route: on the pinned kernel the status route is 404 for
   * about 0.2 s after the first HTTP answer, and the one immediate call of the first production install (2026-11-10) landed there and
   * rolled the plugin back. Only a 404 from the same runtime generation is waited out, for at most `waitMs`.
   * @param {any} runtime @param {any} project @param {string} generation @param {number} [waitMs] */
  async patientMatchingStatus(runtime, project, generation, waitMs = 15000) {
    const deadline = Date.now() + waitMs;
    for (;;) {
      try { return await this.callKernel(runtime, project, 'patientMatching/status', {}, AbortSignal.timeout(10000)); }
      catch (error) {
        if (/** @type {any} */ (error)?.wire?.kernelCode !== 'http_404' || Date.now() >= deadline || this.runtimeGeneration(project) !== generation) throw error;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
  }
  async probePatientMatchingGeneration(project, expected) {
    const runtime = this.runtimes.get(this.key(project)), generation = this.runtimeGeneration(project);
    if (!runtime || !generation || canonicalJson(runtime.patientMatchingGeneration?.reference ?? null) !== canonicalJson(expected?.reference ?? null)) throw new HttpError(409, 'patient_matching_release_invalid', 'The native matching runtime changed.');
    if (expected) {
      await this.preparePatientMatchingGeneration(project, expected);
      const proof = await this.patientMatchingStatus(runtime, project, generation);
      if (proof?.enabled !== true || proof.skill !== 'patient-matching' || canonicalJson(proof.tools) !== canonicalJson(PATIENT_MATCHING_TOOLS)) throw new HttpError(502, 'patient_matching_probe_failed', 'The native matching inventory did not match.');
    }
    if (this.runtimeGeneration(project) !== generation) throw new HttpError(409, 'patient_matching_release_invalid', 'The native matching runtime changed.');
    runtime.patientMatchingProven = true;
    return { runtimeGeneration: generation, reference: expected?.reference ?? null };
  }

  /** Factual target registry lookup, always bound to the same live runtime epoch. @param {any} project @param {string} sessionId */
  async extensionInvocationFacts(project, sessionId) {
    const runtime = this.runtimes.get(this.key(project)), generation = this.runtimeGeneration(project);
    if (!runtime || !generation) throw new HttpError(503, 'product_state_unavailable', 'Native invocation facts are unavailable.');
    const facts = await this.callKernel(runtime, project, 'evimedPlugins/extensionInvocationFacts', { request: { sessionId: safeId(sessionId, 'session id') } }, AbortSignal.timeout(10000));
    if (this.runtimeGeneration(project) !== generation || facts?.sessionId !== sessionId || facts.agentId !== sessionId || typeof facts.running !== 'boolean' || !['root', 'subagent'].includes(facts.origin) || !Array.isArray(facts.tools)
      || facts.tools.some(name => !['doc_read', 'doc_write'].includes(name))) throw new HttpError(403, 'extension_access_denied', 'Native invocation facts changed.');
    return { ...facts, runtimeGeneration: generation };
  }
  /** The plugin composite a runtime carries, proven on its own: null for a runtime that has none.
   * @param {any} project @returns {Promise<{candidate:any,proof:any}|null>} */
  async provePersonalComposite(project) {
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime?.extensionGeneration || !this.markPersonalCompositeEffective) return null;
    return { candidate: runtime.extensionGeneration, proof: await this.probeGeneration(project, runtime.extensionGeneration, false) };
  }
  /** Called only by the existing exclusive idle apply fence. @param {any} project @param {any} candidate */
  async replaceGeneration(project, candidate) {
    await this.prepareGeneration(project, candidate);
    if (await this.pluginRuntimeBusy(project)) throw new HttpError(409, 'plugin_runtime_busy', 'The runtime has active or queued native work.');
    const key = this.key(project);this.extensionGenerationOverrides.set(key, candidate);
    try { await this.startAdmitted(project, { replaceRuntime: async () => { if (this.runtimes.has(key)) await this.stop(project); } }); return { joined: true }; }
    finally { this.extensionGenerationOverrides.delete(key); }
  }
  restoreGeneration(project, candidate) { return this.replaceGeneration(project, candidate); }
  /** Actual preset registry/config proof plus native personal inventory, bound to the same runtime epoch.
   * @param {any} project @param {any} expected */
  async probeGeneration(project, expected, provePersonal = true) {
    const runtime = this.runtimes.get(this.key(project)), generation = this.runtimeGeneration(project);
    if (!runtime || !generation || canonicalJson(runtime.extensionGeneration?.reference ?? null) !== canonicalJson(expected.reference ?? null)) throw new HttpError(409, 'extension_contract_invalid', 'The runtime generation changed.');
    const native = await this.callKernel(runtime, project, 'evimedPlugins/verifyExtensions', {}, AbortSignal.timeout(45000));
    const legacy = expected.projection.plugins.find(plugin => plugin.compatibility === 'legacy-citation-v1');
    if (legacy && (native.citation?.binaryVersion !== CITE_VERSION || native.citation.enabled !== legacy.enabled || native.citation.revision !== legacy.configRevision || native.citation.timeoutMs !== legacy.settings.timeoutMs)) throw new HttpError(502, 'plugin_apply_failed', 'Native citation configuration did not match.');
    let inventory = native.inventory;
    if (!expected.reference && legacy && Array.isArray(inventory) && inventory.length === 0) inventory = [{ extensionId: legacy.extensionId, artifactDigest: legacy.artifactDigest, configRevision: native.citation.revision, configDigest: legacy.configDigest, enabled: native.citation.enabled }];
    const personal = expected.projection.personal;
    const checked = provePersonal ? await this.probePersonalSkillGeneration(project, personal, null, false) : { pendingSession: false };
    if (checked.pendingSession || this.runtimeGeneration(project) !== generation) throw new HttpError(502, 'plugin_apply_failed', 'Native personal inventory is unavailable.');
    return { reference: expected.reference, runtimeGeneration: generation, baseRuntimeImageDigest: runtime.extensionGeneration.identity.baseRuntimeImageDigest,
      adapterRevision: runtime.extensionGeneration.identity.adapterRevision, permissionProfileRevision: runtime.extensionGeneration.identity.permissionProfileRevision,
      inventory, personal: structuredClone(personal) };
  }

  runtimePersonalSkillGeneration(project) { return this.runtimes.get(this.key(project))?.personalSkillGeneration ?? null; }
  runtimePersonalSkillPins(project) {
    return (this.runtimePersonalSkillGeneration(project)?.pins ?? []).map(pin => ({ skillId: pin.skillId, revision: pin.revision,
      digest: pin.digest, nativeName: pin.nativeName, source: 'personal' }));
  }
  async replacePersonalSkillRuntime(project, candidate) {
    const key = this.key(project);
    let composite = null;
    try {
      this.personalSkillOverrides.set(key, candidate);
      composite = this.rebasePersonalComposite ? await this.rebasePersonalComposite(project, candidate) : null;
      if (composite) this.extensionGenerationOverrides.set(key, composite);
      return await this.startAdmitted(project, { replaceRuntime: async () => { if (this.runtimes.has(key)) await this.stop(project); } });
    }
    finally { this.personalSkillOverrides.delete(key); if (composite) this.extensionGenerationOverrides.delete(key); }
  }
  /** Native cold-readable catalogue; no diagnostic user conversation or model call.
   * @param {any} project @param {any} expected @param {string|null} [sessionId] */
  async probePersonalSkillGeneration(project, expected, sessionId = null, proveComposite = true) {
    const runtime = this.runtimes.get(this.key(project));
    const generation = this.runtimeGeneration(project);
    if (!runtime || !generation || (runtime.personalSkillGeneration?.reference?.generationHash ?? null) !== (expected?.reference?.generationHash ?? null)) {
      throw new HttpError(409, 'extension_contract_invalid', 'The personal skill runtime changed.');
    }
    const wanted = (expected?.pins ?? []).filter(pin => pin.invocation.userInvocable);
    if (expected?.platformSkills?.disabledPlugins !== undefined) {
      const builtin = await this.callKernel(runtime, project, 'evimedPlugins/builtin', {}, AbortSignal.timeout(10000));
      if (!Array.isArray(builtin?.items) || ['annotation', 'mermaid'].some(id => {
        const actual = builtin.items.filter(item => item.id === id);
        return actual.length !== 1 || actual[0].enabled !== runtime.builtinPlugins?.[id];
      })) throw new HttpError(502, 'extension_contract_invalid', 'Native integration configuration did not prove this generation.');
    }
    const listed = await this.callKernel(runtime, project, 'session/list', { _request: {} }, AbortSignal.timeout(10000));
    const sessions = sessionListItems(listed);
    const addressed = sessionId ? sessions.find(item => item.sessionId === sessionId) : sessions.find(item => item.origin?.kind !== 'subagent');
    const disabled = expected?.platformSkills?.disabled ?? [];
    if (!addressed) {
      if (wanted.length > 0 || disabled.length > 0) return { generation, pendingSession: true };
      const proof = proveComposite && runtime.extensionGeneration && this.markPersonalCompositeEffective
        ? { candidate: runtime.extensionGeneration, proof: await this.probeGeneration(project, runtime.extensionGeneration, false) } : null;
      return { generation, pendingSession: false, ...(proof ? { composite: proof } : {}) };
    }
    const observed = await this.callKernel(runtime, project, 'skills/list', { request: { sessionId: addressed.sessionId } }, AbortSignal.timeout(10000));
    if (!Array.isArray(observed?.skills)) throw new HttpError(502, 'extension_contract_invalid', 'Native skill discovery did not return an inventory.');
    const personal = observed.skills.filter(item => String(item.name).startsWith('personal-'));
    if (personal.length !== wanted.length || wanted.some(pin => !personal.some(item => item.name === pin.nativeName
      && item.modelInvocable === pin.invocation.modelInvocable && item.path === `${runtime.personalSkillsRuntimeDir ?? PERSONAL_SKILLS_RUNTIME_DIR}/${pin.nativeName}/SKILL.md`))
      || this.runtimeGeneration(project) !== generation) throw new HttpError(502, 'extension_contract_invalid', 'Native skill discovery did not prove this generation.');
    // A disabled id the runtime does not list at all names a skill this image no longer carries (a release removed or
    // renamed it): there is nothing to restrict, so it is reported, never a reason the generation cannot be proven. Every
    // skill the runtime does list must carry both invocation flags off.
    /** @type {string[]} */ const absentDisabled = [];
    if (disabled.length) {
      const catalogue = await this.callKernel(runtime, project, 'evimedSkills/list', { sessionId: addressed.sessionId }, AbortSignal.timeout(10000));
      if (catalogue?.complete !== true || !Array.isArray(catalogue.items) || disabled.some(id => {
        const item = catalogue.items.find(candidate => candidate.name === id.split(':')[1]);
        if (!item) { absentDisabled.push(id); return false; }
        return item.invocation?.userInvocable !== false || item.invocation?.modelInvocable !== false;
      }) || this.runtimeGeneration(project) !== generation) throw new HttpError(502, 'extension_contract_invalid', 'Native skill policy did not prove this generation.');
    }
    const composite = proveComposite && runtime.extensionGeneration && this.markPersonalCompositeEffective
      ? { candidate: runtime.extensionGeneration, proof: await this.probeGeneration(project, runtime.extensionGeneration, false) } : null;
    return { generation, pendingSession: false, ...(absentDisabled.length ? { absentDisabled } : {}), ...(composite ? { composite } : {}) };
  }
  /** The native skill consumer owns slash parsing and logged skill-invocation context.
   * @param {{project:any,skillId:string,revision:number,sessionId:string,idempotencyKey:string,recordPromptActor?:(request:any)=>Promise<void>}} request */
  async invokePersonalSkill({ project, skillId, revision, sessionId, idempotencyKey, recordPromptActor }) {
    const invoke = () => this.invokeAdmittedPersonalSkill({ project, skillId, revision, sessionId, idempotencyKey, recordPromptActor });
    return this.pluginService ? this.pluginService.withAdmission(project, invoke, { prompt: true }) : invoke();
  }
  /** @param {{project:any,skillId:string,revision:number,sessionId:string,idempotencyKey:string,recordPromptActor?:(request:any)=>Promise<void>}} request */
  async invokeAdmittedPersonalSkill({ project, skillId, revision, sessionId, idempotencyKey, recordPromptActor }) {
    if (!this.personalSkillGenerations) throw new HttpError(503, 'product_state_unavailable', 'Personal skill invocation is unavailable.');
    const source = await this.personalSkillGenerations.requireInvocation(project, skillId, revision);
    await this.start(project);
    const pinned = this.runtimePersonalSkillGeneration(project);
    if (!pinned?.pins?.some(pin => pin.skillId === skillId && pin.revision === revision && pin.digest === source.digest)) {
      throw new HttpError(409, 'extension_contract_invalid', 'This skill revision is waiting for current work to finish.');
    }
    const proof = await this.probePersonalSkillGeneration(project, pinned, safeId(sessionId, 'session id'));
    if (proof.pendingSession) throw new HttpError(404, 'runtime_session_not_found', 'The target conversation is unavailable.');
    // A person asked for this skill in their own conversation, from the skills page.
    await this.dispatchAdmittedPrompt(project, sessionId, { text: `/${source.nativeName}`, requestId: safeId(idempotencyKey, 'invocation id'), unattended: false, ...(recordPromptActor ? { recordPromptActor } : {}) });
    return { accepted: true, sessionId, skillId, revision, generation: pinned.reference.generationHash };
  }

  async replacePluginRuntime(project, pluginConfig) {
    const key = this.key(project);
    this.pluginOverrides.set(key, pluginConfig);
    try {
      return await this.startAdmitted(project, { replaceRuntime: async () => { if (this.runtimes.has(key)) await this.stop(project); } });
    } finally { this.pluginOverrides.delete(key); }
  }

  /** The live proof that the plugin the apply path named is the plugin the
   *  container is running, at the configuration it was told to run.
   *
   *  The binary version, the tool names and the settings compared all come
   *  from the registry entry -- `plugin-support.json` is the record the runtime
   *  image's install line is asserted equal to, so a version bump is one edit
   *  there and not two. A released web image has no record to read, and its
   *  fallback is `PLUGIN_SUPPORT_SNAPSHOT`, which states the same fields.
   *
   *  What this deliberately cannot do is certify a plugin whose configuration
   *  the kernel's proof does not restate. `evimedPlugins/verify` is
   *  parameterless and answers in one fixed shape, so `provenPluginSettings`
   *  covers plugins declaring exactly the settings that shape carries -- today
   *  `timeoutMs`, which is dsh-cite -- and refuses a verdict for any other
   *  rather than certifying another bundle's registration under its name.
   *  Both that refusal and an unregistered id are answered before the kernel is
   *  asked. The plugin id defaults to dsh-cite, which is what every existing
   *  caller passes by passing nothing.
   *
   *  What it answers with besides the generation is `upstream`, the source's
   *  health as the kernel measured it (`pluginUpstreamHealth`) -- reported, and
   *  never a reason to refuse: the configuration is what is being proved.
   *  @param {any} project @param {any} expected @param {string} pluginId
   *  @returns {Promise<{ generation: string, upstream: { ok: boolean, code: string | null } | null }>} */
  async probePlugin(project, expected, pluginId = PLUGIN_ID) {
    const runtime = this.runtimes.get(this.key(project));
    const generation = this.runtimeGeneration(project);
    if (!runtime || !generation) throw new HttpError(409, "plugin_runtime_unavailable", "The runtime is unavailable.");
    const entry = this.pluginService ? this.pluginService.entry(pluginId) : pluginEntry(pluginId);
    const tools = expectedPluginTools(entry);
    const settings = provenPluginSettings(entry);
    return this.observeStartupStep(project, "plugin_probe", runtime.startupId, async () => {
      const proof = await this.callKernel(runtime, project, "evimedPlugins/verify", {}, AbortSignal.timeout(45000));
      const mismatch = this.runtimeGeneration(project) !== generation
        ? "the runtime was replaced while it was being probed"
        : pluginProofMismatch(proof, expected, entry.version, settings, tools);
      if (mismatch) throw new HttpError(502, "plugin_probe_invalid", `The runtime did not prove the expected plugin configuration: ${mismatch}.`);
      return { generation, upstream: pluginUpstreamHealth(proof.upstream) };
    });
  }

  /** @param {any} project @param {{ by?: 'user' | 'platform' | null }} [options] who asked for the restart */
  async restart(project, { by = null } = {}) {
    await this.stop(project, { by });
    return this.start(project);
  }

  /** Serialize shutdowns through the actual provider close. Callers freeze
   * their own target, so a later queued stop never takes over a replacement.
   * @param {any} project @param {()=>Promise<any>} operation */
  async withRuntimeStop(project, operation) {
    const key = this.key(project);
    const previous = this.runtimeStops.get(key);
    const stopping = Promise.resolve(previous).catch(() => {}).then(operation);
    this.runtimeStops.set(key, stopping);
    try { return await stopping; }
    finally { if (this.runtimeStops.get(key) === stopping) this.runtimeStops.delete(key); }
  }

  /** Close the captured provider, remembering an unconfirmed close for retry.
   * Failure records become visible only after the terminal callback, so that
   * callback cannot recursively wait for this very shutdown. A close that fails
   * again keeps what the entry already knew (when it first failed, how often),
   * and says why: the cause went unrecorded until 2026-10-07, which made the
   * one failure that held a project for six hours unknowable afterwards.
   * @param {any} project @param {any} runtime @param {string} status @param {string|null} generation
   * @param {string} [errorCode] @param {'user' | 'platform' | null} [by] who asked for the stop */
  async closeCapturedRuntime(project, runtime, status, generation, errorCode, by = null) {
    const key = this.key(project);
    const previous = this.failedRuntimeStops.get(key)?.runtime === runtime ? this.failedRuntimeStops.get(key) : null;
    if (previous) this.failedRuntimeStops.delete(key);
    let failure = null;
    try { await runtime.close(); await this.pluginService?.clearPromptAdmissions(project); }
    catch (error) { failure = error; }
    await this.notifyRuntimeStop(project, runtime, status, errorCode, by);
    if (failure) {
      const cause = cleanupCause(failure);
      const attempts = (previous?.attempts ?? 0) + 1;
      const now = Date.now();
      if (!this.runtimes.has(key)) {
        this.failedRuntimeStops.set(key, {
          runtime, project, generation, failedAt: previous?.failedAt ?? now, attempts, lastAttemptAt: now,
          nextAt: now + this.cleanupRetryDelayMs(attempts), cause,
        });
      }
      // The first failure is `cleanup_failed`; the closes the retries make that fail again are `cleanup_retry`.
      await appendRuntimeEvent(project, previous ? "cleanup_retry" : "cleanup_failed", {
        kind: runtime.kind, error: "runtime_cleanup_required", cause, attempt: attempts,
      }, this.config);
      throw failure;
    }
  }

  /**
   * Close the runtime a start registered when that start fails afterwards, or
   * when the transaction of the caller it started inside does not commit.
   *
   * The plugin admission's transaction commits after `create` has registered
   * the runtime, and a deferred foreign key is checked only there: a real
   * PostgreSQL COMMIT rejected the start with 23503 while the container it had
   * created kept running (GEO v3 local checkpoint, 2026-10-25). Every waiter
   * was told the start failed, so nobody would ever own or stop that runtime —
   * not the joined callers, not a stop waiting for the start, which returned
   * the moment the start rejected.
   *
   * Matched by the object this start created, never by the project: a runtime
   * another stop already closed is that stop's, and a replacement holding the
   * slot keeps it, its timers, its state record and its runs — the stop
   * notice is the project's, so it is sent only while the failed runtime is
   * still the registered one. Its model gateway credentials go by identity
   * too, whatever generation it reports now. Serialized with every other stop.
   * @param {any} project @param {any} runtime @param {unknown} error why the start failed
   */
  async closeRejectedStart(project, runtime, error) {
    const key = this.key(project);
    await this.withRuntimeStop(project, async () => {
      if (runtime.closedByManager) return;
      const generation = typeof runtime.modelGatewayTokenJti === "string" ? runtime.modelGatewayTokenJti : null;
      runtime.closedByManager = true;
      for (const [jti, active] of this.activeModelGatewayTokens) if (active.runtime === runtime) this.activeModelGatewayTokens.delete(jti);
      await runtime.workloadWritePending?.catch(() => {});
      const cause = cleanupCause(error);
      // The start's failure, recorded once and before the close, so a close
      // that fails too (`cleanup_failed`) does not hide what it followed.
      await appendRuntimeEvent(project, "failed", { kind: runtime.kind, sandboxMode: runtime.sandboxMode ?? "mock", pid: runtime.pid ?? null,
        containerName: runtime.containerName ?? null, error: cause, stage: "admission" }, this.config);
      if (this.runtimes.get(key) !== runtime) {
        try { await runtime.close(); }
        catch (failure) {
          await appendRuntimeEvent(project, "cleanup_failed", {
            kind: runtime.kind, error: "runtime_cleanup_required", cause: cleanupCause(failure), attempt: 1,
          }, this.config);
          throw failure;
        }
        return;
      }
      this.runtimes.delete(key);
      this.clearIdleTimer(key);
      this.clearQuotaMonitor(key);
      this.clearEviMedWorkloadRefresh(key);
      this.runtimeActivity.delete(key);
      await this.closeCapturedRuntime(project, runtime, "failed", generation);
      // Written only once the close is confirmed: an attached state is what
      // the next control plane's orphan sweep looks for.
      await recordRuntimeState(project, "failed", {
        running: false, kind: runtime.kind, startedAt: runtime.startedAt, pid: runtime.pid ?? null,
        exitedAt: runtime.exitedAt ?? new Date().toISOString(), sandboxMode: runtime.sandboxMode ?? "mock",
        networkMode: runtime.networkMode ?? null, containerName: runtime.containerName ?? null, error: cause,
      });
    });
  }

  /** How long after its `attempts`-th failed close the next retry is due: the configured first step, doubling, up to the ceiling. */
  cleanupRetryDelayMs(attempts) {
    const first = positiveLimit(this.config.runtimeCleanupRetryMs) ?? DEFAULT_CLEANUP_RETRY_MS;
    const ceiling = Math.max(first, positiveLimit(this.config.runtimeCleanupRetryMaxMs) ?? DEFAULT_CLEANUP_RETRY_MAX_MS);
    return Math.min(ceiling, first * 2 ** Math.max(0, attempts - 1));
  }

  /** The 503 a project with an unconfirmed close answers, with the pace to ask again at. */
  cleanupRequired(message = "The previous runtime needs cleanup.") {
    return new HttpError(503, "runtime_cleanup_required", message, { retryAfterSeconds: CLEANUP_RETRY_AFTER_SECONDS });
  }

  /**
   * Settle a project's unconfirmed close if it can be settled now, else refuse
   * with `runtime_cleanup_required`. The start path calls this where it used to
   * throw on the bare entry, so the first start after a failed close is also
   * its retry, and the researcher whose project was held by one stuck container
   * no longer needs an operator to press 重启.
   *
   * A retry is spaced from the last attempt by the shorter of five seconds and
   * the configured first step, so the thirty requests of one conversation
   * opening, or a shell asking every few seconds, do not each run a container
   * removal.
   * @param {any} project @param {string} [message]
   */
  async settleFailedStop(project, message) {
    const key = this.key(project);
    const entry = this.failedRuntimeStops.get(key);
    if (!entry) return;
    const gap = Math.min(5_000, positiveLimit(this.config.runtimeCleanupRetryMs) ?? DEFAULT_CLEANUP_RETRY_MS);
    if (this.cleanupRetries.has(key) || Date.now() - entry.lastAttemptAt >= gap) await this.resolveFailedStop(project).catch(() => {});
    if (this.failedRuntimeStops.has(key)) throw this.cleanupRequired(message);
  }

  /**
   * One attempt to settle a project's unconfirmed close: ask the provider
   * whether the runtime is already gone, else run the close again. Both are
   * idempotent — a container that is not there counts as removed — and the
   * second goes through the same serialization as every stop, so it cannot
   * overlap another stop or a start.
   *
   * Success, either way, ends the entry and leaves the project in the state
   * a completed stop would have (`runtime-state.json` says stopped); failure
   * keeps it, with its attempt counted and the next retry later. Concurrent
   * callers share one attempt.
   * @param {any} project
   * @returns {Promise<'none'|'recovered'|'confirmed_gone'|'failed'>}
   */
  resolveFailedStop(project) {
    const key = this.key(project);
    if (!this.failedRuntimeStops.has(key)) return Promise.resolve("none");
    const running = this.cleanupRetries.get(key);
    if (running) return running;
    const attempt = this.runFailedStopRetry(project, key).finally(() => {
      if (this.cleanupRetries.get(key) === attempt) this.cleanupRetries.delete(key);
    });
    this.cleanupRetries.set(key, attempt);
    return attempt;
  }

  /** @param {any} project @param {string} key @returns {Promise<'none'|'recovered'|'confirmed_gone'|'failed'>} */
  async runFailedStopRetry(project, key) {
    const entry = this.failedRuntimeStops.get(key);
    if (!entry) return "none";
    // A stop already under way is the retry: wait for it and read what it left.
    const pending = this.runtimeStops.get(key);
    if (pending) {
      await Promise.resolve(pending).catch(() => {});
      return this.failedRuntimeStops.has(key) ? "failed" : "none";
    }
    const owner = entry.project ?? project;
    let gone = false;
    try { gone = (await this.provider.confirmGone?.(owner, entry.runtime)) === true; } catch { gone = false; }
    if (gone) {
      if (this.failedRuntimeStops.get(key) !== entry) return "none";
      this.failedRuntimeStops.delete(key);
      this.cleanupRetryStats.confirmedGone += 1;
      await this.pluginService?.clearPromptAdmissions(owner).catch(() => {});
      await this.recordSettledStop(owner, entry, "confirmed_gone");
      return "confirmed_gone";
    }
    try {
      const closed = await this.withRuntimeStop(owner, async () => {
        if (this.failedRuntimeStops.get(key) !== entry) return false;
        await this.closeCapturedRuntime(owner, entry.runtime, "canceled", entry.generation);
        return true;
      });
      if (!closed) return this.failedRuntimeStops.has(key) ? "failed" : "none";
    } catch {
      // `closeCapturedRuntime` put the entry back with its attempt counted and the cause recorded.
      this.cleanupRetryStats.failed += 1;
      return "failed";
    }
    this.cleanupRetryStats.recovered += 1;
    await this.recordSettledStop(owner, entry, "closed");
    return "recovered";
  }

  /** What a completed stop would have written, for a close the retry settled. */
  async recordSettledStop(project, entry, reason) {
    const runtime = entry.runtime;
    await appendRuntimeEvent(project, "cleanup_recovered", {
      kind: runtime.kind, reason, attempts: entry.attempts, afterSeconds: Math.round((Date.now() - entry.failedAt) / 1000),
    }, this.config).catch(() => {});
    await recordRuntimeState(project, "stopped", {
      running: false, kind: runtime.kind, startedAt: runtime.startedAt, pid: runtime.pid,
      exitedAt: runtime.exitedAt ?? new Date().toISOString(), sandboxMode: runtime.sandboxMode ?? "mock",
      networkMode: runtime.networkMode ?? null, containerName: runtime.containerName ?? null,
    }).catch(() => {});
  }

  /**
   * Retry every unconfirmed close that is due, on a timer: the project that
   * nobody is asking to start (a background step defers on the refusal and waits;
   * a researcher has gone home) still gets its slot back. Runs whether or not
   * an idle timeout is configured, which the reaper's early return would have
   * made a coin toss.
   * @returns {Promise<number>} how many entries this pass settled
   */
  async reconcileFailedStops() {
    let settled = 0;
    for (const [key, entry] of [...this.failedRuntimeStops]) {
      if (this.failedRuntimeStops.get(key) !== entry || entry.nextAt > Date.now()) continue;
      const project = entry.project ?? entry.runtime?.project;
      if (!project) continue;
      const outcome = await this.resolveFailedStop(project).catch(() => "failed");
      if (outcome === "recovered" || outcome === "confirmed_gone") settled += 1;
    }
    return settled;
  }

  /** What `/api/ops/metrics` reads of the unconfirmed closes: how many project(s) they hold, how long the oldest has, and what the retries came to. */
  cleanupSnapshot() {
    const now = Date.now();
    let oldest = 0;
    for (const entry of this.failedRuntimeStops.values()) oldest = Math.max(oldest, now - entry.failedAt);
    return {
      pending: this.failedRuntimeStops.size,
      oldestAgeSeconds: Math.round(oldest / 1000),
      retries: { ...this.cleanupRetryStats },
    };
  }

  /**
   * Stop a project's runtime. `by` says who asked: `"user"` for the researcher's own stop, restart or project
   * deletion — the runs it held are then a user's stop, charged for what ran — and anything else, including
   * nothing, is the platform's (a release, the idle reaper, a capacity yield, a scheduled task's wake): free.
   * @param {any} project @param {{expectedGeneration?:string|null,terminalStatus?:string,failureCode?:string|null,guard?:(()=>boolean)|null,by?:'user'|'platform'|null}} [options] */
  async stop(project, { expectedGeneration = null, terminalStatus = "canceled", failureCode = null, guard = null, by = null } = {}) {
    const key = this.key(project);
    const requested = this.runtimes.get(key) ?? this.failedRuntimeStops.get(key)?.runtime ?? null;
    const generation = this.runtimes.has(key) ? this.runtimeGeneration(project) : this.failedRuntimeStops.get(key)?.generation ?? null;
    if ((expectedGeneration && generation !== expectedGeneration) || (guard && !guard())) return false;
    const attempt = requested ? null : this.coldStartAttempts.get(key);
    let pendingStart = requested ? null : attempt?.promise ?? this.starts.get(key);
    const startup = this.runtimeStartScope.getStore();
    // A replacement may stop its predecessor inside its own startup. That
    // internal no-runtime stop must never join the startup that is awaiting it.
    if (startup?.open && startup.key === key && (pendingStart === startup.promise || attempt && attempt === startup.attempt)) pendingStart = null;
    if (pendingStart && this.contextTransactionHeld(project)) {
      throw new HttpError(409, "runtime_busy", "Release the current transaction before waiting for runtime startup to stop.");
    }
    if (pendingStart && this.retiredOwners.has(String(project.userId))) {
      this.startChecks.get(key)?.abort(new HttpError(410, "account_deleted", "This account is being deleted."));
    }
    const stopped = await this.withRuntimeStop(project, async () => {
      const current = () => this.runtimes.get(key) ?? this.failedRuntimeStops.get(key)?.runtime ?? null;
      if (!requested) {
        await this.pluginService?.clearPromptAdmissions(project);
        return false;
      }
      if (current() !== requested || (guard && !guard())) return false;
      await this.notifyRuntimeStopping(project, by);
      // A token write must settle before its files can belong to a replacement.
      await requested.workloadWritePending?.catch(() => {});
      if (current() !== requested || (guard && !guard())
        || (expectedGeneration && (this.runtimes.has(key) ? this.runtimeGeneration(project) : this.failedRuntimeStops.get(key)?.generation) !== expectedGeneration)) return false;
      this.runtimes.delete(key);
      this.deactivateModelGatewayRuntime(requested);
      this.clearIdleTimer(key);
      this.clearQuotaMonitor(key);
      this.clearEviMedWorkloadRefresh(key);
      this.runtimeActivity.delete(key);
      requested.closedByManager = true;
      await this.closeCapturedRuntime(project, requested, terminalStatus, generation, undefined, by);
      await appendRuntimeEvent(project, failureCode ? "workload_token_refresh_failed" : "stopped", {
        kind: requested.kind, sandboxMode: requested.sandboxMode ?? "mock", pid: requested.pid,
        containerName: requested.containerName ?? null, ...(failureCode ? { error: failureCode } : {}),
      }, this.config);
      await recordRuntimeState(project, terminalStatus === "failed" ? "failed" : "stopped", {
        running: false, kind: requested.kind, startedAt: requested.startedAt, pid: requested.pid,
        exitedAt: requested.exitedAt, sandboxMode: requested.sandboxMode ?? "mock",
        networkMode: requested.networkMode ?? null, containerName: requested.containerName ?? null,
        ...(failureCode ? { error: failureCode } : {}),
      });
      return true;
    });
    if (!pendingStart) return stopped;
    // Release the initial stop fence before joining: startup itself may need
    // that fence or the caller's admission connection in order to finish.
    let runtime;
    try { runtime = await pendingStart; }
    catch {
      // A start that failed after registering its runtime closed it before it
      // settled (`closeRejectedStart`). There was no unconfirmed close when this
      // stop began, so one now is that close's, and this stop is not complete.
      if (this.failedRuntimeStops.has(key)) throw this.cleanupRequired();
      return stopped;
    }
    const startedGeneration = attempt?.runtime === runtime ? attempt.generation
      : typeof runtime?.modelGatewayTokenJti === "string" ? runtime.modelGatewayTokenJti : null;
    const ownsStartedRuntime = () => this.runtimes.get(key) === runtime
      && this.runtimeGeneration(project) === startedGeneration && (!guard || guard());
    if (!runtime || !ownsStartedRuntime()) return stopped;
    return this.stop(project, { expectedGeneration: startedGeneration, terminalStatus, failureCode, guard: ownsStartedRuntime, by });
  }

  async closeAll() {
    await Promise.allSettled([...this.runtimeStops.values()]);
    for (const key of this.runtimeActivity.keys()) this.clearIdleTimer(key);
    this.runtimeActivity.clear();
    for (const key of this.runtimeQuotaMonitors.keys()) this.clearQuotaMonitor(key);
    for (const key of this.evimedWorkloadRefreshTimers.keys()) this.clearEviMedWorkloadRefresh(key);
    const pending = [...new Set([...this.starts.values(), ...[...this.coldStartAttempts.values()].map(attempt => attempt.promise)])];
    this.starts.clear();
    this.startChecks.clear();
    await Promise.allSettled(pending);
    for (const key of this.runtimeActivity.keys()) this.clearIdleTimer(key);
    this.runtimeActivity.clear();
    for (const key of this.runtimeQuotaMonitors.keys()) this.clearQuotaMonitor(key);
    for (const key of this.evimedWorkloadRefreshTimers.keys()) this.clearEviMedWorkloadRefresh(key);
    const runtimes = [...new Set([...this.runtimes.values(), ...[...this.failedRuntimeStops.values()].map(value => value.runtime)])];
    await Promise.allSettled(runtimes.map((runtime) => this.notifyRuntimeStopping(runtime.project)));
    this.runtimes.clear();
    this.failedRuntimeStops.clear();
    for (const runtime of runtimes) {
      runtime.closedByManager = true;
      this.deactivateModelGatewayRuntime(runtime);
    }
    this.activeModelGatewayTokens.clear();
    const quotaStops = [...this.runtimeQuotaStops.values()];
    await Promise.allSettled([
      ...runtimes.map((runtime) => this.notifyRuntimeStop(runtime.project, runtime, "canceled")),
      ...runtimes.map((runtime) => runtime.close()),
      ...quotaStops,
    ]);
    this.runtimeQuotaStops.clear();
  }

  async cleanupOrphanedRuntimes(projects) {
    const summary = {
      scanned: 0,
      skipped: 0,
      cleaned: 0,
      missing: 0,
      failed: 0,
    };
    if (this.config.runtimeMode !== "kernel") {
      summary.skipped = Array.isArray(projects) ? projects.length : 0;
      this.lastOrphanCleanup = { ...summary, completedAt: new Date().toISOString() };
      return summary;
    }

    for (const project of projects) {
      const state = await readRuntimeState(project);
      if (!runtimeStateWasAttached(state)) {
        summary.skipped += 1;
        continue;
      }
      summary.scanned += 1;
      if (state.sandboxMode === this.provider.name) {
        const cleanup = await this.provider.cleanupOrphan(project, state);
        if (cleanup.reattached) {
          // A cloud session outlives the control plane that started it; the
          // provider took it back rather than removing it (plan §3.1 #7).
          summary.reattached = (summary.reattached ?? 0) + 1;
          continue;
        }
        if (cleanup.skipped) {
          summary.skipped += 1;
          continue;
        }
        if (cleanup.cleaned || cleanup.missing) {
          if (cleanup.cleaned) summary.cleaned += 1;
          else summary.missing += 1;
          await appendRuntimeEvent(project, "startup_orphan_cleanup", {
            kind: state.kind ?? RUNTIME_KERNEL_NAME,
            sandboxMode: state.sandboxMode,
            networkMode: state.networkMode ?? this.config.runtimeNetworkMode,
            containerName: state.containerName,
            result: cleanup.reason,
          }, this.config);
          await recordRuntimeState(project, "orphan_cleanup", {
            running: false,
            kind: state.kind ?? RUNTIME_KERNEL_NAME,
            startedAt: state.startedAt ?? null,
            pid: Number.isSafeInteger(state.pid) ? state.pid : null,
            exitedAt: new Date().toISOString(),
            sandboxMode: state.sandboxMode,
            networkMode: state.networkMode ?? this.config.runtimeNetworkMode,
            containerName: state.containerName,
            skillsCopied: state.skillsCopied,
          });
          continue;
        }
        summary.failed += 1;
        await appendRuntimeEvent(project, "startup_orphan_cleanup_failed", {
          kind: state.kind ?? RUNTIME_KERNEL_NAME,
          sandboxMode: state.sandboxMode,
          networkMode: state.networkMode ?? this.config.runtimeNetworkMode,
          containerName: state.containerName,
          error: cleanup.error,
        }, this.config);
        await recordRuntimeState(project, "failed", {
          running: false,
          kind: state.kind ?? RUNTIME_KERNEL_NAME,
          startedAt: state.startedAt ?? null,
          pid: Number.isSafeInteger(state.pid) ? state.pid : null,
          exitedAt: new Date().toISOString(),
          sandboxMode: state.sandboxMode,
          networkMode: state.networkMode ?? this.config.runtimeNetworkMode,
          containerName: state.containerName,
          skillsCopied: state.skillsCopied,
          error: "runtime_cleanup_failed",
        });
        continue;
      }

      summary.skipped += 1;
    }

    this.lastOrphanCleanup = { ...summary, completedAt: new Date().toISOString() };
    return summary;
  }

  /**
   * The kernel's workspace for this project's directory (made when the kernel has none), or null when it will not say: a session is
   * then created by directory alone, which works and leaves it outside the workspace's account.
   * @param {Record<string, any>} runtime @param {Record<string, any>} project @param {string} cwd @param {AbortSignal} signal
   * @returns {Promise<string | null>}
   */
  async kernelWorkspaceId(runtime, project, cwd, signal) {
    try {
      const value = await this.callKernel(runtime, project, WORKSPACE_BIND_METHOD, { request: { path: cwd } }, signal, { workspaceBind: true });
      const id = value?.workspace?.workspaceId ?? value?.workspaceId;
      return typeof id === "string" && id ? id : null;
    } catch {
      return null;
    }
  }

  /**
   * Creates a kernel session for this project and returns its id.
   *
   * The browser asks the control plane for a session; it never asks a kernel.
   * That is what lets the kernel change without the frontend changing, and what
   * keeps the kernel's own settings and credentials methods — pinned to
   * loopback for exactly this reason — out of reach of a remote caller.
   *
   * @param {Record<string, any>} project
   * @param {{opening?: boolean, sessionId?: string, waitForAdmission?: boolean}} [options] explicit module opens may yield idle connected runtimes; `sessionId` asks the kernel for that id (idempotent for the same workspace)
   * @returns {Promise<{ id: string, kernel: string }>}
   */
  async createRuntimeSession(project, { opening = false, sessionId = undefined, waitForAdmission = false } = {}) {
    this.assertInteractiveRuntimeAvailable(project);
    const runtime = await this.startForConversation(project, { opening, waitForAdmission });
    if (runtime.modelGatewayScope) this.assertInteractiveRuntimeAvailable(project);
    this.beginProxy(project);
    try {
      const cwd = runtime.proxyWorkspaceDir ?? project.workspaceDir;
      const value = await this.withRuntimeDeadline(
        async (signal) => {
          // Accounted in the project's workspace from birth (see WORKSPACE_BIND_METHOD). A kernel that will not register the
          // directory still makes the session, by cwd as before: the partial result stands.
          const workspaceId = await this.kernelWorkspaceId(runtime, project, cwd, signal);
          return this.callKernel(runtime, project, "session/create", {
            request: { ...(workspaceId ? { workspaceId } : { cwd }), agentPreset: EVIMED_AGENT_PRESET, ...(sessionId ? { sessionId } : {}) },
          }, signal);
        },
        "runtime_session_create_failed",
        "The runtime did not create a session in time.",
      );
      return { id: String(value?.sessionId ?? ""), kernel: RUNTIME_KERNEL_NAME };
    } finally {
      this.endProxy(project);
    }
  }

  /** Retry only startup refusals, before any call can create a session. */
  async startForConversation(project, { opening = false, waitForAdmission = false } = {},
    { now = Date.now, pause = sleep } = {}) {
    const deadline = now() + (waitForAdmission ? CONVERSATION_ADMISSION_WAIT_MS : 0);
    for (;;) {
      try { return await this.start(project, { opening, ...(waitForAdmission ? { admissionWaitMs: Math.max(0, deadline - now()) } : {}) }); }
      catch (error) {
        const remaining = deadline - now();
        if (remaining <= 0 || !CONVERSATION_ADMISSION_REFUSALS.has(error?.code)) throw error;
        await pause(Math.min(remaining, CONVERSATION_ADMISSION_RETRY_MS));
        if (now() >= deadline) throw error;
      }
    }
  }

  /**
   * One file of the kernel's published browser application, for any frame of
   * this user's, whichever project it shows (`SHARED_UI_ASSET_PREFIX`).
   *
   * A file whose URL names its content (`isImmutableRuntimeUiAsset`) is kept in
   * memory after its first fetch, with its gzip form, so the next frame — any
   * project, any account — is answered without a runtime round trip and in a
   * quarter of the bytes. Anything else is fetched each time and never kept.
   * A miss is fetched from one of THIS user's running runtimes, never another
   * tenant's container: the files are the same, the boundary is not ours to
   * blur. The frame that asks has just been served by one of them, so there
   * is one; when there is not, the frame's own retry starts it.
   *
   * Not every one of them can answer, though. A kernel serves only the plugin
   * bundles it composed itself, and two runtimes of one account need not have
   * composed the same one; a URL another kernel built is a 404 here. The
   * request says nothing of which frame asked, and on 2026-09-21 asking only
   * the most recently used runtime meant asking an evaluation cell's, busy
   * every few seconds: every conversation of the account then stopped at
   * 「对话界面 60 秒内没有载入完成」 on a 404 for its own plugin bundle. So
   * each runtime is asked in turn — conversations first, background work
   * last, most recently used first within each — until one has the file.
   *
   * @param {string} userId
   * @param {string} suffix `/assets/<file>` or `/plugins/??<list>&rev=<rev>`, validated by the caller
   * @returns {Promise<{ status: number, contentType: string, body: Buffer, gzip: Buffer | null, immutable: boolean }>}
   */
  async sharedUiAsset(userId, suffix) {
    const immutable = isImmutableRuntimeUiAsset(suffix);
    const cached = immutable ? this.sharedUiAssets.get(suffix) : null;
    if (cached) {
      // Most recently used moves to the end; eviction takes from the front.
      this.sharedUiAssets.delete(suffix);
      this.sharedUiAssets.set(suffix, cached);
      return cached;
    }
    const prefix = `${userId}:`;
    const candidates = [...this.runtimes]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, runtime]) => ({
        runtime,
        background: this.isBackgroundKey(key),
        lastUseAt: Number(this.runtimeActivity.get(key)?.lastUseAt ?? 0),
      }))
      .sort((left, right) => Number(left.background) - Number(right.background) || right.lastUseAt - left.lastUseAt);
    if (candidates.length === 0) throw new HttpError(503, "runtime_not_running", "No research runtime of this account is running.");
    const timeoutMs = positiveLimit(this.config.runtimeProxyRequestTimeoutMs) ?? 60_000;
    /** @type {{ status: number, contentType: string, body: Buffer, gzip: Buffer | null, immutable: boolean } | null} */
    let asset = null;
    for (const { runtime } of candidates) {
      const response = await requestRuntime(runtime, new URL(`${runtime.url}${suffix}`), {
        method: "GET",
        headers: { ...(runtime.cookie ? { cookie: runtime.cookie } : {}), "accept-encoding": "identity" },
        signal: AbortSignal.timeout(timeoutMs),
      }).catch((error) => {
        // One runtime that cannot be reached is not an answer while another
        // may still have the file; the last one's failure is.
        if (runtime === candidates[candidates.length - 1].runtime) throw error;
        return null;
      });
      if (!response) continue;
      const body = response.body
        ? await readRuntimeResponseBody(response.body, SHARED_UI_ASSET_MAX_BYTES)
        : Buffer.alloc(0);
      asset = {
        status: response.status,
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
        body,
        gzip: null,
        immutable: immutable && response.status === 200,
      };
      if (response.status !== 404) break;
    }
    if (!asset) throw new HttpError(503, "runtime_not_running", "No research runtime of this account answered.");
    const { body, contentType } = asset;
    if (!asset.immutable) return asset;
    // Text compresses to about a quarter; fonts and images are already packed.
    if (body.length > 1024 && /^(?:text\/|application\/(?:javascript|json|wasm)|image\/svg)/i.test(contentType)) {
      asset.gzip = gzipSync(body, { level: 6 });
    }
    this.sharedUiAssets.set(suffix, asset);
    this.sharedUiAssetBytes += body.length + (asset.gzip?.length ?? 0);
    for (const [key, entry] of this.sharedUiAssets) {
      if (this.sharedUiAssetBytes <= SHARED_UI_ASSET_CACHE_BYTES || key === suffix) break;
      this.sharedUiAssets.delete(key);
      this.sharedUiAssetBytes -= entry.body.length + (entry.gzip?.length ?? 0);
    }
    return asset;
  }

  /**
   * The kernel's application files worth fetching ahead of an opening, newest first, as paths on the conversation's origin. Only the
   * cached immutable ones: this never reaches a runtime. Bounded in number and bytes, because the cache also holds other compositions'.
   * @returns {string[]}
   */
  preloadableUiAssets() {
    /** @type {string[]} */ const paths = [];
    let bytes = 0;
    for (const [suffix, asset] of [...this.sharedUiAssets].reverse()) {
      if (!asset.immutable || !/^\/(?:assets\/|plugins\/\?\?)/.test(suffix)) continue;
      const size = asset.gzip?.length ?? asset.body.length;
      if (paths.length >= SHARED_UI_PRELOAD_FILES || bytes + size > SHARED_UI_PRELOAD_BYTES) break;
      bytes += size;
      paths.push(`${SHARED_UI_ASSET_PREFIX}${suffix.slice(1)}`);
    }
    return paths;
  }

  /**
   * LoopX's own goal state and its pause and start, through the door its bar in the kernel's page uses. Not a kernel wire method: the plugin
   * answers it on the shared API with the payload as it is, without the `args` envelope `callKernel` writes. With no runtime up there is
   * nobody to ask.
   * @param {Record<string, any>} project @param {Record<string, any>} payload `loopx_goalbar_request_v2`
   * @param {AbortSignal} [signal] stop a supplementary read when its browser or retry window is gone
   * @returns {Promise<any>} the bar's response, or `{ result: { kind: "fault", code } }`
   */
  async goalBar(project, payload, signal) {
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) return { result: { kind: "fault", code: "runtime_not_running" } };
    const response = await requestRuntime(runtime, new URL(`${runtime.url}/api/loopx.goalbar`), {
      method: "POST",
      headers: { ...(runtime.cookie ? { cookie: runtime.cookie } : {}), "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ type: "client-request", rpcId: randomId("rpc_"), method: "loopx.goalbar", payload }), "utf8"),
      signal: signal ?? AbortSignal.timeout(60_000),
    });
    const bytes = await readRuntimeResponseBody(response.body, this.config.maxJsonBytes ?? 1_000_000);
    let answer = null;
    try { answer = JSON.parse(bytes.toString("utf8")); } catch { /* the fault below */ }
    if (answer?.result?.ok === true) return answer.result.value;
    return { result: { kind: "fault", code: typeof answer?.result?.error?.code === "string" ? answer.result.error.code : "goalbar_unreachable" } };
  }

  /**
   * One unary call into the DSH kernel over the project's control socket.
   * The allow-list is checked by the adapter that owns it; this is the carrier.
   * @param {Record<string, any>} runtime @param {Record<string, any>} project
   * @param {string} method @param {Record<string, unknown>} payload @param {AbortSignal} signal
   * @param {{ maxBytes?: number, workspaceBind?: boolean }} [options] `workspaceBind` admits `workspace/create` and nothing else beyond the
   *   allow-list (`WORKSPACE_BIND_METHOD`): the control plane registering the project's own directory
   * @returns {Promise<any>}
   */
  async callKernel(runtime, project, method, payload, signal, { maxBytes, workspaceBind = false } = {}) {
    if (!isAllowedWireMethod(method) && !(workspaceBind === true && method === WORKSPACE_BIND_METHOD)) {
      throw new HttpError(403, "runtime_method_forbidden", `Kernel method ${method} is not on the allow-list.`);
    }
    await this.sourceDeletion?.authorize(project, method, { args: payload });
    const target = new URL(`${runtime.url}/api/${method}`);
    const rpcId = randomId("rpc_");
    // The envelope belongs to the carrier, not to the caller: 0.1.2 requires
    // `payload.args` to be exactly one plain object, and a caller that had to
    // remember to wrap would be one forgetful call site away from
    // `gateway/internal: Remote payload must contain exactly one plain-object
    // args field` — an error that names the wire and not the caller. Callers
    // pass the arguments; this wraps them.
    const body = Buffer.from(JSON.stringify({ type: "client-request", rpcId, method, payload: { args: payload ?? {} } }), "utf8");
    const response = await requestRuntime(runtime, target, {
      method: "POST",
      headers: {
        ...(runtime.cookie ? { cookie: runtime.cookie } : {}),
        "content-type": "application/json",
      },
      body,
      signal,
    });
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => {});
      throw wireRefusal(502, { code: "runtime_wire_protocol_mismatch", message: `Kernel answered HTTP ${response.status} for ${method}.` }, method, `http_${response.status}`);
    }
    const payloadBytes = await readRuntimeResponseBody(response.body, maxBytes ?? this.config.maxJsonBytes);
    let envelope;
    try {
      envelope = JSON.parse(payloadBytes.toString("utf8"));
    } catch {
      throw wireRefusal(502, { code: "runtime_wire_protocol_mismatch", message: `Kernel answer for ${method} is not JSON.` }, method, "not_json");
    }
    const result = envelope?.result;
    if (result?.ok) {
      if (!this.sourceDeletion) return result.value;
      const projected = await this.sourceDeletion.projectValue(project, method, { args: payload }, result.value);
      if (!projected.forward) throw new HttpError(404, "runtime_session_not_found", "Conversation not found.");
      return projected.value;
    }
    throw wireRefusal(502, mapWireError(result?.error ?? {}), method, result?.error?.code);
  }

  /**
   * @param {any} req @param {any} res @param {Record<string, any>} project
   * @param {string} suffix @param {{ surface?: string, uiBasePath?: string, revalidate?: () => Promise<void> }} [options]
   *
   * `surface: "ui"` forwards the kernel's own browser application instead of
   * the retired route vocabulary. Three things differ and nothing else does:
   * which routes are allowed, whether the OpenCode-era `directory` and
   * `auth_token` query parameters are rewritten, and whether the minted
   * browser-session cookie is attached. Everything the hosted proxy already
   * does -- the project's quota accounting, the connect and request deadlines,
   * response-header sanitising, the audit row -- is the same code, because a
   * second proxy would be a second set of those decisions to keep in step.
   */
  /**
   * @param {any} req @param {any} res @param {Record<string, any>} project @param {string} suffix
   * @param {{ surface?: string, uiBasePath?: string, revalidate?: () => Promise<void>, uiAssetPrefix?: string | null,
   *           immutable?: boolean, rebaseDocument?: boolean, fileBody?: boolean, goalBarRead?: "read" | "watch" | null, beforeForward?: (() => Promise<void>) | null, admissionSignal?: AbortSignal | null, controlOnly?: boolean,
   *           observeResponse?: ((input:{body:Buffer,status:number,contentType:string})=>Promise<void>) | null,
   *           observeFailure?: ((input:{status:number|null,errorCode:string})=>Promise<void>) | null,
   *           transformResponse?: ((input:{body:Buffer,status:number,contentType:string,signal?:AbortSignal})=>Promise<Buffer>) | null }} [options]
   *   `uiAssetPrefix` is the project's stable path for build assets the document
   *   is rewritten to reference; `immutable` marks a URL that names its content;
   *   `rebaseDocument: false` serves bytes as they are (an asset route);
   *   `fileBody` says the request carries a file, not an RPC: it is held to
   *   `maxFileBytes` instead of the JSON ceiling, and never parsed as JSON.
   */
  async proxy(req, res, project, suffix, { surface = "runtime", uiBasePath = "/api/runtime-ui/", revalidate = undefined, uiAssetPrefix = null, immutable = false, rebaseDocument = true, fileBody = false, beforeForward = null, transformResponse = null, observeResponse = null, observeFailure = null, admissionSignal = null, controlOnly = false, goalBarRead = null } = {}) {
    const startedAt = Date.now();
    const method = req.method ?? "GET";
    const target = surface === "ui" ? uiProxyAuditTarget(suffix) : proxyAuditTarget(suffix);
    let status = null;
    let streaming = false;
    let error = null;
    let proxyActive = false;
    let requestBytes = requestContentLength(req) ?? 0;
    let responseBytes = 0;
    const abortedSessionId = abortedRuntimeSession(method, suffix);
    const controller = new AbortController();
    let abandoned = false;
    const abandonRead = () => {
      if (res.writableEnded || abandoned) return;
      abandoned = true;
      controller.abort();
      if (proxyActive) {
        proxyActive = false;
        this.endProxy(project);
      }
    };
    try {
      if (goalBarRead) {
        res.once("close", abandonRead);
        req.once("aborted", abandonRead);
        if (res.destroyed || req.aborted) abandonRead();
        if (abandoned) return;
      }
      this.beginProxy(project);
      proxyActive = true;
      if (surface === "ui") this.enforceUiProxyEnabled();
      else this.enforceProxyAllowlist(req, suffix);
      // A file (the composer's attachment route) is held to the file ceiling
      // and passed through as bytes; everything else is JSON.
      await bufferProxyRequestBody(req, method, fileBody ? Number(this.config.maxFileBytes) : this.config.maxJsonBytes);
      requestBytes = Buffer.isBuffer(req.__openScienceProxyBody) ? req.__openScienceProxyBody.length : requestBytes;
      if (abandoned) return;
      await this.enforcePreStartProxyPolicy(req, suffix, { fileBody });
      if (abandoned) return;
      const noWake = this.noWakeProxyControlResult(project, method, suffix);
      if (noWake) {
        status = noWake.status;
        if (noWake.error) throw new HttpError(noWake.status, noWake.error, noWake.message);
        if (abortedSessionId) await this.onSessionAbort(project, abortedSessionId);
        const payload = JSON.stringify(noWake.body);
        responseBytes = Buffer.byteLength(payload);
        sendJson(res, noWake.status, noWake.body);
        return;
      }
      // A cancellation uses the registered runtime, never a prompt/start permit.
      // If a cold start has not registered yet, its durable stop intent is read
      // by the final prompt checks before anything can be sent.
      let runtime = controlOnly ? this.runtimes.get(this.key(project)) : await this.start(project);
      if (abandoned) return;
      if (!runtime) throw new HttpError(409, 'runtime_unavailable', 'No runtime is available for cancellation.');
      if (revalidate) await revalidate();
      await this.enforceRuntimeProxyPolicy(req, suffix, runtime);
      if (beforeForward) await beforeForward();
      // The waits above can outlast the runtime they started from (a plugin apply replaces it): forwarded with the replaced
      // runtime's cookie, the request reaches its successor on the same socket and is refused. The registered one is sent to.
      const registered = this.runtimes.get(this.key(project));
      if (registered && registered !== runtime && registered.workspaceDir === runtime.workspaceDir) {
        runtime = registered;
        await this.enforceRuntimeProxyPolicy(req, suffix, runtime);
      }
      const incoming = new URL(req.url ?? "/", "http://open-science.local");
      const upstream = new URL(`${runtime.url}${suffix}`);
      // UI suffix is the complete raw path and query, including native combo-bundle syntax.
      if (surface !== "ui") for (const [key, value] of incoming.searchParams) {
        if (key !== "directory" && key !== "auth_token") upstream.searchParams.append(key, value);
      }
      if (surface !== "ui") {
        upstream.searchParams.set("directory", runtime.proxyWorkspaceDir ?? project.workspaceDir);
      }

      const headers = {};
      for (const [key, value] of Object.entries(req.headers)) {
        const lower = key.toLowerCase();
        if (isHopByHopHeader(lower)) continue;
        if (Array.isArray(value)) headers[key] = value.join(", ");
        else if (value != null) headers[key] = value;
      }
      headers["accept-encoding"] = "identity";
      // The browser's own cookies are stripped as hop-by-hop; the kernel's
      // application needs the browser-session cookie this control plane minted
      // for it, and the runtime record is where that cookie lives. Without it
      // every request is answered "dsh web authentication required", which
      // reads as the UI being broken rather than unauthenticated.
      if (surface === "ui" && runtime.cookie) headers.cookie = runtime.cookie;

      const body = req.__openScienceProxyBody ?? (["GET", "HEAD"].includes(method) ? undefined : req);
      if (abandoned) return;
      let connectTimedOut = false;
      let responseEnded = false;
      let responseClosed = false;
      let upstreamReader = null;
      const connectTimer = setTimeout(() => {
        connectTimedOut = true;
        controller.abort();
      }, this.config.runtimeProxyConnectTimeoutMs);
      req.on("aborted", () => controller.abort());
      res.on("close", () => {
        if (!responseEnded) controller.abort();
        responseClosed = true;
        void upstreamReader?.cancel().catch(() => {});
      });
      let upstreamRes;
      try {
        upstreamRes = await requestRuntime(runtime, upstream, {
          method,
          headers,
          body,
          signal: admissionSignal ? AbortSignal.any([controller.signal,admissionSignal]) : controller.signal,
        });
        clearTimeout(connectTimer);
      } catch (err) {
        clearTimeout(connectTimer);
        if (connectTimedOut) {
          throw new HttpError(504, "runtime_proxy_timeout", "Runtime did not respond before the proxy timeout.");
        }
        throw new HttpError(502, "runtime_unavailable", err instanceof Error ? err.message : "runtime unavailable");
      }

      status = upstreamRes.status;
      if (abortedSessionId && upstreamRes.status >= 200 && upstreamRes.status < 300) {
        await this.onSessionAbort(project, abortedSessionId);
      }
      streaming = (upstreamRes.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream");
      if(admissionSignal && streaming) throw new HttpError(502,"runtime_wire_protocol_mismatch","Prompt admission must return its bounded RPC acknowledgement.");
      if (streaming && transformResponse) throw new HttpError(403, "runtime_ui_method_denied", "This scoped frame uses the native multiplexed event stream.");
      const responseHeaders = sanitizedRuntimeResponseHeaders(upstreamRes, runtime, project, {
        surface,
        frameAncestors: frameAncestorsFor(this.config),
        managedBrowser: this.config.managedBrowserEnabled === true,
        uiBasePath,
        immutable,
      });
      if (!upstreamRes.body) {
        res.writeHead(upstreamRes.status, responseHeaders);
        responseEnded = true;
        res.end();
        return;
      }
      if (!streaming) {
        let requestTimedOut = false;
        const timeoutMs = positiveLimit(this.config.runtimeProxyRequestTimeoutMs);
        const requestTimer = timeoutMs == null
          ? null
          : setTimeout(() => {
              requestTimedOut = true;
              controller.abort();
              void upstreamReader?.cancel().catch(() => {});
            }, timeoutMs);
        try {
          const payload = await readRuntimeResponseBody(upstreamRes.body, this.config.maxJsonBytes, (reader) => {
            upstreamReader = reader;
          }, (bytes) => {
            responseBytes += bytes;
          });
          if (observeResponse) await observeResponse({ body: payload, status: upstreamRes.status, contentType: upstreamRes.headers.get('content-type') ?? '' });
          if (revalidate) await revalidate();
          if (!responseClosed && !res.destroyed && !res.writableEnded) {
            const projected = transformResponse ? await transformResponse({ body: payload, status: upstreamRes.status, contentType: upstreamRes.headers.get('content-type') ?? '', signal: controller.signal }) : payload;
            if (abandoned) return;
            if (!Buffer.isBuffer(projected) || projected.length > this.config.maxJsonBytes) throw new HttpError(413, "runtime_proxy_response_too_large", "The scoped native response exceeds its bound.");
            const served = surface === "ui" && rebaseDocument
              ? rebaseRuntimeUiDocument(projected, responseHeaders, uiBasePath, uiAssetPrefix)
              : projected;
            if (served !== payload) responseHeaders["content-length"] = String(served.length);
            res.writeHead(upstreamRes.status, responseHeaders);
            responseEnded = true;
            res.end(method === "HEAD" ? undefined : served);
          }
        } catch (err) {
          if (requestTimedOut) {
            throw new HttpError(504, "runtime_proxy_timeout", "Runtime proxy request exceeded timeout.");
          }
          throw err;
        } finally {
          if (requestTimer) clearTimeout(requestTimer);
          upstreamReader = null;
        }
        return;
      }
      if (revalidate) await revalidate();
      res.writeHead(upstreamRes.status, responseHeaders);
      const reader = upstreamRes.body.getReader();
      upstreamReader = reader;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (responseClosed || res.destroyed || res.writableEnded) break;
          responseBytes += value.byteLength;
          if (!res.write(Buffer.from(value))) {
            await new Promise((resolve) => {
              if (responseClosed || res.destroyed || res.writableEnded) {
                resolve();
                return;
              }
              const finish = () => {
                res.off("close", finish);
                res.off("drain", finish);
                resolve();
              };
              res.once("close", finish);
              res.once("drain", finish);
            });
          }
        }
        if (!responseClosed && !res.destroyed && !res.writableEnded) {
          responseEnded = true;
          res.end();
        }
      } catch (err) {
        if (!responseClosed) throw err;
      } finally {
        upstreamReader = null;
        reader.releaseLock();
      }
    } catch (err) {
      if (err instanceof HttpError) {
        status = err.status;
        error = err.code;
      } else {
        status = status ?? 502;
        error = "runtime_proxy_error";
      }
      if (abandoned) return;
      if (observeFailure) await observeFailure({ status, errorCode: error });
      throw err;
    } finally {
      if (goalBarRead) {
        res.off("close", abandonRead);
        req.off("aborted", abandonRead);
        if (abandoned) { status = 499; error = "runtime_ui_client_closed"; }
      }
      if (proxyActive) this.endProxy(project);
      // A request that could have written to the workspace — an upload, a
      // mutation — is followed by one measurement, in the background and never
      // two at once. It used to run after EVERY response and before it was
      // sent, reads included: each asset and list call of the session page
      // waited for a walk of the whole project (see `startAdmitted`).
      if (!goalBarRead && error !== "project_quota_exceeded" && !["GET", "HEAD", "OPTIONS"].includes(String(method).toUpperCase())) {
        this.checkQuotaInBackground(project);
      }
      await appendRuntimeEvent(project, "proxy", {
        ...(goalBarRead ? { goalBarOp: goalBarRead } : {}),
        method,
        target,
        status,
        durationMs: Date.now() - startedAt,
        requestBytes,
        responseBytes,
        streaming,
        error,
      }, this.config).catch(() => {});
    }
  }

  activityFor(key) {
    const existing = this.runtimeActivity.get(key);
    if (existing) return existing;
    const activity = { activeProxies: 0, idleTimer: null, lastUseAt: Date.now() };
    this.runtimeActivity.set(key, activity);
    return activity;
  }

  /**
   * That someone actually used this runtime, just now.
   *
   * Separate from `activeProxies`, which counts open connections. The session
   * surface holds one multiplexed WebSocket for as long as its tab is open, so
   * `activeProxies` never reaches zero while a browser is parked on the page
   * and the idle timer below is therefore never even scheduled: on 2026-09-15
   * the only runtime this deployment can run sat `Up` for four hours after its
   * last model call, holding the single slot, and nothing reclaimed it (walk,
   * B1'). An open connection is not use; a request through it is.
   *
   * @param {Record<string, any>} project
   */
  noteRuntimeUse(project) {
    this.activityFor(this.key(project)).lastUseAt = Date.now();
  }

  /**
   * Stop runtimes whose last use is older than the idle timeout, even when a
   * connection is still open.
   *
   * Guarded twice over: a runtime with work in flight is skipped (the kernel is
   * asked, this does not infer it), and a runtime whose last use is inside the
   * window is left alone. Called on a timer; safe to call at any time, and a
   * no-op when no idle timeout is configured.
   *
   * @returns {Promise<number>} how many were stopped
   */
  async sweepIdleRuntimes() {
    const timeoutMs = Number(this.config.runtimeIdleTimeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return 0;
    let stopped = 0;
    for (const [key, runtime] of [...this.runtimes.entries()]) {
      const activity = this.runtimeActivity.get(key);
      if (!activity) continue;
      if (Date.now() - Number(activity.lastUseAt ?? 0) < timeoutMs) continue;
      const project = runtime.project;
      if (!project) continue;
      const verdict = await this.idleVerdict(project);
      // Unreadable means unknown, and unknown is not idle. A runtime whose
      // kernel cannot be asked stays up; the next sweep asks again.
      if (verdict === "unknown") continue;
      if (verdict === "working") {
        activity.lastUseAt = Date.now();
        continue;
      }
      // Counted only when the stop completed: it used to count a stop that threw
      // (and the failure vanished), which is how a close that was never
      // confirmed read as a runtime reclaimed. The failure is left on the
      // project's ledger; the entry it leaves is retried (`reconcileFailedStops`).
      const done = await this.stopIdleRuntime(project).catch(async (error) => {
        await appendRuntimeEvent(project, "idle_stop_failed", { cause: cleanupCause(error) }, this.config).catch(() => {});
        return false;
      });
      if (done) stopped++;
    }
    return stopped;
  }

  /**
   * Whether this runtime is idle by both accounts that can tell: the kernel's
   * (no session mid-turn) and the run ledger's (no run it still calls
   * `running`).
   *
   * The ledger's half is the rule `makeRoomFor` already applied, and the idle
   * reaper did not (plan §3.1 #8, spec G16): a nightly proactive-research run
   * sits between two turns — the monitor finishing one delivery, the repair
   * the next — with its kernel idle, and a stop in that window closes the run
   * as cancelled at 03:00 with nobody watching. The ledger is asked second
   * because it is the more expensive read.
   *
   * @param {Record<string, any>} project
   * @returns {Promise<'idle'|'working'|'unknown'>}
   */
  async idleVerdict(project) {
    try {
      if (await this.runtimeBusy(project)) return "working";
    } catch {
      return "unknown";
    }
    try {
      return (await this.hasRunningRuns(project)) ? "working" : "idle";
    } catch {
      return "unknown";
    }
  }

  /**
   * Whether any session in this runtime is mid-turn.
   * @param {Record<string, any>} project @returns {Promise<boolean>}
   */
  async runtimeBusy(project) {
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) return false;
    const value = await this.withRuntimeDeadline(
      (signal) => this.callKernel(runtime, project, "session/list", { _request: {} }, signal),
      "runtime_status_unavailable",
      "Runtime session status did not answer in time.",
    );
    return sessionListItems(value).some((item) => item?.running);
  }

  clearIdleTimer(key) {
    const activity = this.runtimeActivity.get(key);
    if (activity?.idleTimer) {
      clearTimeout(activity.idleTimer);
      activity.idleTimer = null;
    }
  }

  clearQuotaMonitor(key) {
    const monitor = this.runtimeQuotaMonitors.get(key);
    if (monitor?.timer) clearTimeout(monitor.timer);
    this.runtimeQuotaMonitors.delete(key);
  }

  clearEviMedWorkloadRefresh(key) {
    const monitor = this.evimedWorkloadRefreshTimers.get(key);
    if (monitor?.timer) this.clearWorkloadTimer(monitor.timer);
    this.evimedWorkloadRefreshTimers.delete(key);
  }

  scheduleEviMedWorkloadRefresh(project, runtime) {
    const key = this.key(project);
    this.clearEviMedWorkloadRefresh(key);
    if (!runtime?.workloadTokenFile || !this.config.evimedWorkloadSigningSecret) return;
    const intervalMs = runtime.workloadTokenRefreshMs ?? evimedWorkloadRefreshIntervalMs(this.config);
    const monitor = { timer: null, intervalMs };
    const schedule = () => {
      if (
        this.evimedWorkloadRefreshTimers.get(key) !== monitor ||
        this.runtimes.get(key) !== runtime
      ) return;
      monitor.timer = this.independentWork(() => this.setWorkloadTimer(() => this.independentWork(() => {
        monitor.timer = null;
        void this.refreshEviMedRuntimeToken(project, monitor).then((refreshed) => {
          if (refreshed) schedule();
        });
      }), intervalMs));
      monitor.timer?.unref?.();
    };
    this.evimedWorkloadRefreshTimers.set(key, monitor);
    schedule();
  }

  async refreshEviMedRuntimeToken(project, monitor) {
    const key = this.key(project);
    const runtime = this.runtimes.get(key);
    const current = () => this.runtimes.get(key) === runtime && this.evimedWorkloadRefreshTimers.get(key) === monitor;
    if (!runtime?.workloadTokenFile || !current() || this.runtimeStops.has(key)) return false;
    const writing = Promise.resolve().then(() => this.provider.writeWorkloadToken(project, runtime));
    runtime.workloadWritePending = writing;
    try {
      try { await writing; }
      finally { if (runtime.workloadWritePending === writing) delete runtime.workloadWritePending; }
      if (!current()) return false;
      await appendRuntimeEvent(project, "workload_token_refreshed", { kind: runtime.kind, sandboxMode: runtime.sandboxMode }, this.config);
      return true;
    } catch (error) {
      if (!current()) return false;
      if (this.provider.tolerateTokenRefreshFailure?.(runtime)) {
        await appendRuntimeEvent(project, "workload_token_refresh_failed", {
          kind: runtime.kind, sandboxMode: runtime.sandboxMode,
          error: typeof error?.code === "string" ? error.code : "runtime_workload_token_refresh_failed", stopping: false,
        }, this.config);
        return true;
      }
      await this.stop(project, { terminalStatus: "failed", failureCode: "runtime_workload_token_refresh_failed", guard: current });
      return false;
    }
  }

  scheduleQuotaMonitor(project) {
    const intervalMs = Number(this.config.runtimeQuotaCheckIntervalMs);
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    const key = this.key(project);
    this.clearQuotaMonitor(key);
    const monitor = { timer: null };
    const schedule = () => {
      if (this.runtimeQuotaMonitors.get(key) !== monitor || !this.runtimes.has(key)) return;
      monitor.timer = this.independentWork(() => setTimeout(() => this.independentWork(() => {
        monitor.timer = null;
        void this.checkRuntimeQuota(project, monitor).catch(() => {}).finally(schedule);
      }), intervalMs));
      monitor.timer.unref?.();
    };
    this.runtimeQuotaMonitors.set(key, monitor);
    schedule();
  }

  /** Sample the container's process count against its ceiling, and record it
   *  when it gets close. Reading the cgroup directly is the only way: docker's
   *  own stats round-trip is slower than the monitor's cycle and reports the
   *  same number.
   *  @param {any} project @returns {Promise<void>} */
  async recordRuntimePidPressure(project) {
    const runtime = this.runtimes.get(this.key(project));
    if (!runtime) return;
    await this.provider.sampleResources(project, runtime);
  }

  /** The Docker provider's sample: both cgroup ceilings, read on one exec.
   *  @param {any} project @returns {Promise<void>} */
  async sampleDockerResources(project) {
    const runtime = this.runtimes.get(this.key(project));
    const containerName = runtime?.containerName;
    if (!containerName || runtime.sandboxMode !== "docker") return;
    const limit = Number(this.config.runtimePidsLimit);
    if (!Number.isFinite(limit) || limit <= 0) return;
    // Both ceilings on one exec. A run died at each of them on consecutive
    // attempts — pids at 256 with `socat: E fork(): EAGAIN`, then memory at
    // 4 GiB with the cgroup OOM killer taking the kernel — and neither left
    // anything readable behind. Sampling them together also records the SHAPE:
    // a working set that plateaus is a limit set too low, one that climbs
    // without settling is a leak, and raising the ceiling only helps the first.
    const result = spawnSync(
      this.config.runtimeContainerBin,
      ["exec", containerName, "sh", "-c", "cat /sys/fs/cgroup/pids.current; cat /sys/fs/cgroup/memory.current"],
      { encoding: "utf8", timeout: 5_000 },
    );
    if (result.status !== 0) return;
    const [pidsRaw, memoryRaw] = String(result.stdout).trim().split("\n");
    const current = Number(String(pidsRaw ?? "").trim());
    const memoryBytes = Number(String(memoryRaw ?? "").trim());
    if (Number.isFinite(memoryBytes)) {
      runtime.peakMemoryBytes = Math.max(Number(runtime.peakMemoryBytes ?? 0), memoryBytes);
      // Every sample, not just the peak: the curve is the diagnosis.
      runtime.memorySamples = [...(runtime.memorySamples ?? []).slice(-59), memoryBytes];
      const memoryLimit = parseByteSize(this.config.runtimeMemoryLimit);
      if (memoryLimit > 0 && !runtime.memoryPressureReported && memoryBytes * 5 >= memoryLimit * 4) {
        runtime.memoryPressureReported = true;
        void appendRuntimeEvent(project, "memory_pressure", {
          kind: runtime.kind,
          containerName,
          memoryBytes,
          memoryLimitBytes: memoryLimit,
        }, this.config);
      }
    }
    if (!Number.isFinite(current)) return;
    if (!recordPidSample(runtime, current, limit)) return;
    void appendRuntimeEvent(project, "pid_pressure", {
      kind: runtime.kind,
      containerName,
      pidsCurrent: current,
      pidsLimit: limit,
      memoryBytes: Number.isFinite(memoryBytes) ? memoryBytes : null,
    }, this.config);
  }

  async checkRuntimeQuota(project, monitor) {
    const key = this.key(project);
    if (this.runtimeQuotaMonitors.get(key) !== monitor || !this.runtimes.has(key)) return;
    // Say it before it bites.
    //
    // The pids ceiling killed three runs and left nothing behind: no OOM, no
    // signal, no dmesg line, and the container gone. The only trace was one
    // line of container output -- `socat: E fork(): Resource temporarily
    // unavailable` -- which the ledger did not carry until today. This puts the
    // approach on the record while the run is still alive, so a ceiling that is
    // too low is a warning rather than a post-mortem.
    //
    // Sampled on the quota monitor's existing cycle; the cgroup counts THREADS,
    // which is why a five-minute reading of 17 of 256 told us nothing about the
    // peak.
    void this.recordRuntimePidPressure(project).catch((error) => {
      // A cgroup file this kernel does not expose must not end a healthy run.
      noteIsolatedFailure("evimed_runtime_pid_sample_failures_total", error);
    });
    try {
      await assertProjectUsageWithinQuota(project, this.config);
    } catch (err) {
      if (this.runtimeQuotaMonitors.get(key) !== monitor || !this.runtimes.has(key)) return;
      if (err instanceof HttpError && err.code === "project_quota_exceeded") {
        await this.stopQuotaExceededRuntime(project, { recordMissing: false });
        return;
      }
      const error = err instanceof HttpError ? err.code : "runtime_quota_check_failed";
      // Failing to measure is not the same as being over the limit. A transient
      // read error — a file removed mid-walk, a momentary EMFILE — used to stop
      // the runtime exactly as an exceeded quota does, and the runtime does not
      // come back on its own. The guard still fires, but only once the same
      // measurement has failed repeatedly, which is what distinguishes a
      // genuinely unreadable workspace from a busy one.
      const consecutive = (monitor.consecutiveCheckFailures ?? 0) + 1;
      monitor.consecutiveCheckFailures = consecutive;
      await appendRuntimeEvent(project, "quota_check_failed", {
        kind: RUNTIME_KERNEL_NAME,
        error,
        consecutive,
        stopping: consecutive >= quotaCheckFailureTolerance,
      }, this.config);
      if (consecutive < quotaCheckFailureTolerance) return;
      await this.stopQuotaGuardRuntime(project, "quota_check_failed", error);
      return;
    }
    monitor.consecutiveCheckFailures = 0;
  }

  beginProxy(project) {
    this.noteRuntimeUse(project);
    this.enforceProxyCapacity(project);
    const key = this.key(project);
    const activity = this.activityFor(key);
    activity.activeProxies++;
    this.clearIdleTimer(key);
  }

  endProxy(project) {
    const key = this.key(project);
    const activity = this.activityFor(key);
    activity.activeProxies = Math.max(0, activity.activeProxies - 1);
    if (activity.activeProxies === 0) this.scheduleIdleStop(project);
  }

  scheduleIdleStop(project) {
    const timeoutMs = Number(this.config.runtimeIdleTimeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return;
    const key = this.key(project);
    const activity = this.activityFor(key);
    if (!this.runtimes.has(key)) {
      if (activity.activeProxies === 0) this.runtimeActivity.delete(key);
      return;
    }
    if (activity.activeProxies > 0) return;
    this.clearIdleTimer(key);
    activity.idleTimer = this.independentWork(() => setTimeout(() => this.independentWork(() => {
      void this.reapIdleRuntime(project).catch(() => {});
    }), timeoutMs));
    activity.idleTimer.unref?.();
  }

  /**
   * The per-runtime idle timer's stop, held to the sweep's rule
   * (`idleVerdict`): a runtime whose kernel or ledger is still working is
   * asked again one idle period later instead of being stopped.
   * @param {Record<string, any>} project
   */
  async reapIdleRuntime(project) {
    const key = this.key(project);
    if (this.runtimes.has(key) && (this.runtimeActivity.get(key)?.activeProxies ?? 0) === 0) {
      if (await this.idleVerdict(project) !== "idle") {
        if (this.runtimes.has(key)) this.scheduleIdleStop(project);
        return;
      }
    }
    await this.stopIdleRuntime(project);
  }

  /**
   * @param {Record<string, any>} project
   * @param {{ event?: string, evenIfConnected?: boolean, errorCode?: string, guard?: ()=>Promise<boolean> }} [options] `event`
   *   is what the ledger calls this stop: `idle_timeout` from the idle sweep,
   *   `yielded` when the same user's next project needed the slot
   *   (`makeRoomFor`). `evenIfConnected` stops it with a tab's connection
   *   still open — an opening's yield — instead of waiting for it to close.
   *   `errorCode` is what the runs it still holds end with: `runtime_canceled`
   *   unless the platform's own background work gave way
   *   (`RUNTIME_YIELDED_CODE`).
   */
  async stopIdleRuntime(project, { event = "idle_timeout", evenIfConnected = false, errorCode = undefined, guard = async()=>true } = {}) {
    const key = this.key(project);
    const openConnections = this.runtimeActivity.get(key)?.activeProxies ?? 0;
    if (openConnections > 0 && !evenIfConnected) { this.scheduleIdleStop(project); return false; }
    const runtime = this.runtimes.get(key);
    if (!runtime) { this.clearIdleTimer(key); this.runtimeActivity.delete(key); return false; }
    const generation = this.runtimeGeneration(project);
    return this.withRuntimeStop(project, async () => {
      if (this.runtimes.get(key) !== runtime) return false;
      const forced = errorCode === RUNTIME_YIELDED_CODE && this.isBackgroundKey(key);
      await this.notifyRuntimeStopping(project, null, event, !forced);
      await runtime.workloadWritePending?.catch(() => {});
      if (this.runtimes.get(key) !== runtime || !await guard()) return false;
      // Pre-stop observations and token writes can take seconds. Serialize only the last ledger read and
      // detachment with reserveRun, never provider I/O. A forced platform job yield has its own terminal code.
      const detached = await withProjectStorageMutation(project, async () => {
        if (!forced && await this.hasRunningRuns(project).catch(() => true) !== false) return false;
        if (this.runtimes.get(key) !== runtime || (!evenIfConnected && (this.runtimeActivity.get(key)?.activeProxies ?? 0) > 0)) return false;
        runtime.detachedWhileIdle = !forced;
        runtime.closedByManager = true;
        this.runtimes.delete(key);
        return true;
      });
      if (!detached) {
        if (this.runtimes.get(key) === runtime) this.scheduleIdleStop(project);
        return false;
      }
      this.deactivateModelGatewayRuntime(runtime);
      this.clearIdleTimer(key);
      this.clearQuotaMonitor(key);
      this.clearEviMedWorkloadRefresh(key);
      this.runtimeActivity.delete(key);
      await this.closeCapturedRuntime(project, runtime, "canceled", generation, errorCode);
      await appendRuntimeEvent(project, event, {
        kind: runtime.kind, sandboxMode: runtime.sandboxMode ?? "mock", networkMode: runtime.networkMode ?? null,
        pid: runtime.pid, containerName: runtime.containerName ?? null, idleTimeoutMs: Number(this.config.runtimeIdleTimeoutMs),
        ...(openConnections > 0 ? { openConnections } : {}),
      }, this.config);
      await recordRuntimeState(project, event, {
        running: false, kind: runtime.kind, startedAt: runtime.startedAt, pid: runtime.pid,
        exitedAt: runtime.exitedAt ?? new Date().toISOString(), sandboxMode: runtime.sandboxMode ?? "mock",
        networkMode: runtime.networkMode ?? null, containerName: runtime.containerName ?? null, skillsCopied: runtime.skillsCopied,
      });
      return true;
    });
  }

  activeProxyCount() {
    let count = 0;
    for (const activity of this.runtimeActivity.values()) {
      count += (activity.activeProxies ?? 0)+(activity.passiveProxies ?? 0);
    }
    return count;
  }

  activeProxyCountForProject(project) {
    const activity=this.runtimeActivity.get(this.key(project));
    return (activity?.activeProxies ?? 0)+(activity?.passiveProxies ?? 0);
  }

  hasAttachedOrStartingRuntime(project) {
    const key = this.key(project);
    return this.runtimes.has(key) || this.starts.has(key);
  }

  noWakeProxyControlResult(project, method, suffix) {
    const control = noWakeRuntimeProxyControl(method, suffix);
    if (!control || this.hasAttachedOrStartingRuntime(project)) return null;
    return control;
  }

  proxyConnectionLimits() {
    return {
      maxGlobal: this.config.businessRateLimitsEnabled === false ? null : positiveLimit(this.config.maxRuntimeProxyConnections),
      maxPerProject: this.config.businessRateLimitsEnabled === false ? null : positiveLimit(this.config.maxRuntimeProxyConnectionsPerProject),
    };
  }

  enforceProxyCapacity(project) {
    const { maxGlobal, maxPerProject } = this.proxyConnectionLimits();
    if (maxGlobal != null && this.activeProxyCount() >= maxGlobal) {
      throw proxyLimitExceeded("the server", maxGlobal);
    }
    if (maxPerProject != null && this.activeProxyCountForProject(project) >= maxPerProject) {
      throw proxyLimitExceeded("this project", maxPerProject);
    }
  }

  /**
   * The kernel's own browser application is off unless an operator turns it on.
   *
   * Turning it on is a real change of exposure: an authenticated, project-scoped
   * browser reaches that kernel's whole surface, which is what makes its UI
   * usable and is also what the "the browser never reaches a kernel" rule was
   * written to prevent. Shipping it dark means the code can land and be
   * reviewed without moving anybody's boundary on the day it merges.
   */
  /**
   * Upgrade only the pinned project's native mux, with the browser boundary's
   * session and endpoint policies. Capacity is reserved through socket close.
   * @param {any} req @param {any} socket @param {Buffer} head
   * @param {Record<string, any>} project @param {string} suffix
   * @param {{ revalidate: () => Promise<void>, authorize: (endpoint: string,payload?:any,context?:{streamId:string,signal:AbortSignal}) => Promise<void>, observe?: (endpoint: string, payload?: any) => Promise<void>, prepare?: (endpoint: string, payload?: any) => Promise<void>,
   * projectItem?: (endpoint:string,payload:any,value:any,context?:{streamId:string,signal:AbortSignal})=>Promise<{forward:boolean,value?:any}>, onStreamClosed?: (endpoint:string,streamId?:string)=>void,
   * onProjectionDiscarded?: (endpoint:string,streamId?:string)=>void,
   * admitOperation?: (endpoint:string,payload:any,operation:()=>Promise<void>)=>Promise<void>,
   * afterInputAdmission?: (payload:any,error:any)=>Promise<void>,
   * admitInput?: (payload:any,operation:()=>Promise<void>)=>Promise<void>,
   * beforeSend?: (endpoint:string,payload:any)=>Promise<void>,
   * observeOutcome?: (endpoint:string,payload:any,outcome:any)=>void,
   * promptDisposition?: (payload:any)=>unknown,
   * withAuthority?: (operation:()=>Promise<void>)=>Promise<void> }} policy
   */
  async proxyUpgrade(req, socket, head, project, suffix, policy) {
    this.enforceUiProxyEnabled();
    if (new URL(suffix, "http://runtime.local").pathname !== "/api/remote.mux" || !policy?.revalidate || !policy?.authorize) {
      throw new HttpError(403, "runtime_ui_upgrade_denied", "A policy-checked mux is required.");
    }
    this.beginProxy(project);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.endProxy(project);
    };
    socket.once("close", release);
    socket.on("error", () => socket.destroy());
    try {
      const runtime = await this.start(project);
      if (socket.destroyed) { release(); return; }
      await proxyRuntimeUiMux({
        req, socket, head, runtime,
        acceptanceTimeoutMs:Number(this.config.runtimePromptAdmissionTimeoutMs ?? 30000),
        maxPayload: Math.max(1024, Number(this.config.maxJsonBytes) || 12 * 1024 * 1024),
        ...policy,
        onDisconnect: info => {
          // A close may race project deletion. Transport diagnostics never write back into its workspace.
          const projectHash = createHash("sha256").update(this.key(project)).digest("hex").slice(0, 16);
          process.stderr.write(`${JSON.stringify({ event: "ui_mux_closed", projectHash, ...info })}\n`);
        },
        submit:(endpoint,operation,payload)=> {
          if(!['session/prompt','session/cancel'].includes(endpoint)) return operation();
          const sessionId=payload?.args?.request?.sessionId ?? payload?.args?.sessionId;
          if(endpoint==='session/cancel' && typeof sessionId!=='string') return operation();
          return withSessionPromptAdmission(this,project,sessionId,operation,{stop:endpoint==='session/cancel'});
        },
        admit: (endpoint, operation, payload) => {
          if (endpoint !== "session/prompt") {
            const authorized = () => policy.admitOperation ? policy.admitOperation(endpoint, payload, operation) : policy.withAuthority ? policy.withAuthority(operation) : operation();
            if (endpoint !== "session/create" || !this.pluginService) return authorized();
            return this.withRuntimeStartAdmission(project, () => {
              if (this.runtimes.get(this.key(project)) !== runtime) {
                throw new HttpError(423, "plugin_apply_in_progress", "The runtime changed during conversation admission.");
              }
              return authorized();
            }, 12_000);
          }
          const prompt = async () => {
            await this.assertPersonalSkillPromptGeneration(project, payload?.args?.request ?? {});
            return operation();
          };
          const authorized = () => policy.admitInput ? policy.admitInput(payload, prompt) : policy.withAuthority ? policy.withAuthority(prompt) : prompt();
          const options = { prompt: true, ...(policy.promptDisposition ? { promptDisposition: () => policy.promptDisposition(payload) } : {}) };
          const outcome = this.pluginService ? this.pluginService.withAdmission(project, authorized, options) : authorized();
          return outcome.catch(async error => {
            if (policy.afterInputAdmission) await policy.afterInputAdmission(payload, error);
            throw error;
          });
        },
      });
    } catch (error) {
      release();
      throw error;
    }
  }

  enforceUiProxyEnabled() {
    if (!this.config.runtimeUiProxyEnabled) {
      throw new HttpError(404, "runtime_ui_not_enabled", "The runtime browser application is not enabled on this deployment.");
    }
  }

  enforceProxyAllowlist(req, suffix) {
    const method = (req.method ?? "GET").toUpperCase();
    if (!isAllowedRuntimeProxyRoute(method, suffix, this.config)) {
      throw new HttpError(403, "runtime_proxy_forbidden", "Runtime proxy route is not exposed by the hosted server.");
    }
  }

  async enforceProjectQuota(project) {
    try {
      return await assertProjectUsageWithinQuota(project, this.config);
    } catch (err) {
      if (err instanceof HttpError && err.code === "project_quota_exceeded") {
        await this.stopQuotaExceededRuntime(project);
      }
      throw err;
    }
  }

  /**
   * One quota measurement for this project, started now unless one is already
   * running, and not awaited: the caller's response has been sent or is
   * streaming. A failed measurement is left to the quota monitor, which
   * distinguishes "over the limit" from "could not measure".
   * @param {any} project
   */
  checkQuotaInBackground(project) {
    const key = this.key(project);
    if (this.backgroundQuotaChecks.has(key)) return;
    const check = this.stopRuntimeIfProjectQuotaExceeded(project)
      .catch(() => {})
      .finally(() => this.backgroundQuotaChecks.delete(key));
    this.backgroundQuotaChecks.set(key, check);
  }

  async stopRuntimeIfProjectQuotaExceeded(project) {
    try {
      await assertProjectUsageWithinQuota(project, this.config);
      return false;
    } catch (err) {
      if (err instanceof HttpError && err.code === "project_quota_exceeded") {
        return this.stopQuotaExceededRuntime(project, { recordMissing: false });
      }
      throw err;
    }
  }

  async stopQuotaExceededRuntime(project, { recordMissing = true } = {}) {
    const key = this.key(project);
    const pending = this.runtimeQuotaStops.get(key);
    if (pending) return pending;
    const runtime = this.runtimes.get(key);
    if (!runtime) {
      this.clearQuotaMonitor(key);
      if (!recordMissing) return false;
      await appendRuntimeEvent(project, "quota_exceeded", {
        kind: null,
        sandboxMode: null,
        networkMode: null,
        maxProjectBytes: Number.isFinite(project.maxBytes) && project.maxBytes > 0
          ? project.maxBytes
          : this.config.maxProjectBytes,
      }, this.config);
      await recordRuntimeState(project, "quota_exceeded", {
        running: false,
        kind: null,
        startedAt: null,
        pid: null,
        exitedAt: new Date().toISOString(),
        sandboxMode: null,
        networkMode: null,
        containerName: null,
        error: "project_quota_exceeded",
      });
      return false;
    }
    return this.stopQuotaGuardRuntime(project, "quota_exceeded", "project_quota_exceeded");
  }

  async stopQuotaGuardRuntime(project, event, error) {
    const key = this.key(project);
    const pending = this.runtimeQuotaStops.get(key);
    if (pending) return pending;
    const runtime = this.runtimes.get(key);
    if (!runtime) return false;
    const generation = this.runtimeGeneration(project);
    const stopping = this.withRuntimeStop(project, async () => {
      if (this.runtimes.get(key) !== runtime) return false;
      await this.notifyRuntimeStopping(project, null, event);
      await runtime.workloadWritePending?.catch(() => {});
      if (this.runtimes.get(key) !== runtime) return false;
      this.runtimes.delete(key);
      this.deactivateModelGatewayRuntime(runtime);
      this.clearIdleTimer(key);
      this.clearQuotaMonitor(key);
      this.clearEviMedWorkloadRefresh(key);
      this.runtimeActivity.delete(key);
      runtime.closedByManager = true;
      await this.closeCapturedRuntime(project, runtime, "failed", generation);
      await appendRuntimeEvent(project, event, {
        kind: runtime.kind,
        sandboxMode: runtime.sandboxMode ?? "mock",
        networkMode: runtime.networkMode ?? null,
        pid: runtime.pid,
        containerName: runtime.containerName ?? null,
        maxProjectBytes: Number.isFinite(project.maxBytes) && project.maxBytes > 0
          ? project.maxBytes
          : this.config.maxProjectBytes,
        error,
      }, this.config);
      await recordRuntimeState(project, event, {
        running: false,
        kind: runtime.kind,
        startedAt: runtime.startedAt,
        pid: runtime.pid,
        exitedAt: runtime.exitedAt ?? new Date().toISOString(),
        sandboxMode: runtime.sandboxMode ?? "mock",
        networkMode: runtime.networkMode ?? null,
        containerName: runtime.containerName ?? null,
        skillsCopied: runtime.skillsCopied,
        error,
      });
      return true;
    });
    this.runtimeQuotaStops.set(key, stopping);
    try {
      return await stopping;
    } finally {
      if (this.runtimeQuotaStops.get(key) === stopping) this.runtimeQuotaStops.delete(key);
    }
  }

  /**
   * @param {any} req @param {string} suffix
   * @param {{ fileBody?: boolean }} [options] `fileBody`: the body is a file's
   *   bytes. Every POST was parsed as a JSON RPC here, so the composer's first
   *   attachment was refused as `invalid_runtime_proxy_payload` (2026-09-22).
   */
  async enforcePreStartProxyPolicy(req, suffix, { fileBody = false } = {}) {
    const method = req.method ?? "GET";
    if (method === "POST" && /^\/session\/[^/]+\/shell$/.test(suffix)) {
      if (!this.config.allowDirectShell) {
        throw new HttpError(403, "direct_shell_disabled", "Direct browser shell execution is disabled on the server.");
      }
    }
    if (fileBody) return;
    const body = validateRuntimeProxyPayload(req, suffix);
    if (method === "POST" && /^\/permission\/[^/]+\/reply$/.test(suffix)) {
      if (body?.reply === "always" && !this.config.allowPersistentApprovals) {
        throw new HttpError(403, "persistent_approval_disabled", "Persistent approvals are disabled on the server.");
      }
    }
  }

  async enforceRuntimeProxyPolicy(req, suffix, runtime) {
    const method = req.method ?? "GET";
    if (method === "POST" && /^\/session\/[^/]+\/shell$/.test(suffix)) {
      if (runtime.sandboxMode !== "docker" && !this.config.allowHostShell) {
        throw new HttpError(403, "host_shell_disabled", "Direct shell execution requires a sandboxed runtime.");
      }
    }
  }
}

/** Kernel-confirmed direct child heads, isolated for contract testing.
 *
 * A candidate counts only when the kernel's own summary says it is a subagent
 * of this parent. With `discoverSince`, an uncandidated child counts too when
 * the kernel says the same and its `updatedAt` — a child's creation time, since
 * nobody prompts a child directly — is not older than that moment: a native
 * session keeps every turn's children under one root, and an earlier turn's
 * child is an earlier run's work.
 * @param {readonly Record<string, any>[]} summaries @param {string} parentSessionId
 * @param {readonly string[]} childSessionIds
 * @param {{ discoverSince?: number }} [options]
 * @returns {{ sessionId: string, asOfSeq: number, running: boolean, discovered?: boolean }[]}
 */
export function childSessionHeads(summaries, parentSessionId, childSessionIds, { discoverSince } = {}) {
  const wanted = new Set(childSessionIds.map(String));
  const discovering = Number.isFinite(discoverSince);
  return summaries.flatMap((summary) => {
    const sessionId = String(summary?.sessionId ?? summary?.id ?? "");
    const parent = String(summary?.parentSessionId ?? summary?.parentSession ?? summary?.header?.parentSession ?? "");
    const origin = String(summary?.origin ?? summary?.header?.origin ?? "");
    const asOfSeq = Number(summary?.projections?.asOfSeq ?? summary?.asOfSeq ?? NaN);
    if (!sessionId || parent !== parentSessionId || origin !== "subagent" || !Number.isSafeInteger(asOfSeq) || asOfSeq < 0) return [];
    if (wanted.has(sessionId)) return [{ sessionId, asOfSeq, running: summary?.running === true }];
    const createdAt = Number(summary?.updatedAt ?? NaN);
    if (!discovering || !Number.isFinite(createdAt) || createdAt < Number(discoverSince)) return [];
    return [{ sessionId, asOfSeq, running: summary?.running === true, discovered: true }];
  }).sort((left, right) => left.sessionId.localeCompare(right.sessionId, "en"));
}
