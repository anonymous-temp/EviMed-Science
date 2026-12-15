/**
 * What the model wire is held to on both sides of the gateway (2026-12-11): the provider retry policy the runtime's
 * profile writes, the gateway's own size refusal, and the native update modes and Messages shapes of the pinned DeepSeek
 * adapter. Objects, not the numeric algorithm constants of `constants.mjs`, so they live in their own module.
 *
 * @module modelWire
 */

/**
 * The model provider's retry policy, written into the runtime's profile patch.
 *
 * A provider's `retryPolicy` replaces the kernel adapter's default list rather
 * than extending it, so it is written whole: the kernel's defaults (5 retries,
 * 0.5-10 s backoff, 10% jitter; EMPTY_RESPONSE, INVALID_TOOL_ARGUMENTS, RATE_LIMIT, SERVER, TIMEOUT,
 * TRANSPORT) plus two transient failures the defaults leave out:
 * MALFORMED_RESPONSE (production 2026-09-28: a tool call whose arguments did
 * not parse ended an MR run's turn) and STREAM_CLOSED (the adapter raises it
 * when a stream ends before its final event; the model gateway is one more hop
 * where a connection can drop, and a second sample of the same request is what
 * recovers it). `@evimed/harness-port`'s tests hold the list to a superset of
 * the installed kernel's own defaults, so a code the kernel adds at a pin bump
 * cannot silently fall out of ours.
 */
/**
 * How the model gateway words its own refusal of an oversized request body. The kernel's model adapter classifies a
 * refusal by its type, code and message, and this wording is what makes it read as a context window exceeded, so the
 * kernel condenses the conversation and sends again instead of ending the turn; `@evimed/harness-port`'s tests hold it
 * to the installed kernel's own classifier.
 */
export const MODEL_GATEWAY_OVERSIZE_REFUSAL = Object.freeze({
  type: 'invalid_request_error',
  code: 'model_gateway_body_too_large',
  message: "The request is too large for the model's context window: it passes the platform's request size limit.",
})

/**
 * The native update modes the pinned kernel's DeepSeek adapter declares for a model in its own default catalogue
 * (`@deepseek-ai/dsh-llm-deepseek` DEFAULT_MODELS, 0.2.2-rc.1).
 *
 * The runtime's generated profile replaces that catalogue with one entry, so whatever the entry leaves out the model
 * loses — the class of loss that took image input on 2026-09-22. `systemPromptUpdate: in-history` lets a system prompt
 * that changed mid-conversation be appended after the history instead of rewriting the first message (the provider's
 * prefix cache survives a refreshed method or guidance); `toolUpdate: addition-only` lets a tool join a conversation
 * that has started (the kernel declares it deferred and announces it in-history) instead of the whole tool list being
 * re-sent. Verified against DeepSeek's Messages API on 2026-12-11 before it was switched on (a mid-history system
 * message and a `tool_addition` block with the tool-changes beta: HTTP 200, the update obeyed). The image build boots
 * the kernel with the same entry, which refuses a mode its schema does not know.
 */
export const DEEPSEEK_MODEL_NATIVE_UPDATES = Object.freeze({
  'deepseek-flash': Object.freeze({ systemPromptUpdate: 'in-history', toolUpdate: 'addition-only' }),
})

/**
 * What the pinned kernel's DeepSeek adapter writes on the Messages route beyond the plain conversation (`serialize`,
 * `@deepseek-ai/dsh-llm-deepseek` 0.2.2-rc.1), recorded so the model gateway admits exactly that and nothing else: the
 * roles of the messages, the content blocks a system update carries, and the beta values of the `anthropic-beta`
 * header. Re-recorded at every kernel pin move; the gateway's allowlists are read from here.
 */
export const DEEPSEEK_MESSAGES_NATIVE_SHAPES = Object.freeze({
  roles: Object.freeze(['user', 'assistant', 'system']),
  systemUpdateBlockTypes: Object.freeze(['text', 'tool_addition', 'tool_removal']),
  betas: Object.freeze(['mid-conversation-tool-changes-2026-07-01']),
})

export const MODEL_RETRY_POLICY = Object.freeze({
  maxRetries: 5,
  retryableCodes: Object.freeze(['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'MALFORMED_RESPONSE', 'STREAM_CLOSED']),
  backoff: Object.freeze({ initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 }),
})
