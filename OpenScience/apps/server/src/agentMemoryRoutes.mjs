import { readStatus, withReadStatus } from './memoryReadStatus.mjs';
import { withMemoryPayer } from './agentMemoryBilling.mjs';
import { ingestConversation, recordWorkSignal } from './agentMemoryHost.mjs';
import { shareForAgent, sharingActions } from './agentMemorySharing.mjs';
import { rememberSource, rememberAdmission } from './agentMemoryRemember.mjs';
import { contextForAgent } from './agentMemoryContext.mjs';
import { agentMemoryAvailable, agentMemoryDisabled } from './agentMemoryAvailability.mjs';
import { createHash } from "node:crypto";
import { CAPSULE_FACT_KINDS, privateByDefault } from "@evimed/domain";
import { AGENT_RECALL_MAX_CAPSULES, AGENT_RECALL_METHOD_MODES, nativeRecallSource, recallForAgent } from "./agentMemoryRecall.mjs";
import { memoryBoard, methodAction, methodDetail, noteAction, recordAction } from "./agentMemoryBoard.mjs";
import { OBSERVATION_FIELDS, readObservation } from "./agentMemoryObservations.mjs";
import { HttpError, readJson, sendJson } from "./security.mjs";
import { AGENT_ACCOUNT_REQUESTS_PER_MINUTE, AGENT_KEY_REQUESTS_PER_MINUTE as RATE_LIMIT_PER_MINUTE, assertAgentSubject, subjectAccountId } from "./agentApiKeys.mjs";
import { agentMemoryOpenApi } from "./agentMemoryOpenApi.mjs";
import { isPlatformAccount } from "./platformAccount.mjs";
import { forgetForAgent, forgottenForAgent, pendingForgetFilter } from './agentMemoryForget.mjs';

/**
 * The memory API an agent that is not ours calls.
 *
 * Hidden knowledge: this is deliberately not a new service. Every verb below
 * already existed and was already reachable — `recall` and `note` from the
 * runtime over `/internal/capsules/v1`, `records` from the browser over
 * `/api/memory/records`. What was missing was never the logic; it was a
 * credential an external caller could hold (`agentApiKeys`) and a surface that
 * did not assume a browser session or a container we minted. Building a second
 * implementation of recall for external callers is how the two would diverge,
 * and the divergence would be invisible until an external agent got a different
 * answer from the same store.
 *
 * Three rules that are properties of this surface rather than of the services
 * underneath it, and each one is here because the caller is not ours:
 *
 *  1. **Proposals require confirmation.** A note arrives as an
 *     `inferred` candidate and an episode as a pending candidate note; the
 *     parameter that would say otherwise does not exist. A model's claim that its
 *     user said something outright is not the user saying it, and an external
 *     agent's claim is one more step removed. The account owner confirms, or does
 *     not. Directly stated memory has its own memory.remember scope and source receipt.
 *  2. **Scope comes from the key.** A key bound to a project cannot read or
 *     write outside it, and no request field can widen that. An integration
 *     key may name the person a request is for (`X-Subject`), and then every
 *     read and write is that person's account and nobody else's; without the
 *     header it is the key's own account — the institution's (agentApiKeys.mjs).
 *  3. **`episodes` is an input, not an import.** An external agent posts what
 *     happened — the turns — and what, if anything, is worth remembering is
 *     decided by the engine's own extraction after the owner confirms (see
 *     below). Directly stated memories use the page's real one-message engine
 *     session; that source is not an imported external conversation.
 *
 * An account's memory is the engine's own files (`nativeMemory`, the store the memory page uses): `/recall` reads them, `/records`,
 * `/dashboard` and every record act go to them (a forget removes the file from the engine, with the page's undo), and `/episodes` stages
 * a pending candidate note: the whole role-labelled transcript stays in that candidate, and confirming it (`POST /notes/{id}/confirm`)
 * sends only the person's own statements through the gateway's captured-message filter into a durable admission, from which the
 * engine's extraction writes what it finds. The legacy engine that kept a second set of records in PostgreSQL — pending records, a confirm
 * step on them, a platform-side extractor behind `/episodes` — was deleted on 2026-10-25, and with it the `engine` field and the
 * `X-Memory-Engine` header this API carried for two days. Notes (`/note`), observations and methods are the capsule store's and the
 * learning ledger's.
 *
 * @module agentMemoryRoutes
 */

export const AGENT_MEMORY_PATH = "/api/agent-memory/v1";

const MAX_RESPONSE_BYTES = 1024 * 1024;

/** Every operation this surface serves, as the root lists them. A contract test
 *  holds the OpenAPI description's paths to exactly this list. */
export const AGENT_MEMORY_ENDPOINTS = Object.freeze([
  "POST /recall", "POST /note", "GET /records", "POST /episodes",
  "POST /forget", "GET /forgotten", "GET /context", "POST /remember",
  "POST /conversations", "POST /work-events", "POST /sharing", "POST /observations", "GET /dashboard", "PUT /settings",
  "PATCH /records/{id}", "POST /records/{id}/confirm", "POST /records/{id}/forget", "POST /records/{id}/restore", "POST /records/{id}/undo",
  "GET /methods/{id}", "POST /methods/{id}/retire", "POST /methods/{id}/restore", "POST /methods/{id}/rollback",
  "POST /notes/{id}/confirm", "POST /notes/{id}/reject",
  "DELETE /subject",
]);

/** The fields each request body may carry, by operation. A contract test holds
 *  the OpenAPI description's request schemas to exactly these lists. */
export const AGENT_MEMORY_REQUEST_FIELDS = Object.freeze({
  recall: Object.freeze(["query", "projectId", "limit", "factKinds", "since", "scope", "capsuleIds", "methods", "include"]),
  note: Object.freeze(["factKind", "content", "projectId"]),
  episodes: Object.freeze(["projectId", "sessionId", "messages"]),
  remember: Object.freeze(["statement", "source", "projectId"]),
  forget: Object.freeze(["recordId", "lines", "statement", "projectId"]),
  observations: OBSERVATION_FIELDS,
});

/** @param {any} value @param {string} label @param {number} max */
function boundedString(value, label, max) {
  const text = String(value ?? "").trim();
  if (!text || text.length > max) throw new HttpError(400, "agent_memory_payload_invalid", `${label} must be 1–${max} characters.`);
  return text;
}

/** @param {any} body @param {readonly string[]} allowed */
function fields(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "agent_memory_payload_invalid", "The request body must be an object.");
  }
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    throw new HttpError(400, "agent_memory_payload_invalid", `Unsupported field(s): ${unknown.sort().join(", ")}.`);
  }
  return body;
}

/**
 * @param {{
 *   config: any, apiKeys: any, store: any, memorySettings: any, capsules: any,
 *   meter?: any, workEvidence?: any, shareServices?: any, learning?: any, observations?: any, nativeMemory?: any, admission?: any, openingContext?: any, historySearch?: ((input: any) => Promise<any[]>) | null,
 *   deleteSubject?: ((ownerId: string, subjectAccountId: string) => Promise<number>) | null,
 *   audit?: ((event: string, status: string, details: Record<string, unknown>) => unknown) | null,
 *   resolveAgentKey?: (request: any, token: string | undefined) => Promise<any>,
 * }} dependencies
 * @returns {(req: any, res: any) => Promise<boolean>}
 */
export function createAgentMemoryRoutes({
  config, apiKeys, store, memorySettings, capsules, learning = null,
  meter = null, workEvidence = () => null, shareServices = null, observations = null, nativeMemory = null, admission = null, openingContext = null, historySearch = null, deleteSubject = null, audit = null,
  resolveAgentKey = (_request, token) => apiKeys.resolve(token),
}) {
  return async function agentMemoryRoutes(req, res) {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== AGENT_MEMORY_PATH && !url.pathname.startsWith(`${AGENT_MEMORY_PATH}/`)) return false;
    // Off by default and named when off. This publishes an account's memory to
    // whoever holds a key; a deployment turns it on deliberately.
    if (!agentMemoryAvailable(config)) throw agentMemoryDisabled();
    if (!apiKeys) throw new HttpError(503, "product_state_unavailable", "The agent memory API requires durable storage.");

    // Before the key check: the description is not a secret, and an integrator
    // reading it is how they find out what a key would let them do. Still
    // behind the enable switch, so a deployment that has not turned this on
    // does not advertise it either.
    const openapi = url.pathname === `${AGENT_MEMORY_PATH}/openapi.json` && (req.method ?? "GET") === "GET";
    if (openapi && config.agentMemoryApiEnabled === true) {
      sendJson(res, 200, agentMemoryOpenApi({ basePath: AGENT_MEMORY_PATH, rateLimitPerMinute: config.businessRateLimitsEnabled === false ? null : RATE_LIMIT_PER_MINUTE }));
      return true;
    }

    const token = /^Bearer ([^\s]+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
    let identity;
    try { identity = await resolveAgentKey(req, token); }
    catch (error) {
      if (config.agentMemoryApiEnabled !== true) throw agentMemoryDisabled();
      throw error;
    }
    const keyAccount = await store.userById(identity.userId);
    if (!agentMemoryAvailable(config, keyAccount) && config.agentMemoryApiEnabled !== true) throw agentMemoryDisabled();
    if (openapi && agentMemoryAvailable(config, keyAccount)) {
      sendJson(res, 200, agentMemoryOpenApi({ basePath: AGENT_MEMORY_PATH, rateLimitPerMinute: config.businessRateLimitsEnabled === false ? null : RATE_LIMIT_PER_MINUTE }));
      return true;
    }
    // A key that resolves to the platform's publishing account is no key: nothing speaks for that account.
    if (!keyAccount || isPlatformAccount(keyAccount)) throw new HttpError(401, "agent_key_invalid", "The API key is not valid.");

    const historyProof = req.headers['x-evimed-history-proof'] === '1';
    const action = url.pathname.slice(AGENT_MEMORY_PATH.length).replace(/^\//, "");
    const method = req.method ?? "GET";
    const operation = AGENT_MEMORY_ENDPOINTS.find(endpoint => {
      const [verb, template] = endpoint.split(" ");
      const parts = template.slice(1).split("/");
      const actual = action.split("/");
      return verb === method && parts.length === actual.length && parts.every((part, i) => part === "{id}" || part === actual[i]);
    }) ?? (action === "" && method === "GET" ? "GET /" : "unknown");
    const refused = error => audit?.('agent-memory.request', 'refused', {
      keyId: identity.keyId, userId: keyAccount.id, operation, code: error.code,
    });
    let subject;
    try {
      if (config.businessRateLimitsEnabled !== false) await apiKeys.countMemoryRequest?.(identity.userId, identity.keyId);
      const named = req.headers['x-subject'];
      if (named !== undefined && !identity.subjects) {
        throw new HttpError(400, 'agent_key_subject_unsupported', 'Only an integration key may name a subject.');
      }
      subject = named === undefined ? null : assertAgentSubject(Array.isArray(named) ? '' : named);
    } catch (error) {
      await refused(error);
      throw error;
    }
    /**
     * The account this request reads and writes: the subject's, or the key's
     * own. A subject is given its account the first time something is written
     * for it; a read of one that has none creates nothing and is answered as
     * an empty account (`null` here), which is what it is.
     * @param {{ create: boolean }} options
     */
    const accountFor = async ({ create }) => {
      if (!subject) return keyAccount;
      const id = create
        ? (await apiKeys.subjectAccount(keyAccount.id, subject)).userId
        : await apiKeys.findSubjectAccount(keyAccount.id, subject);
      if (!id) return null;
      const found = await store.userById(id);
      if (!found) throw new HttpError(503, "agent_subject_unavailable", "This subject's memory is unavailable.");
      return found;
    };

    /**
     * The memory engine's store for an account — and a refusal by name when the deployment cannot reach the engine. Null for a
     * subject with no account, which has no memory to read: an empty answer, not a refusal.
     * @param {any} user
     */
    const nativeFor = async (user) => {
      if (!user) return null;
      if (!nativeMemory?.configured) throw new HttpError(503, "memory_engine_unavailable", "The memory service is unavailable.");
      return nativeMemory;
    };

    /** @param {string} scope */
    const requireScope = (scope) => {
      if (!identity.scopes.includes(scope)) {
        throw new HttpError(403, "agent_key_scope_denied", `This API key does not carry the ${scope} scope.`);
      }
    };
    /** A project the key is allowed to name. A key bound to one project may
     * name that one or none; an unbound key may name any project of its own
     * account, and `requireProject` is what checks the ownership. A subject's
     * account has the one project every account starts with; the institution's
     * projects are the institution's.
     * @param {any} user @param {unknown} requested */
    const projectOf = async (user, requested) => {
      if (subject) {
        if (requested != null && String(requested) !== "default") {
          throw new HttpError(400, "agent_subject_project_unsupported", "A subject's memory has one project, \"default\"; name it or name none.");
        }
        if (requested == null) return null;
        // A subject with no memory yet has no project to make on a read.
        if (user) await store.requireProject(user, "default");
        return "default";
      }
      const wanted = requested == null ? identity.projectId : String(requested);
      if (identity.projectId && wanted !== identity.projectId) {
        throw new HttpError(403, "agent_key_project_denied", "This API key is bound to a different project.");
      }
      if (wanted == null) return null;
      const project = await store.requireProject(user, wanted);
      if (nativeMemory?.memoryContexts && (await nativeMemory.memoryContexts.forProject(project)).kind !== 'owned') {
        throw new HttpError(403, 'memory_scope_denied', 'Shared project memory is unavailable through this API.');
      }
      return wanted;
    };

    const reply = async (status, payload) => {
      const json = JSON.stringify(payload);
      if (Buffer.byteLength(json) > MAX_RESPONSE_BYTES) throw new HttpError(413, "agent_memory_response_too_large", "Request fewer records or a smaller result.");
      await audit?.("agent-memory.request", "completed", { keyId: identity.keyId, userId: keyAccount.id,
        subjectAccountId: subject ? subjectAccountId(keyAccount.id, subject) : null, operation });
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(json);
    };
    const payer = { ownerId: keyAccount.id, generation: keyAccount.accountCreatedAt, chargeWallet: config.evimedCreditsEnabled === true, keyId: identity.keyId,
      projectId: identity.projectId ?? 'default', model: config.deepseekModel, operation };
    try {
      return await withMemoryPayer(meter ? { payer, meter } : null, serve);
    } catch (error) {
      await refused(error);
      throw error;
    }
    async function serve() {
      const body = ["POST", "PUT", "PATCH"].includes(method) ? await readJson(req, Math.min(config.maxJsonBytes ?? 1_048_576, 256 * 1024)) : null;
      /** The dashboard's acts leave an audit line: which key, which account,
       *  what. Never the subject's own identifier — the account id is its digest.
       *  @param {string} event @param {any} user @param {Record<string, unknown>} [details] */
      const trail = async (event, user, details = {}) => {
        if (audit) await audit(`agent-memory.${event}`, "completed", { keyId: identity.keyId, userId: user?.id ?? null, ...details });
      };
      /** `records/<id>/<act>` and the like: the id and the act, or null. @param {string} prefix */
      const target = (prefix) => {
        const match = new RegExp(`^${prefix}/([^/]+)(?:/([a-z]+))?$`).exec(action);
        if (!match) return null;
        let id;
        try { id = decodeURIComponent(match[1]); } catch { throw new HttpError(400, "agent_memory_payload_invalid", "Invalid identifier."); }
        if (!id || id.length > 200 || [...id].some((character) => character.charCodeAt(0) < 32)) {
          throw new HttpError(400, "agent_memory_payload_invalid", "Invalid identifier.");
        }
        return { id, act: match[2] ?? "" };
      };

      if (['conversations', 'work-events'].includes(action) && method === 'POST') {
        const ingest = action === 'conversations';
        requireScope(ingest ? 'memory.ingest' : 'learning.signal');
        const input = fields(body, ingest ? ['projectId', 'sessionId', 'messages', 'attended'] :
          ['projectId', 'conversationId', 'messageIndex', 'saidAt', 'text', 'methodId', 'recordId', 'digest']);
        const user = await accountFor({ create: false });
        if (!user) throw new HttpError(404, 'memory_not_found', 'No memory account.');
        const project = await store.requireProject(user, (await projectOf(user, input.projectId)) ?? 'default');
        const native = await nativeFor(user);
        const evidence = workEvidence();
        if (!native?.externalRememberEnabled || !admission || (!ingest && !evidence)) throw new HttpError(503, 'memory_engine_unavailable', 'External host service unavailable.');
        await meter?.admit(payer);
        const params = { user, project, identity, input, billing: payer };
        const data = ingest ? await ingestConversation({ native, admission }, params)
          : await recordWorkSignal({ native, admission, learning, ...evidence }, params);
        await reply(ingest ? 202 : 200, { data });
        return true;
      }

      if (action === 'sharing' && method === 'POST') {
        requireScope('memory.share');
        if (identity.projectId || subject) throw new HttpError(403, 'agent_key_project_denied', 'Sharing requires the account owner.');
        if (!shareServices) throw new HttpError(404, 'capsule_share_not_enabled', 'Capsule sharing is unavailable.');
        if (['deliver', 'createLink', 'importLink', 'importDelivery', 'importFile', 'previewFile', 'exportFile'].includes(body?.action)) await meter?.admit(payer);
        const result = await shareForAgent(shareServices, keyAccount, body);
        await trail(`sharing.${body.action}`, keyAccount);
        await reply(200, { data: result });
        return true;
      }

      if (action === 'remember' && method === 'POST') {
        requireScope('memory.remember');
        const input = fields(body, AGENT_MEMORY_REQUEST_FIELDS.remember);
        const source = rememberSource(input);
        const user = await accountFor({ create: false });
        if (!user) throw new HttpError(404, 'memory_not_found', 'No such memory account.');
        const projectId = await projectOf(user, input.projectId);
        const project = await store.requireProject(user, projectId ?? 'default');
        const native = await nativeFor(user);
        if (!native?.externalRememberEnabled) throw new HttpError(503, 'memory_engine_unavailable', 'External remember admission is unavailable.');
        await rememberAdmission({ native, admission }, { user, project, at: Date.parse(source.saidAt) });
        await meter?.admit(payer);
        const result = await native.remember(user.id, { text: input.statement, projectId: project.id, projectName: project.name ?? null, externalSource: source });
        await trail('remember', user);
        await reply(200, { data: result });
        return true;
      }

      if (action === 'context' && method === 'GET') {
        requireScope('memory.read');
        const user = await accountFor({ create: false });
        if (!user) throw new HttpError(404, 'memory_not_found', 'No such memory.');
        const projectId = await projectOf(user, url.searchParams.get('projectId'));
        const project = await store.requireProject(user, projectId ?? 'default');
        const native = await nativeFor(user);
        const withdrawn = await pendingForgetFilter(native, user);
        const result = await contextForAgent({ config, native, admission, ...openingContext }, { user, project });
        if (withdrawn) {
          const visible = (/** @type {string} */ text) => text.split('\n').filter(line => !withdrawn(line)).join('\n');
          result.platformText = visible(result.platformText);
          result.layers = result.layers.map(layer => {
            if (!('text' in layer) || !layer.text) return layer;
            const text = visible(layer.text);
            return text.trim() ? { ...layer, text } : { name: layer.name, present: false, reason: 'empty_or_filtered' };
          });
        }
        await reply(200, { data: result });
        return true;
      }

      if (action === 'forget' && method === 'POST') {
        requireScope('memory.manage');
        const input = fields(body, AGENT_MEMORY_REQUEST_FIELDS.forget);
        const user = await accountFor({ create: false });
        if (!user) throw new HttpError(404, 'memory_not_found', 'No such memory.');
        const projectId = await projectOf(user, input.projectId);
        const project = await store.requireProject(user, projectId ?? 'default');
        const native = await nativeFor(user);
        const outcome = await forgetForAgent({ config, native, admission }, { user, project, boundProject: identity.projectId, input });
        await trail('forget', user);
        await reply(200, { data: outcome });
        return true;
      }

      if (action === 'forgotten' && method === 'GET') {
        const requestId = url.searchParams.get('requestId');
        if (requestId !== null) {
          requireScope('memory.manage');
          if (identity.projectId) throw new HttpError(403, 'agent_key_project_denied', 'Statement withdrawal status requires an account-scoped key.');
          if (!/^[a-f0-9]{32}$/.test(requestId) || url.searchParams.has('projectId'))
            throw new HttpError(400, 'agent_memory_payload_invalid', 'Supply a statement withdrawal requestId without projectId.');
          const user = await accountFor({ create: false });
          const native = await nativeFor(user);
          const request = user && await native.statementForgetStatus(user.id, requestId);
          if (!request) throw new HttpError(404, 'memory_not_found', 'No such withdrawal request.');
          await reply(200, { data: { request } });
          return true;
        }
        requireScope('memory.read');
        const user = await accountFor({ create: false });
        const projectId = await projectOf(user, url.searchParams.get('projectId'));
        const native = await nativeFor(user);
        const items = user ? await forgottenForAgent(native, user, { projectId, canRestore: identity.scopes.includes('memory.manage') && !identity.projectId }) : [];
        await reply(200, { data: { items } });
        return true;
      }

      if (action === "recall" && method === "POST") {
        requireScope("memory.read");
        const input = fields(body, AGENT_MEMORY_REQUEST_FIELDS.recall);
        if (input.include !== undefined && (!Array.isArray(input.include) || input.include.length > 1 || input.include.some(value => value !== 'history'))) {
          throw new HttpError(400, 'agent_memory_payload_invalid', 'include may contain only history.');
        }
        const withHistory = input.include?.includes('history') === true;
        if (withHistory) {
          requireScope('memory.history.read');
          if (!historySearch || config.memoryHistorySearchEnabled !== true) throw new HttpError(503, 'memory_engine_unavailable', 'Conversation recall is unavailable.');
        }
        if (!capsules) throw new HttpError(503, "product_state_unavailable", "Research memory is unavailable.");
        if (input.factKinds !== undefined && (!Array.isArray(input.factKinds)
          || input.factKinds.length > CAPSULE_FACT_KINDS.length
          || input.factKinds.some((/** @type {any} */ kind) => !CAPSULE_FACT_KINDS.includes(kind)))) {
          throw new HttpError(400, "agent_memory_payload_invalid", "Invalid memory kinds.");
        }
        if (input.since != null && (typeof input.since !== "string" || !Number.isFinite(Date.parse(input.since)))) {
          throw new HttpError(400, "agent_memory_payload_invalid", "since must be an ISO date.");
        }
        if (input.scope !== undefined && !["all", "capsule", "conversation", "agenda"].includes(input.scope)) {
          throw new HttpError(400, "agent_memory_payload_invalid", "Invalid memory scope.");
        }
        // The capsules to read instead of the ones in force: at most eight,
        // each named once.
        if (input.capsuleIds !== undefined && (!Array.isArray(input.capsuleIds) || input.capsuleIds.length < 1
          || input.capsuleIds.length > AGENT_RECALL_MAX_CAPSULES || new Set(input.capsuleIds).size !== input.capsuleIds.length
          || input.capsuleIds.some((/** @type {any} */ id) => typeof id !== "string" || !id.trim() || id.length > 200
            || [...id].some((character) => character.charCodeAt(0) < 32)))) {
          throw new HttpError(400, "agent_memory_payload_invalid", `capsuleIds must name 1–${AGENT_RECALL_MAX_CAPSULES} distinct capsules.`);
        }
        if (input.methods !== undefined && !AGENT_RECALL_METHOD_MODES.includes(input.methods)) {
          throw new HttpError(400, "agent_memory_payload_invalid", `methods must be one of ${AGENT_RECALL_METHOD_MODES.join(", ")}.`);
        }
        const query = boundedString(input.query, "query", 2_000);
        const user = await accountFor({ create: false });
        // The memory half is the engine's own files, read as the memory page reads them.
        const native = await nativeFor(user);
        // A subject never seen has no memory and no methods of its own; it may
        // still read its institution's named capsules.
        const projectId = await projectOf(user, input.projectId);
        const withdrawn = await pendingForgetFilter(native, user);
        await meter?.admit(payer);
        const result = await recallForAgent({ capsules, memory: native ? nativeRecallSource(native, { recallEnabled: config.memoryRecallEnabled !== false, sourceBound: config.memorySourceEnvelopeEnabled === true }) : null, learning },
          { user, institution: subject ? keyAccount : null }, {
            query,
            projectId,
            limit: input.limit ?? 10,
            factKinds: input.factKinds ?? [],
            since: input.since ?? null,
            scope: input.scope ?? "all",
            ...(input.capsuleIds ? { capsuleIds: input.capsuleIds } : {}),
            methods: input.methods ?? "all",
          });
        if (withdrawn) {
          result.items = result.items.filter(item => {
            if (item.source !== 'capsule' || !withdrawn(item)) return true;
            result.sources.capsule = Math.max(0, result.sources.capsule - 1);
            return false;
          });
          result.methods = result.methods.filter(item => !withdrawn(item));
        }
        if (withHistory) {
          // The same history reader used by the gateway owns archive review, source
          // revalidation, withdrawals and shared-namespace refusal. No raw archive fallback.
          const project = user ? await store.requireProject(user, projectId ?? 'default') : null;
          let timer;
          const history = user && project ? await Promise.race([
            historySearch({ user, project, query, accountScope: identity.projectId == null && input.projectId == null, limit: Math.min(20, Math.max(1, Math.trunc(Number(input.limit)) || 5)) }),
            /** @type {Promise<any[]>} */ (new Promise(resolve => { timer = setTimeout(() => resolve(withReadStatus([], readStatus('unavailable', 'timeout'))), Math.max(250, Number(config.memoryGatewayTimeoutMs) || 4000)); })),
          ]).finally(() => clearTimeout(timer)) : withReadStatus([], readStatus('skipped', 'no_account'));
          result.searchStatus.earlierConversations = /** @type {any} */ (history).readStatus ?? readStatus(history.length ? 'searched' : 'empty');
          // Only the explicit diagnostic asks for the registered chunk and permission proof.
          const data = historyProof ? { ...result, history, historyAccess: {
            ownerHash: user ? createHash('sha256').update(user.id).digest('hex') : null,
            projectId: project?.id ?? null, scope: identity.projectId == null && input.projectId == null ? 'account' : 'project',
            requiredScopes: ['memory.read', 'memory.history.read'],
          } } : { ...result, history: history.map(({ uri: _uri, ...hit }) => hit) };
          await reply(200, { data });
        } else await reply(200, { data: result });
        return true;
      }

      if (action === "note" && method === "POST") {
        requireScope("memory.write");
        const input = fields(body, AGENT_MEMORY_REQUEST_FIELDS.note);
        if (!capsules) throw new HttpError(503, "product_state_unavailable", "Research memory is unavailable.");
        const content = boundedString(input.content, "content", 8_000);
        const user = /** @type {any} */ (await accountFor({ create: true }));
        const entry = await capsules.note(user.id, (await projectOf(user, input.projectId)) ?? (subject ? await projectOf(user, "default") : null), {
          factKind: input.factKind,
          content,
          // Not a parameter. See rule 1 in the module header.
          origin: "inferred",
          // Neither is this: a third party's note waits for the account owner,
          // where the platform's own notes take effect (capsuleService.note).
          review: true,
        });
        await reply(200, { data: { entry, reviewRequired: true, contextOnly: true } });
        return true;
      }

      if (action === "records" && method === "GET") {
        requireScope("memory.read");
        const allowedScopes = new Set(["user", "project", "session", "organization"]);
        const allowedKinds = new Set(["profile", "person", "note", "preference", "behavior", "project_fact", "analysis", "decision", "correction", "follow_up", "run_summary"]);
        const allowedStatuses = new Set(["active", "pending", "superseded", "archived"]);
        const filters = (/** @type {string} */ name, /** @type {Set<string>} */ allowed) => url.searchParams.getAll(name)
          .flatMap((value) => value.split(","))
          .map((value) => value.trim())
          .filter((value) => allowed.has(value));
        const user = await accountFor({ create: false });
        const scopeId = (await projectOf(user, url.searchParams.get("scopeId"))) ?? "";
        const native = await nativeFor(user);
        // A subject with no account has no memory: an empty list.
        if (!native) { await reply(200, { data: [] }); return true; }
        // The engine's memories are all in force: a status that excludes `active` (a proposal, a replaced or forgotten one) finds none here.
        const statuses = filters("status", allowedStatuses);
        const found = statuses.length && !statuses.includes("active") ? [] : await native.listRecords(user.id, {
          ownedOnly: true, scopes: filters("scope", allowedScopes), kinds: filters("kind", allowedKinds), scopeId,
          query: url.searchParams.get("query") ?? "",
          allowRecord: (record) => !privateByDefault(record) && record.sensitive !== true,
          pageSize: Math.max(1, Math.min(200, Number(url.searchParams.get("pageSize") ?? 50))),
        });
        await reply(200, { data: found.filter((record) => !privateByDefault(record) && record.sensitive !== true).slice(0, Math.max(1, Math.min(200, Number(url.searchParams.get("pageSize") ?? 50)))) });
        return true;
      }

      if (action === "episodes" && method === "POST") {
        requireScope("memory.write");
        const input = fields(body, AGENT_MEMORY_REQUEST_FIELDS.episodes);
        if (!Array.isArray(input.messages) || input.messages.length === 0 || input.messages.length > 200) {
          throw new HttpError(400, "agent_memory_payload_invalid", "messages must be a list of 1–200 turns.");
        }
        const sessionId = boundedString(input.sessionId ?? `external-${identity.keyId}`, "sessionId", 120);
        const messages = input.messages.map((/** @type {any} */ message, /** @type {number} */ index) => {
          if (!message || typeof message !== "object" || Array.isArray(message)) {
            throw new HttpError(400, "agent_memory_payload_invalid", `Turn ${index} is not an object.`);
          }
          if (!["user", "assistant"].includes(message.role)) {
            throw new HttpError(400, "agent_memory_payload_invalid", `Turn ${index} must have role user or assistant.`);
          }
          return {
            id: `${sessionId}:${index}`,
            role: message.role,
            // The admission filter reads DSH's part shape, and an external caller has no
            // reason to know it; the one thing it must not lose is which words
            // were the user's, because only those are ever forwarded.
            parts: [{ type: "text", text: boundedString(message.text, `messages[${index}].text`, 12_000) }],
            sender: message.role === "user" ? "user" : "assistant",
          };
        });
        const user = /** @type {any} */ (await accountFor({ create: true }));
        // A subject's episode belongs to its one project whether or not it is named.
        const projectId = (await projectOf(user, input.projectId)) ?? (subject ? await projectOf(user, "default") : null);
        if (!projectId) throw new HttpError(400, "agent_memory_payload_invalid", "An episode belongs to a project; name one.");
        await store.requireProject(user, projectId);
        await nativeFor(user);
        const entry = await capsules.note(user.id, projectId, {
          factKind: "project_fact", content: `External session ${sessionId}: ${createHash("sha256").update(JSON.stringify(messages)).digest("hex")}\n${messages.map((message) => `${message.sender}: ${message.parts[0].text}`).join("\n").slice(0,16000)}`,
          origin: "inferred", review: true, externalSession: { sessionId, messages },
        });
        await reply(202, { data: { episodeId: entry.id, candidateId: entry.id, proposed: 1, extracted: 0, activated: 0, pending: 1, rejected: 0,
          state: "pending_confirmation", confirm: { path: `${AGENT_MEMORY_PATH}/notes/${encodeURIComponent(entry.id)}/confirm`, expectedRevision: entry.revision } } });
        return true;
      }

      // The dashboard (agentMemoryBoard.mjs): one read, and the person's acts.
      if (action === "dashboard" && method === "GET") {
        requireScope("memory.read");
        if (!memorySettings?.configured) throw new HttpError(503, "product_state_unavailable", "Research memory is unavailable.");
        const user = await accountFor({ create: false });
        const native = await nativeFor(user);
        if (identity.projectId) await projectOf(user, identity.projectId);
        const withdrawn = await pendingForgetFilter(native, user);
        const board = await memoryBoard({ memorySettings, learning, capsules, observations, nativeMemory: native, projectId: identity.projectId }, user);
        if (withdrawn) {
          board.pending = board.pending.filter(item => !withdrawn(item));
          board.habits = board.habits.filter(item => !withdrawn(item));
        }
        await reply(200, { data: board });
        return true;
      }

      // One prescription edit, counted into habits (agentMemoryObservations.mjs).
      if (action === "observations" && method === "POST") {
        requireScope("memory.observe");
        if (!observations) throw new HttpError(503, "product_state_unavailable", "Observations are unavailable.");
        if (identity.projectId) throw new HttpError(403, "agent_key_project_denied", "Account observations require an account-scoped key.");
        const observation = readObservation(body);
        const user = /** @type {any} */ (await accountFor({ create: true }));
        // The wording pass is metered to the account's one project.
        await store.requireProject(user, "default");
        await meter?.admit(payer);
        const outcome = await observations.observe(user, observation);
        if (outcome.habits.length) await trail("observation.habits", user, { changes: outcome.habits.map((/** @type {any} */ habit) => `${habit.change}:${habit.id}`).join(",") });
        await reply(202, { data: outcome });
        return true;
      }

      if (action === "settings" && method === "PUT") {
        requireScope("memory.manage");
        const input = fields(body, ["learningPaused", "recallPaused"]);
        const user = /** @type {any} */ (await accountFor({ create: true }));
        if (identity.projectId) throw new HttpError(403, "agent_key_project_denied", "Account settings require an account-scoped key.");
        const settings = await memorySettings.updateSettings(user.id, input);
        await trail("settings.update", user, { learningPaused: settings.learningPaused, recallPaused: settings.recallPaused });
        // The pause is the engine's own policy too (what the memory page's switch does); the gateway reads
        // the setting on every request, so the switch has taken effect whether or not the engine could be told now.
        if (typeof input.learningPaused === "boolean" && nativeMemory?.configured) {
          await nativeMemory.setLearning(user.id, !settings.learningPaused)
            .catch((/** @type {any} */ error) => trail("settings.engine", user, { code: String(error?.code ?? "memory_engine_unavailable") }));
        }
        await reply(200, { data: { learningPaused: settings.learningPaused, recallPaused: settings.recallPaused } });
        return true;
      }

      const record = target("records");
      if (record && ((method === "POST" && ["confirm", "forget", "restore", "undo"].includes(record.act)) || (method === "PATCH" && !record.act))) {
        requireScope("memory.manage");
        const user = await accountFor({ create: false });
        if (!user) throw new HttpError(404, "memory_not_found", "Memory not found.");
        const act = record.act || "edit";
        const native = await nativeFor(user);
        if (identity.projectId && act === 'restore') {
          throw new HttpError(403, 'agent_key_project_denied', 'Restoring a withdrawal requires an account-scoped key.');
        }
        if (identity.projectId) {
          const existing = await /** @type {any} */ (native).getRecord(user.id, record.id);
          if (privateByDefault(existing)) throw new HttpError(404, "memory_not_found", "No such memory.");
          if (existing.scope !== "project" || existing.scopeId !== identity.projectId) throw new HttpError(403, "agent_key_project_denied", "This memory belongs to a different scope.");
          // The native store follows copies and grouped undo across projects in the owned namespace.
          if (act === 'forget' || act === 'undo') {
            throw new HttpError(403, 'agent_key_project_denied', 'Withdrawal and undo require an account-scoped key.');
          }
        }
        const outcome = await recordAction({ nativeMemory: native }, user, record.id, act, body);
        await trail(outcome.event, user, { target: record.id });
        await reply(200, { data: outcome.record });
        return true;
      }

      const habit = target("methods");
      if (habit && identity.projectId) {
        requireScope(method === "GET" ? "memory.read" : "memory.manage");
        const current = await learning?.getMethod(keyAccount.id, habit.id);
        if ((current?.payload?.provenance?.sourceProjectId ?? current?.projectId) !== identity.projectId) throw new HttpError(403, "agent_key_project_denied", "This method belongs to a different scope.");
      }
      if (habit && learning?.contextProvenance) {
        requireScope(method === "GET" ? "memory.read" : "memory.manage");
        const user = await accountFor({ create: false });
        if (!user || !await learning.contextProvenance.ordinaryDocument(user.id, await learning.getMethod(user.id, habit.id))) {
          throw new HttpError(404, 'method_not_found', 'The method is unavailable.');
        }
      }
      if (habit && method === "GET" && !habit.act) {
        requireScope("memory.read");
        const user = await accountFor({ create: false });
        if (!user) throw new HttpError(404, "method_not_found", "The method is unavailable.");
        const withdrawn = await pendingForgetFilter(nativeMemory, user);
        const data = await methodDetail({ learning }, user, habit.id);
        if (withdrawn?.(data)) throw new HttpError(404, 'method_not_found', 'The method is unavailable.');
        await reply(200, { data });
        return true;
      }
      if (habit && method === "POST" && ["retire", "restore", "rollback"].includes(habit.act)) {
        requireScope("memory.manage");
        const user = await accountFor({ create: false });
        if (!user) throw new HttpError(404, "method_not_found", "The method is unavailable.");
        const changed = await methodAction({ learning }, user, habit.id, habit.act, body);
        await trail(`method.${habit.act}`, user, { target: habit.id });
        await reply(200, { data: { id: changed.id, revision: changed.revision, status: changed.payload?.status ?? null, ...(changed.admission ? { admission: changed.admission } : {}) } });
        return true;
      }

      const note = target("notes");
      if (note && method === "POST" && ["confirm", "reject"].includes(note.act)) {
        requireScope("memory.manage");
        const user = await accountFor({ create: false });
        if (!user) throw new HttpError(404, "note_not_found", "No such proposed note.");
        if (identity.projectId) {
          const existing = await capsules.documents.get(user.id, "fact", note.id);
          if (privateByDefault(existing)) throw new HttpError(404, "note_not_found", "No such proposed note.");
          if (!existing || existing.projectId !== identity.projectId) throw new HttpError(403, "agent_key_project_denied", "This note belongs to a different project.");
        }
        if (note.act === 'confirm') await meter?.admit(payer);
        const changed = await noteAction({ capsules, memorySettings, nativeMemory }, user, note.id, note.act, body);
        await trail(`note.${note.act}`, user, { target: note.id });
        await reply(200, { data: { id: changed.id, revision: changed.revision, status: changed.payload?.status ?? null, ...(changed.admission ? { admission: changed.admission } : {}) } });
        return true;
      }

      // Forget one person entirely: their account and everything in it, the way
      // an account is deleted. Only for a subject, and only by its institution.
      if (action === "subject" && method === "DELETE") {
        requireScope("memory.manage");
        if (!subject) throw new HttpError(400, "agent_subject_required", "Name the subject to forget in X-Subject.");
        if (!deleteSubject) throw new HttpError(503, "product_state_unavailable", "Subject deletion is unavailable.");
        const user = await accountFor({ create: false });
        const deleted = user ? await deleteSubject(keyAccount.id, user.id) : 0;
        await trail("subject.delete", user, { deleted });
        await reply(200, { data: { deleted: deleted > 0 } });
        return true;
      }

      if (action === "" && method === "GET") {
        // What this key can do, from the key. An integrator's first call.
        await reply(200, { data: {
          version: 1,
          ...(historyProof ? { accountHash: createHash('sha256').update(keyAccount.id).digest('hex') } : {}),
          scopes: identity.scopes,
          capabilities: {
            rawConversationRecall: {
              available: config.memoryHistorySearchEnabled === true && Boolean(historySearch) && nativeMemory?.configured === true
                && ['memory.read', 'memory.history.read'].every(scope => identity.scopes.includes(scope)),
              requiredScopes: ['memory.read', 'memory.history.read'],
            },
            // Availability follows the wired producers and the scopes this key actually holds.
            openingContext: { available: Boolean(openingContext && admission && nativeMemory?.configured && nativeMemory?.memoryContexts) && identity.scopes.includes('memory.read'), requiredScopes: ['memory.read'], path: '/context' },
            explicitRemember: { available: Boolean(nativeMemory?.externalRememberEnabled && admission) && identity.scopes.includes('memory.remember'), requiredScopes: ['memory.remember'], path: '/remember', storage: 'directly_stated' },
            statementForget: { available: config.memoryForgetTargetsEnabled === true && nativeMemory?.configured === true && nativeMemory?.forgetTargetsEnabled === true && Boolean(nativeMemory?.memoryContexts) && Boolean(admission)
              && !identity.projectId && identity.scopes.includes('memory.manage'), requiredScopes: ['memory.manage'], path: '/forget',
              ...(identity.projectId ? { reason: 'withdrawal_requires_account_scope' } : {}) },
            forgottenList: { available: nativeMemory?.configured === true && Boolean(nativeMemory?.memoryContexts) && typeof nativeMemory?.forgotten === 'function' && identity.scopes.includes('memory.read'), requiredScopes: ['memory.read'], path: '/forgotten' },
            conversationIngest: { available: Boolean(nativeMemory?.externalRememberEnabled && admission && identity.scopes.includes('memory.ingest')),
              requiredScopes: ['memory.ingest'], internalOnly: false, path: '/conversations' },
            workSignals: { available: Boolean(workEvidence() && nativeMemory?.externalRememberEnabled && admission && identity.scopes.includes('learning.signal')),
              requiredScopes: ['learning.signal'], internalOnly: false, path: '/work-events' },
            capsuleSharing: { available: Boolean(shareServices && !identity.projectId && !subject && identity.scopes.includes('memory.share')), requiredScopes: ['memory.share'], actions: identity.scopes.includes('memory.share') && !subject && !identity.projectId ? sharingActions(shareServices) : [], path: '/sharing' },
            selectedCapsuleOnly: { available: false },
          },
          projectId: identity.projectId,
          // An integration key, and whether this request named a subject.
          subjects: identity.subjects === true,
          speaksFor: subject ? "subject" : "account",
          rateLimitPerMinute: config.businessRateLimitsEnabled === false ? null : RATE_LIMIT_PER_MINUTE,
          accountRateLimitPerMinute: config.businessRateLimitsEnabled === false ? null : AGENT_ACCOUNT_REQUESTS_PER_MINUTE,
          maxResponseBytes: MAX_RESPONSE_BYTES,
          endpoints: AGENT_MEMORY_ENDPOINTS,
          notes: [
            "Every episode stays a pending candidate, and every note an unconfirmed one, until the account owner confirms it; an episode never changes a memory already in force.",
            "A key bound to a project cannot read or write outside it.",
            "An integration key may name the person a request is for in X-Subject; every read and write is then that person's alone.",
          ],
        } });
        return true;
      }

      throw new HttpError(404, "not_found", "No such agent-memory operation.");
    }
  };
}
