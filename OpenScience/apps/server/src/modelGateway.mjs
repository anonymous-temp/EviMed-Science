import { sourceBoundRequest } from './memorySourceEnvelope.mjs';
import { memoryPayer, memoryModelAttribution } from './agentMemoryBilling.mjs';
import { reasoningFields } from "./modelReasoningPolicy.mjs";
// The production model is certified end to end, not merely configured: the
// release gate exercises the whole tool chain against it and signs a receipt
// naming it, readiness refuses to serve on any other, and the runtime refuses
// to launch with any other. Adding a model here is a commitment to certify it —
// the gate will run against whichever of these is configured, so a model that
// cannot drive the chain fails the release rather than reaching a reader.
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { DEEPSEEK_MESSAGES_NATIVE_SHAPES, MODEL_GATEWAY_OVERSIZE_REFUSAL, isPeak, priceUsage, REFERENCE_PRICE_LIST } from "@evimed/domain";
import { verifyEngineModelToken } from "./modelGatewayEngineTokens.mjs";
import { recordProviderRefusal } from "./providerRefusals.mjs";
import { closeUnsettledReservation } from "./usageLedger.mjs";
import { createUsageTail, recordModelUsage } from "./usageMetering.mjs";

export const supportedDeepSeekModels = Object.freeze(new Set([
  "deepseek-flash",
  "deepseek-v4-flash-vision-exp",
  "deepseek-v4-pro",
  "deepseek-v4-flash",
]));
export const defaultDeepSeekModel = "deepseek-flash";

/** The model's name as a reader should see it, derived from the id that is
 *  actually running. Written out by hand, this label kept naming the model the
 *  code was first written for rather than the one the deployment certified. */
export function deepSeekModelDisplayName(model) {
  const id = String(model ?? "").trim();
  if (["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(id)) return "DeepSeek V4.1 Flash";
  const match = /^deepseek-v(\d+)-(\w+)$/.exec(id);
  if (!match) return id || defaultDeepSeekModel;
  const tier = match[2];
  return `DeepSeek V${match[1]} ${tier.charAt(0).toUpperCase()}${tier.slice(1)}`;
}

/** The model this deployment certifies and runs, or null if it names another.
 *  @param {Record<string, string | undefined>} [env] */
export function certifiedDeepSeekModel(env = process.env) {
  const model = String(env.OPEN_SCIENCE_DEEPSEEK_MODEL ?? "").trim() || defaultDeepSeekModel;
  return supportedDeepSeekModels.has(model) ? model : null;
}

const gatewayPath = "/internal/model/v1/chat/completions";
/**
 * The kernel's own route since DSH 0.1.7.
 *
 * Its DeepSeek adapter speaks one protocol, Anthropic Messages, to DeepSeek's
 * `/anthropic` API ("Configuration accepts Messages only and has no `protocol`
 * field"). Given our `baseURL` — `/internal/model/v1`, whose final `/v1` it
 * reuses — it posts to `<base>/messages` with the workload token in
 * `x-api-key`. The chat-completions path above stays for the control plane's
 * own callers.
 */
const messagesGatewayPath = "/internal/model/v1/messages";
/**
 * Where the adapter uploads a request's images first. Refused: an uploaded
 * file lives under the deployment's one provider key, where every tenant's
 * requests could name it. The adapter treats any upload failure as a reason to
 * send the images inline, which is what the chat route has always carried.
 *
 * Not a failure, so not ledgered as one. The pinned kernel's DeepSeek adapter
 * (the `dsh` pin in deps-version.json, measured 2026-10-04) tries `POST <base>/files` before every model request whose
 * history holds an image, and has no setting that turns the attempt off — the
 * only keys near it are byte and count budgets, and a budget small enough to
 * skip the upload makes the image-offload plugin replace the image with
 * placeholder text, which would end vision. So the refusal is the protocol
 * working: 166 of them in the error ledger since 2026-09-28 read as a gateway
 * failing and were one image-bearing step each, with the image delivered
 * inline. They are counted on their own (`modelGatewayFilesRefusals`,
 * `open_science_model_gateway_files_refused_total`) so an operator can still
 * see how often images travel.
 */
const filesGatewayPrefix = "/internal/model/v1/files";
let filesRefusals = 0;

/** How many provider-side image uploads the gateway has refused since this process started. */
export function modelGatewayFilesRefusals() {
  return filesRefusals;
}

/**
 * How each stream the provider answered ended, by what it carried (N5, 2026-12-11).
 *
 * The kernel counts a reply as empty only when it has no content block at all, so a stream that carried reasoning and
 * nothing else and ended normally finishes the turn: no answer, no tool call, and the run ledger reads a run that called
 * a tool earlier as delivered. The gateway already read every frame for the failure ledger; the successful streams are
 * counted too, so the share of `reasoning_only` endings is measured before anything is built on the stream to retry
 * them. Closed labels: five shapes, six finishes, two outcomes.
 */
const STREAM_FINISHES = Object.freeze({
  stop: "end", end_turn: "end", stop_sequence: "end",
  tool_calls: "tool_use", tool_use: "tool_use",
  length: "length", max_tokens: "length",
  content_filter: "filtered",
  insufficient_system_resource: "resource",
});
/** @type {Map<string, number>} */
const streamEndings = new Map([["reasoning_only|end|completed", 0], ["empty|end|completed", 0]]);

/**
 * What a stream carried, from the progress tracker's counts.
 * @param {{ text: number, reasoning: number, tools: number }} snapshot
 * @returns {"text" | "tools" | "text_and_tools" | "reasoning_only" | "empty"}
 */
export function modelStreamShape({ text, reasoning, tools }) {
  if (text > 0 && tools > 0) return "text_and_tools";
  if (text > 0) return "text";
  if (tools > 0) return "tools";
  return reasoning > 0 ? "reasoning_only" : "empty";
}

/**
 * Count one stream the provider answered with a 200.
 * @param {{ text: number, reasoning: number, tools: number, finishReason: string | null }} snapshot
 * @param {"completed" | "incomplete"} outcome
 */
export function recordModelStreamEnding(snapshot, outcome) {
  const finish = snapshot.finishReason && Object.hasOwn(STREAM_FINISHES, snapshot.finishReason)
    ? STREAM_FINISHES[/** @type {keyof typeof STREAM_FINISHES} */ (snapshot.finishReason)] : "none";
  const key = `${modelStreamShape(snapshot)}|${finish}|${outcome === "completed" ? "completed" : "incomplete"}`;
  streamEndings.set(key, (streamEndings.get(key) ?? 0) + 1);
}

/** @returns {{ name: string, help: string, type: "counter", series: Array<{ value: number, labels: Record<string, string> }> }} */
export function modelStreamEndingMetricFamily() {
  return {
    name: "open_science_model_stream_endings_total",
    help: "Model streams the provider answered, by what they carried (text, tools, both, reasoning only, nothing), how they finished (end, tool_use, length, filtered, resource, none) and whether the stream completed. reasoning_only with finish end is a turn that ended with no answer and no tool call.",
    type: "counter",
    series: [...streamEndings].sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => {
      const [shape, finish, outcome] = key.split("|");
      return { value, labels: { shape, finish, outcome } };
    }),
  };
}
const budgetMarkerPattern = /<evimed-budget-scope>([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)<\/evimed-budget-scope>/g;
const allowedRequestFields = new Set([
  "model",
  "messages",
  "tools",
  "tool_choice",
  "stream",
  "temperature",
  "top_p",
  "max_tokens",
  "max_completion_tokens",
  "stop",
  "response_format",
  "frequency_penalty",
  "presence_penalty",
  "seed",
  "parallel_tool_calls",
  "stream_options",
  "thinking",
  "reasoning_effort",
]);

/** Issue a per-run budget claim that rides only in that session's context. */
export function issueModelGatewayBudgetMarker({ secret, userId, projectId, runId, dailyLimit, weeklyLimit, runLimit,
  expiresAt = Math.floor(Date.now() / 1000) + 5 * 60 * 60 }) {
  if (typeof secret !== "string" || secret.length < 32) throw new TypeError("Model gateway budget marker secret is invalid.");
  const payload = { v: 1, userId: String(userId), projectId: String(projectId), runId: String(runId),
    dailyLimit: Number(dailyLimit), weeklyLimit: Number(weeklyLimit), runLimit: Number(runLimit), exp: Number(expiresAt) };
  if ([payload.userId, payload.projectId, payload.runId].some((value) => !value || value.length > 200 || /[\0\r\n]/.test(value))
    || [payload.dailyLimit, payload.weeklyLimit, payload.runLimit].some((value) => !Number.isFinite(value) || value <= 0)
    || !Number.isSafeInteger(payload.exp)) throw new TypeError("Model gateway budget marker payload is invalid.");
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `<evimed-budget-scope>${encoded}.${signature}</evimed-budget-scope>`;
}

function verifiedBudgetScope(encoded, signature, caller, config) {
  const secret = String(config.modelGatewaySigningSecret ?? "");
  if (secret.length < 32) throw gatewayError(401, "model_gateway_budget_scope_invalid", "Model budget scope authentication failed.");
  const expected = createHmac("sha256", secret).update(encoded).digest();
  let supplied;
  try { supplied = Buffer.from(signature, "base64url"); } catch { supplied = Buffer.alloc(0); }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw gatewayError(401, "model_gateway_budget_scope_invalid", "Model budget scope authentication failed.");
  }
  let payload;
  try { payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); } catch { payload = null; }
  if (!payload || payload.v !== 1 || payload.userId !== caller.userId || payload.projectId !== caller.projectId
    || (caller.runId != null && payload.runId !== caller.runId)
    || typeof payload.runId !== "string" || !payload.runId || payload.runId.length > 200
    || !Number.isSafeInteger(payload.exp) || payload.exp < Math.floor(Date.now() / 1000)
    || [payload.dailyLimit, payload.weeklyLimit, payload.runLimit].some((value) => !Number.isFinite(value) || value <= 0)) {
    throw gatewayError(401, "model_gateway_budget_scope_invalid", "Model budget scope authentication failed.");
  }
  return { runId: payload.runId, dailyLimit: payload.dailyLimit, weeklyLimit: payload.weeklyLimit, runLimit: payload.runLimit };
}

/**
 * The newest message the person wrote. In chat completions a tool result is
 * its own `tool` role, so it is the last `user` message; in Messages a tool
 * result rides in a `user` message too, and a turn's third step would read the
 * tool results as the person's words and the prompt as history.
 * @param {any[]} messages @returns {number}
 */
function currentUserMessageIndex(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    if (!Array.isArray(message.content) || message.content.some((part) => part?.type !== "tool_result")) return index;
  }
  return -1;
}

function consumeBudgetScope(request, caller, config) {
  const scopes = [];
  // An interactive runtime's token names no run. A marker in an earlier message is history: the user continuing, in the
  // chat, a conversation a bounded run started (a GEO step, a verification). On 2026-09-25 every such follow-up failed with
  // budget_scope_invalid. History is stripped and neither honoured nor refused: the turn is the user's, under the user's
  // own caps. In the newest user message they belong to this turn and are held to the rules below.
  const current = caller.runId == null ? currentUserMessageIndex(request.messages) : -1;
  const scrub = (value, index) => {
    if (typeof value !== "string") return value;
    if (caller.runId == null && index !== current) return value.replace(budgetMarkerPattern, "");
    return value.replace(budgetMarkerPattern, (_match, encoded, signature) => {
      scopes.push(verifiedBudgetScope(encoded, signature, caller, config));
      return "";
    });
  };
  const messages = request.messages.map((message, index) => ({ ...message, content: typeof message.content === "string"
    ? scrub(message.content, index)
    : Array.isArray(message.content)
      ? message.content.map((part) => ({ ...part, ...(typeof part.text === "string" ? { text: scrub(part.text, index) } : {}) }))
      : message.content }));
  if (scopes.length > 1 && scopes.some((scope) => JSON.stringify(scope) !== JSON.stringify(scopes[0]))) {
    throw gatewayError(400, "model_gateway_budget_scope_conflict", "Model request contains conflicting budget scopes.");
  }
  if (scopes[0]) {
    if (caller.runId == null || ["runId", "dailyLimit", "weeklyLimit", "runLimit"].some((field) => caller[field] !== scopes[0][field])) {
      throw gatewayError(401, "model_gateway_budget_scope_invalid", "Model budget marker does not match the bounded runtime token.");
    }
  }
  return { request: { ...request, messages }, scope: scopes[0] ?? null };
}

/**
 * The caller an engine job's credential stands for (modelGatewayEngineTokens.mjs).
 *
 * Asked only after the token is not a live runtime's. Accepted only while the
 * lever is on — switched off, every engine credential already handed out stops
 * at its next call — and only on the chat route, the one protocol the engines
 * speak. Its scope is the token's own: a budget marker in an engine's prompt is
 * text, never authority, so the marker rules below do not apply to it.
 * @param {string} token @param {{ protocol: string }} route @param {Record<string, any>} config
 */
function engineCaller(token, route, config) {
  if (config.engineModelGatewayEnabled !== true || route.protocol !== "chat") {
    throw gatewayError(401, "model_gateway_token_invalid", "Model gateway authentication failed.");
  }
  try {
    return verifyEngineModelToken(token, { secret: config.modelGatewaySigningSecret });
  } catch {
    throw gatewayError(401, "model_gateway_token_invalid", "Model gateway authentication failed.");
  }
}

function minimumPositive(...values) {
  const positive = values.map(Number).filter((value) => Number.isFinite(value) && value > 0);
  return positive.length ? Math.min(...positive) : 0;
}
const allowedMessageFields = new Set([
  "role",
  "content",
  "name",
  "tool_call_id",
  "tool_calls",
  "reasoning_content",
  "refusal",
]);
const allowedRoles = new Set(["system", "developer", "user", "assistant", "tool"]);

class GatewayError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    /** @type {string | undefined} the error `type` the caller classifies by, where the gateway sets one */
    this.type = undefined;
    /** @type {{ type?: string, code?: string, message?: string } | undefined} a provider refusal's own fields */
    this.providerError = undefined;
  }
}

function gatewayError(status, code, message) {
  return new GatewayError(status, code, message);
}

/**
 * The gateway's own refusal of an oversized body, worded so the kernel's adapter reads it as a context window
 * exceeded (it classifies by the error's type, code and message) and condenses the conversation before sending again,
 * instead of ending the turn. The socket's request-size guard asks for that condensation before the limit is reached;
 * this is the recovery when a request passes it anyway.
 */
function bodyTooLarge() {
  return Object.assign(gatewayError(413, MODEL_GATEWAY_OVERSIZE_REFUSAL.code, MODEL_GATEWAY_OVERSIZE_REFUSAL.message),
    { type: MODEL_GATEWAY_OVERSIZE_REFUSAL.type });
}

/**
 * Provider refusals whose own error fields reach the caller.
 *
 * The kernel's model adapter decides what a refusal means from the provider's error `type`, `code` and `message`:
 * a context window exceeded is recognised there, and only there, and is what starts the kernel's native recovery
 * (condense the conversation, then send again). Answered with the gateway's own fixed sentence instead, every such
 * refusal read as an ordinary invalid request and ended the turn. So for the request-shape statuses the provider's
 * three fields are passed through, bounded and with credential-shaped runs removed. Never for 401/403 (an
 * authentication refusal can echo the credential), 402/429 (the gateway answers those itself) or 5xx (nothing in
 * them helps the caller, and the body may be anything).
 */
const PROVIDER_ERROR_PASSTHROUGH_STATUSES = new Set([400, 413, 422]);
const PROVIDER_ERROR_BODY_LIMIT_BYTES = 16 * 1024;
const PROVIDER_ERROR_FIELD_LIMIT = 400;

/** Credential and opaque-value shapes, by format only: key prefixes, bearer values, JWTs, long base64/hex runs. */
const CREDENTIAL_SHAPES = [
  /\b(?:sk|pk|rk|ak)-[A-Za-z0-9_-]{12,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  /[A-Za-z0-9+/_-]{40,}={0,2}/g,
];

/** @param {string} value */
export function withoutCredentialShapes(value) {
  // Control characters become spaces (a provider's message is shown as one line), counted by code point, not by pattern.
  let text = [...String(value)].map((char) => { const code = char.codePointAt(0) ?? 0; return code < 32 || code === 127 ? " " : char; }).join("").replace(/ {2,}/g, " ");
  for (const shape of CREDENTIAL_SHAPES) text = text.replace(shape, "[redacted]");
  return text.slice(0, PROVIDER_ERROR_FIELD_LIMIT);
}

/**
 * The provider's error fields from a refusal body, or null. Reads at most PROVIDER_ERROR_BODY_LIMIT_BYTES.
 * @param {Response} response
 * @returns {Promise<{ type?: string, code?: string, message?: string } | null>}
 */
async function providerErrorFields(response) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < PROVIDER_ERROR_BODY_LIMIT_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).subarray(0, PROVIDER_ERROR_BODY_LIMIT_BYTES).toString("utf8"));
  } catch {
    return null;
  }
  const error = parsed && typeof parsed === "object" && parsed.error && typeof parsed.error === "object" ? parsed.error : null;
  if (!error) return null;
  /** @type {{ type?: string, code?: string, message?: string }} */
  const fields = {};
  for (const key of /** @type {const} */ (["type", "code", "message"])) {
    if (typeof error[key] === "string" && error[key].trim()) fields[key] = withoutCredentialShapes(error[key]);
  }
  return Object.keys(fields).length ? fields : null;
}

// Only accept opaque, UUID-shaped identifiers from an untrusted upstream.
// Arbitrary header text could contain patient information or credentials.
function safeProviderRequestId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}

// SSE payloads are examined transiently and never retained in telemetry. An
// oversized frame is ignored until its delimiter, keeping memory bounded.
export function createModelProgress() {
  const decoder = new TextDecoder();
  let buffer = '', dropping = false, heartbeats = 0, text = 0, reasoning = 0, tools = 0, firstMs = null, lastMs = null, finishReason = null;
  const started = Date.now();
  const observeFrame = (frame) => {
    if (frame.split(/\r?\n/).some(line => line.startsWith(':'))) heartbeats++;
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let event; try { event = JSON.parse(data); } catch { return; }
    for (const choice of Array.isArray(event?.choices) ? event.choices : []) {
      if (['stop', 'length', 'tool_calls', 'content_filter', 'insufficient_system_resource'].includes(choice?.finish_reason)) finishReason = choice.finish_reason;
    }
    if (event?.type === 'message_delta' && ['end_turn', 'max_tokens', 'tool_use', 'stop_sequence'].includes(event?.delta?.stop_reason)) finishReason = event.delta.stop_reason;
    const deltas = Array.isArray(event?.choices) ? event.choices.map(choice => choice?.delta) : [event?.delta];
    let semantic = false;
    // A Messages tool call opens with its block; a call with no arguments may send no input delta at all.
    if (event?.type === 'content_block_start' && event?.content_block?.type === 'tool_use') { tools++; semantic = true; }
    for (const delta of deltas) {
      if (!delta || typeof delta !== 'object') continue;
      if (typeof delta.content === 'string' && delta.content.length || typeof delta.text === 'string' && delta.text.length) { text++; semantic = true; }
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length || typeof delta.thinking === 'string' && delta.thinking.length) { reasoning++; semantic = true; }
      if (Array.isArray(delta.tool_calls) && delta.tool_calls.length || ['input_json_delta', 'tool_use'].includes(delta.type)) { tools++; semantic = true; }
    }
    if (semantic) { const at = Date.now() - started; firstMs ??= at; lastMs = at; }
  };
  return {
    observe(chunk) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const delimiter = buffer.slice(end).match(/^\r?\n\r?\n/)[0];
        if (!dropping) observeFrame(buffer.slice(0, end));
        buffer = buffer.slice(end + delimiter.length); dropping = false;
      }
      if (buffer.length > 65536) { buffer = buffer.slice(-3); dropping = true; }
    },
    snapshot: () => ({ heartbeats, text, reasoning, tools, firstMs, lastMs, finishReason }),
  };
}

/**
 * The sentence for the one refusal the gateway answers that it did not raise:
 * the usage ledger's 402. Answered with the generic sentence below, a call its
 * budget refused was recorded by the kernel — and shown in the kernel's own
 * conversation window — as "The model gateway is temporarily unavailable.",
 * which tells the reader to wait for something that is not coming back
 * (2026-10-05: a bounded run with a CNY 1.11 budget, refused on its
 * second call). The ledger knows which limit it was; the body says so.
 * @param {any} error
 * @returns {string | null}
 */
function spendLimitRefusalMessage(error) {
  // The service caller's own refusals (`openVikingModelCaller.mjs`) are written for the log the engine keeps them in:
  // the owner lookup's `openviking_model_*` codes, and the spent day's 402 under the code the engine's classifier
  // reads as exhausted quota (`insufficient_quota`) rather than as an unknown error to retry.
  if (typeof error?.code === "string" && error.code.startsWith("openviking_model_") && typeof error.message === "string") return error.message;
  if (error?.status === 402 && error?.code === "insufficient_quota" && typeof error.message === "string") return error.message;
  if (error?.status !== 402 || error?.code !== "usage_budget_exceeded") return null;
  return error?.details?.window === "run"
    ? "The spending limit of this run refused the model call; nothing was sent to the provider."
    : "The spending limit of this account refused the model call; nothing was sent to the provider.";
}

function sendError(res, error, onFailure) {
  const status = Number.isSafeInteger(error?.status) ? error.status : 502;
  const code = typeof error?.code === "string" ? error.code : "model_gateway_unavailable";
  // Report before answering. A gateway failure used to end at this function:
  // the code went back to the container and nowhere else, so a 401 storm from
  // the provider and a quiet afternoon looked the same from outside. The
  // truncated case matters most — headers are already out, the only answer
  // left is a destroyed socket, and that is the one failure a caller cannot
  // tell from success.
  if (typeof onFailure === "function") {
    onFailure({ code, status, truncated: res.headersSent && !res.writableEnded,
      ...(Number.isInteger(error?.upstreamStatus) ? { upstreamStatus: error.upstreamStatus } : {}),
      ...(error?.providerRequestId ? { providerRequestId: error.providerRequestId } : {}) });
  }
  if (res.headersSent || res.destroyed) {
    if (!res.destroyed) res.destroy();
    return;
  }
  const message = error instanceof GatewayError
    ? error.message
    : spendLimitRefusalMessage(error) ?? "The model gateway is temporarily unavailable.";
  // A provider refusal the caller must classify carries the provider's own fields (`providerErrorFields`); every other
  // refusal is the gateway's, with a `type` only where the gateway set one.
  const provider = error instanceof GatewayError && error.providerError ? error.providerError : null;
  const type = provider?.type ?? (error instanceof GatewayError && typeof error.type === "string" ? error.type : undefined);
  const body = Buffer.from(JSON.stringify({ error: {
    code: provider?.code ?? code,
    message: provider?.message ?? message,
    ...(type ? { type } : {}),
  } }));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
  });
  res.end(body);
}

/**
 * The conversation a runtime's model request belongs to.
 *
 * The kernel's LLM provider stamps `x-deepseek-harness-session-id` on every
 * request it makes, from the session its agent loop is running (a subagent
 * carries its own). We read it as a hint and nothing more: the header comes
 * from the container, so it is only ever resolved against the runs of the
 * project the request's own token names — a forged value maps to nothing and
 * falls back to the project rule.
 *
 * Bounded like every other caller-supplied string; a session id is an opaque
 * identifier, never a path or a query.
 * @param {any} req @returns {string | null}
 */
function kernelSessionId(req) {
  const raw = req?.headers?.["x-deepseek-harness-session-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) return null;
  // Printable only: a session id is an opaque identifier, and a control
  // character in one is not a session id, it is somebody probing a log.
  return [...trimmed].every((character) => character.codePointAt(0) >= 0x20 && character.codePointAt(0) !== 0x7f) ? trimmed : null;
}

function bearerToken(req) {
  const value = req.headers.authorization;
  if (typeof value !== "string" || !value.startsWith("Bearer ")) {
    throw gatewayError(401, "model_gateway_token_invalid", "Model gateway authentication failed.");
  }
  const token = value.slice(7);
  if (!token || token.length > 8 * 1024 || /[\r\n\0]/.test(token)) {
    throw gatewayError(401, "model_gateway_token_invalid", "Model gateway authentication failed.");
  }
  return token;
}

async function readJsonBody(req, limit) {
  const contentType = String(req.headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    throw gatewayError(415, "model_gateway_content_type_invalid", "Content-Type must be application/json.");
  }
  const declared = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(declared) && declared > limit) {
    throw bodyTooLarge();
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) {
      throw bodyTooLarge();
    }
    chunks.push(chunk);
  }
  if (total === 0) throw gatewayError(400, "model_gateway_body_invalid", "A JSON request body is required.");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw gatewayError(400, "model_gateway_body_invalid", "The model request body is not valid JSON.");
  }
}

function assertPlainObject(value, code, message) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    throw gatewayError(400, code, message);
  }
  return value;
}

function validateMessage(message) {
  assertPlainObject(message, "model_gateway_messages_invalid", "Each message must be an object.");
  if (Object.keys(message).some((key) => !allowedMessageFields.has(key))) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message contains an unsupported field.");
  }
  if (!allowedRoles.has(message.role)) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message contains an unsupported role.");
  }
  if (!(typeof message.content === "string" || message.content === null || Array.isArray(message.content))) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message contains invalid content.");
  }
  if (Array.isArray(message.content)) {
    if (message.content.length > 128) {
      throw gatewayError(400, "model_gateway_messages_invalid", "A message contains too many content parts.");
    }
    for (const part of message.content) {
      assertPlainObject(part, "model_gateway_messages_invalid", "Message content parts must be objects.");
      if (typeof part.type !== "string" || !part.type || part.type.length > 64) {
        throw gatewayError(400, "model_gateway_messages_invalid", "A message content part has an invalid type.");
      }
    }
  }
  if (message.name != null && (typeof message.name !== "string" || message.name.length > 128)) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message name is invalid.");
  }
  for (const field of ["reasoning_content", "refusal"]) {
    if (message[field] != null && typeof message[field] !== "string") {
      throw gatewayError(400, "model_gateway_messages_invalid", `A message ${field} field is invalid.`);
    }
  }
  if (message.tool_call_id != null && (typeof message.tool_call_id !== "string" || message.tool_call_id.length > 256)) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message tool call id is invalid.");
  }
  if (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length > 128)) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message contains invalid tool calls.");
  }
}

function validateTool(tool) {
  assertPlainObject(tool, "model_gateway_tools_invalid", "Each tool must be an object.");
  if (Object.keys(tool).some((key) => !["type", "function"].includes(key)) || tool.type !== "function") {
    throw gatewayError(400, "model_gateway_tools_invalid", "Only function tools are supported.");
  }
  const fn = assertPlainObject(tool.function, "model_gateway_tools_invalid", "Each function tool needs a definition.");
  if (Object.keys(fn).some((key) => !["name", "description", "parameters", "strict"].includes(key))) {
    throw gatewayError(400, "model_gateway_tools_invalid", "A function tool contains an unsupported field.");
  }
  if (typeof fn.name !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(fn.name)) {
    throw gatewayError(400, "model_gateway_tools_invalid", "A function tool name is invalid.");
  }
  if (fn.description != null && (typeof fn.description !== "string" || fn.description.length > 8 * 1024)) {
    throw gatewayError(400, "model_gateway_tools_invalid", "A function tool description is invalid.");
  }
  if (fn.parameters != null) assertPlainObject(fn.parameters, "model_gateway_tools_invalid", "Tool parameters must be an object.");
}

function normalizedRequest(body, config) {
  assertPlainObject(body, "model_gateway_body_invalid", "The model request body must be an object.");
  if (Object.keys(body).some((key) => !allowedRequestFields.has(key))) {
    throw gatewayError(400, "model_gateway_field_invalid", "The model request contains an unsupported field.");
  }
  const maxMessages = Math.max(1, Number(config.modelGatewayMaxMessages) || 1024);
  if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > maxMessages) {
    throw gatewayError(
      400,
      "model_gateway_messages_invalid",
      `The model request must contain 1 to ${maxMessages} messages.`,
    );
  }
  body.messages.forEach(validateMessage);
  if (body.tools != null) {
    if (!Array.isArray(body.tools) || body.tools.length > 128) {
      throw gatewayError(400, "model_gateway_tools_invalid", "The model request contains too many tools.");
    }
    body.tools.forEach(validateTool);
  }
  if (body.stream != null && typeof body.stream !== "boolean") {
    throw gatewayError(400, "model_gateway_stream_invalid", "stream must be a boolean.");
  }
  if (body.parallel_tool_calls != null && typeof body.parallel_tool_calls !== "boolean") {
    throw gatewayError(400, "model_gateway_field_invalid", "parallel_tool_calls must be a boolean.");
  }
  if (body.max_tokens != null && (!Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 384_000)) {
    throw gatewayError(400, "model_gateway_field_invalid", "max_tokens must be an integer between 1 and 384000.");
  }
  if (body.max_completion_tokens != null && (!Number.isSafeInteger(body.max_completion_tokens) || body.max_completion_tokens < 1 || body.max_completion_tokens > 384_000)) {
    throw gatewayError(400, "model_gateway_field_invalid", "max_completion_tokens must be an integer between 1 and 384000.");
  }
  if (body.max_tokens != null && body.max_completion_tokens != null) {
    throw gatewayError(400, "model_gateway_field_invalid", "Use one output token limit.");
  }
  if (body.stream_options != null) {
    const options = assertPlainObject(body.stream_options, "model_gateway_field_invalid", "stream_options must be an object.");
    if (Object.keys(options).some((key) => key !== "include_usage") || (options.include_usage != null && typeof options.include_usage !== "boolean")) {
      throw gatewayError(400, "model_gateway_field_invalid", "stream_options contains an unsupported field.");
    }
  }
  const stream = body.stream === true;
  const configuredOutputLimit = Number(config.modelGatewayReservationMaxOutputTokens ?? 65_536);
  if (!Number.isSafeInteger(configuredOutputLimit) || configuredOutputLimit < 1 || configuredOutputLimit > 384_000) {
    throw gatewayError(500, "model_gateway_configuration_invalid", "The model output limit is invalid.");
  }
  return {
    ...body,
    model: config.deepseekModel,
    ...reasoningFields(body, "chat", config),
    stream,
    ...outputCeiling(body, configuredOutputLimit, "max_completion_tokens"),
    ...(stream ? { stream_options: { ...(body.stream_options ?? {}), include_usage: true } } : {}),
  };
}

/**
 * The output limit one call is forwarded with: what the caller asked for, and
 * never more than the deployment's ceiling
 * (`OPEN_SCIENCE_MODEL_GATEWAY_RESERVATION_MAX_OUTPUT_TOKENS`, 65,536).
 *
 * The ceiling used to be only the default for a caller that named no limit. The
 * kernel names one — 256,000 tokens on every request — and the reservation
 * prices whatever is named, so each call held ¥2.05 by day (¥1.03 at the night
 * rate) against a real cost of a few fen. Every budget is compared with
 * reservations: an episode limited to ¥2.25 was refused on its second call
 * (production, 2026-10-05), and a quarter of an agenda's cap split among three
 * re-checks paid for none below a cap of about ¥26. Of 22,689 kernel calls
 * settled on production none wrote more than 32,763 tokens, so the ceiling is
 * twice the largest answer ever given and eight times nearer to it than what
 * was being held. Lowering the limit that is sent, rather than only the amount
 * reserved, is what keeps the reservation a true ceiling of the call's cost.
 * @param {Record<string, any>} body a validated request
 * @param {number} ceiling
 * @param {"max_tokens" | "max_completion_tokens"} unnamed the field a request that names no limit is given: each wire has its own
 */
function outputCeiling(body, ceiling, unnamed) {
  if (body.max_tokens != null) return { max_tokens: Math.min(body.max_tokens, ceiling) };
  if (body.max_completion_tokens != null) return { max_completion_tokens: Math.min(body.max_completion_tokens, ceiling) };
  return { [unnamed]: ceiling };
}

/** The kernel's credential on the Messages route: the workload token, in
 *  `x-api-key` rather than a bearer header. @param {any} req @returns {string} */
function apiKeyToken(req) {
  const raw = req.headers["x-api-key"];
  const token = Array.isArray(raw) ? raw[0] : raw;
  if (typeof token !== "string" || !token || token.length > 8 * 1024 || /[\r\n\0]/.test(token)) {
    throw gatewayError(401, "model_gateway_token_invalid", "Model gateway authentication failed.");
  }
  return token;
}

/**
 * Top-level fields a Messages request may carry, as DSH 0.1.7's adapter writes
 * them (`serialize` in `@deepseek-ai/dsh-llm-deepseek`). Anything else is
 * refused, not stripped: the adapter adds provider-side extension fields to
 * this same body \u2014 `dsh_session_log`, a copy of the whole session log, and
 * `dsh_plugin_packages`, the composition \u2014 and a gateway that dropped them
 * quietly would hide the day one was switched back on.
 */
const allowedMessagesRequestFields = new Set([
  "model",
  "messages",
  "system",
  "max_tokens",
  "stream",
  "thinking",
  "output_config",
  "temperature",
  "top_p",
  "stop_sequences",
  "tools",
]);

/** Content blocks the adapter sends: text and images from the person and from
 *  tool results, the model's own text, thinking and tool calls replayed. */
const allowedMessagesBlockTypes = new Set(["text", "image", "thinking", "redacted_thinking", "tool_use", "tool_result"]);

/** @param {any} block @param {number} depth */
function validateMessagesBlock(block, depth) {
  assertPlainObject(block, "model_gateway_messages_invalid", "Message content blocks must be objects.");
  if (!allowedMessagesBlockTypes.has(block.type)) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message content block has an unsupported type.");
  }
  if (block.type === "image") {
    // Inline only. A `file` source names a provider-side upload, and every
    // tenant's uploads would live under the deployment's one key.
    const source = assertPlainObject(block.source, "model_gateway_messages_invalid", "An image needs a source.");
    if (source.type !== "base64") {
      throw gatewayError(400, "model_gateway_messages_invalid", "Images must be sent inline.");
    }
  }
  if (block.type === "tool_result" && Array.isArray(block.content)) {
    if (depth > 0 || block.content.length > 128) {
      throw gatewayError(400, "model_gateway_messages_invalid", "A tool result contains invalid content.");
    }
    for (const inner of block.content) validateMessagesBlock(inner, depth + 1);
  }
}

const messagesRoles = new Set(DEEPSEEK_MESSAGES_NATIVE_SHAPES.roles);
const systemUpdateBlockTypes = new Set(DEEPSEEK_MESSAGES_NATIVE_SHAPES.systemUpdateBlockTypes);
const messagesBetas = new Set(DEEPSEEK_MESSAGES_NATIVE_SHAPES.betas);
const toolNamePattern = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * A system-role message inside the history: the kernel's native update, written only for a model whose entry says
 * `systemPromptUpdate: in-history` (`DEEPSEEK_MODEL_NATIVE_UPDATES`). It carries the new system prompt as text, or a
 * tool joining or leaving the conversation as a reference to a tool the request declares — nothing else, so no image,
 * tool call or tool result can ride in it.
 * @param {any[]} content
 */
function validateSystemUpdate(content) {
  for (const block of content) {
    assertPlainObject(block, "model_gateway_messages_invalid", "Message content blocks must be objects.");
    if (!systemUpdateBlockTypes.has(block.type)) {
      throw gatewayError(400, "model_gateway_messages_invalid", "A system update carries an unsupported block.");
    }
    if (block.type === "text") {
      if (Object.keys(block).some((key) => key !== "type" && key !== "text") || typeof block.text !== "string" || block.text === "") {
        throw gatewayError(400, "model_gateway_messages_invalid", "A system update's text is invalid.");
      }
      continue;
    }
    const tool = block.tool;
    if (Object.keys(block).some((key) => key !== "type" && key !== "tool") || tool == null || typeof tool !== "object"
      || Array.isArray(tool) || Object.keys(tool).some((key) => key !== "type" && key !== "name")
      || tool.type !== "tool_reference" || typeof tool.name !== "string" || !toolNamePattern.test(tool.name)) {
      throw gatewayError(400, "model_gateway_messages_invalid", "A tool change must reference a tool by name.");
    }
  }
}

/**
 * The provider betas a kernel request asks for in `anthropic-beta`, forwarded only when every one is a value the pinned
 * adapter writes (`DEEPSEEK_MESSAGES_NATIVE_SHAPES.betas`). An unknown one is refused, not stripped: it means the
 * adapter has started relying on a provider feature this gateway has not looked at, and dropping it would hide that day.
 * @param {any} req @returns {Record<string, string>}
 */
function forwardedMessagesBetas(req) {
  const raw = req.headers["anthropic-beta"];
  if (raw == null) return {};
  const joined = Array.isArray(raw) ? raw.join(",") : String(raw);
  const values = [...new Set(joined.split(",").map((value) => value.trim()).filter(Boolean))];
  if (joined.length > 512 || values.some((value) => !messagesBetas.has(value))) {
    throw gatewayError(400, "model_gateway_beta_invalid", "The model request asks for a provider feature this gateway does not forward.");
  }
  return values.length === 0 ? {} : { "anthropic-beta": values.join(",") };
}

/** @param {any} message */
function validateMessagesMessage(message) {
  assertPlainObject(message, "model_gateway_messages_invalid", "Each message must be an object.");
  if (Object.keys(message).some((key) => key !== "role" && key !== "content")) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message contains an unsupported field.");
  }
  if (!messagesRoles.has(message.role)) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message contains an unsupported role.");
  }
  if (message.role === "system") {
    if (!Array.isArray(message.content) || message.content.length < 1 || message.content.length > 256) {
      throw gatewayError(400, "model_gateway_messages_invalid", "A system update contains invalid content.");
    }
    validateSystemUpdate(message.content);
    return;
  }
  if (typeof message.content === "string") return;
  if (!Array.isArray(message.content) || message.content.length > 256) {
    throw gatewayError(400, "model_gateway_messages_invalid", "A message contains invalid content.");
  }
  for (const block of message.content) validateMessagesBlock(block, 0);
}

/** @param {any} tool */
function validateMessagesTool(tool) {
  assertPlainObject(tool, "model_gateway_tools_invalid", "Each tool must be an object.");
  if (Object.keys(tool).some((key) => !["name", "description", "input_schema", "defer_loading"].includes(key))) {
    throw gatewayError(400, "model_gateway_tools_invalid", "A tool contains an unsupported field.");
  }
  if (typeof tool.name !== "string" || !toolNamePattern.test(tool.name)) {
    throw gatewayError(400, "model_gateway_tools_invalid", "A tool name is invalid.");
  }
  if (tool.description != null && (typeof tool.description !== "string" || tool.description.length > 8 * 1024)) {
    throw gatewayError(400, "model_gateway_tools_invalid", "A tool description is invalid.");
  }
  assertPlainObject(tool.input_schema, "model_gateway_tools_invalid", "A tool needs an input schema.");
  if (tool.defer_loading != null && typeof tool.defer_loading !== "boolean") {
    throw gatewayError(400, "model_gateway_tools_invalid", "A tool's defer_loading must be a boolean.");
  }
}

/**
 * A kernel request on the Messages route, checked and held to the model and
 * reasoning the deployment certifies \u2014 the same holds `normalizedRequest`
 * places on the chat route, in this protocol's field names.
 * @param {any} body @param {Record<string, any>} config
 */
function normalizedMessagesRequest(body, config) {
  assertPlainObject(body, "model_gateway_body_invalid", "The model request body must be an object.");
  if (Object.keys(body).some((key) => !allowedMessagesRequestFields.has(key))) {
    throw gatewayError(400, "model_gateway_field_invalid", "The model request contains an unsupported field.");
  }
  const maxMessages = Math.max(1, Number(config.modelGatewayMaxMessages) || 1024);
  if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > maxMessages) {
    throw gatewayError(400, "model_gateway_messages_invalid", `The model request must contain 1 to ${maxMessages} messages.`);
  }
  body.messages.forEach(validateMessagesMessage);
  if (body.system != null && typeof body.system !== "string") {
    throw gatewayError(400, "model_gateway_field_invalid", "system must be a string.");
  }
  if (body.tools != null) {
    if (!Array.isArray(body.tools) || body.tools.length > 128) {
      throw gatewayError(400, "model_gateway_tools_invalid", "The model request contains too many tools.");
    }
    body.tools.forEach(validateMessagesTool);
  }
  if (body.stream != null && typeof body.stream !== "boolean") {
    throw gatewayError(400, "model_gateway_stream_invalid", "stream must be a boolean.");
  }
  if (body.max_tokens != null && (!Number.isSafeInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > 384_000)) {
    throw gatewayError(400, "model_gateway_field_invalid", "max_tokens must be an integer between 1 and 384000.");
  }
  if (body.stop_sequences != null && (!Array.isArray(body.stop_sequences) || body.stop_sequences.length > 16
    || body.stop_sequences.some((/** @type {unknown} */ stop) => typeof stop !== "string" || stop.length > 256))) {
    throw gatewayError(400, "model_gateway_field_invalid", "stop_sequences is invalid.");
  }
  const configuredOutputLimit = Number(config.modelGatewayReservationMaxOutputTokens ?? 65_536);
  if (!Number.isSafeInteger(configuredOutputLimit) || configuredOutputLimit < 1 || configuredOutputLimit > 384_000) {
    throw gatewayError(500, "model_gateway_configuration_invalid", "The model output limit is invalid.");
  }
  return {
    ...body,
    model: config.deepseekModel,
    ...reasoningFields(body, "messages", config),
    stream: body.stream === true,
    ...outputCeiling(body, configuredOutputLimit, "max_tokens"),
  };
}

/** @param {string} base @param {boolean} production */
function messagesUpstreamUrl(base, production = false) {
  const parsed = new URL(base);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw gatewayError(500, "model_gateway_configuration_invalid", "The model gateway is not configured correctly.");
  }
  if (production && (parsed.origin !== "https://api.deepseek.com" || parsed.pathname !== "/")) {
    throw gatewayError(500, "model_gateway_configuration_invalid", "The model gateway is not configured correctly.");
  }
  // DeepSeek's Messages API lives under `/anthropic` on the same origin.
  parsed.pathname = `${parsed.pathname.replace(/\/$/, "")}/anthropic/v1/messages`;
  return parsed;
}

/**
 * The two routes the kernel can reach, by path.
 * @type {Record<string, { protocol: "chat" | "messages", token: (req: any) => string,
 *   normalize: (body: any, config: Record<string, any>) => any, upstream: (base: string, production: boolean) => URL,
 *   headers: (apiKey: string) => Record<string, string>, forwarded: (req: any) => Record<string, string> }>}
 */
const GATEWAY_ROUTES = {
  [gatewayPath]: {
    protocol: "chat",
    token: bearerToken,
    normalize: normalizedRequest,
    upstream: (base, production) => upstreamUrl(base, production),
    headers: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
    forwarded: () => ({}),
  },
  [messagesGatewayPath]: {
    protocol: "messages",
    token: apiKeyToken,
    normalize: normalizedMessagesRequest,
    upstream: messagesUpstreamUrl,
    headers: (apiKey) => ({ "x-api-key": apiKey, "anthropic-version": "2023-06-01" }),
    forwarded: forwardedMessagesBetas,
  },
};

const cjkCharacter = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/u;

/**
 * Prompt tokens a text will cost, estimated from above. A CJK character is
 * at most about one token in DeepSeek's tokenizer and anything else runs
 * three to four characters to a token, so one per CJK character and one per
 * three of the rest never estimates low. It used to count UTF-8 *bytes* as
 * tokens — three per Chinese character plus the JSON around them — which
 * reserved several times what a Chinese run ever spends and brought the
 * account caps forward by as much.
 * @param {string} text @returns {number}
 */
export function estimatePromptTokens(text) {
  let cjk = 0;
  let other = 0;
  for (const char of String(text ?? "")) {
    if (cjkCharacter.test(char)) cjk += 1;
    else other += 1;
  }
  return cjk + Math.ceil(other / 3);
}

/**
 * Content parts that carry an image rather than text: the OpenAI-shaped
 * `image_url` the DeepSeek adapter sends inline, and the file-id block it sends
 * when the provider's Files API holds the bytes.
 */
const IMAGE_PART_TYPES = new Set(["image_url", "input_image", "image", "file"]);

/**
 * One image's prompt tokens, from above: DeepSeek's v4 vision accounting caps a
 * normalized image at 384 tokens, and the adapter's descriptor text naming the
 * attachment rides beside it.
 */
const IMAGE_PART_TOKENS = 1_024;

/** @param {any} part @returns {number} */
function contentPartTokens(part) {
  if (typeof part?.text === "string") return estimatePromptTokens(part.text);
  // An attached image is priced by its pixels, not by the length of its
  // base64: read as text, one normalized image was ~450,000 "tokens"
  // and reserved a whole conversation's worth for a picture.
  if (IMAGE_PART_TYPES.has(String(part?.type ?? ""))) return IMAGE_PART_TOKENS;
  // A Messages tool result holds its own blocks — an image among them —
  // so it is priced block by block, the way a top-level one is.
  if (part?.type === "tool_result" && Array.isArray(part.content)) {
    return part.content.reduce((/** @type {number} */ sum, /** @type {any} */ inner) => sum + contentPartTokens(inner), 4);
  }
  return estimatePromptTokens(JSON.stringify(part ?? ""));
}

/** @param {any} body @returns {number} */
function requestPromptTokens(body) {
  // The Messages route carries the system prompt beside the messages.
  let tokens = typeof body.system === "string" ? estimatePromptTokens(body.system) : 0;
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    // A few tokens of framing per message, whatever it carries.
    tokens += 4;
    const content = message?.content;
    if (typeof content === "string") tokens += estimatePromptTokens(content);
    else if (Array.isArray(content)) {
      for (const part of content) tokens += contentPartTokens(part);
    }
    if (typeof message?.reasoning_content === "string") tokens += estimatePromptTokens(message.reasoning_content);
    if (message?.tool_calls != null) tokens += estimatePromptTokens(JSON.stringify(message.tool_calls));
  }
  // The tool schemas are prompt too, and on a first request the largest part.
  if (body.tools != null) tokens += estimatePromptTokens(JSON.stringify(body.tools));
  return Math.min(1_000_000, tokens);
}

/**
 * Reserve a conservative request ceiling before a provider call starts.
 *
 * Priced with the price list's cache tiers: `cachedTokens` — the part of this
 * prompt a previous request of the same conversation already sent, which the
 * provider serves from its prefix cache — at the cache-hit rate, the rest at
 * the miss rate, and the whole requested output budget. Still a ceiling: the
 * settlement uses the provider's own counts.
 * @param {any} body @param {Record<string, any>} config @param {Date} [at]
 * @param {{ cachedTokens?: number }} [options]
 */
export function estimateModelReservation(body, config, at = new Date(), { cachedTokens = 0 } = {}) {
  const promptTokens = requestPromptTokens(body);
  const cacheHit = Math.max(0, Math.min(promptTokens, Number(cachedTokens) || 0));
  const configured = Number(config.modelGatewayReservationMaxOutputTokens ?? 65_536);
  const fallback = Number.isSafeInteger(configured) ? configured : 65_536;
  const requested = Number(body.max_completion_tokens ?? body.max_tokens ?? fallback);
  const outputTokens = Math.max(1, Math.min(384_000, requested));
  const price = priceUsage({
    resourceType: "model", model: body.model, cacheHit, cacheMiss: promptTokens - cacheHit, output: outputTokens, peak: isPeak(at),
  });
  return { promptTokens, cacheHitTokens: cacheHit, outputTokens, ...price };
}

/**
 * What a call booked `uncertain` is counted at in the spend windows
 * (usageLedger.mjs `OPEN_COST_VALUE`): its prompt as the reservation priced it
 * — every token uncached that the caller did not know to be cached — plus the
 * output the caller saw arrive, and never more than the reservation.
 *
 * Null when the caller cannot say how much output there was: a JSON answer
 * arrives only whole, so one lost before it arrived may have been generated in
 * full and billed. The ledger then holds the reservation, which is the bound.
 * @param {ReturnType<typeof estimateModelReservation> | null} estimate the reservation's own estimate
 * @param {string} model @param {Date} at when the call was made (the peak rate is the call's)
 * @param {number | null} outputTokens output tokens seen; 0 when the provider answered an error before any output
 * @returns {number | null}
 */
export function uncertainCallCost(estimate, model, at, outputTokens) {
  if (!estimate || outputTokens == null || !Number.isFinite(outputTokens) || outputTokens < 0) return null;
  const { cost } = priceUsage({
    resourceType: "model", model, cacheHit: estimate.cacheHitTokens, cacheMiss: estimate.promptTokens - estimate.cacheHitTokens,
    output: Math.min(Math.floor(outputTokens), estimate.outputTokens), peak: isPeak(at),
  });
  return Math.min(cost, estimate.cost);
}

/**
 * The prompt a conversation last sent, so the next request's reservation can
 * price the repeated prefix as cached. Keyed by the caller's token and the
 * conversation's opening messages — an agent loop resends its whole history
 * each step, so what it sent last time is the prefix this time. Bounded, and
 * only an estimate: a miss prices the request as uncached, which is the old,
 * higher ceiling.
 */
class PromptPrefixMemo {
  constructor(limit = 2_000) {
    this.limit = limit;
    /** @type {Map<string, number>} */
    this.tokens = new Map();
  }

  /** @param {string} token @param {any} body */
  key(token, body) {
    const opening = (Array.isArray(body.messages) ? body.messages : []).slice(0, 2);
    return createHash("sha256").update(JSON.stringify([token, body.model, opening])).digest("hex");
  }

  /** @param {string} key */
  cached(key) {
    return this.tokens.get(key) ?? 0;
  }

  /** @param {string} key @param {number} tokens */
  remember(key, tokens) {
    this.tokens.delete(key);
    this.tokens.set(key, tokens);
    if (this.tokens.size > this.limit) this.tokens.delete(this.tokens.keys().next().value);
  }
}

function upstreamUrl(base, production = false) {
  const parsed = new URL(base);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw gatewayError(500, "model_gateway_configuration_invalid", "The model gateway is not configured correctly.");
  }
  if (production && (parsed.origin !== "https://api.deepseek.com" || parsed.pathname !== "/")) {
    throw gatewayError(500, "model_gateway_configuration_invalid", "The model gateway is not configured correctly.");
  }
  parsed.pathname = `${parsed.pathname.replace(/\/$/, "")}/chat/completions`;
  return parsed;
}

// Streaming control-plane callers share the gateway's provider URL policy.
export { upstreamUrl as deepSeekChatUrl };

function mappedUpstreamStatus(status) {
  if (status === 429) return 429;
  if ([400, 408, 413, 422].includes(status)) return status;
  return 502;
}

function waitForDrain(res, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      res.off("drain", onDrain);
      res.off("close", onClose);
      res.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    const onDrain = () => { cleanup(); resolve(); };
    const onClose = () => { cleanup(); reject(gatewayError(499, "model_gateway_downstream_closed", "The model gateway downstream closed.")); };
    const onError = () => { cleanup(); reject(gatewayError(502, "model_gateway_downstream_error", "The model gateway downstream failed.")); };
    const onAbort = () => { cleanup(); reject(signal.reason ?? gatewayError(499, "model_gateway_downstream_closed", "The model gateway downstream closed.")); };
    res.once("drain", onDrain);
    res.once("close", onClose);
    res.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (res.destroyed || res.writableEnded) onClose();
    else if (signal?.aborted) onAbort();
  });
}

/** @param {any} body @param {any} res @param {any} signal @param {number} maxBytes
 *  @param {((chunk: Uint8Array) => void) | null} onChunk called per delivered
 *  chunk, before it is written on
 *  @param {(() => boolean) | null} finished whether what was delivered is the
 *  whole answer (a stream's `[DONE]`), asked after each chunk is written */
export async function pipeModelGatewayBody(body, res, signal, maxBytes, onChunk = null, finished = null) {
  const reader = body.getReader();
  let total = 0;
  try {
    for (;;) {
      // Once the whole answer is out, nothing that happens to the rest of the
      // provider's body — the idle deadline, a reset — makes it less delivered.
      if (signal.aborted) {
        if (res.writableEnded) break;
        throw signal.reason;
      }
      let step;
      try {
        step = await reader.read();
      } catch (error) {
        if (res.writableEnded) break;
        throw error;
      }
      const { done, value } = step;
      if (done) break;
      // A stream that is still delivering is not a stalled request. Without
      // this the deadline set before the call kept running through the
      // response, so a reasoning turn that streamed steadily for longer than
      // the limit was aborted mid-answer.
      onChunk?.(value);
      total += value.byteLength;
      if (total > maxBytes) {
        throw gatewayError(502, "model_gateway_response_too_large", "The model provider response exceeded the gateway limit.");
      }
      // What follows the whole answer is the provider closing its body; it is
      // read, so the connection can serve the next call, and not forwarded.
      if (res.writableEnded) continue;
      const drained = res.write(Buffer.from(value));
      // The answer ends at `[DONE]`, not when the provider gets round to
      // closing its body, and the kernel knows it: it reads up to the
      // sentinel and drops the connection at once. Waiting for the provider's
      // close before ending lost that race whenever the close came in a later
      // packet — about 3% of calls on 2026-09-21, more at peak hours, each an
      // answer delivered whole and booked as `uncertain` at its reserved cost,
      // and each able to fail the release receipt. The response now ends in
      // the same tick as its last byte.
      if (finished?.()) {
        res.end();
        continue;
      }
      if (!drained) await waitForDrain(res, signal);
    }
    if (!res.writableEnded) res.end();
    return total;
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/**
 * @param {Record<string, any>} config @param {any} runtimeManager
 * @param {{ fetchImpl?: typeof fetch, usageLedger?: any, pasteRangeIndex?: any, onModelCall?: ((receipt:any)=>unknown)|null, assertModelAccess?: ((caller:any,body:any)=>Promise<void>)|null,
 *           attributeRun?: (caller: { userId: string, projectId: string, sessionId?: string | null }) => Promise<string | null>,
 *           runPurpose?: (request: { userId: string, projectId: string, runId: string | null }) => Promise<string>,
 *           serviceCaller?: { identify: (token: string) => { service: string, purpose: string, maxBodyBytes: number } | null,
 *             admit: (caller: { purpose: string }, estimatedCost: number) => Promise<{ userId: string, projectId: string }> } | null,
 *           engineRunLive?: ((caller: { userId: string, projectId: string, runId?: string | null }) => Promise<boolean>) | null }} [options]
 *   `attributeRun` names the ledger run an interactive runtime's request
 *   belongs to (see below); a bounded runtime's token already carries one.
 *   `runPurpose` says what that run's requests are for in the usage ledger:
 *   `kernel`, unless the run is source understanding (`usagePurposeOfRun`).
 *   `serviceCaller` is the one caller that is neither a runtime nor an engine job: the OpenViking service, whose own
 *   extraction, summaries and Compile reach a model through this route with a static service bearer
 *   (`openVikingModelCaller.mjs`, where the reasons are). It is asked first and only on the chat route; a bearer it
 *   does not know falls through to the two checks every other caller has always met. Its calls carry no run, no
 *   session and no budget marker — a marker in a conversation the engine is extracting from is text, never
 *   authority — are booked to the platform's own account under the purpose its bearer names, and are held by the
 *   module's daily budget instead of anyone's caps.
 *   `engineRunLive` says whether an engine job's conversation still has a run that can read its result
 *   (`engineRunLiveness.mjs`); asked only for an engine credential that names a run, and a `false` refuses the call.
 */
export function createModelGatewayHandler(config, runtimeManager, {
  fetchImpl = fetch, usageLedger = null, attributeRun = null, runPurpose = null, assertModelAccess = null,
  serviceCaller = null, onModelCall = null, pasteRangeIndex = null, engineRunLive = null,
} = {}) {
  const prefixes = new PromptPrefixMemo();
  const producers = new Set();
  const modelGatewayHandler = async function modelGatewayHandler(req, res, onFailure) {
    const requestPath = new URL(req.url ?? "/", "http://localhost").pathname;
    if (requestPath === filesGatewayPrefix || requestPath.startsWith(`${filesGatewayPrefix}/`)) {
      // Before authentication, and without reading the body: nothing on this
      // path is ever served, and the adapter falls back to inline images on
      // any failure here. Answered without `onFailure`: this is the adapter's
      // upload probe getting the answer it is built to handle, not a gateway
      // fault (see `filesGatewayPrefix`).
      filesRefusals += 1;
      sendError(res, gatewayError(404, "model_gateway_files_unsupported", "Uploaded files are not supported; send images inline."), null);
      return;
    }
    const route = Object.hasOwn(GATEWAY_ROUTES, requestPath) ? GATEWAY_ROUTES[requestPath] : null;
    if (req.method !== "POST" || !route) {
      sendError(res, gatewayError(404, "not_found", "Not found."), onFailure);
      return;
    }
    let releaseProducer = () => {};
    if (typeof onModelCall === 'function') {
      let finish;
      const producer = new Promise(resolve => { finish = resolve; });
      producers.add(producer);
      releaseProducer = () => { producers.delete(producer); finish(); };
    }
    const abortController = new AbortController();
    let reservation = null;
    let reservationUserId = null;
    /** @type {ReturnType<typeof estimateModelReservation> | null} */
    let reservationEstimate = null;
    let streamRequested = false;
    let providerDisposition = "not-dispatched";
    /** The provider's status when it answered with an error before any output. */
    let upstreamStatus = 0;
    let usageTerminal = false;
    let providerRequestId = null;
    /** @type {ReturnType<typeof createUsageTail> | null} */
    let usageTail = null;
    let deliveredBytes = 0;
    let modelName = null;
    let callSettings = null, callOutcome = 'failed', callErrorCode = null;
    const callId = randomUUID();
    let jsonReceiptBytes = 0, jsonReceiptOverflow = false;
    const jsonReceiptChunks = [];
    let verifiedProjectId = null;
    let verifiedRunId = null;
    const progress = createModelProgress();
    const requestStartedAt = new Date();
    /** What an uncertain call is bounded at (`uncertainCallCost`): an error
     *  answered before any output produced none; a stream shows its events as
     *  they pass; a JSON body shows nothing until it is whole, so null. */
    const uncertainEstimate = () => {
      const output = providerDisposition === "rejected" ? 0
        : providerDisposition === "accepted" && streamRequested && usageTail ? usageTail.streamedEvents() : null;
      return uncertainCallCost(reservationEstimate, modelName, requestStartedAt, output);
    };
    /** Book the provider's own count against the reservation. */
    const settleExact = async (exactUsage) => {
      const actual = priceUsage({
        resourceType: "model", model: modelName, cacheHit: exactUsage.cacheHitTokens,
        cacheMiss: exactUsage.cacheMissTokens, output: exactUsage.completionTokens, peak: isPeak(requestStartedAt),
      });
      await usageLedger.settleModel(reservationUserId, reservation.id, {
        usage: {
          cacheHitTokens: exactUsage.cacheHitTokens,
          cacheMissTokens: exactUsage.cacheMissTokens,
          completionTokens: exactUsage.completionTokens,
        },
        actualCost: actual.cost, priced: actual.priced, providerRequestId, observedModel: usageTail?.observedModel() ?? null,
      });
    };
    const timeoutMs = Math.max(1, Number(config.modelGatewayTimeoutMs) || 300_000);
    // The limit is now idle time, not total time. It was total, and set before
    // the request: a reasoning model that streamed an answer for longer than
    // the limit had the connection cut from underneath it. Measured on one
    // production run, a single turn took fifteen minutes against a five-minute
    // deadline, and the run spent 68 of its 87 minutes re-issuing calls that
    // were killed while they were working. Nothing said so — the abort lands
    // after writeHead(200), so the truncated stream carried no status and no
    // log line.
    let timeout = null;
    const armIdleDeadline = () => {
      if (timeout) clearTimeout(timeout);
      timeout = setTimeout(
        () => abortController.abort(new DOMException("Model gateway timed out.", "TimeoutError")),
        timeoutMs,
      );
      timeout.unref?.();
    };
    armIdleDeadline();
    const onAborted = () => abortController.abort(new DOMException("Model gateway client disconnected.", "AbortError"));
    const onResponseClose = () => {
      if (!res.writableEnded) onAborted();
    };
    req.once("aborted", onAborted);
    res.once("close", onResponseClose);
    try {
      // Platform tokens also authorize public-source retrieval. A live token
      // and a loaded provider key must not override an explicit provider stop.
      if (config.deepseekProviderEnabled === false || !config.deepseekApiKey) {
        throw gatewayError(503, "model_gateway_unavailable", "The model gateway is not configured.");
      }
      const token = route.token(req);
      // What the caller's headers may add to the provider request, checked before anything is read or held.
      const forwardedHeaders = route.forwarded(req);
      /** @type {any} */
      let caller = route.protocol === "chat" ? serviceCaller?.identify(token) ?? null : null;
      if (!caller) {
        try {
          caller = runtimeManager.assertActiveModelGatewayToken(token);
        } catch {
          caller = engineCaller(token, route, config);
        }
      }
      // An engine job whose conversation is over stops at its next model call (`engineRunLiveness.mjs`): the engines fail
      // fast on this refusal, which ends the job and frees the engine's slot. Asked before the body is read or anything held.
      if (caller.engine && caller.runId && engineRunLive && await engineRunLive(caller) === false) {
        throw gatewayError(403, "model_gateway_engine_run_ended", "The run this engine job was started for has ended; its model calls stop here.");
      }
      verifiedProjectId = typeof caller.projectId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(caller.projectId) ? caller.projectId : null;
      verifiedRunId = typeof caller.runId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(caller.runId) ? caller.runId : null;
      const body = await readJsonBody(req, caller.service ? caller.maxBodyBytes : Math.max(1024, Number(config.modelGatewayMaxBodyBytes) || 1024 * 1024));
      const requestConfig = caller.engine
        ? { ...config, modelGatewayTrustedEffort: caller.reasoningEffort ?? config.deepseekReasoningEffort ?? "high" }
        // The service caller that names no reasoning is held to none; one that names it is honoured (`reasoningFields`).
        : caller.service && body?.thinking === undefined && body?.reasoning_effort === undefined ? { ...config, modelGatewayTrustedEffort: "off" }
          : config;
      let normalized = route.normalize(body, requestConfig);
      callSettings = {
        requestedModel: supportedDeepSeekModels.has(body?.model) ? body.model : null,
        forwardedModel: supportedDeepSeekModels.has(normalized.model) ? normalized.model : null,
        thinking: ['enabled', 'disabled'].includes(normalized.thinking?.type) ? normalized.thinking.type : null,
        reasoningEffort: normalized.thinking?.type === 'disabled' ? 'off'
          : ['low', 'high', 'max'].includes(normalized.reasoning_effort ?? normalized.output_config?.effort)
            ? normalized.reasoning_effort ?? normalized.output_config.effort : null,
        outputLimit: normalized.max_completion_tokens ?? normalized.max_tokens ?? null,
        stream: normalized.stream === true,
      };
      const scoped = caller.engine || caller.service ? { request: normalized, scope: null } : consumeBudgetScope(normalized, caller, config);
      normalized = scoped.request;
      // The cloud-processing check is about a study's records in a researcher's session; the service caller has neither.
      const assertAccess = caller.service ? null : assertModelAccess;
      if (assertAccess) await assertAccess({ ...caller, sessionId: kernelSessionId(req) }, normalized);
      if (config.memorySourceEnvelopeEnabled === true && !caller.engine && !caller.service) {
        normalized = sourceBoundRequest(normalized, route.protocol, text => pasteRangeIndex?.lookup(caller.userId, caller.projectId, kernelSessionId(req), text) ?? []);
      }
      modelName = normalized.model;
      streamRequested = normalized.stream === true;
      if (config.requireDurableUsageLedger === true && !usageLedger) {
        throw gatewayError(503, "usage_ledger_unavailable", "Durable usage accounting is unavailable.");
      }
      if (caller.service) {
        // Before anything is reserved: the account the call is booked to, and the module's own day. A day that is
        // spent answers 402 here, with nothing sent and nothing held.
        const estimate = estimateModelReservation(normalized, config, requestStartedAt, { cachedTokens: prefixes.cached(prefixes.key(token, normalized)) });
        caller = { ...caller, ...(await serviceCaller.admit(caller, estimate.cost)), runId: null };
      }
      const attributed = caller.runId == null && attributeRun && !caller.engine && !caller.service
        ? await attributeRun({ userId: caller.userId, projectId: caller.projectId, sessionId: kernelSessionId(req) }).catch(() => null)
        : null;
      if (typeof attributed === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(attributed)) verifiedRunId = attributed;
      if (usageLedger) {
        const prefixKey = prefixes.key(token, normalized);
        const estimate = estimateModelReservation(normalized, config, requestStartedAt, { cachedTokens: prefixes.cached(prefixKey) });
        reservationEstimate = estimate;
        prefixes.remember(prefixKey, estimate.promptTokens);
        const fingerprint = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
        reservationUserId = caller.userId;
        // Which run this request is part of. A bounded runtime (a
        // verification, learning, source understanding) is minted per run and
        // its token says so. An interactive runtime's token is per project,
        // so every one of its requests reached the ledger with no run at all:
        // per-run cost read zero and the per-run cap could never fire (E §9.4,
        // memory "per-run usage is never attributed").
        //
        // The conversation is on the request: the kernel's own agent loop
        // stamps its session id on every model call. With it, two runs in one
        // project each get their own spend; without it — an older kernel, an
        // auxiliary call that carries none — the control plane falls back to
        // asking which run is running in the project, and two at once stay
        // unattributed rather than guessed (they still count toward the
        // account's caps). Measured on 2026-09-20: two conversations in the
        // default project overlapped, and both read 「约 ¥0.00」.
        //
        // An engine job's run was decided when the job was admitted and rides
        // in its credential; asking again now could name a run that started
        // after the job did.
        const runId = caller.runId ?? attributed ?? null;
        const runLimit = caller.runId != null ? Number(caller.runLimit) || 0 : (attributed ? Number(config.userRunSpendLimit) || 0 : 0);
        // A call with no run yet keeps its session, so the run can be named once
        // it is known (`UsageLedger.attributeSession`): the first calls of a
        // conversation typed into the kernel's own window, a subagent's first
        // calls. An engine job's calls never need it.
        const sessionId = runId == null && !caller.engine && !caller.service ? kernelSessionId(req) : null;
        // A runtime's request is the kernel's unless its run says otherwise.
        // Asking can fail (the run ledger is a file); the answer is a report
        // column, so a failure records `kernel` rather than costing the call.
        // Project/owner are authenticated signed engine-token claims, never request-body purpose.
        // The service caller's purpose is the one its bearer named; nothing in its request can change it.
        const purpose = caller.service ? caller.purpose : caller.engine ? "engine" : runPurpose
          ? await runPurpose({ userId: caller.userId, projectId: caller.projectId, runId }).catch(() => "kernel")
          : "kernel";
        reservation = await usageLedger.reserveModel({
          id: randomUUID(), userId: caller.userId, projectId: caller.projectId, model: normalized.model,
          runId, sessionId, purpose,
          ...(caller.service ? { module: caller.service } : {}),
          priceVersion: REFERENCE_PRICE_LIST.version, currency: estimate.currency, requestFingerprint: fingerprint,
          estimatedCost: estimate.cost,
          // The platform's account has no personal caps: the service caller was admitted against the module's own day.
          dailyLimit: caller.service ? 0 : minimumPositive(caller.dailyLimit, config.userDailySpendLimit),
          weeklyLimit: caller.service ? 0 : minimumPositive(caller.weeklyLimit, config.userWeeklySpendLimit),
          runLimit,
          now: requestStartedAt,
        });
      }
      if (assertAccess) await assertAccess({ ...caller, sessionId: kernelSessionId(req) }, normalized);
      let upstream;
      try {
        const providerUrl = route.upstream(config.deepseekBaseUrl, config.production);
        providerDisposition = "dispatched";
        upstream = await fetchImpl(providerUrl, {
          method: "POST",
          headers: {
            ...forwardedHeaders,
            ...route.headers(config.deepseekApiKey),
            "content-type": "application/json",
            accept: normalized.stream ? "text/event-stream" : "application/json",
          },
          body: JSON.stringify(normalized),
          redirect: "error",
          signal: abortController.signal,
        });
      } catch (error) {
        if (error instanceof GatewayError) throw error;
        if (abortController.signal.reason?.name === "TimeoutError") {
          throw gatewayError(504, "model_gateway_timeout", "The model gateway request timed out.");
        }
        if (abortController.signal.aborted) throw error;
        throw gatewayError(502, "model_gateway_upstream_unavailable", "The model provider is temporarily unavailable.");
      }
      if (!upstream.ok) {
        providerDisposition = "rejected";
        upstreamStatus = upstream.status;
        providerRequestId = safeProviderRequestId(upstream.headers.get("x-request-id"));
        recordProviderRefusal("deepseek", upstream.status);
        const providerError = PROVIDER_ERROR_PASSTHROUGH_STATUSES.has(upstream.status) ? await providerErrorFields(upstream) : null;
        await upstream.body?.cancel().catch(() => {});
        throw Object.assign(gatewayError(
          mappedUpstreamStatus(upstream.status),
          upstream.status === 429 ? "model_gateway_rate_limited"
            : upstream.status === 402 ? "model_gateway_payment_required" : "model_gateway_upstream_error",
          upstream.status === 429 ? "The model provider rate limit was reached."
            : upstream.status === 402 ? "The model provider refused the call: its balance is exhausted."
              : "The model provider rejected the request.",
        ), { upstreamStatus, providerRequestId, ...(providerError ? { providerError } : {}) });
      }
      providerDisposition = "accepted";
      const contentType = String(upstream.headers.get("content-type") ?? "").toLowerCase();
      const expectedType = normalized.stream ? "text/event-stream" : "application/json";
      if (!contentType.startsWith(expectedType) || !upstream.body) {
        await upstream.body?.cancel().catch(() => {});
        throw gatewayError(502, "model_gateway_upstream_invalid", "The model provider returned an invalid response.");
      }
      const responseLimit = Math.max(1024, Number(config.modelGatewayMaxResponseBytes) || 32 * 1024 * 1024);
      const declaredLength = Number(upstream.headers.get("content-length") ?? 0);
      if (Number.isFinite(declaredLength) && declaredLength > responseLimit) {
        await upstream.body.cancel().catch(() => {});
        throw gatewayError(502, "model_gateway_response_too_large", "The model provider response exceeded the gateway limit.");
      }
      res.writeHead(200, {
        "content-type": contentType,
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      });
      // The provider's own token counts are the only trustworthy ones, and
      // this is the one place they pass through. The tail is kept rather than
      // the body: `usage` is last in both shapes, and holding a whole response
      // would undo the reason this is a stream.
      const tail = createUsageTail(16 * 1024, { stream: normalized.stream, protocol: route.protocol });
      usageTail = tail;
      await pipeModelGatewayBody(upstream.body, res, abortController.signal, responseLimit, (chunk) => {
        armIdleDeadline();
        deliveredBytes += chunk.byteLength;
        tail.observe(chunk);
        if (streamRequested) progress.observe(chunk);
        else if (typeof onModelCall === 'function' && !jsonReceiptOverflow) {
          jsonReceiptBytes += chunk.byteLength;
          if (jsonReceiptBytes > 65536) { jsonReceiptOverflow = true; jsonReceiptChunks.length = 0; }
          else jsonReceiptChunks.push(Buffer.from(chunk));
        }
      }, normalized.stream ? () => tail.finished() : null);
      providerRequestId = tail.providerRequestId() ?? providerRequestId;
      const exactUsage = tail.usage();
      callOutcome = streamRequested && !tail.finished() ? 'incomplete' : 'completed';
      if (streamRequested) recordModelStreamEnding(progress.snapshot(), callOutcome === 'completed' ? 'completed' : 'incomplete');
      // After the body, never before: a call that failed halfway is not a call
      // to bill, and awaiting a ledger write before the last byte would put
      // the accounting in the answer's way.
      if (usageLedger && reservation) {
        if (exactUsage) {
          await settleExact(exactUsage);
        } else {
          await usageLedger.markUncertain(caller.userId, reservation.id, "response_usage_missing", {
            providerRequestId, estimatedCost: uncertainEstimate(),
          });
        }
        usageTerminal = true;
      } else {
        await recordModelUsage({ config, userId: caller.userId, projectId: caller.projectId,
          model: normalized.model, usage: exactUsage, at: requestStartedAt });
      }
    } catch (error) {
      callOutcome = 'failed';
      const reportFailure = failure => { callErrorCode = typeof failure.code === 'string' && /^model_gateway_[a-z_]+$/.test(failure.code) ? failure.code : null; onFailure?.({ ...failure,
        ...(verifiedProjectId ? { verifiedProjectId } : {}), ...(verifiedRunId ? { verifiedRunId } : {}),
        ...(streamRequested ? { progress: progress.snapshot() } : {}) }); };
      // The provider's own count is the last thing it sends. Once it has
      // arrived the call is known exactly, whoever hung up after it: booking it
      // `uncertain` at its reserved cost would bill an estimate for a call
      // whose price is on the wire.
      const seenUsage = usageTail?.usage() ?? null;
      if (usageLedger && reservation && reservationUserId && !usageTerminal) {
        try {
          providerRequestId = usageTail?.providerRequestId() ?? providerRequestId;
          // A refusal before any output (402, 429, 400…) is released; a 5xx,
          // or a stream lost after dispatch, is uncertain — the rule every
          // metered client shares (closeUnsettledReservation).
          if (seenUsage) await settleExact(seenUsage);
          else {
            await closeUnsettledReservation(usageLedger, reservationUserId, reservation.id, {
              dispatched: providerDisposition !== "not-dispatched", status: upstreamStatus, providerRequestId,
              estimatedCost: uncertainEstimate(),
            });
          }
          usageTerminal = true;
        } catch {
          process.stderr.write("usage ledger terminal transition failed; reservation requires reconciliation\n");
        }
      }
      const abortReason = abortController.signal.reason;
      const clientDisconnected = abortController.signal.aborted && abortReason?.name === "AbortError";
      // Once the stream has started, sendError can no longer set a status: the
      // response is truncated and the caller sees an incomplete answer with no
      // reason anywhere. Say so on the way out, because a silent truncation is
      // indistinguishable from a model that simply stopped talking. What had
      // been delivered, and for how long, tells a cancelled turn (seconds, no
      // usage) from a stalled provider (the idle deadline) from a slow close.
      if (res.headersSent && !res.writableEnded) {
        const seconds = ((Date.now() - requestStartedAt.getTime()) / 1000).toFixed(1);
        process.stderr.write(
          `model gateway stream truncated: ${abortReason?.name === "TimeoutError" ? "timeout" : clientDisconnected ? "client disconnected" : "upstream interrupted"}`
          + ` (${deliveredBytes} bytes in ${seconds}s, usage ${seenUsage ? "received" : "not received"}, [DONE] ${usageTail?.finished() ? "received" : "not received"})\n`,
        );
      }
      if (abortReason?.name === "TimeoutError") {
        sendError(res, gatewayError(504, "model_gateway_timeout", "The model gateway request timed out."), reportFailure);
      } else if (clientDisconnected) {
        // Before or after the 200: the caller hung up, the provider did not
        // fail. Reported as unavailable, a runtime that dropped its own stream
        // (a session ended by a refused sibling request, a stopped container)
        // read on the error ledger as a provider outage (2026-09-27).
        sendError(res, gatewayError(499, "model_gateway_client_closed", "The model gateway client disconnected."), reportFailure);
      } else if (res.headersSent && !res.writableEnded && !(error instanceof GatewayError)) {
        // The provider's stream broke off after its 200 had been forwarded —
        // a reset or a read that failed mid-answer. It fell to sendError's
        // default and was booked `model_gateway_unavailable`, the code for a
        // gateway that is not configured: every one of the ~500 such rows on
        // the error ledger from 2026-09-04 to 09-27 was this, truncated, never
        // a configuration fault. The call itself is closed as `uncertain`
        // above, which is right: the provider may have billed it.
        sendError(res, gatewayError(502, "model_gateway_upstream_interrupted", "The model provider's stream broke off mid-answer."), reportFailure);
      } else {
        sendError(res, error, reportFailure);
      }
      if (!abortController.signal.aborted) {
        abortController.abort(error instanceof Error ? error : new Error("Model gateway failed."));
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      req.off("aborted", onAborted);
      res.off("close", onResponseClose);
      if (providerDisposition !== 'not-dispatched' && callSettings && typeof onModelCall === 'function') {
        const observed = usageTail?.observedModel() ?? null;
        let jsonFinishReason = null;
        if (!streamRequested && !jsonReceiptOverflow && jsonReceiptChunks.length) {
          try {
            const parsed = JSON.parse(Buffer.concat(jsonReceiptChunks).toString('utf8'));
            const reason = parsed?.choices?.[0]?.finish_reason ?? parsed?.stop_reason;
            if (['stop', 'length', 'tool_calls', 'content_filter', 'insufficient_system_resource', 'end_turn', 'max_tokens', 'tool_use', 'stop_sequence'].includes(reason)) jsonFinishReason = reason;
          } catch { /* an incomplete JSON answer has no known finish reason */ }
        }
        const receipt = { callId, projectId: verifiedProjectId, runId: verifiedRunId, ...callSettings,
          startedAt: requestStartedAt.toISOString(), finishedAt: new Date().toISOString(),
          upstreamStatus: upstreamStatus >= 400 && upstreamStatus <= 599 ? upstreamStatus : null,
          servedModel: supportedDeepSeekModels.has(observed) ? observed : null,
          finishReason: streamRequested ? progress.snapshot().finishReason : jsonFinishReason,
          dispatch: providerDisposition === 'dispatched' ? 'attempted' : providerDisposition,
          outcome: callOutcome, errorCode: callErrorCode };
        try { Promise.resolve(onModelCall(receipt)).catch(() => {}); } catch { /* telemetry cannot change the call */ }
      }
      releaseProducer();
    }
  };
  /** Wait for callbacks to be invoked after admission is closed by the caller.
   * Does not cancel calls, and does not wait for asynchronous callback writes. */
  modelGatewayHandler.drainModelCalls = async ({ timeoutMs = 30000 } = {}) => {
    const deadline = Date.now() + Math.max(1, Math.min(300000, Number(timeoutMs) || 30000));
    while (producers.size) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { drained: false, pending: producers.size };
      let timer;
      await Promise.race([Promise.all([...producers]), new Promise(resolve => { timer = setTimeout(resolve, remaining); })]);
      clearTimeout(timer);
    }
    return { drained: true, pending: 0 };
  };
  return modelGatewayHandler;
}

// Match the review client's never-sent boundary: ambiguous resets or deadlines
// before response headers do not prove that the provider received no request.
const CONTROL_PLANE_NEVER_SENT = /^(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|EHOSTDOWN|UND_ERR_CONNECT_TIMEOUT|ERR_TLS_\w+|CERT_\w+|UNABLE_TO_\w+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|ERR_SSL_\w+)$/;

/**
 * A model call the control plane makes on its own behalf, through the same
 * boundary as every other one.
 *
 * Hidden knowledge: this exists because the control plane had a second way out.
 * Memory extraction ran after every finished run and called `api.deepseek.com`
 * directly with the deployment's key: it did not reserve, it did not settle, it
 * did not appear in `evimed_usage.model_requests`, and the account's rolling
 * caps did not apply to it. An operator reading the ledger saw every token the
 * *runtime* spent and none of what the platform spent thinking about the run
 * afterwards — the one egress this file exists to make impossible to have twice
 * (principle 15: every budget has a key, a reason and an observable counter).
 *
 * It is a function rather than a loopback HTTP request to `MODEL_GATEWAY_PATH`
 * on purpose. That path authenticates a *runtime* workload token and pipes a
 * stream to a downstream response; an in-process caller has neither, and
 * minting itself a runtime token to talk to itself would be a worse thing to
 * own than this. What has to be shared is the part that matters and is now
 * shared exactly once: the upstream URL rule, the model allowlist, and the
 * reserve-then-settle accounting.
 *
 * Non-streaming only. Every control-plane use is a single JSON answer, and a
 * streaming variant with no reader is a way to lose the usage tail.
 *
 * `call.purpose` is what the call is for, one of `@evimed/domain`'s
 * `USAGE_PURPOSES`; the ledger records one it does not know, or none, as
 * `other`, because a missing label must never cost the call it labels.
 *
 * `call.limits` replaces the account's daily and weekly caps for this one call
 * (0 = none). Absent, the deployment's per-user caps apply as they always
 * have. It exists for background work that carries a budget of its own and is
 * charged to an operator's internal project — the frontier feed, whose daily
 * budget the pipeline reads from this same ledger by purpose: an operator's
 * personal cap must not stop the feed for everyone, and the feed's spend must
 * not be refused by a limit that was set for a person.
 *
 * `call.limits.run` (0 or absent = none) is a cap on what `call.runId` has
 * committed, this call included: the envelope of the unit of work the call is
 * made for, counted over that unit's own rows. A scheduled agenda's next-action
 * decision carries its episode's envelope there; the agenda's own daily and
 * weekly caps are never passed as `daily` and `weekly`, which sum everything
 * the account spent.
 *
 * @param {{ config: any, usageLedger: any, fetchImpl?: typeof fetch }} deps
 * @param {{ userId: string, projectId: string, runId?: string | null, purpose?: string, body: any,
 *           signal?: AbortSignal, at?: Date, limits?: { daily?: number, weekly?: number, moduleDaily?: number, run?: number }, operation?:string, taskId?:string, module?:string }} call
 * @returns {Promise<any>} the provider's parsed JSON response
 */
export async function callModelForControlPlane({ config, usageLedger, fetchImpl = fetch }, call) {
  const billing = memoryPayer();
  if (billing) {
    await billing.meter.admit(billing.payer);
    call = { ...call, ...memoryModelAttribution(billing.payer) };
  }
  const at = call.at ?? new Date();
  const body = { ...call.body, stream: false };
  if (!supportedDeepSeekModels.has(String(body.model ?? ""))) {
    throw gatewayError(400, "model_not_supported", "The requested model is not supported.");
  }
  if (config.requireDurableUsageLedger === true && !usageLedger) {
    throw gatewayError(503, "usage_ledger_unavailable", "Durable usage accounting is unavailable.");
  }
  // Validate and serialize before any dispatch or reservation. Check again
  // after reservation in case its database await outlived the caller.
  const endpoint = upstreamUrl(config.deepseekBaseUrl, config.production);
  const encodedBody = JSON.stringify(body);
  call.signal?.throwIfAborted();
  let reservation = null;
  /** @type {ReturnType<typeof estimateModelReservation> | null} */
  let estimate = null;
  if (usageLedger) {
    estimate = estimateModelReservation(body, config, at);
    reservation = await usageLedger.reserveModel({
      id: randomUUID(), userId: call.userId, projectId: call.projectId, model: body.model,
      runId: call.runId ?? null, purpose: call.purpose,
      operation: call.operation, taskId: call.taskId, module: call.module,
      moduleLimit: call.purpose === "learning" ? Number(call.limits?.moduleDaily ?? config.learningDailyLimitCny ?? 0) : Number(call.limits?.moduleDaily ?? 0),
      budgetPurpose: call.purpose,
      priceVersion: REFERENCE_PRICE_LIST.version, currency: estimate.currency,
      requestFingerprint: createHash("sha256").update(encodedBody).digest("hex"),
      estimatedCost: estimate.cost,
      dailyLimit: call.limits?.daily !== undefined ? Number(call.limits.daily) : Number(config.userDailySpendLimit) || 0,
      weeklyLimit: call.limits?.weekly !== undefined ? Number(call.limits.weekly) : Number(config.userWeeklySpendLimit) || 0,
      runLimit: Number(call.limits?.run) || 0,
      now: at,
    });
  }

  let dispatched = false;
  /** The status of an answer that came back without output, 0 while none has. */
  let refusedStatus = 0;
  try {
    let response;
    try {
      call.signal?.throwIfAborted();
      dispatched = true;
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${config.deepseekApiKey}`,
          "content-type": "application/json",
        },
        body: encodedBody,
        signal: call.signal,
      });
    } catch (error) {
      const networkCode = /** @type {any} */ (error)?.cause?.code ?? /** @type {any} */ (error)?.code;
      if (!call.signal?.aborted && typeof networkCode === "string" && CONTROL_PLANE_NEVER_SENT.test(networkCode)) dispatched = false;
      throw error;
    }
    if (!response.ok) {
      refusedStatus = response.status;
      recordProviderRefusal("deepseek", response.status);
      // The provider's own status rides along: the mapped one folds every
      // server error into 502, and a caller that reports why it got no answer
      // (the routing classifier's `http_<status>`) needs the one that happened.
      // An exhausted balance is named: every call fails until it is topped up.
      throw Object.assign(response.status === 402
        ? gatewayError(mappedUpstreamStatus(402), "model_gateway_payment_required", "The model provider refused the call: its balance is exhausted (HTTP 402).")
        : gatewayError(mappedUpstreamStatus(response.status), "model_gateway_upstream_error", `The model provider returned HTTP ${response.status}.`),
      { upstreamStatus: response.status });
    }
    const payload = /** @type {any} */ (JSON.parse(await response.text()));
    if (usageLedger && reservation) {
      // The provider's own count, or nothing. A reservation settled against an
      // estimate would read in the ledger exactly like one settled against a
      // measurement, which is the distinction `markUncertain` exists to keep.
      const usage = payload?.usage;
      const completionTokens = Number(usage?.completion_tokens);
      if (Number.isFinite(completionTokens)) {
        const cacheHitTokens = Number(usage?.prompt_cache_hit_tokens) || 0;
        const cacheMissTokens = Number.isFinite(Number(usage?.prompt_cache_miss_tokens))
          ? Number(usage.prompt_cache_miss_tokens)
          : Math.max(0, (Number(usage?.prompt_tokens) || 0) - cacheHitTokens);
        const actual = priceUsage({
          resourceType: "model", model: body.model, cacheHit: cacheHitTokens,
          cacheMiss: cacheMissTokens, output: completionTokens, peak: isPeak(at),
        });
        await usageLedger.settleModel(call.userId, reservation.id, {
          usage: { cacheHitTokens, cacheMissTokens, completionTokens },
          actualCost: actual.cost, priced: actual.priced,
          providerRequestId: payload?.id == null ? null : String(payload.id).slice(0, 512),
          observedModel: typeof payload?.model === "string" ? payload.model.slice(0, 160) : null,
        });
      } else {
        await usageLedger.markUncertain(call.userId, reservation.id, "response_usage_missing", {});
      }
      reservation = null;
    }
    return payload;
  } finally {
    // Still held means the call did not reach a settled end. Refused outright
    // (a 402 from a spent balance, a 429, a 400) or never dispatched is a
    // release; dispatched and then lost is uncertain — the provider may have
    // billed it. Quietly dropping either would leave a reservation counting
    // against the account's cap until the sweep expires it. An error answered
    // before any output (a 5xx) produced none, so it is bounded by its prompt;
    // an answer lost on the way in may have been generated whole, so it keeps
    // its reservation (`uncertainCallCost`).
    if (usageLedger && reservation) {
      try {
        await closeUnsettledReservation(usageLedger, call.userId, reservation.id, {
          dispatched, status: refusedStatus,
          estimatedCost: refusedStatus ? uncertainCallCost(estimate, body.model, at, 0) : null,
        });
      } catch {
        process.stderr.write("usage ledger terminal transition failed; reservation requires reconciliation\n");
      }
    }
  }
}

export const MODEL_GATEWAY_PATH = gatewayPath;
/** The kernel's Messages route (DSH 0.1.7 and later). */
export const MODEL_GATEWAY_MESSAGES_PATH = messagesGatewayPath;
/** The Files API prefix the kernel tries before sending images inline; always refused. */
export const MODEL_GATEWAY_FILES_PREFIX = filesGatewayPrefix;

/**
 * Whether a request path is the model gateway's: either route, or the refused
 * Files prefix — which must reach the gateway to be refused by name rather
 * than fall through to the page server.
 * @param {string} pathname @returns {boolean}
 */
export function isModelGatewayPath(pathname) {
  return pathname === gatewayPath || pathname === messagesGatewayPath
    || pathname === filesGatewayPrefix || pathname.startsWith(`${filesGatewayPrefix}/`);
}
