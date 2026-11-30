import { memoryEnvelope, memoryQuoteUnit } from './memorySourceEnvelope.mjs';
import { readStatus, withReadStatus } from './memoryReadStatus.mjs';
/**
 * `recall` as an integrator asks it: memory, the facts of the capsules in
 * force or of the ones named, and the methods (做法) that apply.
 *
 * Hidden knowledge: until this existed a method reached a consumer only as a
 * skill file mounted into our own runtime (`capsuleMethods.mjs`). An agent that
 * is not ours — the TCM CDSS, which has no runtime of ours at all — could
 * recall what a doctor said but never how they work, which is the half of a
 * memory capsule the 甲方 plan is about (「从改方中学习用药习惯」). So recall
 * returns the methods too, chosen by the same two selectors the mount uses —
 * `selectLearnedMethods` for the account's own library and
 * `selectCapsuleMethods` for a capsule's work-style entries — so what an
 * integrator is handed and what one of our runs would mount cannot come from
 * two different rules.
 *
 * The budget is spent in the mount's order, which is the build spec's 「你本次
 * 明说的 > 你自己的 > 对方的 > 平台默认」: the person's own capsule methods, then
 * the methods learnt from their work, then what a received pack brings, then the
 * platform's own starter methods (`officialPacks.mjs`) of the conversation scope —
 * for an account that holds them, which an integration's subject account does not.
 *
 * One thing differs from the mount, on purpose:
 *
 *  - **`capsuleIds` names the capsules.** 同病异治对照 asks one school at a
 *    time; a recall that could only read the capsules in force could never put
 *    two schools side by side. At most eight, as in force. A subject may name
 *    its institution's capsules as well as its own: the institution's shelf is
 *    what its doctors choose from, and the key that asks already reads the
 *    institution's memory by leaving the header off.
 *
 * An account's memory is the engine's own files, read through the store the memory page uses (`nativeRecallSource`). The legacy
 * engine's PostgreSQL copies, which this half read for an account that was not on the native engine, are gone (2026-10-25).
 *
 * Reading a method here counts nothing. A counter write per recall is a
 * revision per recall on the method's document — the churn the memory audit
 * found (77 revisions, 2 bodies) — and a count the CDSS cannot see cannot be
 * the argument for keeping a method anyway.
 *
 * @module agentMemoryRecall
 */

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import { cleanMethodDisplay, privateByDefault } from "@evimed/domain";

import { MAX_MOUNTED_CAPSULE_METHODS, MAX_MOUNTED_CAPSULE_METHOD_BYTES, selectCapsuleMethods } from "./capsuleMethods.mjs";
import { MAX_MOUNTED_LEARNED_METHODS, selectLearnedMethods } from "./learnedMethodMount.mjs";
import { recallAcrossMemory } from "./memoryRecall.mjs";
import { HttpError } from "./security.mjs";

/** How many capsules one recall may name: the bound on capsules in force. */
export const AGENT_RECALL_MAX_CAPSULES = 8;

/** Which methods a recall returns: both halves, the account's own, the
 *  capsules', or none. */
export const AGENT_RECALL_METHOD_MODES = Object.freeze(["all", "own", "capsules", "none"]);

/** The capsule half's own ceiling (`CapsuleService.recall`). */
const CAPSULE_RECALL_MAX_LIMIT = 30;

/** The longest one native memory's text is in a recall: a file is the whole of one topic, and an answer is a few lines. */
const NATIVE_RECALL_CHARS = 2_000;
/** The most native memories one recall reads before the union with the capsule's facts is cut to `limit`. */
const NATIVE_RECALL_READ = 50;

/**
 * The memory half of a recall, in the shape `recallAcrossMemory` takes it in: what the memory page's search finds (the words over
 * every memory's text, joined with the engine's own semantic search), the account's memories and this project's, never a
 * sensitive one. A native memory has no validity interval, so there is no time a question can be asked about.
 * @param {{ search: (userId: string, query: string, options?: { ownedOnly?: boolean, allowRecord?: (record: any) => boolean }) => Promise<{ items: any[], readStatus?: any }> }} nativeMemory
 * @param {{ recallEnabled?: boolean, sourceBound?: boolean }} [options] the deployment's recall switch (`OPEN_SCIENCE_MEMORY_RECALL_ENABLED`)
 */
export function nativeRecallSource(nativeMemory, { recallEnabled = true, sourceBound = false } = {}) {
  return {
    recallEnabled,
    /** @param {string} userId @param {string} query @param {{ projectId?: string | null }} [scope] */
    async recall(userId, query, { projectId = null } = {}) {
      // What this API may hand out, decided before the search ranks or decides anything: a withheld record (people/, safety_notes/, a
      // source not attested as the person's own) never takes a place another memory could have had.
      const allowed = (/** @type {any} */ record) => !privateByDefault(record) && record.sensitive !== true && record.status === "active"
        && (record.scope === "user" || (record.scope === "project" && projectId != null && record.scopeId === projectId));
      const found = await nativeMemory.search(userId, query, { ownedOnly: true, allowRecord: allowed });
      const items = (found.items ?? [])
        .filter(allowed)
        .slice(0, NATIVE_RECALL_READ)
        .map(record => {
          const full = String(record.value ?? '').replace(/<!-- MEMORY_FIELDS[\s\S]*?-->/g, '').trim();
          const chars = [...full];
          const source = sourceBound ? memoryEnvelope(record) : null;
          const original = record.quoteUnit ?? full;
          const unit = sourceBound && [...original].length <= NATIVE_RECALL_CHARS
            ? memoryQuoteUnit(original, source, record.statementSources) : null;
          return {
          id: String(record.id),
          memoryType: "native",
          kind: record.kind,
          scope: record.scope,
          // A memory longer than one answer (a project's card): the passage the search found it by, else its opening.
          content: (chars.length > NATIVE_RECALL_CHARS && typeof record.passage === "string" ? [...record.passage] : chars).slice(0, NATIVE_RECALL_CHARS).join(""),
          updatedAt: record.updatedAt ?? null,
          confidence: record.confidence ?? null,
          importance: record.importance ?? null,
          origin: record.origin,
          ...(sourceBound ? { sourceEnvelope: source, quoteUnit: unit?.text ?? null, statementSources: unit?.statements ?? [] } : {}),
          attribution: record.attribution, originalSources: record.originalSources,
          speaker: record.speaker, statementKind: record.statementKind, asOf: record.asOf, earlierValue: record.earlierValue,
          };
        });
      return withReadStatus(items, found.readStatus ?? readStatus(items.length ? 'searched' : 'empty'));
    },
  };
}

/** @param {string} text */
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * The named capsules, each resolved to the account that holds it, or a refusal
 * naming none of them: a capsule id the caller cannot read and one that does
 * not exist are the same answer.
 * @param {any} capsules @param {{ id: string } | null} user null: a subject with no memory yet
 * @param {{ id: string } | null} institution @param {readonly string[]} ids
 * @returns {Promise<{ id: string, title: string, ownerId: string, owner: "self" | "institution" }[]>}
 */
async function namedCapsules(capsules, user, institution, ids) {
  if (!capsules) throw new HttpError(503, "product_state_unavailable", "Research memory is unavailable.");
  const found = [];
  for (const id of ids) {
    const own = user ? await capsules.get(user.id, id).catch(() => null) : null;
    const shelf = own || !institution || institution.id === user?.id ? null : await capsules.get(institution.id, id).catch(() => null);
    const capsule = own ?? shelf;
    if (!capsule) throw new HttpError(404, "capsule_not_found", "A named capsule is unavailable.");
    found.push({ id, title: String(capsule.payload?.title ?? ""), ownerId: own ? /** @type {any} */ (user).id : /** @type {any} */ (institution).id, owner: own ? "self" : "institution" });
  }
  return /** @type {any} */ (found);
}

/**
 * The account's own learned methods, as an integrator reads one: the line a
 * person reads, when to use it, and the body — the same selection a run of
 * ours would mount, within the same budget.
 * @param {any} learning @param {string} userId @param {string | null} projectId
 * @param {{ maxCount: number, maxBytes: number }} budget
 */
async function ownMethods(learning, userId, projectId, budget) {
  if (!learning) return [];
  /** @type {Map<string, any>} */
  const documents = new Map();
  const reading = {
    // What a shared GEO project learnt stays out of the account's own methods here as in a mount.
    contextProvenance: learning.contextProvenance ?? null,
    getMethod: (/** @type {string} */ owner, /** @type {string} */ id) => learning.getMethod(owner, id),
    approvedMethods: async (/** @type {string} */ owner) => {
      const found = await learning.approvedMethods(owner);
      for (const document of found ?? []) documents.set(String(document.id), document);
      return found;
    },
  };
  const selected = await selectLearnedMethods(reading, { userId, projectId: projectId ?? "", ...budget });
  return selected.map((method) => {
    const payload = documents.get(method.id)?.payload ?? {};
    const display = cleanMethodDisplay(payload.display);
    return {
      source: "learned",
      id: method.id,
      title: display?.title ?? method.name,
      summary: display?.summary ?? String(payload.frontmatter?.description ?? ""),
      whenToUse: String(payload.frontmatter?.whenToUse ?? ""),
      content: String(payload.body ?? ""),
      digest: method.digest,
      bytes: method.bytes,
      // 「新」: effective for fourteen days or less (build spec §8.4).
      since: payload.statusChangedAt ?? null,
      contextOnly: true,
    };
  });
}

/**
 * The work-style methods of the given capsules, or of the ones in force.
 * @param {any} capsules @param {string} userId @param {string | null} projectId
 * @param {{ capsuleId: string, mode: string }[] | null} selection null: the capsules in force
 * @param {Map<string, string>} titles
 * @param {boolean} [borrowed] the capsules are not the person's own (an institution's shelf)
 */
async function capsuleMethods(capsules, userId, projectId, selection, titles, borrowed = false) {
  const reading = selection
    // `get` lets the selector tell a received pack from the person's own and
    // rank it after them, as the mount does.
    ? { active: async () => ({ items: selection }), entries: (/** @type {any[]} */ ...args) => capsules.entries(...args),
      get: (/** @type {any[]} */ ...args) => capsules.get(...args) }
    : capsules;
  const selected = await selectCapsuleMethods(reading, { userId, projectId: /** @type {any} */ (projectId) });
  return selected.map((method) => ({
    source: "capsule",
    id: method.id,
    capsuleId: method.capsuleId,
    title: titles.get(method.capsuleId) ?? null,
    summary: null,
    whenToUse: null,
    content: method.content,
    digest: `sha256:${sha256(method.content)}`,
    bytes: method.bytes,
    since: null,
    // A received pack's, which the budget spends after the person's own.
    received: borrowed || method.received === true,
    contextOnly: true,
  }));
}

/**
 * One recall for an agent that is not ours.
 *
 * @param {{ capsules: any, memory?: any, learning?: any }} services
 * @param {{ user: any, institution?: any }} accounts `user` is null for a subject that has no memory yet;
 *   `institution` is the key's own account, when the request names a subject
 * @param {{ query: string, projectId?: string | null, limit?: number, factKinds?: string[], since?: string | null, scope?: string,
 *   capsuleIds?: readonly string[], methods?: string }} input
 */
export async function recallForAgent({ capsules, memory = null, learning = null }, { user, institution = null }, input) {
  const limit = Math.max(1, Math.min(50, Math.trunc(Number(input.limit ?? 10)) || 10));
  const methodMode = input.methods ?? "all";
  if (!AGENT_RECALL_METHOD_MODES.includes(methodMode)) throw new HttpError(400, "agent_memory_payload_invalid", "Invalid methods mode.");
  const ids = input.capsuleIds ?? null;
  const named = ids ? await namedCapsules(capsules, user, institution, ids) : null;
  const titles = new Map((named ?? []).map((capsule) => [capsule.id, capsule.title]));

  const externalCapsules = capsules ? {
    async recall(...args) {
      const found = await capsules.recall(...args);
      return { ...found, items: (found.items ?? []).filter((item) => !privateByDefault(item) && item.sensitive !== true) };
    },
  } : null;
  /** @type {{ items: any[], mode: string, contextOnly: true, sources: { memory: number, capsule: number }, searchStatus?: any }} */
  let recalled;
  if (!named) {
    recalled = user
      ? /** @type {any} */ (await recallAcrossMemory({ capsules: externalCapsules, memory }, user, { ...input, limit }))
      : { items: [], mode: "none", contextOnly: true, sources: { memory: 0, capsule: 0 } };
  } else {
    const scope = input.scope ?? "all";
    const memories = scope === "capsule" || !user
      ? { items: [] }
      : await recallAcrossMemory({ capsules: null, memory }, user, { ...input, limit, scope: "conversation" });
    /** @type {any[]} */
    const capsuleItems = [];
    let mode = "none";
    if (scope !== "conversation") {
      for (const ownerId of [...new Set(named.map((capsule) => capsule.ownerId))]) {
        const own = ownerId === user?.id;
        const found = await capsules.recall(ownerId, {
          query: input.query,
          // A document's facts belong to its project, and the institution's
          // projects are not the subject's.
          projectId: own ? input.projectId ?? null : null,
          limit: Math.min(CAPSULE_RECALL_MAX_LIMIT, limit),
          factKinds: input.factKinds ?? [],
          since: input.since ?? null,
          scope: "capsule",
          selection: named.filter((capsule) => capsule.ownerId === ownerId).map((capsule) => ({ capsuleId: capsule.id, mode: "named" })),
        });
        mode = typeof found?.mode === "string" ? found.mode : mode;
        capsuleItems.push(...(found?.items ?? []).filter((item) => !privateByDefault(item) && item.sensitive !== true).map((/** @type {any} */ item) => ({ ...item, source: "capsule", contextOnly: true })));
      }
    }
    recalled = {
      items: [...memories.items, ...capsuleItems].slice(0, limit),
      mode,
      contextOnly: true,
      sources: { memory: memories.items.length, capsule: capsuleItems.length },
      searchStatus: {
        memoryFiles: 'searchStatus' in memories ? memories.searchStatus.memoryFiles : readStatus('skipped', 'scope_or_no_account'),
        receivedCapsules: scope === 'conversation' ? readStatus('skipped', 'scope')
          : ['paused', 'disabled'].includes(mode) ? readStatus('skipped', mode) : readStatus(capsuleItems.length ? 'searched' : 'empty'),
        earlierConversations: readStatus('skipped', 'external_recall'),
      },
    };
  }

  /** @type {any[]} */
  let methods = [];
  if (methodMode !== "none") {
    const own = methodMode === "capsules" || !user ? [] : await ownMethods(learning, user.id, input.projectId ?? null, {
      maxCount: MAX_MOUNTED_LEARNED_METHODS, maxBytes: MAX_MOUNTED_CAPSULE_METHOD_BYTES,
    });
    /** @type {any[]} */
    const fromCapsules = [];
    if (methodMode !== "own") {
      if (named) {
        for (const ownerId of [...new Set(named.map((capsule) => capsule.ownerId))]) {
          fromCapsules.push(...await capsuleMethods(capsules, ownerId, ownerId === user?.id ? input.projectId ?? null : null,
            named.filter((capsule) => capsule.ownerId === ownerId).map((capsule) => ({ capsuleId: capsule.id, mode: "named" })), titles, ownerId !== user?.id));
        }
      } else if (capsules && user) {
        fromCapsules.push(...await capsuleMethods(capsules, user.id, input.projectId ?? null, null, titles));
      }
    }
    // The platform's own methods, last: the account's enabled official packs, those that are for the conversation. An institution's named
    // capsules are somebody else's shelf and bring none.
    /** @type {any[]} */
    const platform = methodMode === "all" && !named && capsules && user && typeof capsules.officialMethods === "function"
      ? (await capsules.officialMethods(user.id).catch(() => [])).filter((/** @type {any} */ method) => method.scope.includes("conversation")).map((/** @type {any} */ method) => ({
        source: "official", id: method.key, capsuleId: method.capsuleId, title: method.description, summary: null, whenToUse: method.whenToUse, content: method.body,
        digest: `sha256:${sha256(method.body)}`, bytes: Buffer.byteLength(method.body, "utf8"), since: null, received: true, contextOnly: true }))
      : [];
    // One budget, in the mount's order: the person's own capsule methods,
    // their learned methods, a received pack's, then the platform's.
    const ordered = [...fromCapsules.filter((method) => !method.received), ...own, ...fromCapsules.filter((method) => method.received), ...platform];
    let bytes = 0;
    for (const method of ordered) {
      if (methods.length >= MAX_MOUNTED_CAPSULE_METHODS) break;
      if (methods.length > 0 && bytes + method.bytes > MAX_MOUNTED_CAPSULE_METHOD_BYTES) continue;
      bytes += method.bytes;
      methods.push(method);
    }
    methods = methods.map(({ bytes: _bytes, received: _received, ...method }) => method);
  }

  return {
    ...recalled,
    methods,
    ...(!('searchStatus' in recalled) ? { searchStatus: {
      memoryFiles: memory?.recallEnabled === false ? readStatus('skipped', 'disabled') : !user || input.scope === 'capsule' || !memory ? readStatus('skipped', 'scope_or_no_account') : readStatus(recalled.sources.memory ? 'searched' : 'empty'),
      receivedCapsules: ['paused', 'disabled'].includes(recalled.mode) ? readStatus('skipped', recalled.mode) : input.scope === 'conversation' || !capsules ? readStatus('skipped', 'scope_or_disabled') : readStatus(recalled.sources.capsule ? 'searched' : 'empty'),
      earlierConversations: readStatus('skipped', 'external_recall'),
    } } : {}),
    ...(named ? { capsules: named.map(({ ownerId: _ownerId, ...capsule }) => capsule) } : {}),
  };
}

/** Original conversation context through the gateway's existing services.
 * No caller-supplied URI, session binding, removal mode or review override.
 * @param {{ config: any, history: any, admission: any, sourceDeletion?: any }} services
 * @param {{ user: any, project: any, query: string, limit?: number, accountScope?: boolean }} input
 * @returns {Promise<any[]>}
 */
export async function recallHistoryForAgent({ config, history, admission, sourceDeletion = null }, input) {
  if (!history || config.memoryHistorySearchEnabled !== true) return withReadStatus([], readStatus('skipped', 'disabled'));
  const admitted = await admission.admit({ user: input.user, project: input.project, allowRunningFallback: false });
  if (!admitted.recall) return withReadStatus([], readStatus('skipped', 'paused'));
  const version = sourceDeletion ? await sourceDeletion.version(input.user.id) : null;
  const found = await history.search(input, { includeWithdrawn: true, readOnly: true, accountScope: input.accountScope === true });
  // Like the gateway, apply the account-wide secret filter to the completed
  // reply, including labels, and fail closed if its privacy state is unreadable.
  const safe = config.memoryHistorySecretRedactionEnabled === true ? await history.secrets.filterValue(input.user.id, found) : found;
  if (sourceDeletion && await sourceDeletion.version(input.user.id) !== version) {
    throw new HttpError(503, 'memory_gateway_source_changed', 'The source privacy state changed during this request.');
  }
  // Secret filtering can rebuild the array. Keep only public coverage, never its private candidate counts.
  const status = found.readStatus;
  return withReadStatus(safe, readStatus(status?.state ?? (safe.length ? 'searched' : 'empty'),
    status?.reason ? 'source_unavailable' : null));
}
