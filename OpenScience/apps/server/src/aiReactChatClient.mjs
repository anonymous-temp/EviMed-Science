import { plaintextAllowedHost } from "./socialCrawlClient.mjs";

/** @typedef {{refId:string,num:number,type:string,fields:Record<string,unknown>}} AiReactReference */
/** @typedef {{type:"session",sessionId:string}|{type:"progress",text:string}|{type:"text",text:string,section?:string}|{type:"references",references:AiReactReference[]}|{type:"done"}} AiReactEvent */

// References can include source excerpts. Bound individual events as well as the complete turn.
const MAX_EVENT_CHARS = 4 * 1024 * 1024;
const MAX_STREAM_BYTES = 32 * 1024 * 1024;

class AiReactChatError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function invalidStream() {
  return new AiReactChatError("ai_react_invalid_stream", "The evidence service returned an invalid event stream.");
}

function trustedEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    if (url.username || url.password || url.hash || url.search) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && plaintextAllowedHost(url.hostname))) return url.href;
  } catch { /* An unconfigured optional integration is reported when called. */ }
  return null;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException("The evidence request was cancelled.", "AbortError");
}

async function* readEvents(body, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffered = "";
  let endedWithCR = false;
  let received = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      throwIfAborted(signal);
      if (done) {
        try { decoder.decode(); } catch { throw invalidStream(); }
        break;
      }
      received += value.byteLength;
      if (received > MAX_STREAM_BYTES) throw invalidStream();
      let text;
      try { text = decoder.decode(value, { stream: true }); } catch { throw invalidStream(); }
      if (!text) continue;
      if (endedWithCR && text.startsWith("\n")) text = text.slice(1);
      endedWithCR = text.endsWith("\r");
      let searchFrom = Math.max(0, buffered.length - 1);
      buffered += text.replace(/\r\n?/g, "\n");
      let boundary;
      while ((boundary = buffered.indexOf("\n\n", searchFrom)) !== -1) {
        if (boundary > MAX_EVENT_CHARS) throw invalidStream();
        const lines = buffered.slice(0, boundary).split("\n");
        buffered = buffered.slice(boundary + 2);
        searchFrom = 0;
        const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, "")).join("\n");
        if (lines.some(line => /^event:\s*error\s*$/.test(line))) {
          throw new AiReactChatError("ai_react_generation_failed", "The evidence service could not complete the answer.");
        }
        if (data) yield data;
      }
      if (buffered.length > MAX_EVENT_CHARS) throw invalidStream();
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

/** Stream one authenticated, non-retried POST to the operator-configured evidence service.
 * @param {{endpoint?:string, apiKey?:string, fetchImpl?:typeof fetch}} options
 */
export function createAiReactChatClient({ endpoint = "", apiKey = "", fetchImpl = fetch } = {}) {
  const url = trustedEndpoint(endpoint);
  const key = apiKey?.trim();
  return {
    /** sessionId is minted by the control plane. Omit userId on standalone research queries.
     * @param {{message:string, sessionId:string, userId?:string, signal?:AbortSignal}} input
     * @returns {AsyncGenerator<AiReactEvent>}
     */
    async *streamTurn({ message, sessionId, userId, signal }) {
      throwIfAborted(signal);
      if (!url || !key || /[\r\n]/.test(key)) {
        throw new AiReactChatError("ai_react_unconfigured", "The evidence service is not configured.", 503);
      }
      if (typeof message !== "string" || !message.trim() || typeof sessionId !== "string" || !sessionId.trim()
          || (userId != null && (typeof userId !== "string" || !userId.trim()))) {
        throw new AiReactChatError("ai_react_invalid_input", "The evidence question or identity is invalid.", 400);
      }
      let sawSession = false;
      let sawText = false;
      let sawStop = false;
      try {
        const response = await fetchImpl(url, {
          method: "POST", redirect: "error", credentials: "omit", signal,
          headers: { authorization: `Bearer ${key}`, accept: "text/event-stream", "content-type": "application/json" },
          body: JSON.stringify({ message, sessionId, ...(userId ? { userId } : {}) }),
        });
        const mediaType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
        if (response.status !== 200 || mediaType !== "text/event-stream" || !response.body) {
          await response.body?.cancel().catch(() => {});
          if ([401, 403].includes(response.status)) {
            throw new AiReactChatError("ai_react_credential_rejected", "The evidence service rejected its service credential.");
          }
          if (response.status === 429) throw new AiReactChatError("ai_react_rate_limited", "The evidence service is busy.", 429);
          if (response.status === 200) throw invalidStream();
          throw new AiReactChatError("ai_react_unavailable", "The evidence service is unavailable.");
        }
        for await (const data of readEvents(response.body, signal)) {
          if (data === "[DONE]") {
            if (!sawStop || !sawText) throw invalidStream();
            yield { type: "done" };
            return;
          }
          let frame;
          try { frame = JSON.parse(data); } catch { throw invalidStream(); }
          if (frame?.id !== sessionId || frame.object !== "chat.completion.chunk") throw invalidStream();
          const choice = frame.choices?.[0];
          if (!choice?.delta || typeof choice.delta !== "object" || Array.isArray(choice.delta)) throw invalidStream();
          if (frame.error || ["partial", "failed"].includes(frame.answer_status) || choice.finish_reason === "error") {
            throw frame.answer_status === "partial"
              ? new AiReactChatError("ai_react_generation_partial", "The evidence service returned an incomplete answer.")
              : new AiReactChatError("ai_react_generation_failed", "The evidence service could not complete the answer.");
          }
          if (!sawSession) {
            sawSession = true;
            yield { type: "session", sessionId };
          }
          if (frame.keepalive === true) continue;
          if (sawStop) throw invalidStream();
          const delta = choice.delta;
          if (delta.content != null) {
            if (delta.role !== "assistant" || typeof delta.content !== "string") throw invalidStream();
            if (delta.content) {
              if (delta.content.trim()) sawText = true;
              const section = delta.content_section;
              yield { type: "text", text: delta.content, ...(["summary", "detail"].includes(section) ? { section } : {}) };
            }
          }
          if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
            yield { type: "progress", text: delta.reasoning_content };
          }
          if (frame.references != null) {
            if (!Array.isArray(frame.references) || frame.references.some(ref => !ref || typeof ref.refId !== "string"
              || !Number.isInteger(ref.num) || ref.num < 1 || typeof ref.type !== "string" || !ref.fields
              || typeof ref.fields !== "object" || Array.isArray(ref.fields))) throw invalidStream();
            yield { type: "references", references: frame.references.map(({ refId, num, type, fields }) => ({ refId, num, type, fields })) };
          }
          if (choice.finish_reason != null) {
            if (choice.finish_reason !== "stop") throw invalidStream();
            sawStop = true;
          }
        }
        throw new AiReactChatError("ai_react_stream_truncated", "The evidence stream ended before completion.");
      } catch (error) {
        throwIfAborted(signal);
        if (error instanceof AiReactChatError) throw error;
        throw new AiReactChatError("ai_react_unavailable", "The connection to the evidence service failed.");
      }
    },
  };
}
