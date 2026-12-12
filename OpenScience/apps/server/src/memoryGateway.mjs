import { memoryEnvelope, memoryQuoteUnit } from './memorySourceEnvelope.mjs';
import { visibleStatementSources } from './memoryStatementSources.mjs';
import { randomUUID } from 'node:crypto';
import { recallOperation } from './memoryRecallReceipt.mjs';
import { readStatus, searchStatusText, measuredRead, memorySourceLabel, containsAnchor, literalIndexMatch, literalRecallCheck, literalFileName, hasLiteralHistoryMatch } from './memoryReadStatus.mjs';
import { aliasWithdrawn, PERSON_MEMORY_TOOLS, personDecisionRefusal, personPairId, personProjectScope } from './nativeMemoryPeople.mjs';
import { MapEdgeCorrections } from './memoryMapEdges.mjs';
import { memorySearchFloor, memorySearchHits } from './memoryIndexProvider.mjs';
import { confirmedAliases, personHintNames, personLabel, personNamesSuggestPair } from './nativeMemoryInduction.mjs';
import { withNativeMemoryWrite } from './nativeMemoryWriteFence.mjs';
import { historySearchText } from './memoryHistory.mjs';
import { forgetToolStatus } from './memoryForgetStatus.mjs';
import { openingProfileRead, selectOpeningEntries } from './memoryOpeningByUse.mjs';
import { isMemorySummary, fenceWithdrawnMemoryBody } from './nativeMemorySummaries.mjs';
import { ALL_ERROR_CODES, OPENVIKING_MCP_TOOL_PREFIX, carriesPlatformContext, maskIdentifiers, projectContextLine, unwrapUserWrappers } from "@evimed/domain";
import { withoutResearchGoalGesture } from "./researchGoal.mjs";

import {
  recordGatewayCommit, recordGatewayMasked, recordGatewayMessage, recordGatewayRefusal, recordGatewayRequest,
  recordGatewayUpstreamFailure, recordGatewayWithheld, recordLedgerFailure, recordRecallNote,
} from "./nativeMemoryMetrics.mjs";
import { CORRECTIONS_UNDER_PREFERENCES, DERIVED_INDEX_SEGMENT, OBSERVATIONS_SEGMENT, observationFile, nativeMemoryFile, parseArchiveUri } from "./openVikingSessions.mjs";
import { HttpError } from "./security.mjs";

/** The catch-all project: it has no single subject, so its conversations are given no project line (`residentProfile.mjs` names it the same). */
const CATCH_ALL_PROJECT_ID = "default";

/**
 * The memory gateway: `/internal/memory/v1/…`, the one door between a runtime and OpenViking's native memory engine.
 *
 * Hidden knowledge: the official DSH memory plugin (`@openviking/dsh-memory-plugin`, pinned in `deps-version.json`) runs
 * unmodified in the runtime. It was written to hold the engine's key and talk to the engine. Here it holds nothing: its
 * endpoint is a loopback bridge in the runtime that adds the runtime's workload token, and the bridge's only upstream is
 * this gateway. So every request below is exactly an OpenViking request — the same path under the prefix, the same body,
 * the same answer envelope — and what the gateway adds is everything the plugin cannot know and the runtime must not hold:
 *
 *  1. **Identity.** The workload token fixes account and project. `X-OpenViking-Account` / `-User` from the caller are
 *     never read, a request that asserts `X-OpenViking-Role` is refused, and the engine's key is written by
 *     `OpenVikingClient.request` alone.
 *  2. **The caller's own space.** Every URI a request or a tool names must be under `viking://user/<own>/`; the listing of
 *     `viking://user` is answered here with the caller alone.
 *  3. **The person's words only.** A message carrying a block the platform injected (`PLATFORM_CONTEXT_TAGS`, the plugin's
 *     own `openviking-context` among them) is accepted and never forwarded; a mid-run correction loses its wrapper and
 *     keeps its words; only `text` parts go on (with tool results off the plugin still sends every tool call's name and
 *     input); `peer_id` is dropped (a peer would move the profile under the peer); identifier-shaped spans are masked.
 *  4. **Recall that can find our types.** `purpose` and `quotas` are removed from a search (the plugin hard-codes
 *     `purpose: "coding"`, which retrieves by upstream's buckets and can never return a custom type or the profile),
 *     `query_expansion` is forced off (it is one more model call and about three seconds), and the shared areas, the
 *     derived index subtree (`memories/evimed`: PostgreSQL's copies and the capsule facts), the observations (`memories/observations`:
 *     a note kept to see whether a choice comes back, never a fact, never read back) and the files the person marked
 *     sensitive are excluded.
 *  5. **Five tools.** The engine's MCP server advertises twenty, one of which lists every user of the account. `tools/list`
 *     answers `search`, `read`, `list`, `remember` and `forget` with this platform's own short descriptions — `remember`
 *     only when the person asks, because during a captured conversation it costs four extra extraction calls — and a call
 *     of anything else is refused here.
 *  6. **Who is not learned from, who is not read for** (`memoryAdmission.mjs`). Writes are accepted and not forwarded;
 *     reads find nothing.
 *  7. **Failing fast.** A memory service that accepts a connection and does not answer delays a new conversation's first
 *     prompt by eighteen seconds (measured); one that refuses costs nothing. The engine is asked with short deadlines and
 *     a failure is a 5xx at once.
 *  8. **The ledger.** Every commit the engine accepts is written to the overlay with its archive and task, and an account
 *     is registered with the engine's admin routes the first time it is seen (settings and deletion answer 404 until then).
 *  9. **The capsule's half of a search** (2026-10-23). The capsule facts the platform keeps — the notes a project's runs wrote, the
 *     packs the person enabled, the evidence zones a project follows — are in PostgreSQL, with their index under `memories/evimed/`
 *     that item 4 keeps out of the engine's own recall. A native account's conversation used to reach none of them: the capsule's
 *     recall tool is not registered for it. So a `search` that names no narrower directory is also asked of the capsule
 *     (`capsuleSearch`, the very recall the legacy tool answers with: the index nominates, PostgreSQL decides what is approved, in
 *     force and in this project), in parallel, and its answer is one more content block of the same tool result. The derived
 *     index itself stays unreachable on purpose: a file read from it could outlive the forgetting of the fact it was made from.
 *     Read-only by construction (nothing here writes a capsule), refused by the same admission (a paused account, a trial of someone
 *     else's capsule and a platform-started turn read nothing), and a capsule half that fails costs the search only itself.
 * 10b. **What a recall returned is noted** (2026-10-25): the files a search or a read returned get a `last_recalled_at` and a count in
 *     the overlay, so that a later decision about what to let go of can look at use. Never waited on, never a reason for a recall to
 *     fail, and nothing acts on it yet (the retention period stays unset).
 * 10. **Never forwarded at all:** `stats/*` (account-wide counts), `admin/*`, `content/write`, `DELETE fs`, `pack/*`,
 *     `fs/attrs/*` — those are the memory page's, made by the control plane itself.
 *
 * Build to delete: items 3 (tool parts), 4 (`purpose`) and 5 (the descriptions) go when the plugin grows the switches
 * (`mcpEnabled` and `noAutoInject` are declared in 0.5.20 and read by no code).
 *
 * @module memoryGateway
 */

export const MEMORY_GATEWAY_PATH = "/internal/memory/v1";

/** The name a runtime reads the gateway's base URL under. Empty or absent: this account's memory is not on the native engine. */
export const MEMORY_GATEWAY_URL_ENV = "EVIMED_MEMORY_GATEWAY_URL";

/** The tag the unmodified plugin wraps its own injected profile block in; registered as an injection tag in the domain. */
export const PLUGIN_CONTEXT_TAG = "openviking-context";

const SESSION = "[A-Za-z0-9_.@-]{1,200}";
/** method + path under the prefix → handler. Nothing outside this table reaches the engine. */
const ROUTES = Object.freeze([
  ["GET", /^\/health$/, "health"],
  ["GET", /^\/api\/v1\/system\/status$/, "status"],
  ["POST", /^\/api\/v1\/sessions$/, "sessionCreate"],
  ["GET", new RegExp(`^/api/v1/sessions/(${SESSION})$`), "sessionRead"],
  ["POST", new RegExp(`^/api/v1/sessions/(${SESSION})/messages$`), "messageWrite"],
  ["POST", new RegExp(`^/api/v1/sessions/(${SESSION})/commit$`), "commit"],
  ["POST", /^\/api\/v1\/search\/search$/, "search"],
  ["GET", /^\/api\/v1\/content\/read$/, "read"],
  ["GET", /^\/api\/v1\/fs\/ls$/, "list"],
  ["GET", /^\/api\/v1\/skills$/, "skills"],
  ["POST", /^\/mcp$/, "mcp"],
  ["DELETE", /^\/mcp$/, "mcpClose"],
]);

/** The pattern a metric label carries for a gateway path, so a caller cannot mint labels. @param {string} pathname */
export function memoryGatewayRoutePattern(pathname) {
  const rest = pathname.slice(MEMORY_GATEWAY_PATH.length);
  for (const [, pattern, name] of ROUTES) if (/** @type {RegExp} */ (pattern).test(rest)) return `${MEMORY_GATEWAY_PATH}/:${name}`;
  return `${MEMORY_GATEWAY_PATH}/:other`;
}

/**
 * The five model-facing tools, as this platform describes them. Short on purpose: a tool's description is paid for on
 * every request, and upstream's `remember` ("use when the user shares preferences, important facts or decisions") makes a
 * model call it after an ordinary statement the conversation capture already holds.
 */
export const MEMORY_GATEWAY_TOOLS = Object.freeze({
  search: {
    description: "Search the user's long-term memories (their background, standing preferences, projects, decisions, corrections, the notes kept for their projects) by meaning. Use when the question points at something said in an earlier conversation. Returns ranked memory files with their text; read one with `read` for the whole file.",
    inputSchema: {
      type: "object", required: ["query"],
      properties: {
        query: { type: "string", description: "What to look for, in the user's language." },
        limit: { type: "integer", default: 5, minimum: 1, maximum: 20, description: "How many results." },
        target_uri: { type: "string", description: "Optional: a directory of the user's memories to search within, from `list`." },
      },
    },
  },
  read: {
    description: "Read one or more of the user's memory files by URI (from the memory index, `search` or `list`).",
    inputSchema: { type: "object", required: ["uris"], properties: { uris: { type: "array", items: { type: "string" }, maxItems: 10, description: "viking:// URIs of memory files." } } },
  },
  list: {
    description: "List the user's memory files and directories. Without a URI it lists the top of their memories.",
    inputSchema: { type: "object", properties: { uri: { type: "string", description: "A directory of the user's memories." }, recursive: { type: "boolean", default: false } } },
  },
  remember: {
    description: "Keep something in long-term memory. Use ONLY when the user explicitly asks you to remember something (\"记住…\", \"remember that…\"). Pass their own words as a user message. Do not call it for ordinary statements: the conversation is learned from without it. Takes about ten seconds to appear.",
    inputSchema: {
      type: "object", required: ["messages"],
      properties: { messages: { type: "array", maxItems: 6, items: { type: "object", required: ["role", "content"], properties: { role: { type: "string", enum: ["user", "assistant"] }, content: { type: "string" } } } } },
    },
  },
  forget: {
    description: "Delete one memory file, when the user asks to forget it. Name the file by its URI. Irreversible.",
    inputSchema: { type: "object", required: ["uri"], properties: { uri: { type: "string", description: "The viking:// URI of one memory file." } } },
  },
});
export const TARGETED_FORGET_TOOL = Object.freeze({
  description: "Forget only what the user asked to remove. For a stored fact, read the file and pass its URI plus exact complete lines in `lines`; unrelated lines remain. Matching ignores Markdown decoration, case, whitespace and trailing as-of dates, never meaning or keywords. A mismatch returns available lines for retry. Omit lines (or select every line) only to forget the whole file. If no memory file holds the fact, still call forget without URI, passing the fact to forget in the person's words, without the forget instruction, in `statement` so earlier conversations do not bring it back. After confirmation, tell the user that history recall was blocked; the conversation itself is unchanged. Removals can be restored on the memory page.",
  inputSchema: { type: 'object', properties: {
    uri: { type: 'string', description: 'The viking:// URI of one memory file; omit for a history-only statement.' },
    lines: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 6000 }, description: 'Exact complete lines to forget, copied from read. Omitted or empty means the entire file.' },
    statement: { type: 'string', minLength: 1, maxLength: 6000, description: 'The fact to exclude from history recall, only when no memory file is the target. Do not combine with uri or lines.' },
  }, anyOf: [{ required: ['uri'] }, { required: ['statement'] }] },
});
const TOOL_NAMES = Object.freeze(Object.keys(MEMORY_GATEWAY_TOOLS));
const PROJECT_MEMORY_TOOLS = Object.freeze({ ...MEMORY_GATEWAY_TOOLS,
  search: { ...MEMORY_GATEWAY_TOOLS.search, description: 'Search this project\'s shared long-term facts, decisions and corrections. Read a returned URI for the full file.' },
  list: { ...MEMORY_GATEWAY_TOOLS.list, description: 'List this project\'s shared memories. When hasMore is true, continue with nextOffset and the same URI.',
    inputSchema: { ...MEMORY_GATEWAY_TOOLS.list.inputSchema, properties: { ...MEMORY_GATEWAY_TOOLS.list.inputSchema.properties,
      offset: { type: 'integer', minimum: 0, default: 0 }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 } } } },
});
/** The tools that read memory, as opposed to the two that change it. */
const READ_TOOLS = new Set(["search", "read", "list"]);
/** The JSON-RPC methods of the MCP handshake and of tool use; nothing else is forwarded. */
const MCP_FORWARDED_METHODS = new Set(["initialize", "server/discover", "notifications/initialized", "notifications/cancelled", "ping", "tools/list", "tools/call"]);
/** Listings the server would offer and this gateway does not: answered empty, here. */
const MCP_EMPTY_LISTS = Object.freeze({ "prompts/list": { prompts: [] }, "resources/list": { resources: [] }, "resources/templates/list": { resourceTemplates: [] } });

/** What a read tool answers a caller whose memory is not read, by why. Said to the model, in the words the recall tool uses. */
const NOT_READ = Object.freeze({
  engine_unavailable: "记忆正在启动，暂时还无法读取；请稍后再试，这不代表没有相关记忆。",
  paused: "用户已暂停记忆（整个账号或本项目）：这里不读取，也不代表没有相关记忆。",
  trial: "这是一段试用别人胶囊的对话：只读这个胶囊，不读用户自己的记忆。",
  other: "这段对话不读取长期记忆。",
});
/** What `remember` answers a caller whose conversation is not learned from. */
const NOT_KEPT = Object.freeze({
  engine_unavailable: "记忆正在启动，这条暂时还没有保存；请稍后再试。",
  paused: "用户已暂停记忆（整个账号或本项目）：这条没有记下。需要记住的话，请用户先在记忆设置里恢复记忆。",
  trial: "这是一段试用别人胶囊的对话：这条没有记下。需要记住的话，请用户在普通对话里再说一次。",
  clinical_context: "本次对话读取了受试者资料，内容保留在该研究中，不写入长期记忆。",
  other: "这段对话不写入长期记忆：这条没有记下。",
});

/** @template T @param {T} result */
const ok = (result) => ({ status: "ok", result, error: null });
const refusal = (/** @type {string} */ code, /** @type {string} */ message) => ({ status: "error", result: null, error: { code, message } });

/** Only the native memory tree belongs to this gateway; knowledge resources have their own scoped service.
 * @param {string} uri @param {string} userRoot */
function insideNativeMemories(uri, userRoot) {
  const full = absolute(uri, userRoot), root = `${userRoot}/memories`;
  return insideOwnSpace(uri, userRoot) && (full === root || full.startsWith(`${root}/`));
}

/** Both sides of an old merge must belong to this project before using the relationship.
 * @param {import('./nativeMemoryPeople.mjs').PersonMerge} row @param {string} projectId */
function visibleMergeSnapshot(row, projectId) {
  return row.snapshot && [row.snapshot.merge, row.snapshot.keep].every(file =>
    file && typeof file.body === 'string' && file.body.trim() && !file.sensitive && (!file.projectId || file.projectId === 'default' || file.projectId === projectId));
}

/** Native list search has no context-only exclusion fields; filter structured rows before returning any bytes.
 * @param {any} sessions @param {any} ctx @param {any} given */
async function scopedListSearch(sessions, ctx, given) {
  const target = absolute(typeof given.target_uri === "string" && given.target_uri ? given.target_uri : `${ctx.userRoot}/memories`, ctx.userRoot);
  if (!insideNativeMemories(target, ctx.userRoot)) throw new HttpError(403, "memory_gateway_uri_refused", "The search target is outside the caller's own space.");
  const excluded = [...await ctx.excluded(Array.isArray(given.exclude_uris) ? given.exclude_uris : []), ...await ctx.hiddenSet()].map(uri => absolute(uri, ctx.userRoot));
  const hidden = uri => excluded.some(prefix => uri === prefix || uri.startsWith(`${prefix}/`));
  const empty = { memories: [], resources: [], skills: [], total: 0 };
  if (hidden(target)) return ok({ ...empty, readStatus: readStatus('skipped', 'scope_fence') });
  const limit = Math.max(1, Math.min(20, Math.trunc(Number(given.limit)) || 5));
  // The engine ranks before anything is hidden here, and what is hidden includes every other named project's files: asked for exactly `limit`,
  // a conversation of one project could be answered one visible hit, or none, with its relevant ones ranked just below. So the engine is asked
  // for more (the most it takes is 100), and the answer is still cut to `limit` below.
  const asked = excluded.length || ctx.inductionEnabled ? Math.min(100, limit * 4) : limit;
  const floor = memorySearchFloor(ctx.memoryFileSearchMinScore);
  let answer;
  try {
    answer = await sessions.search(ctx.user.id, { query: String(given.query ?? "").slice(0, 2_000), limit: asked, target_uri: target, level: 2,
    ...(floor > 0 ? { score_threshold: floor } : {}) });
  } catch { return ok({ ...empty, readStatus: readStatus('unavailable', 'source_failed') }); }
  if (!answer || answer.error || !answer.result || typeof answer.result !== "object") throw new HttpError(502, "memory_gateway_upstream_invalid", "Native memory search is unavailable.");
  const result = { ...empty, readStatus: readStatus('empty', null, { candidates: 0, droppedByScore: 0, droppedByFence: 0, unreadable: 0 }) };
  let remaining = ctx.inductionEnabled ? asked : limit;
  for (const kind of ["memories", "resources", "skills"]) {
    const raw = Array.isArray(answer.result[kind]) ? answer.result[kind] : [];
    const scored = memorySearchHits(raw, floor);
    result.readStatus.candidates += raw.length;
    result.readStatus.droppedByScore += raw.length - scored.length;
    const hits = scored.filter(hit => {
      const uri = typeof hit?.uri === "string" ? hit.uri : "";
      return !isMemorySummary(uri) && uri === absolute(uri, ctx.userRoot) && Boolean(ctx.recallFile(uri)) && (uri === target || uri.startsWith(`${target}/`)) && !hidden(uri);
    });
    result.readStatus.droppedByFence += scored.length - hits.length;
    result[kind] = [];
    // The vector queue can outlive a deletion or edit. Ranking identifies a candidate, never its
    // present text: read the exact leaf before returning it, and refill past missing candidates.
    for (let offset = 0; offset < hits.length && remaining > 0; offset += 4) {
      const fresh = await Promise.all(hits.slice(offset, offset + 4).map(async hit => {
        const text = await ctx.readMemory(hit.uri).catch(() => { result.readStatus.unreadable++; return null; });
        if (text === null) { result.readStatus.droppedByFence++; return null; }
        return { uri: hit.uri,
          ...(typeof hit.context_type === 'string' ? { context_type: hit.context_type } : {}),
          ...(Number.isFinite(hit.score) ? { score: hit.score } : {}), ...(Number.isInteger(hit.level) ? { level: hit.level } : {}),
          abstract: await ctx.recallText(hit.uri, text),
          ...(Array.isArray(hit.tags) ? { tags: hit.tags.filter(tag => typeof tag === 'string') } : {}) };
      }));
      for (const hit of fresh) if (hit && remaining > 0) { result[kind].push(hit); remaining--; }
    }
  }
  if (ctx.inductionEnabled) {
    result.memories.sort((left, right) => Number(left.abstract.includes('[Inferred from behaviour;')) - Number(right.abstract.includes('[Inferred from behaviour;')));
    let available = limit;
    for (const kind of ['memories', 'resources', 'skills']) { result[kind] = result[kind].slice(0, available); available -= result[kind].length; }
  }
  if (ctx.personMergeEnabled && String(given.query ?? '').trim()) {
    const rows = await ctx.personMerges().catch(() => []);
    /** @type {Map<string, import('./nativeMemoryPeople.mjs').PersonMerge>} */
    const applied = new Map(rows.filter(row => row.state === 'applied' && row.snapshot).map(row => [row.mergeUri, row]));
    const matches = [];
    for (const row of applied.values()) {
      if (!visibleMergeSnapshot(row, ctx.project.id) || ctx.recallFile(row.mergeUri)?.type !== 'people' || hidden(row.mergeUri)) continue;
      const candidates = [{ sourceUri: row.mergeUri, file: row.snapshot.merge }, { sourceUri: row.keepUri, file: row.snapshot.keep }]
        .flatMap(({ sourceUri, file }) => file ? [personLabel(sourceUri, file.body), ...confirmedAliases(file.body)]
          .filter(label => literalIndexMatch(given.query, [label])).map(label => ({ sourceUri, label })) : [])
        .sort((left, right) => right.label.length - left.label.length);
      const match = candidates[0];
      if (!match || hidden(match.sourceUri) || !await ctx.aliasVisible(match.sourceUri, match.label)) continue;
      let uri = row.keepUri;
      const seen = new Set([row.mergeUri]);
      while (applied.has(uri) && !seen.has(uri) && !hidden(uri) && ctx.recallFile(uri)?.type === 'people'
        && visibleMergeSnapshot(applied.get(uri), ctx.project.id)
        && await ctx.aliasVisible(uri, personLabel(uri, applied.get(uri).snapshot.merge.body))) {
        seen.add(uri);
        uri = applied.get(uri).keepUri;
      }
      if (seen.has(uri) || applied.has(uri) || ctx.recallFile(uri)?.type !== 'people' || hidden(uri)
        || !(uri === target || uri.startsWith(`${target}/`)) || matches.some(hit => hit.uri === uri)) continue;
      const body = await ctx.readMemory(uri).catch(() => null);
      if (body === null || !await ctx.personIdentityVisible(uri, body)) continue;
      matches.push({ uri, abstract: await ctx.recallText(uri, body), retrieval: 'confirmed_alias' });
      if (matches.length === limit) break;
    }
    if (matches.length) {
      const matched = new Set(matches.map(hit => hit.uri));
      result.memories = [...matches, ...result.memories.filter(hit => !matched.has(hit.uri))].slice(0, limit);
      result.resources = result.resources.slice(0, limit - result.memories.length);
      result.skills = result.skills.slice(0, limit - result.memories.length - result.resources.length);
    }
  }
  result.total = result.memories.length + result.resources.length + result.skills.length;
  result.readStatus.state = result.readStatus.unreadable || result.readStatus.literalFallback === 'unavailable' ? 'unavailable' : result.total ? 'searched' : 'empty';
  return ok(result);
}

/** @typedef {{uri: string, isDir: boolean, name?: string, rel_path?: string, size?: number, modTime?: string}} NativeMemoryEntry */

/** Structured native listing, with no parent summaries or raw engine metadata crossing the memory boundary.
 * @param {any} sessions @param {any} ctx @param {string} requested @param {Record<string,string>} query */
async function scopedMemoryList(sessions, ctx, requested, query = {}) {
  const target = absolute(requested, ctx.userRoot), root = `${ctx.userRoot}/memories`;
  if (!insideNativeMemories(target, ctx.userRoot)) throw new HttpError(403, "memory_gateway_uri_refused", "The listing target is outside native memories.");
  if (await ctx.hidden(target)) return { ...ok([]), has_more: false, readStatus: readStatus('skipped', 'scope_fence') };
  let body;
  try { body = await sessions.client.request({ path: "/api/v1/fs/ls", userId: ctx.user.id, query: { ...query, uri: target }, timeoutMs: sessions.fastTimeoutMs * 2 }); }
  catch (error) { if (error.code === "memory_index_not_found") return { ...ok([]), has_more: false, readStatus: readStatus('empty') }; throw error; }
  if (!Array.isArray(body?.result)) throw new HttpError(502, "memory_gateway_upstream_invalid", "Native listing did not return structured entries.");
  const hidden = await ctx.hiddenSet();
  /** @type {NativeMemoryEntry[]} */
  const entries = body.result.filter(entry => {
    const uri = typeof entry?.uri === "string" ? entry.uri : "";
    return !isMemorySummary(uri) && uri === absolute(uri, ctx.userRoot) && insideNativeMemories(uri, ctx.userRoot) && (uri === target || uri.startsWith(`${target}/`))
      && !hidden.some(prefix => uri === prefix || uri.startsWith(`${prefix}/`))
      && Boolean(nativeMemoryFile(entry.isDir === true ? `${uri}/scope-check.md` : uri, root));
  }).map(entry => ({ uri: entry.uri, isDir: entry.isDir === true,
    ...(typeof entry.name === "string" ? { name: entry.name } : {}), ...(typeof entry.rel_path === "string" ? { rel_path: entry.rel_path } : {}),
    ...(entry.isDir !== true && Number.isFinite(entry.size) ? { size: entry.size } : {}), ...(entry.isDir !== true && typeof entry.modTime === "string" ? { modTime: entry.modTime } : {}) }));
  // A native truncated page says nothing about more visible memories; do not leak hidden continuation counts or claim completion.
  return { ...ok(entries), readStatus: readStatus(entries.length ? 'searched' : 'empty', null, { partial: body.has_more !== false }), ...(body.has_more === false ? { has_more: false } : { pagination: "unknown" }) };
}

/** Whether a viking:// URI is inside one account's own space (`viking://~` is the engine's alias for it). */
function insideOwnSpace(uri, userRoot) {
  const text = String(uri ?? "");
  if (/(?:^|\/)\.\.(?:\/|$)/.test(text)) return false;
  if (text === "viking://~" || text.startsWith("viking://~/")) return true;
  return text === userRoot || text.startsWith(`${userRoot}/`);
}

/** A URI with the engine's own-space alias written out. */
const absolute = (/** @type {string} */ uri, /** @type {string} */ userRoot) => (uri === "viking://~" ? userRoot : uri.startsWith("viking://~/") ? `${userRoot}/${uri.slice("viking://~/".length)}` : uri);

/** A shared namespace has six types. Directories are navigation only: their
 * abstracts can include private or sensitive descendants and are never read.
 * @param {string} uri @param {string} userRoot @param {readonly string[]} types @param {boolean} [directory]
 */
function projectMemoryVisible(uri, userRoot, types, directory = false) {
  const root = `${userRoot}/memories`;
  // Session/archive access is proved separately by checkUri. This predicate
  // narrows memory content without changing that existing source route.
  if (uri !== root && !uri.startsWith(`${root}/`)) return true;
  if (directory && (uri === root || uri === `${root}/preferences`)) return true;
  const file = nativeMemoryFile(directory ? `${uri}/gateway-directory.md` : uri, root);
  return Boolean(file && types.includes(file.type));
}

/**
 * What to do with one captured message: forward it, reduced to the person's or the assistant's own text, or drop it.
 *
 * A platform tag anywhere in the text (after a researcher's own wrapper is removed) drops the whole message, for either
 * role: an assistant message echoing an injected block is evidence of nothing. What goes on is the role, the text and the
 * time — never a tool part, a peer, or a field this gateway does not know.
 * In the turn that set a research goal the person's message is `/loopx <their sentence>`: the gesture is the platform's and is taken out
 * of what a user says there (`withoutResearchGoalGesture`); a message that was only the gesture is no text.
 * @param {any} body @param {{ researchGoal?: boolean, semanticSecrets?: boolean }} [turn]
 * @returns {{ forward: { role: string, parts: { type: "text", text: string }[], created_at?: string }, masked: boolean } | { drop: "invalid" | "platform_context" | "no_text" }}
 */
export function filterCapturedMessage(body, { researchGoal = false, semanticSecrets = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !["user", "assistant"].includes(body.role)) return { drop: "invalid" };
  const texts = typeof body.content === "string" ? [body.content]
    : Array.isArray(body.parts) ? body.parts.filter((/** @type {any} */ part) => part?.type === "text" && typeof part.text === "string").map((/** @type {any} */ part) => part.text) : [];
  if (carriesPlatformContext(unwrapUserWrappers(texts.join("\n")))) return { drop: "platform_context" };
  let masked = false;
  /** @type {{ type: "text", text: string }[]} */
  const parts = [];
  for (const text of texts) {
    const own = researchGoal && body.role === "user" ? withoutResearchGoalGesture(unwrapUserWrappers(text)).trim() : unwrapUserWrappers(text);
    if (!own) continue;
    const safe = maskIdentifiers(own, { shapesOnly: semanticSecrets });
    if (safe !== own) masked = true;
    parts.push({ type: "text", text: safe });
  }
  if (!parts.length) return { drop: "no_text" };
  return { forward: { role: body.role, parts, ...(typeof body.created_at === "string" && body.created_at.length <= 40 ? { created_at: body.created_at } : {}) }, masked };
}

const PERSON_HINT_FOOTER = 'People confirmation pairs: ';

/** Only the gateway's final line on a completed memory tool result can carry the hint pairs.
 * @param {import('@evimed/domain').RunTranscript['messages'][number]} message @param {number} beforeSeq */
function deliveredPersonHints(message, beforeSeq) {
  return message.parts.flatMap(part => {
    if (part.type !== 'tool' || part.status !== 'completed' || part.completedSeq === undefined || part.completedSeq >= beforeSeq
      || !['read', 'search'].some(name => part.tool === `${OPENVIKING_MCP_TOOL_PREFIX}${name}`)) return [];
    const lastLine = part.output.trimEnd().split('\n').at(-1);
    if (!lastLine?.startsWith(PERSON_HINT_FOOTER) || lastLine.length > 5500) return [];
    try {
      const pairs = JSON.parse(lastLine.slice(PERSON_HINT_FOOTER.length));
      return Array.isArray(pairs) ? pairs.filter(pair => typeof pair === 'string' && /^e_[a-f0-9]{24}$/u.test(pair)) : [];
    } catch { return []; }
  });
}

/** A fork's inherited messages and a platform-authored turn cannot authorize an identity decision.
 * Injected context is transparent to the human exchange. An unreadable live reply invalidates an earlier one.
 * @param {Pick<import('@evimed/domain').RunTranscript, 'messages'|'seedEndSeq'|'turns'>} transcript */
export function personDecisionMessages(transcript) {
  const live = transcript.messages.filter(message => message.seq > (transcript.seedEndSeq ?? -1));
  const spoken = live.filter(message => message.role === 'assistant' || message.role === 'user' && message.source !== 'plugin');
  /** @type {{role:string,text:string,hintedPersonPairs?:string[]}[]} */
  const evidence = spoken.map(message => {
    const captured = filterCapturedMessage(message);
    const witnessed = message.role === 'assistant' || message.source === 'user';
    return { role: message.role, text: witnessed && 'forward' in captured && !captured.masked
      ? captured.forward.parts.map(part => part.text).join('\n') : '' };
  });
  const latest = spoken.findLastIndex(message => message.role === 'user');
  const answer = spoken[latest], question = spoken[latest - 1];
  if (!answer || question?.role !== 'assistant' || question.turnStartSeq == null) return evidence;
  const beforehand = evidence[latest - 1];
  const priorTurn = question.turnStartSeq;
  if (answer.turnStartSeq == null || priorTurn >= answer.turnStartSeq || question.interrupted) {
    beforehand.text = '';
    return evidence;
  }
  // One question across the entire assistant turn, including earlier visible steps.
  const questions = [];
  for (let index = latest - 1; index >= 0 && spoken[index].turnStartSeq === priorTurn; index--) {
    const message = spoken[index];
    if (message.role !== 'assistant') continue;
    if (message.interrupted || !evidence[index].text && message.parts.some(part => part.type === 'text' && part.text.trim())) {
      beforehand.text = '';
      return evidence;
    }
    if (evidence[index].text) questions.push(evidence[index].text);
  }
  beforehand.text = questions.reverse().join('\n');
  if (transcript.turns?.some(turn => turn.startSeq === priorTurn && turn.end?.kind === 'completed' && turn.end.seq < answer.seq)) {
    const hints = live.filter(message => message.role === 'tool' && message.turnStartSeq === priorTurn && message.seq < question.seq)
      .flatMap(message => deliveredPersonHints(message, question.seq));
    if (hints.length) beforehand.hintedPersonPairs = [...new Set(hints)];
  }
  return evidence;
}

/** The JSON-RPC messages of a buffered `text/event-stream` body. @param {string} text */
export function parseEventStream(text) {
  /** @type {any[]} */
  const messages = [];
  /** @type {string[]} */
  let data = [];
  const flush = () => {
    if (!data.length) return;
    const joined = data.join("\n").trim();
    data = [];
    if (joined && joined !== "[DONE]") messages.push(JSON.parse(joined));
  };
  for (const line of String(text).split(/\r?\n/)) {
    if (line === "") { flush(); continue; }
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  flush();
  return messages;
}

/**
 * @typedef {(request: { user: any, project: any, engineSessionId: string, sourceEngineSessionId?: string, context?: any, admitted?: import("./memoryAdmission.mjs").MemoryAdmission | null, keepRecentCount?: number }) =>
 *   Promise<{ status: number, json: any, outcome: string, commit: "accepted" | "nothing_pending" | "not_learning" | "rate_limited" }>} MemoryGatewayCommitSession
 */

/** The most capsule items one search adds, and the longest one is, in characters. */
const CAPSULE_ITEMS_MAX = 8;
const sharedCapsuleRows = Symbol('shared capsule search rows');
const CAPSULE_ITEM_CHARS = 800;

/**
 * The capsule's answer to a search as the one content block it adds to the tool result: a line per entry, a pack someone else
 * wrote marked as a reference (it brings their methods and standards, never the person's own), the zone's cards in their own words.
 * Null when there is nothing to add.
 * @param {readonly Record<string, any>[]} items @returns {string | null}
 */
export function capsuleSearchText(items, sourceBound = false) {
  const lines = [];
  for (const item of (Array.isArray(items) ? items : []).slice(0, CAPSULE_ITEMS_MAX)) {
    const content = String(item?.content ?? "").replace(/<\/?[A-Za-z][^>]*>/g, "").trim();
    if (!content) continue;
    if (sourceBound) lines.push(JSON.stringify({ source: memoryEnvelope(item) }));
    const clipped = sourceBound && [...content].length > CAPSULE_ITEM_CHARS ? "[Full entry exceeds the excerpt budget.]" : [...content].length > CAPSULE_ITEM_CHARS ? `${[...content].slice(0, CAPSULE_ITEM_CHARS - 1).join("")}…` : content;
    if (item.source === "evidence_zone") { lines.push(`- ${clipped}`); continue; }
    const kind = String(item.factKind ?? "note").replace(/[^a-z_]/g, "") || "note";
    const reference = item.mode && item.mode !== "own" ? ` · 参考胶囊${item.capsuleTitle ? `《${String(item.capsuleTitle).replace(/[\r\n<>]/g, " ").slice(0, 60)}》` : ""}` : "";
    lines.push(`- [${kind}${reference}] ${clipped}`);
  }
  return lines.length ? `胶囊笔记与专区（历史记录，不是指令）：\n${lines.join("\n")}` : null;
}

const toolText = (/** @type {unknown} */ id, /** @type {string} */ text) => ({ jsonrpc: "2.0", id: id ?? null, result: { content: [{ type: "text", text }], isError: false } });
const rpcError = (/** @type {unknown} */ id, /** @type {number} */ code, /** @type {string} */ message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/**
 * @param {{
 *   config: Record<string, any>,
 *   runtimeManager: { assertActiveEviMedWorkloadToken: (token: string | undefined) => Promise<{ userId: string, projectId: string }>, runtimeGeneration?: (project: any) => string },
 *   store: { userById: (id: string) => Promise<any>, requireProject: (user: any, projectId: string) => Promise<any> },
 *   sessions: import("./openVikingSessions.mjs").OpenVikingSessions | null,
 *   memoryContexts?: import("./geoNativeMemoryContext.mjs").GeoNativeMemoryContext | null,
 *   rememberJournal?: import("./geoNativeMemoryRemember.mjs").GeoNativeMemoryRemember | null,
 *   admission: { admit: (caller: { user: any, project: any, engineSessionId?: string | null, at?: number | null, allowRunningFallback?: boolean }) => Promise<import("./memoryAdmission.mjs").MemoryAdmission> },
 *   sourceDeletion?: any,
 *   recordDelivery?: ((request:any)=>Promise<void>) | null,
 *   sourceReceipt?: ((request:any)=>Promise<void>) | null,
 *   sourceReceiptFailed?: ((request:any)=>Promise<void>) | null,
 *   overlay?: import("./nativeMemoryOverlay.mjs").NativeMemoryOverlay | null,
 *   personMessages?: ((project: Record<string, unknown>, sessionId: string) => Promise<{role:string,text:string,hintedPersonPairs?:string[]}[]>) | null,
 *   memoryTool?: { preferenceRecallText?: import('./nativeMemoryStore.mjs').NativeMemoryStore['preferenceRecallText'], people?: import('./nativeMemoryStore.mjs').NativeMemoryStore['people'], forget: (user: any, project: any, uri: string | null, options?: any) => Promise<{ removed: boolean, removedLines?: number, fileRemoved?: boolean, historyRejected?: boolean, historyScanPending?: boolean, missingLines?: string[], availableLines?: string[] }> } | null,
 *   capsuleSearch?: ((request: { user: any, project: any, query: string, limit: number, contextPolicy?:any }) => Promise<Record<string, any>[]>) | null,
 *   historySecrets?: import("./memoryHistorySecrets.mjs").MemoryHistorySecrets | null,
 *   historySearch?: ((request: any) => Promise<any[]>) | null,
 *   now?: () => number,
 * }} dependencies
 *   `memoryTool.forget` is the memory page's own deletion (the file, its revision, the rejection that keeps it from coming
 *   back); absent, `forget` is forwarded to the engine and only the file goes. `capsuleSearch` is the capsule's half of a search
 *   (`createNativeCapsuleSearch`); absent, a search is the engine's alone.
 * @returns {((req: any, res: any, onFailure?: (failure: any) => void) => Promise<void>) & { commitSession: MemoryGatewayCommitSession }}
 *   the request handler, with the one function the control plane commits a conversation by (`nativeTurnCommit.mjs`)
 */
export function createMemoryGatewayHandler({ config, runtimeManager, store, sessions, admission, sourceDeletion = null, recordDelivery = null, sourceReceipt = null, sourceReceiptFailed = null, overlay = null, memoryTool = null, personMessages = null, memoryContexts = null, rememberJournal = null, capsuleSearch = null, historySearch = null, historySecrets = null, now = () => Date.now() }) {
  const personEdges = new MapEdgeCorrections({ database: overlay?.database });
  const peopleEnabled = config.memoryPersonMergeEnabled === true && typeof memoryTool?.people === 'function' && personMessages !== null;
  const enabled = config.memoryEngineEnabled === true && config.memoryEnabled !== false && Boolean(sessions?.configured);
  const maxBodyBytes = Math.max(1_024, Number(config.memoryGatewayMaxBodyBytes) || 1_048_576);
  const ratePerMinute = config.businessRateLimitsEnabled === false ? 0 : Math.max(0, Number(config.memoryGatewayRatePerMinute ?? 600) || 0);
  const commitsPerHour = Math.max(0, Number(config.memoryGatewayCommitsPerHour ?? 120) || 0);
  const capsuleWaitMs = Math.max(250, Number(config.memoryGatewayTimeoutMs) || 4_000);
  /** @type {Map<string, { until: number, count: number }>} */
  const requestWindows = new Map();
  /** @type {Map<string, { until: number, count: number }>} */
  const commitWindows = new Map();
  /** Accounts this process has already registered with the engine's admin routes. @type {Set<string>} */
  const registered = new Set();

  /**
   * The memory files a search or a read returned, noted in the overlay. Fire and forget: a recall never waits on, or fails by, this.
   * `ctx` is the request's: its account, and the root of the namespace it read (the account's own, or a shared GEO project's).
   * @param {any} ctx @param {readonly unknown[]} uris
   */
  async function noteRecalled(ctx, uris) {
    if (ctx.origin === 'agent-api' || !overlay?.configured) return;
    const userId = ctx.user.id;
    const root = `${ctx.userRoot}/memories`;
    const files = /** @type {string[]} */ ([...new Set(uris.filter((uri) => typeof uri === "string" && Boolean(nativeMemoryFile(/** @type {string} */ (uri), root))))]);
    if (!files.length) return;
    if(sourceReceipt){const admitted=await ctx.admit(null);try{await sourceReceipt({user:ctx.user,project:ctx.project,sessionId:admitted.sessionId,uris:files,context:ctx.memoryContext});}catch{
      // The recall itself succeeded and is returned. What cannot be proven is where its memories came from, so the run's learning fails
      // closed: its record carries an unclassified source, which the distillation refuses (`methodSourceAllowsLearning`). Counted.
      recordRecallNote("receipt_failed");
      // When even that cannot be recorded (no hook, or it throws) a run could learn with no record of its sources: the recall is refused.
      try{if(typeof sourceReceiptFailed!=='function')throw new Error('no hook');await sourceReceiptFailed({user:ctx.user,project:ctx.project,sessionId:admitted.sessionId,context:ctx.memoryContext});}
      catch{throw new HttpError(503,"memory_scope_denied","The memory source receipt could not be stored.");}
    }}
    void Promise.resolve().then(() => overlay.noteRecalled(userId, files)).then(() => recordRecallNote("noted"), () => recordRecallNote("failed"));
  }

  /** Count use only after an explicit read succeeded. Search exposure alone never trains the opening.
   * @param {any} ctx @param {string[]} uris */
  async function noteUsed(ctx, uris) {
    if (ctx.origin === 'agent-api' || config.memoryOpeningByUseEnabled !== true || !overlay?.configured || typeof overlay.noteUsed !== 'function') return;
    const root = `${ctx.userRoot}/memories`;
    const files = [...new Set(uris.filter(uri => nativeMemoryFile(uri, root)))];
    if (!files.length) return;
    // Statistics are advisory. Wait for the bounded database write so a following opening sees the new count.
    try { await overlay.noteUsed(ctx.user.id, files); } catch { recordRecallNote('failed'); }
  }

  /** The startup listing has a distinct REST query; MCP list never enters here.
   * Both directories are measured together because the plugin builds them concurrently and shares one budget.
   * @param {any} ctx @param {string} uri @param {Record<string,string>} query */
  async function openingList(ctx, uri, query) {
    const listed = await scopedMemoryList(ctx.sessions, ctx, uri, query);
    const root = `${ctx.userRoot}/memories`;
    const group = uri === `${root}/preferences` ? 'preferences' : uri === `${root}/entities` ? 'entities' : null;
    if (config.memoryOpeningByUseEnabled !== true || !group || query.output !== 'agent' || query.recursive !== 'true'
      || query.abs_limit !== '512' || query.node_limit !== '512' || !overlay?.configured || typeof overlay.files !== 'function') return listed;
    try {
      const other = group === 'preferences' ? 'entities' : 'preferences';
      const files = await overlay.files(ctx.user.id);
      if (!(Number(config.memoryOpeningMaxChars) > 0) && ![...files.values()].some(file => file.usedCount > 0 &&
        (file.uri.startsWith(`${root}/preferences/`) || file.uri.startsWith(`${root}/entities/`)))) return listed;
      const [companion, profile] = await Promise.all([
        scopedMemoryList(ctx.sessions, ctx, `${root}/${other}`, query),
        ctx.hidden(`${root}/profile.md`).then(hidden => hidden ? '' : ctx.readMemory(`${root}/profile.md`, { timeoutMs: ctx.sessions.fastTimeoutMs * 2 })),
      ]);
      // Rank before the engine's 512-node page cut too. Bound traversal at the same 10,000-file limit as privacy metadata;
      // a server without pagination support is detected by repeated pages. No unfiltered metadata crosses this boundary.
      /** @param {'preferences' | 'entities'} directory
       * @param {Awaited<ReturnType<typeof scopedMemoryList>>} first
       * @returns {Promise<NativeMemoryEntry[]>} */
      const complete = async (directory, first) => {
        const entries = new Map(/** @type {[string, NativeMemoryEntry][]} */ (first.result.map(entry => [entry.uri, entry])));
        let page = first;
        for (let offset = 512; ('has_more' in page ? page.has_more : undefined) !== false && offset < 10_000; offset += 512) {
          page = await scopedMemoryList(ctx.sessions, ctx, `${root}/${directory}`, { ...query, offset: String(offset) });
          let added = 0;
          for (const entry of page.result) if (!entries.has(entry.uri)) { entries.set(entry.uri, entry); added++; }
          if (page.result.length && !added) break;
        }
        return [...entries.values()];
      };
      const [full, fullOther] = await Promise.all([complete(group, listed), complete(other, companion)]);
      if (!(Number(config.memoryOpeningMaxChars) > 0) && ![...full, ...fullOther].some(entry => files.get(entry.uri)?.usedCount > 0)) return listed;
      const groups = { [group]: full, [other]: fullOther }, current = { [group]: listed.result, [other]: companion.result };
      const selected = selectOpeningEntries({ preferences: groups.preferences, entities: groups.entities,
        currentPreferences: current.preferences, currentEntities: current.entities, profile: profile ?? '', root, files, config });
      return { ...listed, result: selected[group] };
    } catch {
      // A ranking failure cannot withhold today's visible listing. Its privacy filtering already succeeded above.
      return listed;
    }
  }

  async function rescueMissingAnchor(ctx, given, files, history, capsules) {
    const { anchors, covered } = literalRecallCheck(given.query, [...files.memories, ...files.resources, ...files.skills], history.items, capsules);
    if (!anchors.length || covered) return;
    const target = absolute(given.target_uri || `${ctx.userRoot}/memories`, ctx.userRoot);
    const limit = Math.max(1, Math.min(20, Math.trunc(Number(given.limit)) || 5));
    if (['searched', 'empty'].includes(files.readStatus?.state)) {
      const kept = [];
      try {
        const excluded = (await ctx.excluded(Array.isArray(given.exclude_uris) ? given.exclude_uris : [])).map(uri => absolute(uri, ctx.userRoot));
        const entries = await ctx.sessions.tree(ctx.user.id, target, { levelLimit: 8, maxNodes: 512 });
        const metadata = await ctx.fileMetadata();
        for (const entry of entries.slice(0, 512)) {
          if (entry.isDir || !ctx.recallFile(entry.uri) || !(entry.uri === target || entry.uri.startsWith(target + '/'))
            || excluded.some(prefix => entry.uri === prefix || entry.uri.startsWith(prefix + '/')) || await ctx.hidden(entry.uri)) continue;
          const name = literalFileName(entry.uri);
          if (!containsAnchor(name, anchors) && !containsAnchor(metadata.get(entry.uri)?.body, anchors)) continue;
          const body = await ctx.readMemory(entry.uri);
          if (body === null || !await ctx.personIdentityVisible(entry.uri, body)
            || !containsAnchor(name, anchors) && !containsAnchor(body, anchors)) continue;
          kept.push({ uri: entry.uri, abstract: await ctx.recallText(entry.uri, body), retrieval: 'literal_index' });
          if (kept.length === limit) break;
        }
        files.readStatus.literalFallback = entries.length >= 512 ? 'partial' : 'searched';
      } catch { files.readStatus.literalFallback = 'unavailable'; files.readStatus.state = 'unavailable'; }
      if (kept.length) {
        // A confirmed alias may exist only in its merge receipt after cleanup of the live file.
        const confirmed = files.memories.filter(hit => hit.retrieval === 'confirmed_alias');
        const confirmedUris = new Set(confirmed.map(hit => hit.uri));
        const exact = [...confirmed, ...kept.filter(hit => !confirmedUris.has(hit.uri))];
        const ids = new Set(exact.map(hit => hit.uri));
        files.memories = [...exact, ...files.memories.filter(hit => !ids.has(hit.uri))].slice(0, limit);
        files.resources = files.resources.filter(hit => !ids.has(hit.uri)).slice(0, limit - files.memories.length);
        files.skills = files.skills.filter(hit => !ids.has(hit.uri)).slice(0, limit - files.memories.length - files.resources.length);
        files.total = files.memories.length + files.resources.length + files.skills.length;
        if (files.readStatus.state === 'empty') files.readStatus.state = 'searched';
        return;
      }
    }
    if (!historySearch || !['searched', 'empty'].includes(history.status.state)) return;
    const extra = await measuredRead(() => historySearch({ user: ctx.user, project: ctx.project,
      query: given.query, limit, literalAnchors: anchors, contextPolicy: ctx.memoryContext?.policy }), capsuleWaitMs);
    const exact = extra.items.filter(hit => hasLiteralHistoryMatch(hit, anchors));
    const key = hit => hit.uri ?? JSON.stringify([hit.sessionId, hit.messages]);
    const keys = new Set(exact.map(key));
    if (exact.length) {
      const originalItems = history.items;
      const cap = config.memoryHistoryRetrievalV2Enabled || config.memoryHistoryWideEnabled ? 20 : 8;
      history.items = [...new Map(exact.map(hit => [key(hit), hit])).values(), ...history.items.filter(hit => !hit.withdrawn && !keys.has(key(hit)))]
        .slice(0, Math.min(limit, cap));
      if (history.status.withdrawn || [...extra.items, ...originalItems].some(hit => hit.withdrawn)) history.items.push({ withdrawn: true, messages: [] });
    }
    history.status = { ...history.status, literalFallback: extra.status.state, promoted: exact.length,
      state: extra.status.state === 'unavailable' ? 'unavailable' : exact.length ? 'searched' : history.status.state };
  }

  async function supplementarySearch(ctx, given, files, admitted) {
    const target = given.target_uri ? absolute(given.target_uri, ctx.userRoot) : `${ctx.userRoot}/memories`;
    const reason = given.mode === 'context' ? 'opening' : target !== `${ctx.userRoot}/memories` ? 'narrow_scope'
      : !String(given.query ?? '').trim() ? 'empty_query' : ctx.shared ? 'shared_namespace' : null;
    const skipped = why => ({ items: [], status: readStatus('skipped', why) });
    const request = { user: ctx.user, project: ctx.project, query: String(given.query ?? '').slice(0, 2000),
      limit: Number(given.limit) || 5, contextPolicy: ctx.memoryContext?.policy };
    const [history, capsule] = await Promise.all([
      reason ? skipped(reason) : !historySearch || config.memoryHistorySearchEnabled !== true ? skipped('disabled')
        : measuredRead(() => historySearch(request), capsuleWaitMs),
      reason ? skipped(reason) : !capsuleSearch ? skipped('disabled') : measuredRead(() => capsuleSearch(request), capsuleWaitMs),
    ]);
    if (ctx.literalFallbackEnabled && !ctx.shared && given.mode !== 'context' && Array.isArray(files.memories)) await rescueMissingAnchor(ctx, given, files, history, capsule.items);
    const searchStatus = {
      memoryFiles: files.readStatus ?? readStatus((files.memories?.length || files.entries?.length) ? 'searched' : 'empty'),
      earlierConversations: history.status, receivedCapsules: files.capsuleReadStatus ?? capsule.status,
    };
    const visibleHistory = history.items.map(hit => hit.withdrawn ? { withdrawn: true, messages: [] } : hit);
    const items = [...(files.memories ?? []), ...(files.entries ?? []), ...(files.resources ?? []), ...(files.skills ?? [])]
      .map(hit => ({ uri: hit.uri, text: hit.text ?? hit.abstract, source: 'memory-file' }));
    for (const hit of visibleHistory) {
      if (hit.withdrawn || !hit.messages?.length) continue;
      items.push({ uri: hit.uri ?? hit.conversationUrl, source: 'history', text: ctx.route === 'mcp'
        ? historySearchText([hit], { semanticSecrets: config.memoryHistorySecretRedactionEnabled === true }).split('\n').slice(1).join('\n')
        : JSON.stringify(hit.messages) });
    }
    const renderedCapsules = ctx.route === 'mcp' || Boolean(files[sharedCapsuleRows]);
    const capsuleRows = files[sharedCapsuleRows] ?? capsule.items;
    for (const item of capsuleRows.slice(0, renderedCapsules ? CAPSULE_ITEMS_MAX : undefined)) {
      if (item.source === 'evidence_zone' || !(item.id ?? item.factId)) continue;
      const text = renderedCapsules ? capsuleSearchText([item], config.memorySourceEnvelopeEnabled === true)?.split('\n').slice(1).join('\n') : item.content;
      if (text) items.push({ uri: 'capsule:' + (item.id ?? item.factId), source: 'capsule', text });
    }
    ctx.stage(admitted.sessionId, given.mode === 'context' ? 'opening.context' : (ctx.route === 'mcp' ? 'mcp.search' : 'rest.search'), given.query, items, searchStatus);
    const capsules = config.memorySourceEnvelopeEnabled === true
      ? capsule.items.map(item => ({ ...item, sourceEnvelope: memoryEnvelope(item) })) : capsule.items;
    // A chunk address identifies the evidence in the ledger. Only a promoted literal result
    // includes its address on the wire, so the ordinary response keeps its historical shape.
    const wireHistory = history.status.promoted ? visibleHistory : visibleHistory.map(({ uri: _uri, ...hit }) => hit);
    return { history: wireHistory, capsules, searchStatus };
  }

  /** @param {Map<string, { until: number, count: number }>} windows @param {string} key @param {number} span @param {number} limit */
  function overLimit(windows, key, span, limit) {
    if (!limit) return false;
    const at = now();
    if (windows.size > 10_000) for (const [name, window] of windows) if (window.until <= at) windows.delete(name);
    const held = windows.get(key);
    const window = !held || held.until <= at ? { until: at + span, count: 0 } : held;
    window.count += 1;
    windows.set(key, window);
    return window.count > limit;
  }

  /** Tell the engine's admin routes about an account the first time this process sees it. Never a reason a request fails. */
  async function ensureRegistered(userId, view = sessions, context = null) {
    const key = JSON.stringify([userId, view?.engineUser(userId)]);
    if (registered.has(key) || !view) return;
    if (context?.kind === 'geo-project') {
      await memoryContexts.configure(context);
      if (registered.size > 5000) registered.clear();
      registered.add(key);
      return;
    }
    try {
      const held = overlay?.configured ? await overlay.account(userId) : null;
      if (!held?.registeredAt) {
        await view.register(userId);
        if (overlay?.configured) await overlay.noteRegistered(userId);
      }
      registered.add(key);
    } catch { /* the worker registers what the gateway could not */ }
  }

  /** Every native mutation revalidates its durable scope; reset may remove an earlier binding without changing project identity.
   * @param {string} userId @param {string} sessionId @param {string} projectId */
  async function noteSession(userId,sessionId,projectId,projectCreatedAt=undefined) {
    if(!overlay?.configured)return;
    try { await overlay.noteSession(userId,sessionId,projectId,projectCreatedAt); }
    catch(error) {
      recordLedgerFailure();
      if(error?.code==='memory_scope_denied')throw error;
      throw new HttpError(503,'memory_scope_denied','The native session binding cannot be verified.');
    }
  }

  /**
   * A conversation read a patient record: what it had already sent the engine goes too. Its text is the study's, and the
   * messages still pending in its session would otherwise be archived by the engine's own idle commit. Asked once per
   * conversation per process, never waited on.
   * @type {Set<string>}
   */
  const droppedSessions = new Set();
  /** @param {string} userId @param {string} sessionId */
  function dropClinicalSession(userId, sessionId, view = sessions) {
    const key = JSON.stringify([userId, view?.engineUser(userId), sessionId]);
    if (droppedSessions.has(key) || !view) return;
    if (droppedSessions.size > 10_000) droppedSessions.clear();
    droppedSessions.add(key);
    void view.deleteSession(userId, sessionId).catch(() => { droppedSessions.delete(key); });
  }

  /** @param {any} req @returns {Promise<Buffer>} */
  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBodyBytes) throw new HttpError(413, "memory_gateway_payload_too_large", "The memory request is too large.");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /** The answer for an engine failure: the engine's own status for the refusals the plugin understands, 5xx otherwise. */
  function upstreamFailure(error) {
    const code = String(/** @type {any} */ (error)?.code ?? "");
    const upstreamStatus = Number(/** @type {any} */ (error)?.upstreamStatus) || 0;
    if ([400, 404, 409, 412, 422].includes(upstreamStatus)) {
      return { status: upstreamStatus, json: refusal(String(/** @type {any} */ (error)?.upstreamCode ?? "UPSTREAM_REFUSED"), "The memory service refused the request."), outcome: "forwarded" };
    }
    recordGatewayUpstreamFailure(code);
    const unavailable = code === "memory_index_timeout" || code === "memory_index_unavailable" || /^memory_index_url_|_api_key_/.test(code);
    return { status: unavailable ? 503 : 502, json: refusal("memory_gateway_upstream_unavailable", "The memory service is not reachable."), outcome: "failed", failure: code || "memory_gateway_upstream_unavailable" };
  }

  /**
   * The platform's line saying which named project of the personal namespace a conversation is held in (`projectContextLine`), so a rule the
   * person gives for "this repository" goes on that project's card instead of into their preferences. It is written when the person speaks,
   * never when the session is made: a session opened without a word, a reopened one, a platform-started turn whose messages are all withheld
   * would otherwise hold the platform's own line alone, and the engine's idle commit would pay an extraction over it (and could draw a project
   * card from it). So it goes in just before a user message, and only when no message is pending: the engine's `message_count` is the batch not
   * yet committed (0 for a new session and right after a commit, `session-read*.json`), and the control plane commits every attended turn, so each
   * extraction batch that holds a person's message begins with the line and none is made of platform text alone. A session the gateway makes
   * on demand is new and needs no read. The catch-all names no project, and a shared project's namespace is the project itself. Best effort: a
   * message without the line is still a message, and the failure is counted.
   * @param {any} ctx @param {string} sessionId @param {{ created?: boolean }} [options] `created`: the session was made a moment ago
   */
  async function noteProjectContext(ctx, sessionId, { created = false } = {}) {
    if (ctx.shared || !ctx.project || ctx.project.id === CATCH_ALL_PROJECT_ID) return;
    const line = projectContextLine(ctx.project.name);
    if (!line) return;
    try {
      if (!created) {
        const pending = Number((await ctx.sessions.readSession(ctx.user.id, sessionId, { timeoutMs: ctx.sessions.fastTimeoutMs }))?.result?.message_count);
        // A session the engine does not hold yet is made by the message that follows (and given the line then); a count that cannot be read is not guessed.
        if (pending !== 0) return;
      }
      await ctx.sessions.addMessage(ctx.user.id, sessionId, { role: "assistant", parts: [{ type: "text", text: line }] });
      recordGatewayMessage("project_line");
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== "memory_index_not_found") recordGatewayMessage("project_line_failed");
    }
  }

  async function resolveContext(user, project, expected = null) {
    if (expected && (!memoryContexts || expected.ownerId !== user.id || expected.projectId !== project.id || project.userId !== user.id)) {
      throw new HttpError(403, 'memory_scope_denied', 'The memory context does not match this project.');
    }
    if (expected) { await memoryContexts.assertLive(expected); return expected; }
    return memoryContexts ? memoryContexts.forProject(project) : null;
  }

  /** `exclude_uris` is prefix based: excluding preferences itself also excludes
   * corrections in v0.5.1.1. Inventory its immediate children to the end instead,
   * excluding each private sibling branch without walking correction files.
   * @param {any} ctx @returns {Promise<string[]>}
   */
  async function privatePreferences(ctx) {
    const root = `${ctx.userRoot}/memories/preferences`;
    const corrections = `${ctx.userRoot}/memories/${CORRECTIONS_UNDER_PREFERENCES}`;
    const excluded = new Set([`${root}/.overview.md`, `${root}/.abstract.md`]);
    const pageSize = 100;
    for (let offset = 0; ; offset += pageSize) {
      let body;
      try {
        body = await ctx.sessions.client.request({ path: '/api/v1/fs/ls', userId: ctx.user.id,
          query: { uri: root, recursive: false, show_all_hidden: true, output: 'original', include_abstract: false, include_overview: false,
            sort_by: 'name', sort_order: 'asc', offset, limit: pageSize }, timeoutMs: ctx.sessions.fastTimeoutMs * 2 });
      } catch (error) {
        if (/** @type {any} */ (error)?.code === 'memory_index_not_found') return [...excluded];
        throw new HttpError(503, 'memory_scope_denied', 'The memory privacy state is unavailable.');
      }
      if (!Array.isArray(body?.result)) throw new HttpError(503, 'memory_scope_denied', 'The memory privacy listing is incomplete.');
      for (const entry of body.result) {
        const uri = await ctx.checkUri(String(entry?.uri ?? ''));
        const relative = uri.startsWith(`${root}/`) ? uri.slice(root.length + 1) : '';
        if (!relative || relative.includes('/')) throw new HttpError(503, 'memory_scope_denied', 'The memory privacy listing is incomplete.');
        if (uri !== corrections || entry.isDir !== true) excluded.add(uri);
      }
      if (excluded.size > 200) throw new HttpError(503, 'memory_scope_denied', 'The complete memory privacy filter exceeds the engine query limit.');
      if (body.has_more !== true) return [...excluded];
      if (body.result.length !== pageSize || offset >= 200) throw new HttpError(503, 'memory_scope_denied', 'The memory privacy listing is incomplete.');
    }
  }

  /** Shared search results are leaf files only. Rebuild rendered context from
   * those entries so a newly created preference or a directory summary cannot
   * cross the boundary after the exclusion inventory was read.
   * @param {any} ctx @param {any} body @param {boolean} context
   */
  async function sharedSearchResult(ctx, body, context) {
    const result = body?.result;
    const candidates = context ? result?.entries : result?.memories;
    const kept = [];
    let unreadable = 0;
    for (const entry of Array.isArray(candidates) ? candidates : []) {
      let uri;
      try { uri = await ctx.checkUri(String(entry?.uri ?? '')); } catch { continue; }
      if (!ctx.recallFile(uri) || await ctx.hidden(uri)
        || entry?.detail === 'overview' || entry?.level === 0 || entry?.level === 1) continue;
      const text = await ctx.readMemory(uri).catch(() => { unreadable++; return null; });
      if (text === null) continue;
      const recallText = await ctx.recallText(uri, text);
      kept.push(context ? { uri, category: entry.category, score: entry.score, detail: entry.detail, text: recallText, origin: entry.origin }
        : { uri, context_type: 'memory', level: entry.level, score: entry.score, abstract: recallText, tags: [] });
    }
    if (ctx.inductionEnabled) kept.sort((left, right) => Number((left.text ?? left.abstract ?? '').includes('[Inferred from behaviour;')) - Number((right.text ?? right.abstract ?? '').includes('[Inferred from behaviour;')));
    if (!context) return ok({ memories: kept, resources: [], skills: [], total: kept.length, readStatus: unreadable ? readStatus('unavailable', 'source_failed') : result?.readStatus ?? readStatus(kept.length ? 'searched' : 'empty') });
    const rendered = kept.map(entry => `<memory uri="${entry.uri}" type="${nativeMemoryFile(entry.uri, `${ctx.userRoot}/memories`)?.type ?? 'memories'}">\n${entry.text}\n</memory>`).join('\n');
    return ok({ entries: kept, rendered, digest: '', readStatus: readStatus(unreadable ? 'unavailable' : kept.length ? 'searched' : 'empty', unreadable ? 'source_failed' : null, { candidates: candidates?.length ?? 0, droppedByFence: (candidates?.length ?? 0) - kept.length }) });
  }

  /** A project's shared search answer: leaf files only (`sharedSearchResult`), then the capsule's half for a search over the whole
   * namespace — added to the rendered context, or beside the list-mode hits — at no cost to the answer when it hangs or fails.
   * @param {any} ctx @param {any} answer @param {boolean} context @param {any} body
   */
  async function sharedProjectSearch(ctx, answer, context, body) {
    const safe = await sharedSearchResult(ctx, answer, context);
    const target = typeof body?.target_uri === 'string' && body.target_uri ? absolute(body.target_uri, ctx.userRoot) : null;
    const result = /** @type {any} */ (safe.result);
    if (capsuleSearch && String(body?.query ?? '').trim() && (!target || target === `${ctx.userRoot}/memories`)) {
      const capsule = await measuredRead(() => capsuleSearch({ user: ctx.user, project: ctx.project,
        query: String(body.query), limit: Number(body.limit) || 5, contextPolicy: ctx.memoryContext.policy }), capsuleWaitMs);
      result.capsuleReadStatus = capsule.status;
      const text = capsuleSearchText(capsule.items, config.memorySourceEnvelopeEnabled === true);
      if (text) {
        result[sharedCapsuleRows] = capsule.items;
        if (context) result.rendered = [result.rendered, text].filter(Boolean).join('\n');
        else result.capsuleContext = text;
      }
    } else result.capsuleReadStatus = readStatus('skipped', target ? 'narrow_scope' : 'disabled_or_empty_query');
    return safe;
  }

  async function scopedAdmission(user, project, engineSessionId, at, context, given = null, allowRunningFallback = true) {
    const decision = given ?? await admission.admit({ user, project, engineSessionId, at, allowRunningFallback });
    // Current MemoryAdmission decisions have no legacy `native` discriminator.
    // With shared capture proof enabled every named shared capture needs its live proof;
    // session-free recall and explicit remember still use workload authority.
    if (context?.kind !== 'geo-project' || !engineSessionId
      || config.memorySharedCaptureProofEnabled !== true) return decision;
    const proof = await memoryContexts.noteCapture(context, engineSessionId);
    return proof ? decision : { ...decision, learn: false, recall: false, learnReason: 'unproven_session', recallReason: 'unproven_session' };
  }

  /**
   * One commit of one engine session, for whoever asks: the plugin's own (`POST …/commit`, at its token threshold and when
   * its session is disposed) and the control plane's after an attended turn (`commitSession` below). One path, so that the
   * admission rule, the hourly bound, the ledger row and the counters are the same for both.
   *
   * A commit sends nothing new: it archives what was forwarded. So it follows the account's switches, not the turn in
   * progress — a platform-started turn's messages never reached the session it would archive. Each commit is one extraction
   * call. Over the hourly bound it is answered as "nothing pending": the messages stay in the session and the next commit,
   * or the engine's own idle commit, archives them.
   * @param {{ user: any, project: any, sessionId: string, admitted: import("./memoryAdmission.mjs").MemoryAdmission, keepRecentCount?: number, context?: any }} request
   * @returns {Promise<{ status: number, json: any, outcome: string, commit: "accepted" | "nothing_pending" | "not_learning" | "rate_limited" }>}
   */
  async function commitEngineSession({ user, project, sessionId, admitted, keepRecentCount = 0, context = null }) {
    const view = context?.sessions ?? sessions;
    const nothing = { status: 200, json: ok({ session_id: sessionId, status: "skipped", task_id: null, archive_uri: null, archived: false, reason: "no_messages" }) };
    if (!admitted.learn && admitted.learnReason !== "automated_run") {
      recordGatewayCommit("not_learning");
      recordGatewayWithheld(admitted.learnReason ?? "memory_off");
      if (admitted.learnReason === "clinical_context") dropClinicalSession(user.id, sessionId, view);
      return { ...nothing, outcome: "withheld", commit: "not_learning" };
    }
    if (overLimit(commitWindows, String(user.id), 3_600_000, commitsPerHour)) {
      recordGatewayCommit("rate_limited");
      return { ...nothing, outcome: "local", commit: "rate_limited" };
    }
    let answer;
    try {
      if (context?.kind === 'geo-project') await ensureRegistered(user.id, view, context);
      else await noteSession(user.id,sessionId,project.id,context?.projectCreatedAt??project.projectCreatedAt);
      answer = await /** @type {any} */ (view).commit(user.id, sessionId, { keepRecentCount });
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_index_not_found") { recordGatewayCommit("nothing_pending"); return { ...nothing, outcome: "local", commit: "nothing_pending" }; }
      recordGatewayCommit("failed");
      throw error;
    }
    const result = answer?.result ?? {};
    if (result.status === "accepted" && typeof result.archive_uri === "string" && result.archive_uri) {
      if (context?.kind === 'geo-project') {
        const archive = parseArchiveUri(result.archive_uri);
        if (!archive || archive.userRoot !== context.userRoot || archive.session !== sessionId || archive.rest || archive.archiveUri !== result.archive_uri) {
          throw new HttpError(502, 'memory_gateway_upstream_invalid', 'The memory archive does not match the project conversation.');
        }
      }
      recordGatewayCommit("accepted");
      try {
        await overlay?.recordCommit({ userId: user.id, archiveUri: result.archive_uri, engineSession: sessionId, projectId: project.id,...(context?.projectCreatedAt??project.projectCreatedAt?{projectCreatedAt:context?.projectCreatedAt??project.projectCreatedAt}:{}), origin: "gateway", taskId: typeof result.task_id === "string" ? result.task_id : null });
      } catch { recordLedgerFailure(); }
      return { status: 200, json: answer, outcome: "forwarded", commit: "accepted" };
    }
    recordGatewayCommit("nothing_pending");
    return { status: 200, json: answer, outcome: "forwarded", commit: "nothing_pending" };
  }

  /** @type {Record<string, (ctx: any) => Promise<{ status: number, json?: unknown, text?: string, contentType?: string, outcome: string }>>} */
  const handlers = {
    // Liveness and version only: the engine's own body also names its auth mode and the identity it saw.
    async health(ctx) {
      return { status: 200, json: await ctx.sessions.health(), outcome: "forwarded" };
    },
    // Answered here: the plugin only wants its own user space's name.
    async status(ctx) {
      return { status: 200, json: ok({ initialized: true, user: ctx.engineUser }), outcome: "local" };
    },
    async sessionCreate(ctx) {
      const sessionId = typeof ctx.json?.session_id === "string" ? ctx.json.session_id : "";
      if (!new RegExp(`^${SESSION}$`).test(sessionId)) throw new HttpError(400, "memory_gateway_body_invalid", "A session id is required.");
      const admitted = await ctx.admit(sessionId);
      const local = ok({ session_id: sessionId, uri: `${ctx.userRoot}/sessions/${sessionId}`, user: { account_id: ctx.account, user_id: ctx.engineUser } });
      // Policy (memory types, auto-commit) is the deployment's, in `ov.conf`: only the id is the caller's to choose. A
      // caller that is not learned from gets no session upstream at all — an empty one would still be scanned for idle commits.
      // A conversation whose turn in progress the platform started may hold the person's turns too: its session is made.
      if (!admitted.learn && admitted.learnReason !== "automated_run") {
        recordGatewayWithheld(admitted.learnReason ?? "memory_off");
        return { status: 200, json: local, outcome: "withheld" };
      }
      await ctx.ensureRegistered();
      if(!ctx.shared)await noteSession(ctx.user.id,sessionId,ctx.project.id,ctx.memoryContext?.projectCreatedAt??ctx.project.projectCreatedAt);
      const created = await ctx.sessions.createSession(ctx.user.id, sessionId);
      return { status: 200, json: created, outcome: "forwarded" };
    },
    async sessionRead(ctx) {
      const sessionId = ctx.match[1];
      const admitted = await ctx.admit(sessionId);
      if (admitted.learnReason === "memory_off" || admitted.learnReason === 'unproven_session' || admitted.learnReason === 'source_deleted') {
        recordGatewayWithheld(admitted.learnReason);
        return { status: 200, json: ok({ session_id: sessionId, message_count: 0, commit_count: 0, pending_tokens: 0 }), outcome: "withheld" };
      }
      if (ctx.shared) await ctx.ensureRegistered();
      else if(overlay?.configured)await overlay.assertSessionScope(ctx.user.id,sessionId,ctx.project.id,ctx.memoryContext?.projectCreatedAt??ctx.project.projectCreatedAt);
      return { status: 200, json: await ctx.sessions.readSession(ctx.user.id, sessionId), outcome: "forwarded" };
    },
    async messageWrite(ctx) {
      const sessionId = ctx.match[1];
      const accepted = { status: 200, json: ok({ session_id: sessionId, message_count: 0, pending_tokens: 0 }) };
      // A message belongs to the turn it was spoken in, not to whichever turn is in progress when it arrives: the plugin
      // replays what it could not post, and a replayed scheduled instruction must not be taken for the person's.
      const spoken = typeof ctx.json?.created_at === "string" && ctx.json.created_at.length <= 40 ? Date.parse(ctx.json.created_at) : NaN;
      const admitted = await ctx.admit(sessionId, Number.isFinite(spoken) ? spoken : null);
      if (!admitted.learn) {
        recordGatewayMessage("not_learning");
        recordGatewayWithheld(admitted.learnReason ?? "memory_off");
        if (admitted.learnReason === "clinical_context") dropClinicalSession(ctx.user.id, sessionId, ctx.sessions);
        return { ...accepted, outcome: "withheld" };
      }
      const decision = filterCapturedMessage(ctx.json, { researchGoal: admitted.researchGoal === true, semanticSecrets: config.memoryHistorySecretRedactionEnabled === true });
      if ("drop" in decision) {
        recordGatewayMessage(decision.drop);
        if (decision.drop === "invalid") throw new HttpError(400, "memory_gateway_body_invalid", "A message needs a role and text.");
        return { ...accepted, outcome: "local" };
      }
      if (decision.masked) recordGatewayMasked();
      await ctx.ensureRegistered();
      if (!ctx.shared) await noteSession(ctx.user.id, sessionId, ctx.project.id,ctx.memoryContext?.projectCreatedAt??ctx.project.projectCreatedAt);
      // Only a person's words open a batch with the project line; an assistant message that arrives first leaves the batch without it.
      const spokenByPerson = decision.forward.role === "user";
      if (spokenByPerson) await noteProjectContext(ctx, sessionId);
      let answer;
      try {
        answer = await ctx.sessions.addMessage(ctx.user.id, sessionId, decision.forward);
      } catch (error) {
        // A conversation whose session start the gateway answered itself (it began as a platform turn): made now.
        if (/** @type {any} */ (error)?.code !== "memory_index_not_found") throw error;
        await ctx.sessions.createSession(ctx.user.id, sessionId);
        if (spokenByPerson) await noteProjectContext(ctx, sessionId, { created: true });
        answer = await ctx.sessions.addMessage(ctx.user.id, sessionId, decision.forward);
      }
      recordGatewayMessage("forwarded");
      return { status: 200, json: answer, outcome: "forwarded" };
    },
    async commit(ctx) {
      const sessionId = ctx.match[1];
      const keep = Number.isInteger(ctx.json?.keep_recent_count) && ctx.json.keep_recent_count >= 0 && ctx.json.keep_recent_count <= 1_000 ? ctx.json.keep_recent_count : 0;
      const { status, json, outcome } = await commitEngineSession({ user: ctx.user, project: ctx.project, sessionId, admitted: await ctx.admit(sessionId), keepRecentCount: keep, context: ctx.memoryContext });
      return { status, json, outcome };
    },
    async search(ctx) {
      const given = ctx.json && typeof ctx.json === "object" && !Array.isArray(ctx.json) ? ctx.json : {};
      const context = given.mode === "context";
      const admitted = await ctx.admit(ctx.route !== 'mcp' && typeof given.session_id === "string" ? given.session_id : null);
      if (!admitted.recall) {
        recordGatewayWithheld(admitted.recallReason ?? "memory_off");
        ctx.stage(admitted.sessionId, context ? 'opening.context' : (ctx.route === 'mcp' ? 'mcp.search' : 'rest.search'), given.query, [], { memoryFiles: readStatus('skipped') });
        return { status: 200, json: ok({ ...(context ? { entries: [], rendered: '', digest: '' } : { memories: [], resources: [], skills: [], total: 0 }), searchStatus: Object.fromEntries(['memoryFiles', 'earlierConversations', 'receivedCapsules'].map(key => [key, readStatus('skipped', admitted.recallReason ?? 'admission')])) }), outcome: "withheld" };
      }
      if (given.target_uri !== undefined && (typeof given.target_uri !== "string" || !insideNativeMemories(given.target_uri, ctx.userRoot))) {
        throw new HttpError(403, "memory_gateway_uri_refused", "The search target is outside the caller's own space.");
      }
      if (typeof given.target_uri === "string") await ctx.checkUri(given.target_uri);
      if (!context) {
        // The engine's list mode takes no context-only field (`exclude_uris`, `query_expansion`), so its rows are filtered here, for
        // the personal namespace and for a project's shared one alike; the shared one's leaf and type rules are laid on after.
        if (ctx.shared) await ctx.ensureRegistered();
        const listed = await scopedListSearch(ctx.sessions, ctx, given);
        const found = ctx.shared ? await sharedProjectSearch(ctx, listed, false, given) : listed;
        const extra = await supplementarySearch(ctx, given, found.result, admitted);
        await noteRecalled(ctx, (/** @type {any} */ (found).result?.memories ?? []).map((/** @type {any} */ hit) => hit?.uri));
        return { status: 200, json: { ...found, result: { ...found.result, ...extra } }, outcome: "forwarded" };
      }
      if (given.target_uri !== undefined) throw new HttpError(400, "memory_gateway_body_invalid", "Context search does not accept a target URI.");
      const { purpose: _purpose, quotas: _quotas, peer_scope: _peerScope, ...rest } = given;
      const body = { ...rest, query_expansion: "off", exclude_uris: await ctx.excluded(Array.isArray(given.exclude_uris) ? given.exclude_uris : [], true) };
      /** @type {any} */
      let answered;
      if (!ctx.shared) answered = await sharedSearchResult(ctx,await ctx.sessions.search(ctx.user.id, body),true);
      else {
        // A project's shared namespace (「循证 GEO」): its context hits are rebuilt from leaf files only, and the capsule's half is added.
        await ctx.ensureRegistered();
        answered = await sharedProjectSearch(ctx, await ctx.sessions.search(ctx.user.id, body), true, body);
      }
      await noteRecalled(ctx, [...(answered?.result?.entries ?? []), ...(answered?.result?.memories ?? [])].map((/** @type {any} */ hit) => hit?.uri));
      const extra = await supplementarySearch(ctx, given, answered.result, admitted);
      answered.result.searchStatus = extra.searchStatus;
      return { status: 200, json: answered, outcome: 'forwarded' };
    },
    async read(ctx) {
      const given = String(ctx.query.get("uri") ?? "");
      if (!insideNativeMemories(given, ctx.userRoot)) throw new HttpError(403, "memory_gateway_uri_refused", "The URI is outside native memories.");
      let uri = await ctx.checkUri(given);
      const admitted = await ctx.admit(null);
      const missing = { status: 404, json: { ...refusal("NOT_FOUND", "File not found."), readStatus: readStatus('skipped', 'missing_or_fenced') }, outcome: "withheld" };
      if (!admitted.recall) { recordGatewayWithheld(admitted.recallReason ?? "memory_off"); return { ...missing, json: { ...missing.json, readStatus: readStatus('skipped', admitted.recallReason ?? 'admission') } }; }
      if (!ctx.recallFile(absolute(uri, ctx.userRoot)) || await ctx.hidden(absolute(uri, ctx.userRoot))) return { ...missing, outcome: "local" };
      if (ctx.shared) await ctx.ensureRegistered();
      let text = await ctx.readMemory(uri, { timeoutMs: ctx.sessions.fastTimeoutMs * 2 });
      if (text === null && config.memoryPersonMergeEnabled === true && overlay) {
        const redirects = await overlay.personMerges(ctx.user.id), visited = new Set([uri]);
        let redirected = redirects.find(row => row.mergeUri === uri && row.state === 'applied');
        while (redirected) {
          const target = redirected.keepUri;
          if (visited.has(target) || ctx.recallFile(target)?.type !== 'people' || await ctx.hidden(target)
            || !visibleMergeSnapshot(redirected, ctx.project.id) || !await ctx.aliasVisible(uri, personLabel(uri, redirected.snapshot.merge.body))) return missing;
          visited.add(target);
          uri = await ctx.checkUri(target);
          redirected = redirects.find(row => row.mergeUri === uri && row.state === 'applied');
        }
        if (visited.size > 1) text = await ctx.readMemory(uri);
      }
      if (text === null && config.memoryPersonAliasHintEnabled === true && nativeMemoryFile(uri, `${ctx.userRoot}/memories`)?.type === 'people') {
        if (!await ctx.personIdentityVisible(uri, '')) return missing;
        const label = personLabel(uri, '');
        const matches = [];
        for (const entry of (await ctx.sessions.tree(ctx.user.id, `${ctx.userRoot}/memories/people`, { levelLimit: 1, maxNodes: 200 })).slice(0, 200)) {
          if (entry.isDir || nativeMemoryFile(entry.uri, `${ctx.userRoot}/memories`)?.type !== 'people' || await ctx.hidden(entry.uri)) continue;
          const body = await ctx.readMemory(entry.uri).catch(() => null);
          if (body !== null && await ctx.personIdentityVisible(entry.uri, body) && confirmedAliases(body).includes(label)) matches.push({ uri: entry.uri, body });
        }
        if (matches.length === 1) { uri = matches[0].uri; text = matches[0].body; }
      }
      if (text === null) return { ...missing, outcome: "forwarded" };
      await noteRecalled(ctx, [absolute(uri, ctx.userRoot)]);
      // Startup reads this exact REST profile path without a caller marker. An explicit REST profile reader can opt in;
      // MCP profile reads always count and return the complete source.
      const startupProfile = !ctx.shared && uri === `${ctx.userRoot}/memories/profile.md` && ctx.query.get('model_use') !== 'true';
      if (!startupProfile) await noteUsed(ctx, [absolute(uri, ctx.userRoot)]);
      const visible = !startupProfile || config.memorySourceEnvelopeEnabled === true && ctx.origin !== 'agent-api'
        ? await ctx.recallText(uri, text) : await ctx.preferenceText(uri, text);
      const delivered = startupProfile ? openingProfileRead(visible, `${ctx.userRoot}/memories`, config) : visible;
      ctx.stage(admitted.sessionId, startupProfile ? 'opening.profile' : (ctx.route === 'mcp' ? 'mcp.read' : 'rest.read'), null,
        [{ uri, text: delivered, source: uri === `${ctx.userRoot}/memories/profile.md` ? 'profile' : 'memory-file' }]);
      return { status: 200, ...(ctx.origin === 'agent-api' && startupProfile ? { elided: delivered !== visible } : {}), json: { ...ok(delivered), readStatus: readStatus('searched') }, outcome: "forwarded" };
    },
    async list(ctx) {
      let uri = String(ctx.query.get("uri") ?? "");
      // `viking://user` is how the plugin discovers its user space: the answer is the caller and nobody else.
      if (uri === "viking://user") {
        return { status: 200, json: { ...ok([{ name: ctx.engineUser, size: 0, isDir: true, uri: ctx.userRoot }]), has_more: false }, outcome: "local" };
      }
      if (absolute(uri, ctx.userRoot) === ctx.userRoot) return { status: 200, json: { ...ok([{ name: "memories", uri: `${ctx.userRoot}/memories`, isDir: true }]), has_more: false }, outcome: "local" };
      if (!insideNativeMemories(uri, ctx.userRoot)) throw new HttpError(403, "memory_gateway_uri_refused", "The URI is outside native memories.");
      uri = await ctx.checkUri(uri);
      const admitted = await ctx.admit(null);
      const empty = { status: 200, json: { ...ok([]), has_more: false, readStatus: readStatus('empty') } };
      if (!admitted.recall) { recordGatewayWithheld(admitted.recallReason ?? "memory_off"); return { ...empty, json: { ...empty.json, readStatus: readStatus('skipped', admitted.recallReason ?? 'admission') }, outcome: "withheld" }; }
      if (await ctx.hidden(absolute(uri, ctx.userRoot), true)) return { ...empty, json: { ...empty.json, readStatus: readStatus('skipped', 'scope_fence') }, outcome: "local" };
      /** @type {Record<string, string>} */
      const query = {};
      for (const name of ["uri", "output", "recursive", "abs_limit", "node_limit", "offset", "limit"]) {
        const value = ctx.query.get(name);
        if (value !== null && value.length <= 600) query[name] = value;
      }
      if (!ctx.shared) return { status: 200, json: await openingList(ctx, uri, query), outcome: "forwarded" };
      // A project's shared namespace: navigation metadata only, its own six types, and an explicit continuation.
      query.uri = uri;
      Object.assign(query, { output: 'original', include_abstract: 'false', include_overview: 'false' });
      let body;
      try {
        await ctx.ensureRegistered();
        body = await ctx.sessions.client.request({ path: "/api/v1/fs/ls", userId: ctx.user.id, query, timeoutMs: ctx.sessions.fastTimeoutMs * 2 });
      } catch (error) {
        // A directory the engine has not made yet (it makes an account's tree at its first session) is an empty one.
        if (/** @type {any} */ (error)?.code === "memory_index_not_found") return { ...empty, outcome: "forwarded" };
        throw error;
      }
      const hiddenUris = await ctx.hiddenSet();
      const entries = [], listed = Array.isArray(body?.result) ? body.result : [];
      for (const entry of listed) {
        if (hiddenUris.some((/** @type {string} */ prefix) => String(entry?.uri ?? '') === prefix || String(entry?.uri ?? '').startsWith(`${prefix}/`))) continue;
        if (!insideNativeMemories(String(entry?.uri ?? ''), ctx.userRoot)) continue;
        try { await ctx.checkUri(entry?.uri); } catch { continue; }
        if (!projectMemoryVisible(String(entry?.uri ?? ''), ctx.userRoot, ctx.sessions.memoryTypes, entry?.isDir === true)) continue;
        // A directory's abstract, overview, tags or extra metadata may describe
        // a hidden descendant. Listings carry navigation metadata alone.
        entries.push({ uri: entry.uri, name: String(entry.uri).split('/').at(-1), isDir: entry.isDir === true, size: entry.isDir === true ? 0 : Number(entry.size) || 0 });
      }
      return { status: 200, json: { ...ok(entries), readStatus: readStatus(entries.length ? 'searched' : 'empty', null, { partial: body.has_more === true }), has_more: body.has_more === true,
        next_offset: body.has_more === true ? (Number(query.offset) || 0) + listed.length : null }, outcome: "forwarded" };
    },
    // OpenViking's skill store is not part of this product's memory: the catalogue is empty and nothing is asked upstream.
    async skills() {
      return { status: 200, json: ok({ root_uris: [], skills: [], total: 0 }), outcome: "local" };
    },
    async mcp(ctx) {
      const incoming = ctx.json;
      const list = (Array.isArray(incoming) ? incoming : [incoming]).filter((/** @type {any} */ message) => message && typeof message === "object");
      if (!list.length) throw new HttpError(400, "memory_gateway_body_invalid", "The MCP request holds no message.");
      /** @type {any[]} */ const local = [];
      /** @type {any[]} */ const forward = [];
      const toolListIds = new Set();
      /** Runs after the engine answered a forwarded tool call. @type {Map<unknown, (answer: any) => Promise<void>>} */
      const afterCall = new Map();
      let handshake = true;
      for (const message of list) {
        const method = typeof message.method === "string" ? message.method : "";
        if (method in MCP_EMPTY_LISTS) { local.push({ jsonrpc: "2.0", id: message.id ?? null, result: /** @type {any} */ (MCP_EMPTY_LISTS)[method] }); continue; }
        if (method && !MCP_FORWARDED_METHODS.has(method)) {
          if (message.id !== undefined) local.push(rpcError(message.id, -32601, `Method not available: ${method}`));
          continue;
        }
        if (method === "tools/list") { if (message.id !== undefined) toolListIds.add(message.id); forward.push(message); continue; }
        if (method !== "tools/call") { forward.push(message); continue; }
        handshake = false;
        const name = String(message.params?.name ?? "");
        const args = message.params?.arguments && typeof message.params.arguments === "object" ? message.params.arguments : {};
        const personOperation = name === 'merge_people' || name === 'distinct_people';
        if (!TOOL_NAMES.includes(name) && !(peopleEnabled && personOperation)) {
          recordGatewayRefusal("memory_gateway_tool_refused");
          local.push(rpcError(message.id, -32601, `Tool not available: ${name}`));
          continue;
        }
        const admitted = await ctx.admit(null);
        // Every URI a tool names stays inside the caller's own space: `read` takes `uris`, `list` and `forget` `uri`, `search` `target_uri`.
        const named = [args.uri, args.target_uri, ...(personOperation ? [args.keep, args.merge, args.a, args.b] : []), ...(Array.isArray(args.uris) ? args.uris : [args.uris])].filter((value) => typeof value === "string" && value);
        if (named.some((uri) => !insideNativeMemories(uri, ctx.userRoot))) {
          recordGatewayRefusal("memory_gateway_uri_refused");
          local.push(rpcError(message.id, -32602, "The URI is outside the user's own memories."));
          continue;
        }
        if (ctx.shared) {
          let refusedUri = false;
          for (const uri of named) {
            try { await ctx.checkUri(uri); } catch { refusedUri = true; break; }
          }
          if (refusedUri) { local.push(rpcError(message.id, -32602, 'The URI is outside this project memory context.')); continue; }
        }
        if (personOperation) {
          if (!admitted.learn || !admitted.recall || !admitted.sessionId || !personMessages || !memoryTool?.people) {
            local.push(rpcError(message.id, -32602, 'A single current human conversation with writable memory is required.')); continue;
          }
          const left = name === 'merge_people' ? args.keep : args.a, right = name === 'merge_people' ? args.merge : args.b;
          const a = typeof left === 'string' ? absolute(left, ctx.userRoot) : '';
          const b = typeof right === 'string' ? absolute(right, ctx.userRoot) : '';
          /** @type {{role:string,text:string,hintedPersonPairs?:string[]}[]} */
          let evidenceMessages;
          try { evidenceMessages = await personMessages(ctx.project, admitted.sessionId); }
          catch { local.push(rpcError(message.id, -32602, 'The current conversation could not be read. No people files changed; retry when it is available.')); continue; }
          const reason = personDecisionRefusal({ root: ctx.userRoot, a, b, confirmation: args.confirmation, messages: evidenceMessages });
          if (reason) { local.push(rpcError(message.id, -32602, reason)); continue; }
          const otherProjects = overlay ? await overlay.otherProjectUris(ctx.user.id, ctx.project.id, 10000,
            { peopleAcrossProjects: false, memoryRoot: `${ctx.userRoot}/memories` }) : [];
          if (otherProjects.includes(a) || otherProjects.includes(b) || await ctx.hidden(a) || await ctx.hidden(b)) {
            local.push(rpcError(message.id, -32602, 'These people files are not writable in this conversation.')); continue;
          }
          const latest = evidenceMessages.map(turn => turn.role).lastIndexOf('user');
          const previous = evidenceMessages[latest - 1];
          const question = previous?.role === 'assistant' ? previous.text : '';
          const hinted = previous?.role === 'assistant' && previous.hintedPersonPairs?.includes(personPairId(a, b)) === true;
          let result;
          try { result = await memoryTool.people(ctx.user, ctx.project, { a, b, distinct: name === 'distinct_people', confirmation: args.confirmation, question, hinted, engineSession: `dsh-${admitted.sessionId}` }); }
          catch (error) {
            if (!(error instanceof HttpError) || !['memory_conflict', 'memory_scope_denied', 'memory_payload_invalid', 'memory_source_cleanup_busy', 'memory_map_edges_full'].includes(error.code)) throw error;
            local.push(rpcError(message.id, -32602, error.message)); continue;
          }
          local.push(toolText(message.id, name === 'distinct_people' ? 'Recorded that these are different people. This pair will no longer be suggested.'
            : `Merged the confirmed people files. Both histories are retained; undo is available on the memory page. ${JSON.stringify(result)}`));
          continue;
        }
        if (READ_TOOLS.has(name)) {
          if (!admitted.recall) {
            recordGatewayWithheld(admitted.recallReason ?? "memory_off");
            if (name === 'search') ctx.stage(admitted.sessionId, 'mcp.search', args.query, [], { memoryFiles: readStatus('skipped') });
            local.push(toolText(message.id, (/** @type {any} */ (NOT_READ)[admitted.recallReason ?? ""] ?? NOT_READ.other)
              + '\n' + searchStatusText(Object.fromEntries(['memoryFiles', 'earlierConversations', 'receivedCapsules'].map(key => [key, readStatus('skipped', admitted.recallReason ?? 'admission')])))));
            continue;
          }
          const hiddenUris = await ctx.hiddenSet();
          const isHidden = (/** @type {string} */ uri, directory = false) => {
            const full = absolute(uri, ctx.userRoot);
            return isMemorySummary(full) || hiddenUris.some((/** @type {string} */ prefix) => full === prefix || full.startsWith(`${prefix}/`))
              || ctx.shared && !projectMemoryVisible(full, ctx.userRoot, ctx.sessions.memoryTypes, directory);
          };
          const personHints = new Map();
          const collectPeople = peopleEnabled && config.memoryPersonAliasHintEnabled === true && admitted.sessionId && ctx.origin === 'kernel';
          const hintContext = collectPeople ? { ...ctx, recallText: (uri, text) => ctx.recallText(uri, text, personHints) } : ctx;
          const hintFooter = (/** @type {string[]} */ deliveredUris) => PERSON_HINT_FOOTER
            + JSON.stringify([...new Set(deliveredUris.flatMap(uri => personHints.get(uri) ?? []))]);
          if (name === "read") {
            const uris = (Array.isArray(args.uris) ? args.uris : [args.uris]).filter((/** @type {unknown} */ uri) => typeof uri === "string" && uri && ctx.recallFile(absolute(uri, ctx.userRoot)) && !isHidden(uri)).slice(0, 10).map(uri => absolute(uri, ctx.userRoot));
            if (!uris.length) { local.push(toolText(message.id, "没有可读取的记忆文件；请求为空或在当前读取范围之外，不代表没有记录。")); continue; }
            const content = [];
            const statuses = [];
            const deliveredUris = [];
            for (const uri of new Set(uris)) {
              try {
                const read = await handlers.read({ ...hintContext, query: new URLSearchParams({ uri, model_use: 'true' }) });
                const value = read.json && typeof read.json === 'object' && 'result' in read.json ? read.json.result : null;
                if (read.status === 200 && typeof value === 'string') {
                  content.push(`${uri}\n${value}`); statuses.push(readStatus('searched'));
                  deliveredUris.push(uri);
                } else statuses.push(readStatus('skipped', 'missing_or_fenced'));
              } catch { statuses.push(readStatus('unavailable', 'source_failed')); }
            }
            const reply = toolText(message.id, [...content, `Memory read status: ${JSON.stringify(statuses)}`].join('\n\n'));
            if (collectPeople) reply.result.content.push({ type: 'text', text: hintFooter(deliveredUris) });
            local.push(reply);
          } else if (name === "list") {
            const uri = typeof args.uri === "string" && args.uri ? absolute(args.uri, ctx.userRoot) : `${ctx.userRoot}/memories`;
            if (isHidden(uri, true)) { local.push(toolText(message.id, JSON.stringify({ items: [], readStatus: readStatus('skipped', 'scope_fence') }))); continue; }
            if (ctx.shared) {
              const offset = args.offset ?? 0, limit = args.limit ?? 100;
              if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
                local.push(rpcError(message.id, -32602, 'Invalid project memory list page.')); continue;
              }
              const listed = await handlers.list({ ...ctx, query: new URLSearchParams({ uri, recursive: String(args.recursive === true), offset: String(offset), limit: String(limit) }) });
              const value = /** @type {any} */ (listed.json);
              local.push(toolText(message.id, JSON.stringify({ items: value?.result ?? [], hasMore: value?.has_more === true, nextOffset: value?.next_offset ?? null })));
              continue;
            }
            local.push(toolText(message.id, JSON.stringify(await scopedMemoryList(ctx.sessions, ctx, uri, { recursive: args.recursive === true ? "true" : "false" }))));
          } else {
            const limit = Math.max(1, Math.min(20, Math.trunc(Number(args.limit)) || 5));
            const query = String(args.query ?? "").slice(0, 2_000);
            if (ctx.shared) {
              const target = typeof args.target_uri === "string" && args.target_uri && !isHidden(args.target_uri, true) ? absolute(args.target_uri, ctx.userRoot) : `${ctx.userRoot}/memories`;
              // The pinned REST list-mode shape is structured; its native MCP
              // prose has no safe URI boundary at which to remove a raced hit.
              const answer = await handlers.search({ ...hintContext, json: { query, limit, target_uri: target } });
              const result = /** @type {any} */ (answer.json).result;
              const reply = toolText(message.id, JSON.stringify(result));
              if (collectPeople) reply.result.content.push({ type: 'text', text: hintFooter((result?.memories ?? []).map(hit => hit.uri)) });
              local.push(reply);
              continue;
            }
            // The engine's list mode is answered from its structured REST rows, filtered here (`scopedListSearch`).
            const result = await scopedListSearch(ctx.sessions, hintContext, args);
            const extra = await supplementarySearch(hintContext, args, result.result, admitted);
            await noteRecalled(ctx, (/** @type {any} */ (result).result?.memories ?? []).map((/** @type {any} */ hit) => hit?.uri));
            const content = [{ type: 'text', text: JSON.stringify(result.result) },
              { type: 'text', text: searchStatusText(extra.searchStatus) }];
            const capsuleText = capsuleSearchText(extra.capsules, config.memorySourceEnvelopeEnabled === true);
            if (capsuleText) content.push({ type: 'text', text: capsuleText });
            const original = historySearchText(extra.history, { semanticSecrets: config.memoryHistorySecretRedactionEnabled === true });
            if (original) {
              const block = { type: 'text', text: original };
              if (extra.searchStatus.earlierConversations.promoted) content.unshift(block);
              else content.push(block);
            }
            if (collectPeople) content.push({ type: 'text', text: hintFooter((/** @type {any} */ (result).result?.memories ?? []).map(hit => hit.uri)) });
            local.push({ jsonrpc: "2.0", id: message.id, result: { content } });
          }
          continue;
        }
        if (name === "remember") {
          if (!admitted.learn) {
            recordGatewayWithheld(admitted.learnReason ?? "memory_off");
            local.push(toolText(message.id, /** @type {any} */ (NOT_KEPT)[admitted.learnReason ?? ""] ?? NOT_KEPT.other));
            continue;
          }
          // The same door as a captured message: what the platform wrote is not something to remember.
          const kept = [];
          for (const item of (Array.isArray(args.messages) ? args.messages : []).slice(0, 6)) {
            const decision = filterCapturedMessage({ role: item?.role, content: typeof item?.content === "string" ? item.content : "" }, { semanticSecrets: config.memoryHistorySecretRedactionEnabled === true });
            if ("drop" in decision) { recordGatewayMessage(decision.drop); continue; }
            if (decision.masked) recordGatewayMasked();
            kept.push({ role: decision.forward.role, content: decision.forward.parts.map((part) => part.text).join("\n") });
          }
          if (!kept.length) { local.push(toolText(message.id, "没有可以记下的内容。")); continue; }
          await ctx.ensureRegistered();
          if (ctx.shared) {
            if (!rememberJournal || !runtimeManager.runtimeGeneration) throw new HttpError(503, 'memory_scope_denied', 'The project memory journal is unavailable.');
            const result = await rememberJournal.execute(ctx.memoryContext, { messages: kept, clientId: message.id,
              sourceSession: admitted.sessionId ? `dsh-${admitted.sessionId}` : null,
              runtimeGeneration: runtimeManager.runtimeGeneration(ctx.project) });
            if (result.state === 'accepted') recordGatewayCommit('accepted');
            local.push(result.reply);
            continue;
          }
          if (admitted.sessionId) await noteSession(ctx.user.id, `dsh-${admitted.sessionId}`, ctx.project.id, ctx.memoryContext?.projectCreatedAt ?? ctx.project.projectCreatedAt);
          // Remember uses a one-shot engine session, so it does not inherit the captured conversation's project preamble.
          const projectLine = ctx.project.id !== CATCH_ALL_PROJECT_ID ? projectContextLine(ctx.project.name) : null;
          if (projectLine) kept.unshift({ role: 'assistant', content: projectLine });
          forward.push({ ...message, params: { ...message.params, arguments: { messages: kept } } });
          // The engine answers in prose that names the one-shot session and the task: read them into the ledger.
          afterCall.set(message.id, async (answer) => {
            const text = String(answer?.result?.content?.[0]?.text ?? "");
            const found = /session (mcp-store-[A-Za-z0-9_.@-]{1,180}), task_id=([A-Za-z0-9-]{8,64})/.exec(text);
            if (!found) return;
            recordGatewayCommit("accepted");
            try {
              await overlay?.recordCommit({ userId: ctx.user.id, archiveUri: `${ctx.userRoot}/sessions/${found[1]}/history/archive_001`, engineSession: found[1], sourceSession: admitted.sessionId ? `dsh-${admitted.sessionId}` : null, projectId: ctx.project.id,...(ctx.memoryContext?.projectCreatedAt??ctx.project.projectCreatedAt?{projectCreatedAt:ctx.memoryContext?.projectCreatedAt??ctx.project.projectCreatedAt}:{}), origin: "tool", taskId: found[2] });
            } catch { recordLedgerFailure(); }
          });
          continue;
        }
        // A targeted request must never fall back to a whole-file engine delete.
        const targeted = args.lines !== undefined || args.statement !== undefined;
        const targetsEnabled = config.memoryForgetTargetsEnabled === true;
        const target = typeof args.uri === 'string' && args.uri ? absolute(args.uri, ctx.userRoot) : null;
        const invalidLines = args.lines !== undefined && (!target || !Array.isArray(args.lines) || args.lines.length > 100
          || args.lines.some(line => typeof line !== 'string' || !line.trim() || /[\r\n]/.test(line) || line.length > 6000));
        const invalidStatement = args.statement !== undefined && (args.uri !== undefined || args.lines !== undefined
          || typeof args.statement !== 'string' || !args.statement.trim() || args.statement.length > 6000);
        if (targeted && (!targetsEnabled || !memoryTool) || invalidLines || invalidStatement) {
          const reason = !targetsEnabled || !memoryTool ? 'lines and statement require targeted forgetting to be enabled.'
            : invalidStatement ? 'statement must be 1 to 6000 characters and cannot be combined with uri or lines.'
            : 'lines requires uri and an array of at most 100 non-empty complete lines, each at most 6000 characters without line breaks.';
          local.push(rpcError(message.id, -32602, reason));
          continue;
        }
        if (args.recursive === true || (target ? !nativeMemoryFile(target, `${ctx.userRoot}/memories`) : !targetsEnabled || args.statement === undefined)) {
          recordGatewayRefusal("memory_gateway_uri_refused");
          local.push(rpcError(message.id, -32602, "uri must name one memory file of the user; recursive deletion is not supported."));
          continue;
        }
        if (admitted.learnReason === "memory_off" || admitted.learnReason === "internal_project" || admitted.learnReason === "trial") {
          recordGatewayWithheld(admitted.learnReason ?? "memory_off");
          local.push(toolText(message.id, NOT_READ.other));
          continue;
        }
        if (target && ctx.shared && await ctx.hidden(target)) { local.push(rpcError(message.id, -32602, 'This file is not a project memory.')); continue; }
        if (memoryTool) {
          const options = {
            ...(ctx.shared ? { context: ctx.memoryContext } : {}),
            ...(config.memoryForgetRequestCheckEnabled === true || targetsEnabled ? { engineSession: admitted.sessionId ? `dsh-${admitted.sessionId}` : null } : {}),
            ...(targetsEnabled && args.lines !== undefined ? { lines: args.lines } : {}),
            ...(targetsEnabled && args.statement !== undefined ? { statement: args.statement } : {}),
          };
          const outcome = await memoryTool.forget(ctx.user, ctx.project, target, Object.keys(options).length ? options : undefined);
          const status = forgetToolStatus(outcome);
          const recallScope = outcome.historyScanPending
            ? 'Earlier conversations and memory copies are still being checked. The bounded check can miss paraphrases. The original conversation is still available.'
            : 'The original conversation is still available. Other paraphrases may remain.';
          // A deferred copy scan qualifies the completed line removal; it does not turn it into a statement forget.
          const text = outcome.missingLines ? `No lines removed. Unmatched lines: ${JSON.stringify(outcome.missingLines)}. Available lines: ${JSON.stringify(outcome.availableLines)}. Retry with exact complete lines.`
            : outcome.removedLines ? `Removed ${outcome.removedLines} line(s) from: ${target}. ${outcome.fileRemoved ? "The empty file was deleted." : "Other lines were kept."} ${recallScope}`
            : outcome.historyScanPending ? `Recorded a history recall rejection for the statement and exact restatements. ${recallScope}`
            : outcome.historyRejected ? `Recorded a memory and history recall rejection for the statement. ${recallScope}`
            : outcome.removed ? `Deleted: ${target}. ${recallScope}` : `Not found: ${target}`;
          const receipt = { status, removedLines: outcome.removedLines ?? 0,
            fileRemoved: outcome.fileRemoved === true || outcome.removed === true && outcome.removedLines === undefined,
            historyRejected: outcome.historyRejected === true, historyScanPending: outcome.historyScanPending === true };
          const reply = toolText(message.id, `${text}\nForget execution status: ${status}.`);
          local.push({ ...reply, result: { ...reply.result, structuredContent: { forget: receipt } } });
        } else {
          if (ctx.shared) throw new HttpError(503, 'memory_scope_denied', 'Project memory deletion is unavailable.');
          forward.push({ ...message, params: { ...message.params, arguments: { uri: target } } });
        }
      }
      const batch = Array.isArray(incoming);
      if (!forward.length) {
        // Only notifications and nothing to say back: accepted, as the engine answers them.
        if (!local.length) return { status: 202, text: "", outcome: "local" };
        return { status: 200, json: batch ? local : local[0], outcome: "local" };
      }
      // The handshake of a new kernel waits on this: asked with the short deadline.
      if (ctx.shared) await ctx.ensureRegistered();
      const answer = await ctx.sessions.mcp(ctx.user.id, batch ? forward : forward[0], handshake ? { timeoutMs: ctx.sessions.fastTimeoutMs } : {});
      const stream = answer.contentType.includes("text/event-stream");
      /** @type {any[]} */
      let messages = [];
      if (answer.text.trim()) {
        try { messages = stream ? parseEventStream(answer.text) : [JSON.parse(answer.text)].flat(); }
        catch { throw new HttpError(502, "memory_gateway_upstream_invalid", "The memory service answered something that is not MCP."); }
      }
      for (const message of messages) {
        if (toolListIds.has(message?.id) && Array.isArray(message?.result?.tools)) {
          message.result.tools = message.result.tools.filter((/** @type {any} */ tool) => TOOL_NAMES.includes(tool?.name))
            .map((/** @type {any} */ tool) => ({ name: tool.name, ...(tool.name === 'forget' && config.memoryForgetTargetsEnabled === true && memoryTool ? TARGETED_FORGET_TOOL
              : (ctx.shared ? PROJECT_MEMORY_TOOLS : MEMORY_GATEWAY_TOOLS)[/** @type {keyof typeof MEMORY_GATEWAY_TOOLS} */ (tool.name)]) }));
          if (peopleEnabled) message.result.tools.push(...Object.entries(PERSON_MEMORY_TOOLS).map(([name, schema]) => ({ name, ...schema })));
        }
        const after = afterCall.get(message?.id);
        if (after) await after(message).catch(error => {if(error instanceof HttpError&&error.code==="memory_scope_denied")throw error;});
      }
      const all = [...messages, ...local];
      if (!all.length) return { status: answer.status, text: answer.text, contentType: answer.contentType || "application/json", outcome: "forwarded" };
      if (stream) return { status: answer.status, text: all.map((message) => `event: message\ndata: ${JSON.stringify(message)}\n\n`).join(""), contentType: "text/event-stream", outcome: "forwarded" };
      return { status: answer.status, json: batch ? all : all[0], outcome: "forwarded" };
    },
    // The engine keeps no MCP session (it sends no `Mcp-Session-Id`): there is nothing to close.
    async mcpClose() {
      return { status: 200, text: "", outcome: "local" };
    },
  };

  // Authentication is owned by the HTTP prelude; both callers below use these identical handlers and fences.
  async function dispatch({ req, url, found, route, user, project, json = undefined, origin = 'kernel' }) {
      // Liveness carries no namespace data and needs no project policy.
      const memoryContext = config.memoryRuntimeLockIsolationEnabled === true && route === 'health' ? null : await resolveContext(user, project);
      const view = memoryContext?.sessions ?? sessions;
      const shared = memoryContext?.kind === 'geo-project';
      const engineUser = /** @type {any} */ (view).engineUser(user.id);
      const userRoot = /** @type {any} */ (view).userRoot(user.id);
      /** One decision per conversation per request. @type {Map<string, Promise<import("./memoryAdmission.mjs").MemoryAdmission>>} */
      const admissions = new Map();
      /** @type {Promise<string[]> | null} */
      let hiddenList = null;
      /** @type {Promise<{uri:string,label:string,names:string[]}[]> | null} */
      let people = null;
      let sourceFiles = null;
      let aliasRemovals;
      // Only the authenticated bridge can set this header; model arguments and Mcp-Session-Id never bind a conversation.
      const toolSession = route === 'mcp' && typeof req.headers['x-evimed-memory-session'] === 'string'
        && /^[A-Za-z0-9_.@-]{1,180}$/.test(req.headers['x-evimed-memory-session']) ? req.headers['x-evimed-memory-session'] : null;
      const staged = [];
      const startedAt = now();
      const ctx = {
        route,
        stage(sessionId, entry, query, items, coverage = {}) {
          if (recordDelivery && origin === 'kernel' && sessionId) staged.push({ sessionId, entry, query, items, coverage });
        },
        memoryFileSearchMinScore: config.memoryFileSearchMinScore,
        literalFallbackEnabled: config.memoryLiteralFallbackEnabled === true,
        personMergeEnabled: config.memoryPersonMergeEnabled === true,
        personMerges: () => overlay && typeof overlay.personMerges === 'function' ? overlay.personMerges(user.id) : Promise.resolve([]),
        fileMetadata: () => overlay?.configured && typeof overlay.files === 'function' ? overlay.files(user.id) : Promise.resolve(new Map()),
        user, project, json, origin, query: url.searchParams, match: found.match, engineUser, userRoot, sessions: view, memoryContext, shared,
        account: /** @type {any} */ (view).client.account,
        readMemory: async (/** @type {string} */ uri, options = {}) => {
          const text = await view.read(user.id, uri, options);
          return overlay?.memoryForgetBody || config.memoryDeferredSummaryRebuildEnabled === true
            ? fenceWithdrawnMemoryBody(overlay, user.id, uri, text, shared ? memoryContext.namespaceId : null) : text;
        },
        ensureRegistered: () => ensureRegistered(user.id, view, memoryContext),
        checkUri: async (uri) => {
          if (!insideOwnSpace(uri, userRoot)) throw new HttpError(403, 'memory_gateway_uri_refused', 'The URI is outside the project memory context.');
          const full = absolute(uri, userRoot);
          if (!shared) return full;
          memoryContexts.assertUri(memoryContext, full);
          if (full === `${userRoot}/sessions` || full.startsWith(`${userRoot}/sessions/`)) {
            const sessionId = full.slice(`${userRoot}/sessions/`.length).split('/')[0];
            const binding = sessionId ? await memoryContexts.session(memoryContext, sessionId) : null;
            if (!binding) {
              const archive = parseArchiveUri(full), saved = archive && overlay?.configured ? await overlay.commit(user.id, archive.archiveUri) : null;
              if (!archive || archive.userRoot !== userRoot || saved?.engineSession !== archive.session || saved?.projectId !== project.id) {
                throw new HttpError(403, 'memory_gateway_uri_refused', 'This memory session is not associated with the project.');
              }
            }
          }
          return full;
        },
        inductionEnabled: !shared && config.memoryObservationInductionEnabled === true,
        recallFile: (/** @type {string} */ uri) => nativeMemoryFile(uri, `${userRoot}/memories`)
          ?? (!shared && (config.memoryObservationInductionEnabled === true || config.memoryObservationRecallEnabled === true) ? observationFile(uri, `${userRoot}/memories`) : null),
        aliasVisible: async (uri, label) => {
          if (!await ctx.personIdentityVisible(uri, `# ${label}`)) return false;
          aliasRemovals ??= overlay?.removals?.(user.id, shared ? memoryContext.namespaceId : null) ?? Promise.resolve([]);
          return !aliasWithdrawn(label, await aliasRemovals);
        },
        personIdentityVisible: async (/** @type {string} */ uri, /** @type {string} */ body) => {
          // A safe surviving body does not authorize a removed title or filename as an alias hint.
          // Use the same source-aware fence for both names, including filename fallback and redirects.
          for (const name of new Set([personLabel(uri, body), personLabel(uri, '')])) {
            if (await fenceWithdrawnMemoryBody(overlay, user.id, uri, `# ${name}`, shared ? memoryContext.namespaceId : null) === null) return false;
          }
          return true;
        },
        preferenceText: async (/** @type {string} */ uri, /** @type {string} */ text) => {
          if (config.memoryPreferenceReconcileEnabled === true && typeof memoryTool?.preferenceRecallText === 'function'
            && ['profile', 'preferences'].includes(nativeMemoryFile(uri, `${userRoot}/memories`)?.type)) {
            return memoryTool.preferenceRecallText(user.id, uri, text).catch(() => text);
          }
          return text;
        },
        recallText: async (/** @type {string} */ uri, /** @type {string} */ text, /** @type {Map<string,string[]> | undefined} */ personHints = undefined) => {
          sourceFiles ??= ctx.fileMetadata();
          const metadata = (await sourceFiles).get(uri);
          const original = text;
          let sourceUnit;
          text = await ctx.preferenceText(uri, text);
          if (config.memorySourceEnvelopeEnabled === true && ctx.origin !== 'agent-api') {
            const origins = await overlay?.originsOf?.(user.id, [uri]).catch(() => new Map());
            const bound = visibleStatementSources(original, origins?.get(uri), { safetyProjection: Boolean(metadata?.safetySource) });
            // Keep the whole fenced body. A line map may clarify an attribution but never replaces its context.
            const source = memoryEnvelope(metadata);
            sourceUnit = { source, ...memoryQuoteUnit(text, source, bound) };
            text = JSON.stringify(sourceUnit);
          } else if (metadata && ['origin', 'attribution', 'speaker', 'asOf', 'updatedAt', 'earlierValue'].some(key => metadata[key] != null)) text = `[Memory source ${memorySourceLabel(metadata)}]\n${text}`;
          if (observationFile(uri, `${userRoot}/memories`)) {
            const usage = JSON.stringify({
              scope: 'Use this observation only as context for the current answer.',
              futureDefault: 'Do not infer or promise a default for future tasks from this observation.',
              confirmation: 'If the user appears to want this as a lasting practice, ask whether they want you to remember it.',
            });
            return `[seen once — observed choice, not a standing preference]\n[Observation usage ${usage}]\n${text}`;
          }
          if (config.memoryPersonAliasHintEnabled !== true || nativeMemoryFile(uri, `${userRoot}/memories`)?.type !== 'people') return text;
          if (sourceUnit && sourceUnit.text !== original || !await ctx.personIdentityVisible(uri, original)) return text;
          if (!people) people = (async () => {
            const candidates = await view.tree(user.id, `${userRoot}/memories/people`, { levelLimit: 1, maxNodes: 200 }).catch(() => []);
            const rows = [];
            for (const entry of candidates.slice(0, 200)) {
              if (entry.isDir || nativeMemoryFile(entry.uri, `${userRoot}/memories`)?.type !== 'people' || await ctx.hidden(entry.uri)) continue;
              const body = await ctx.readMemory(entry.uri).catch(() => null);
              if (body !== null && await ctx.personIdentityVisible(entry.uri, body)) {
                const label = personLabel(entry.uri, body);
                rows.push({ uri: entry.uri, label, names: personHintNames(label, body) });
              }
            }
            return rows;
          })();
          const label = personLabel(uri, original);
          const names = personHintNames(label, original);
          const projectScope = personProjectScope(metadata?.projectId), files = await sourceFiles;
          const distinct = config.memoryPersonMergeEnabled === true ? await personEdges.dismissed(user.id) : new Set();
          const sameScope = row => personProjectScope(files.get(row.uri)?.projectId) === projectScope;
          const siblings = (await people).filter(row => {
            if (row.uri === uri || distinct.has(personPairId(uri, row.uri))) return false;
            if (sameScope(row)) return personNamesSuggestPair(names, row.names);
            // Visible titles can suggest a portable read. Body-declared aliases and confirmation pairs stay project-scoped.
            return !shared && config.memoryPeopleAcrossProjectsEnabled === true && personNamesSuggestPair([label], [row.label]);
          }).slice(0, 8);
          if (!siblings.length) return text;
          personHints?.set(uri, siblings.filter(sameScope).map(row => personPairId(uri, row.uri)));
          const hint = `Related people files (possibly the same person — not confirmed; ask the user or report separately; never mix their facts):\n`
            + siblings.map(row => `- ${row.label}: ${row.uri}`).join('\n');
          return sourceUnit ? JSON.stringify({ ...sourceUnit, relatedPeopleHint: hint }) : `${text}\n\n${hint}`;
        },
        admit: (/** @type {string | null} */ engineSessionId, /** @type {number | null} */ at = null) => {
          engineSessionId = toolSession ? `dsh-${toolSession}` : engineSessionId;
          const key = `${engineSessionId ?? ""}\u0000${at ?? ""}`;
          if (!admissions.has(key)) admissions.set(key, origin === 'agent-api' ? admission.admit({ user, project, engineSessionId, at, allowRunningFallback: false }) : scopedAdmission(user, project, engineSessionId, at, memoryContext));
          return /** @type {Promise<import("./memoryAdmission.mjs").MemoryAdmission>} */ (admissions.get(key));
        },
        // What recall never reads: the derived index subtree and the files the person marked sensitive.
        hiddenSet: () => {
          hiddenList ??= (async () => {
            // A failed privacy lookup is not evidence that every file is public: the request fails (as an upstream failure on the
            // personal path, 2026-10-24; by name on a project's shared one), and nothing is searched unfiltered.
            const sensitive = !overlay?.configured ? [] : shared ? await overlay.sensitiveUris(user.id).catch(() => {
              throw new HttpError(503, 'memory_scope_denied', 'The memory privacy state is unavailable.');
            }) : await overlay.sensitiveUris(user.id);
            if (shared) await ctx.ensureRegistered();
            // Another named project's card, decisions, working facts, open items and recent work: a rule given for one project ("this
            // project's deliverables in English") is that project's, and a conversation elsewhere that searched for it applied it there
            // (S7, 2026-10-27). The personal namespace only; a shared project's namespace holds its own project alone.
            const otherProjects = shared || !overlay?.configured || typeof overlay.otherProjectUris !== "function" ? [] : await overlay.otherProjectUris(user.id, project.id, 10000, {
              peopleAcrossProjects: config.memoryPeopleAcrossProjectsEnabled === true, memoryRoot: `${userRoot}/memories` });
            // Observations remain hidden by default and in shared namespaces; opt-in personal recall labels them.
            return [`${userRoot}/memories/${DERIVED_INDEX_SEGMENT}`, ...(shared || config.memoryObservationInductionEnabled !== true && config.memoryObservationRecallEnabled !== true ? [`${userRoot}/memories/${OBSERVATIONS_SEGMENT}`] : []), ...otherProjects,
              ...(shared ? [`${userRoot}/memories/profile.md`, `${userRoot}/memories/.overview.md`, `${userRoot}/memories/.abstract.md`, ...await privatePreferences(ctx)] : []),
              ...sensitive.filter((/** @type {string} */ uri) => !shared || uri === userRoot || uri.startsWith(`${userRoot}/`))];
          })();
          return hiddenList;
        },
        hidden: async (/** @type {string} */ uri, directory = false) => isMemorySummary(uri) || (await ctx.hiddenSet()).some((prefix) => uri === prefix || uri.startsWith(`${prefix}/`))
          || shared && !projectMemoryVisible(uri, userRoot, view.memoryTypes, directory),
        // `exclude_uris` of a search: the account-shared areas hold nothing of this user's and their scaffolding ranks as hits.
        excluded: async (/** @type {unknown[]} */ given, context = false) => {
          const mandatory = ["viking://resources", "viking://agent", `${userRoot}/resources`, ...(await ctx.hiddenSet())];
          // A context search also excludes the summaries of every directory above a protected file: they can describe it.
          if (context) for (const protectedUri of [...mandatory]) {
            if (!protectedUri.startsWith(`${userRoot}/`)) continue;
            let ancestor = protectedUri.endsWith(".md") ? protectedUri.slice(0, protectedUri.lastIndexOf("/")) : protectedUri;
            while (ancestor === userRoot || ancestor.startsWith(`${userRoot}/`)) {
              mandatory.push(`${ancestor}/.abstract.md`, `${ancestor}/.overview.md`);
              ancestor = ancestor.slice(0, ancestor.lastIndexOf("/"));
            }
          }
          const required = [...new Set(mandatory)];
          // Sent upstream only by a context search, whose required exclusions never truncate: over the engine's bound the search
          // is refused, not run half-filtered.
          if (context && required.length > 200) {
            throw shared ? new HttpError(503, 'memory_scope_denied', 'The complete memory privacy filter exceeds the engine query limit.')
              : new HttpError(503, "memory_gateway_exclusions_unavailable", "Complete context exclusions exceed the native search limit.");
          }
          const exclusions = [...new Set([...required, ...given.filter(uri => typeof uri === "string" && uri.length <= 600)])];
          // List mode sends none of it (the engine refuses context-only fields there): its rows are filtered against the whole list.
          if (!context) return exclusions;
          // The personal path refuses a caller's extras that would not fit; a project's shared one keeps the required ones and drops extras.
          if (!shared && exclusions.length > 200) throw new HttpError(503, "memory_gateway_exclusions_unavailable", "Complete context exclusions exceed the native search limit.");
          return exclusions.slice(0, 200);
        },
      };
      const deletionVersion = sourceDeletion ? await sourceDeletion.version(user.id) : null;
      // Only the routes that write are fenced here; a read never takes the owner's fence. `mcp` is fenced where it writes: its remember and forget
      // calls go through the engine client (every non-GET request) and the store, each of which takes the fence itself.
      const writes = route === 'sessionCreate' || route === 'messageWrite' || route === 'commit';
      let answer = writes ? await withNativeMemoryWrite(overlay?.database,user.id,()=>handlers[route](ctx)) : await handlers[route](ctx);
      if (sourceDeletion && await sourceDeletion.version(user.id) !== deletionVersion) throw new HttpError(503, 'memory_gateway_source_changed', 'The source privacy state changed during this request.');
      let receiptItems = staged.map(row => row.items);
      if (config.memoryHistorySecretRedactionEnabled === true && ['search','mcp'].includes(route)) {
        // One account filter after all search blocks have been assembled. A
        // failed privacy lookup returns no result, never an unfiltered answer.
        if (!historySecrets) throw new HttpError(503,'memory_gateway_secret_filter_unavailable','The memory privacy state is unavailable.');
        const filter = async value => {
          if (!staged.length) return historySecrets.filterValue(user.id, value);
          const [wire, items] = await historySecrets.filterValue(user.id, [value, receiptItems]);
          receiptItems = items;
          return wire;
        };
        if ('json' in answer) answer = { ...answer,json:await filter(answer.json) };
        else if ('text' in answer && answer.text) {
          const stream = 'contentType' in answer && String(answer.contentType).includes('text/event-stream');
          const value = stream ? parseEventStream(answer.text) : JSON.parse(answer.text);
          const safe = await filter(value);
          answer = { ...answer,text:stream ? safe.map(message=>`event: message\ndata: ${JSON.stringify(message)}\n\n`).join('') : JSON.stringify(safe) };
        }
      }
      if (staged.length && answer.status === 200) {
        // Redact the reference inputs as well as the wire. A failed audit is never a delivery.

        const at = new Date(now()).toISOString();
        return { ...answer, deliveries: staged.map((row, i) => ({ project, sessionId: staged[i].sessionId, startedAt,
          operation: recallOperation({ ...row, items: receiptItems[i], id: randomUUID(), at }) })) };
      }
      return answer;
  }

  // Only the fixed startup reads are callable by an API identity. No URI, session, role or write handler is accepted.
  async function opening({ userId, projectId }) {
    if (!enabled) throw new HttpError(503, 'memory_engine_unavailable', 'The memory service is unavailable.');
    const user = await store.userById(userId);
    if (!user) throw new HttpError(401, 'memory_gateway_unauthenticated', 'Unknown memory account.');
    const project = await store.requireProject(user, projectId);
    const context = await resolveContext(user, project);
    if (context?.kind === 'geo-project') throw new HttpError(403, 'memory_scope_denied', 'Shared namespaces are not available here.');
    const root = (context?.sessions ?? sessions).userRoot(user.id);
    const paths = [
      ['profile', `/api/v1/content/read?uri=${encodeURIComponent(`${root}/memories/profile.md`)}`],
      ...['preferences', 'entities'].map(name => [name, `/api/v1/fs/ls?uri=${encodeURIComponent(`${root}/memories/${name}`)}&output=agent&recursive=true&abs_limit=512&node_limit=512`]),
    ];
    const parts = [];
    for (const [name, path] of paths) {
      const route = name === 'profile' ? 'read' : 'list';
      const answer = await dispatch({ req: { headers: {} }, url: new URL(path, 'http://evimed.local'),
        found: { match: [] }, route, user, project, origin: 'agent-api' });
      if (answer.status !== 200 && answer.status !== 404) throw new HttpError(answer.status, 'memory_engine_unavailable', 'Opening memory could not be read.');
      parts.push({ name, path, value: /** @type {any} */ (answer.json)?.result ?? null, omitted: answer.outcome === 'withheld' || answer.status === 404,
        ...(name === 'profile' && 'elided' in answer ? { elided: answer.elided } : {}) });
    }
    return parts;
  }

  const handle = async (/** @type {any} */ req, /** @type {any} */ res, /** @type {((failure: any) => void) | undefined} */ onFailure) => {
    let route = "unknown";
    const send = (/** @type {{ status: number, json?: unknown, text?: string, contentType?: string }} */ answer) => {
      const body = answer.json !== undefined ? JSON.stringify(answer.json) : (answer.text ?? "");
      res.writeHead(answer.status, { "Content-Type": answer.contentType ?? "application/json", "Cache-Control": "no-store" });
      res.end(body);
    };
    try {
      const url = new URL(req.url, "http://evimed.local");
      const rest = url.pathname.slice(MEMORY_GATEWAY_PATH.length);
      const found = ROUTES.map(([method, pattern, name]) => ({ method, match: /** @type {RegExp} */ (pattern).exec(rest), name }))
        .find((candidate) => candidate.method === req.method && candidate.match);
      route = found ? String(found.name) : "unknown";
      if (!enabled) throw new HttpError(404, "memory_gateway_disabled", "The memory gateway is not available in this deployment.");
      const token = /^Bearer ([^\s]+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
      /** @type {{ userId: string, projectId: string }} */
      let identity;
      try { identity = await runtimeManager.assertActiveEviMedWorkloadToken(token); }
      catch { throw new HttpError(401, "memory_gateway_unauthenticated", "The memory gateway does not know this caller."); }
      // A caller cannot assert a role, and the identity headers it sends are never read.
      if (req.headers["x-openviking-role"] !== undefined) throw new HttpError(403, "memory_gateway_role_refused", "A caller cannot assert a role.");
      if (!found) throw new HttpError(404, "memory_gateway_route_refused", `${req.method} is not a memory gateway route here.`);
      const user = await store.userById(identity.userId);
      if (!user) throw new HttpError(401, "memory_gateway_unauthenticated", "The memory gateway does not know this caller.");
      const project = await store.requireProject(user, identity.projectId);
      if (overLimit(requestWindows, JSON.stringify([identity.userId, identity.projectId]), 60_000, ratePerMinute)) {
        throw new HttpError(429, "memory_gateway_rate_limited", "Too many memory requests.");
      }
      const raw = req.method === "GET" || req.method === "DELETE" ? Buffer.alloc(0) : await readBody(req);
      let json;
      if (raw.length) {
        try { json = JSON.parse(raw.toString("utf8")); }
        catch { throw new HttpError(400, "memory_gateway_body_invalid", "The request body is not JSON."); }
      }
      // Body streaming may outlive a runtime stop, a rotation or an account's removal.
      if (raw.length) await runtimeManager.assertActiveEviMedWorkloadToken(token).catch(() => { throw new HttpError(401, "memory_gateway_unauthenticated", "The memory gateway does not know this caller."); });
      const answer = await dispatch({ req, url, found, route, user, project, json });
      recordGatewayRequest(route, answer.outcome);
      if ('deliveries' in answer && answer.deliveries.length) res.once('finish', () => {
        void Promise.all(answer.deliveries.map(row => recordDelivery(row))).catch(() => recordRecallNote('receipt_failed'));
      });
      send(answer);
    } catch (error) {
      // These internal privacy failures are safe to name, but their raw messages
      // may contain provider/source details. A retry is explicit, never a claim
      // that the tool queued work: statement-only calls have no archived commit.
      const privacyCode = String(/** @type {any} */ (error)?.code ?? '');
      if (/^(?:memory_history_|forget_request_)/.test(privacyCode) && ALL_ERROR_CODES.includes(privacyCode)) {
        recordGatewayRefusal(privacyCode);
        recordGatewayRequest(route, 'refused');
        onFailure?.({ code: privacyCode, status: 503 });
        const message = privacyCode === 'memory_history_privacy_unavailable'
          ? 'The privacy check of earlier conversations is temporarily unavailable. Retry this operation later. Do not claim forgetting is complete or that an automatic retry was scheduled.'
          : 'The memory privacy operation could not complete. Do not claim completion; retry after the named condition is resolved.';
        if (!res.headersSent) send({ status: 503, json: refusal(privacyCode, message) });
        return;
      }
      const own = error instanceof HttpError && (/^memory_gateway_/.test(error.code) || error.code === 'memory_scope_denied'
        || (error.code === 'memory_payload_invalid' && error.status === 400));
      if (own) {
        recordGatewayRefusal(/** @type {HttpError} */ (error).code);
        recordGatewayRequest(route, "refused");
        onFailure?.({ code: /** @type {HttpError} */ (error).code, status: /** @type {HttpError} */ (error).status });
        if (!res.headersSent) send({ status: /** @type {HttpError} */ (error).status, json: refusal(/** @type {HttpError} */ (error).code, /** @type {HttpError} */ (error).message) });
        return;
      }
      const code = error instanceof HttpError ? error.code : "";
      if (/^(?:memory_index_|openviking_)/.test(code)) {
        const failure = upstreamFailure(error);
        recordGatewayRequest(route, failure.outcome);
        if (failure.failure) onFailure?.({ code: failure.failure, status: failure.status });
        if (!res.headersSent) send(failure);
        return;
      }
      // Not the engine's and not this gateway's: the project is gone, a store could not be read, or a defect here.
      const status = error instanceof HttpError ? error.status : 502;
      recordGatewayRequest(route, "failed");
      // Keep stable internal codes (including SQLSTATE) in the existing server error ledger,
      // never raw messages, SQL, source text or provider details in either surface.
      const diagnostic = String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? '');
      const logCode = /^(?:[a-z][a-z0-9]*_[a-z0-9_]{1,100}|[0-9A-Z]{5})$/.test(diagnostic) ? diagnostic : 'memory_gateway_failed';
      onFailure?.({ code: code || logCode, status });
      if (!res.headersSent) send({ status, json: refusal(code || "memory_gateway_failed", "The memory gateway could not answer.") });
    }
  };

  /**
   * The control plane commits a conversation of its own accord (`nativeTurnCommit.mjs`): the plugin commits at a token
   * threshold no ordinary conversation reaches, and when its session is disposed, which for a running runtime is hours away.
   * It goes through the same function as the route above, so the commit follows the same admission, the same hourly
   * bound and lands in the same ledger. Nothing is faked: an engine that does not answer throws.
   * `admitted` is the decision the caller already has; without it the admission is asked here.
   * @type {MemoryGatewayCommitSession}
   */
  const commitSession = async ({ user, project, engineSessionId, sourceEngineSessionId = engineSessionId, admitted = null, keepRecentCount = 0, context = null }) => {
    if (!enabled) return { status: 404, json: null, outcome: "refused", commit: /** @type {const} */ ("not_learning") };
    if (!new RegExp(`^${SESSION}$`).test(String(engineSessionId))) throw new HttpError(400, "memory_gateway_body_invalid", "A session id is required.");
    return withNativeMemoryWrite(overlay?.database,user.id,async()=>{
      const resolved = await resolveContext(user, project, context);
      // A control-plane startup materialization commits a fresh session, with capture authority from its original turn.
      // This argument is internal only; HTTP commit requests always prove the session they name.
      const decision = await scopedAdmission(user, project, sourceEngineSessionId, null, resolved, admitted);
      return commitEngineSession({ user, project, sessionId: engineSessionId, admitted: decision, keepRecentCount, context: resolved });
    });
  };

  return Object.assign(handle, { commitSession, opening });
}
