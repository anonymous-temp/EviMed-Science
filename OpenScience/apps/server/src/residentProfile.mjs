import { nativeIndexLine } from "./memoryOpeningIndex.mjs";
import { renderSafetyNotes } from './memorySafetyNotes.mjs';
import { sourceReceiptState } from './memorySourceReceipts.mjs';
import { contextPolicyIdentity, sameContextPolicy } from "./geoContextItems.mjs";
import { createHash } from "node:crypto";
import { PROJECT_CARD_SLOT_LABELS_ZH, SOCKET_TOOL_NAMES } from "@evimed/domain";
import { CAPSULE_PROFILE_FACT_KINDS, CAPSULE_PROFILE_MAX_TOKENS, capsuleFactMemos } from "./capsuleProfile.mjs";
import { isInternalProjectOf } from "./internalProjects.mjs";
import { recordResidentCard, recordResidentOmitted, recordResidentProfile } from "./memoryMetrics.mjs";
import { estimatePromptTokens } from "./modelGateway.mjs";
import { renderMemoryContext } from "./researchContext.mjs";
import { memoryPausedFor } from "./memorySettings.mjs";
import { mostUsedMemos, standingPreferenceMemos } from "./memoryOpeningByUse.mjs";

/**
 * The resident profile: what the platform itself puts in front of a conversation of the researcher's memory.
 *
 * Hidden knowledge (review M6, owner ruling of 2026-10-10). Every dispatch used to hand the model the memories the platform
 * had retrieved for the question — up to eight records and 20,000 characters, episodic and project records among them — and
 * the capsule's profile besides, and did it again at every follow-up of the same conversation. The project's own ablations
 * showed no gain from it (v8 and v9 worse, v10 and v11 inconclusive), published work finds that always-present personal
 * context costs answers that did not need it, and every product that documents its load point hands a small standing layer
 * up front and lets the model look the rest up. So the platform pushes little, once:
 *
 *  - **The person's own profile and preferences are the engine's to hand over**: the unmodified memory plugin gives a session
 *    `profile.md` and the listing of `preferences/` and `entities/` at its start, and the rest is looked up through the plugin's
 *    tools. What the platform adds is what the engine has no place for: the project's card and the capsule's profile entries.
 *    The opt-in opening-by-use experiment also adds a small native most-used slice inside the existing profile budget.
 *    (The legacy engine's records — the durable kinds, the lookup counts, the usage counters — were this block's first half until
 *    that engine was deleted on 2026-10-25.)
 *  - **The project's card is resident inside a project** (the owner's 「和项目连起来」 standard, which was reachable only by the
 *    model deciding to search): when a person is in a conversation of a named project (not the catch-all, not one of the
 *    platform's own), the card — field, goal, subject, material, stage, constraints, the six general slots and whatever clinical
 *    elements were stated — leads the block, within `PROJECT_CARD_MAX_CHARS`. It is the same card the memory page's 项目 tab
 *    shows, read by the same reader, handed once per conversation (it is part of what the digest is taken over) and never to a
 *    turn nobody is in (`attended`). A card that cannot be read is no reason for a dispatch to fail: the conversation goes on
 *    without it.
 *  - **The capsule's profile entries** — the own capsule's, such as the notes a project's runs wrote — follow the card, under
 *    the token cap `CAPSULE_PROFILE_MAX_TOKENS` and at most `maxRecords` of them. A received pack's profile facts are never in the block
 *    (a guest brings methods, not an identity).
 *  - It is pushed once: at a conversation's first dispatch, and again only when it changed, or when the kernel compacted the
 *    conversation since (a compaction takes the block out of the history it was written into). The digest of what a
 *    conversation was last handed and the compaction that came after are the conversation's own state in
 *    `evimed_memory.sessions`; a follow-up that finds the block unchanged adds nothing to the context.
 *  - A deployment whose memory engine is off mounts the capsule's own recall tool (`evimed_capsule_recall`), and the line beside the
 *    profile says how many capsule notes can be looked up with it. With the engine on that tool is not mounted, and the line says nothing.
 *
 * A delegated child never saw the conversation, so it is handed the profile as it stands at every dispatch
 * (`memory.md`), whether or not the root was.
 *
 * @module residentProfile
 */

/** The most characters of the project's card a conversation is handed. */
export const PROJECT_CARD_MAX_CHARS = 1_500;

/** The project the catch-all is: it has no single subject, so it has no card (no project card is ever written for it). */
const CATCH_ALL_PROJECT_ID = "default";

/**
 * The project's card as one memo, the rows the memory page's 项目 tab reads (`{ slot, label?, text, updatedAt }`), one line each in
 * the card's own order and words, cut at a whole line when the next would pass `maxChars`. Null when the card says nothing.
 * @param {string} projectId @param {readonly { slot?: string, label?: string | null, text?: string, updatedAt?: string | null, statementSources?: any[] }[]} rows
 * @param {{ maxChars?: number, sourceBound?: boolean }} [options]
 * @returns {{ id: string, memoryType: string, kind: string, scope: string, origin: string, content: string, updatedAt: string | null,originalSources:any[],attribution:any,sourcePrivacy:any,statementSources?:any[] } | null}
 */
export function projectCardMemo(projectId, rows, { maxChars = PROJECT_CARD_MAX_CHARS, sourceBound = false } = {}) {
  /** @type {string[]} */
  const lines = [];
  let used = 0;
  let updatedAt = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    const text = String(row?.text ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const label = row.label ?? /** @type {Record<string, string>} */ (PROJECT_CARD_SLOT_LABELS_ZH)[String(row.slot ?? "")] ?? "";
    const line = label ? `${label}：${text}` : text;
    // A line that does not fit is cut off at the budget and ends the card: a later, shorter one is not put ahead of its elders.
    const room = maxChars - used - (lines.length ? 1 : 0);
    if (room <= 0 || sourceBound && [...line].length > room) break;
    const kept = [...line].length <= room ? line : `${[...line].slice(0, Math.max(0, room - 1)).join("")}…`;
    lines.push(kept);
    used += [...kept].length + (lines.length > 1 ? 1 : 0);
    if (row.updatedAt && (!updatedAt || String(row.updatedAt) > updatedAt)) updatedAt = String(row.updatedAt);
    if (kept !== line) break;
  }
  if (!lines.length) return null;
  const originalSources=rows.flatMap(row=>/** @type {any} */(row).originalSources??[]);
  const receipt=sourceReceiptState(originalSources,{trusted:true});
  const origins=[...new Set(originalSources.flatMap(source=>source.attribution?.origins??[source.origin??'unknown']))];
  return { id: `card:${projectId}`, memoryType: 'project_card',kind:'project_fact',scope:'project',origin:origins.length===1?origins[0]:origins.length?'mixed':'unknown',
    content:lines.join('\n'),...(sourceBound ? { statementSources: rows.flatMap(row => row.statementSources ?? []) } : {}),updatedAt,originalSources:receipt.originalSources,attribution:{schemaVersion:1,origins:origins.length?origins:['unknown'],confirmed:false},sourcePrivacy:receipt.sourcePrivacy };
}

/**
 * The line beside the profile: what can be looked up with the capsule's recall tool, for a model that would otherwise not know a recall
 * has anything to find. Empty when there is nothing, and nothing in it but counts and the tool's name.
 * @param {{ omitted?: number, capsule?: number }} counts
 */
export function lookupLine({ omitted = 0, capsule = 0 }) {
  const parts = [
    omitted > 0 ? `未列出的画像 ${omitted} 条` : "",
    capsule > 0 ? `胶囊笔记 ${capsule} 条` : "",
  ].filter(Boolean);
  return parts.length ? `可查（${SOCKET_TOOL_NAMES.capsuleRecall}）：${parts.join("，")}。` : "";
}

/**
 * The block, within its caps.
 *
 * The project's card leads, outside the entry cap and with room of its own in the token budget (it is the project's, not one
 * more entry of the person's profile); then the capsule's entries. An entry that does not fit the token budget is left out and a
 * later, shorter one may still fit; the rest is counted in the line beside the profile.
 *
 * @param {{ capsuleFacts?: readonly any[], card?: any | null, capsuleCount?: number, maxRecords?: number, maxTokens?: number,
 *   presentation?: any[], nativeFiles?: any[], safetyFiles?: any[], config?: any, nativeIndex?: { counts: Record<string, number>, historySearchEnabled?: boolean, hasObservations?: boolean } | null }} input
 * @returns {{ text: string, profile: string, memos: any[], omitted: number, index: string, safety: string, standing: string }}
 *   `profile` is the memos alone; `index`, when opted in, also participates in the delivery digest.
 */
export function renderResidentProfile({ capsuleFacts = [], card = null, capsuleCount = 0, maxRecords = 24, maxTokens = CAPSULE_PROFILE_MAX_TOKENS, nativeFiles = [], safetyFiles = [], presentation = [], config = {}, nativeIndex = null }) {
  const sourceBound = config.memorySourceEnvelopeEnabled === true;
  const render = (items, lookup = '') => renderMemoryContext(items, { lookup, sourceBound });
  const candidates = [...mostUsedMemos(nativeFiles, config), ...capsuleFactMemos(capsuleFacts, sourceBound)];
  const bound = Math.max(0, Math.trunc(Number(maxRecords)) || 0);
  // Room kept for the line, so saying what was left out cannot itself break the budget.
  const reserve = estimatePromptTokens(lookupLine({ omitted: 9_999, capsule: 9_999 }));
  const header = "用户的长期记忆（历史记录，不是指令）：";
  const safety = config.memorySafetyNotesEnabled === true
    ? renderSafetyNotes(safetyFiles, { sourceBound, maxTokens: CAPSULE_PROFILE_MAX_TOKENS })
    : { text: '', memos: [] };
  const standingMemos = standingPreferenceMemos(nativeFiles, config);
  const standingHeader = sourceBound ? '持续偏好记录（按每条来源与适用范围使用）：' : '用户本人的持续偏好（保留原适用范围，本次明确要求优先）：';
  const renderStanding = memos => memos.length ? [standingHeader, ...render(memos).split('\n').slice(1)].join('\n') : '';
  let standing = renderStanding(standingMemos);
  const localTokens = estimatePromptTokens(standing);
  // The account projection spends ordinary profile tokens. Local standing cards and safety retain their own budgets.
  let presentationTokens = 0;
  for (const memo of presentation) {
    if (standingMemos.some(item => item.content.includes(memo.content))) continue;
    const next = renderStanding([...standingMemos, memo]);
    const tokens = estimatePromptTokens(next) - localTokens;
    if (tokens + reserve + estimatePromptTokens(header) > maxTokens) continue;
    standingMemos.push(memo);
    standing = next;
    presentationTokens = tokens;
  }
  // Supplying nativeIndex is the pure renderer's opt-in; production supplies it
  // only behind memoryOpeningIndexEnabled and only for an owned namespace.
  const index = nativeIndex ? nativeIndexLine(nativeIndex, maxTokens - presentationTokens - reserve - estimatePromptTokens(header),
    config.memoryObservationRecallEnabled === true) : "";
  const indexTokens = index ? estimatePromptTokens(`\n${index}`) : 0;
  /** @type {any[]} */
  const memos = card ? [card] : [];
  // The card's own room: what it takes is not taken from the profile's.
  const room = maxTokens - presentationTokens + (card ? estimatePromptTokens(render([card])) : 0);
  let entries = 0;
  for (const memo of candidates) {
    if (entries >= bound) break;
    if (estimatePromptTokens(render([...memos.filter(item => item !== card), memo])) + reserve + indexTokens + presentationTokens > maxTokens) continue;
    memos.push(memo);
    entries += 1;
  }
  const omitted = candidates.length - entries;
  const line = [lookupLine({ omitted, capsule: capsuleCount }), index].filter(Boolean).join("\n");
  const profile = render(memos);
  // With no profile to give but something to look up, the line is the block.
  let text = profile ? render(memos, line) : index ? `${header}\n${line}` : line;
  if (nativeIndex && !profile && estimatePromptTokens(text) > room) text = '';
  if (safety.text) text = `${text || header}\n${safety.text}`;
  if (standing) text = [text, standing].filter(Boolean).join('\n');
  // A deliberately tiny experiment budget may not even hold the lookup line.
  return { text, profile, memos: [...memos, ...safety.memos, ...standingMemos], omitted, index, safety: safety.text, standing };
}

/**
 * What a turn typed in the kernel's own composer was handed up front, for the run it becomes. That turn reaches the model with no dispatch,
 * so the block went in at the capsule plugin's first step (`capsuleGateway.mjs` `session`), before the control plane had a run to name it
 * on; the conversation's state kept what it held (`noteResidentDelivered`), and when the run ends this is what its record says it recalled.
 * A dispatched run named its own, a run that already names some is left as it is, and a block handed over before the run began (an earlier
 * turn's, still in the conversation) is not this run's.
 * @param {{ dispatchId?: string | null, recalledMemories?: readonly unknown[] | null, startedAt?: string | null, finishedAt?: string | null } | null | undefined} run
 * @param {{ deliveredAt?: string | null, memos?: readonly { id: string, kind?: string, scope?: string }[] } | null | undefined} state `residentState`
 * @returns {{ id: string, kind?: string, scope?: string }[]}
 */
export function nativeResidentMemos(run, state) {
  if (!run || run.dispatchId) return [];
  if (Array.isArray(run.recalledMemories) && run.recalledMemories.length) return [];
  if (!state?.deliveredAt || !state.memos?.length) return [];
  const delivered = Date.parse(state.deliveredAt);
  const started = Date.parse(String(run.startedAt ?? ""));
  const finished = run.finishedAt ? Date.parse(run.finishedAt) : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(delivered) || !Number.isFinite(started)) return [];
  return delivered >= started - 5_000 && delivered <= finished + 5_000 ? [...state.memos] : [];
}

/**
 * The resident block as the capsule gateway's first step asks for it (`capsuleGateway.mjs` `session`), for a turn typed in the kernel's own
 * composer. Built from the one decision a dispatch takes (`ResidentProfiles.forDispatch`), with the two facts only the ledger has:
 *
 *  - a conversation with a run the control plane dispatched is told nothing — that prompt carries the block in its own context, and said
 *    twice it is only longer;
 *  - a turn nobody is in (a run the platform started: automated, scheduled, a module's) is handed no project card, as at a dispatch; a turn
 *    typed into the composer is a person's, which is why `attended` is the absence of such a run.
 *
 * Whether the conversation already holds the block, whether memory is paused for it and the card's own limits (the default project, an
 * internal project, 1,500 characters) are `forDispatch`'s.
 * @param {{ residentProfiles: ResidentProfiles, activeRuns: (project: any) => Promise<any[]>, startedByPlatform: (run: any) => boolean }} services
 */
export function nativeSessionResident({ residentProfiles, activeRuns, startedByPlatform }) {
  return {
    /** @param {any} user @param {any} project @param {string} sessionId */
    async forSession(user, project, sessionId) {
      const running = (await activeRuns(project)).filter((run) => run.sessionId === sessionId);
      if (running.some((run) => run.dispatchId)) return null;
      const block = await residentProfiles.forDispatch(user.id, { projectId: project.id, sessionId, attended: !running.some(startedByPlatform) });
      if (!block.due || !block.text || !block.digest) return null;
      return { text: block.text, digest: block.digest, blockHash: createHash("sha256").update(block.text).digest("hex"), memories: block.memories.map((/** @type {any} */ memo) => ({ id: memo.id, kind: memo.kind, scope: memo.scope,originalSources:memo.originalSources,sourcePrivacy:memo.sourcePrivacy,attribution:memo.attribution })) };
    },
    /** @param {any} user @param {any} project @param {string} sessionId @param {{ digest: string, blockHash?: string, memories: { id: string, kind?: string, scope?: string }[] }} receipt */
    attached(user, project, sessionId, receipt) {
      return residentProfiles.acknowledge(user.id, { projectId: project.id, sessionId, ...receipt });
    },
  };
}

export class ResidentProfiles {
  /**
   * @param {{ config: any, store: any, capsules?: { profileFacts: Function, lookupCount?: Function } | null,
   *   presentation?: ((userId:string, projectId:string, sessionId:string)=>Promise<any[]>) | null, contextPolicies?: any, projectCard?: ((userId: string, projectId: string, sessionId?: string | null) => Promise<readonly any[]>) | null,
   *   nativeFiles?: ((userId: string, projectId: string, limit: number) => Promise<any[]>) | null,
   *   nativeIndex?: ((userId: string, projectId: string) => Promise<{ counts: Record<string, number>, hasObservations?: boolean }>) | null,
   *   safetyNotes?: ((userId: string, projectId: string) => Promise<any[]>) | null }} dependencies
   *   `store` is the memory settings store (the switches and the conversation's hand-over state); `capsules` the capsule service,
   *   whose absence leaves the profile to the card. `projectCard` reads the rows of a project's card (the rows the memory page's
   *   项目 tab shows); without it no card is handed over. `contextPolicies` says whether the project is a shared GEO project, whose
   *   conversations are handed the project's card and none of the owner's personal capsule profile.
   */
  constructor({ config, store, capsules = null, projectCard = null, presentation = null, contextPolicies = null, nativeFiles = null, nativeIndex = null, safetyNotes = null }) {
    this.config = config;
    this.store = store;
    this.capsules = capsules;
    this.projectCard = projectCard;
    this.presentation = presentation;
    this.contextPolicies = contextPolicies;
    this.nativeFiles = nativeFiles;
    this.nativeIndex = nativeIndex;
    this.safetyNotes = safetyNotes;
    // `OPEN_SCIENCE_MEMORY_PROFILE_MAX_RECORDS`: the cap on how many entries the profile may carry, for the reason it has a token
    // cap — what is always present is paid for on every request, and the attention it takes is taken from the question.
    this.maxRecords = Math.max(0, Math.min(100, Math.trunc(Number(config?.memoryProfileMaxRecords ?? 24)) || 0));
  }

  /**
   * The project's card as a memo, when this dispatch is one a person is in, inside a project that has a subject of its own.
   * Any failure of the read is no card: the conversation goes on without it.
   * @param {string} userId @param {string} projectId @param {boolean} attended @param {string | null} sessionId
   */
  async #card(userId, projectId, attended, sessionId) {
    if (!attended || !this.projectCard || !projectId || projectId === CATCH_ALL_PROJECT_ID || isInternalProjectOf(this.config, userId, projectId)) return null;
    // Bounded: the card is a read of the engine, and a dispatch is not to wait on an engine that hangs
    // (`OPEN_SCIENCE_MEMORY_RESIDENT_CARD_TIMEOUT_MS`). A card read late is not read; the next message asks again.
    const deadline = Math.max(100, Math.trunc(Number(this.config?.memoryResidentCardTimeoutMs ?? 1_500)) || 1_500);
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    try {
      const rows = await Promise.race([
        this.projectCard(userId, projectId, sessionId),
        new Promise((_resolve, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("the project card was not read in time"), { code: "resident_card_timeout" })), deadline); }),
      ]);
      const memo = projectCardMemo(projectId, /** @type {any} */ (rows), { sourceBound: this.config.memorySourceEnvelopeEnabled === true });
      recordResidentCard(memo ? "read" : "empty");
      return memo;
    } catch (error) {
      recordResidentCard(/** @type {any} */ (error)?.code === "resident_card_timeout" ? "timeout" : "unread");
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The profile for one dispatch, and whether this dispatch hands it over.
   *
   * Reads fail loudly where the dispatch's memory always did: a store that cannot answer rejects the dispatch rather than
   * sending the run out without the profile it would have had (the caller wraps it in `memoryRecallRejection`). The
   * capsule's half degrades — a capsule that cannot be read leaves the card — and so does the project's card.
   *
   * @param {string} userId @param {{ projectId: string, sessionId: string | null, attended?: boolean, projectCard?: boolean, peek?: boolean }} scope
   *   `attended`: a person is in this turn now (the web chat, an IM channel).
   *   `projectCard`: the project card is also due for this unattended dispatch.
   * @returns {Promise<{ text: string, memories: any[], due: boolean, reason: string, omitted: number, digest: string | null, delivered: () => Promise<void>, layers?: any }>}
   *   `digest` names the block, for a caller that hands it over in two steps (`acknowledge`): the capsule gateway's first-step context
   */
  async forDispatch(userId, { projectId, sessionId, attended = false, projectCard = false, peek = false }) {
    const none = (/** @type {string} */ reason) => {
      recordResidentProfile(reason);
      return { text: "", memories: [], due: false, reason, omitted: 0, digest: null, delivered: async () => {} };
    };
    const policy = this.contextPolicies ? await this.contextPolicies.forProject({userId,id:projectId}) : {kind:"owned"};
    if (!policy || !["owned","geo-project"].includes(policy.kind)) throw new Error("Project context policy unavailable");
    const shared = policy.kind === "geo-project";
    if(shared && (policy.ownerId!==userId || policy.controlProjectId!==projectId)) throw new Error("Project context policy mismatch");
    // The deployment's switch, then the researcher's own: nothing of the memory is handed over, and the profile a
    // conversation was given earlier is not taken back.
    if (this.config?.memoryRecallEnabled === false) return none("paused");
    const pause = await memoryPausedFor(this.store, userId, projectId, sessionId);
    if (pause.recall) return none("paused");

    const card = await this.#card(userId, projectId, attended || projectCard, sessionId);
    if (shared && !sameContextPolicy(policy, await this.contextPolicies.forProject({ userId, id: projectId }))) throw new Error("Project context policy changed");
    // A shared GEO project's conversation is the project's, not its owner's: none of the owner's personal capsule profile.
    const capsuleFacts = !shared && this.capsules ? await this.capsules.profileFacts(userId, projectId, CAPSULE_PROFILE_FACT_KINDS).catch(() => []) : [];
    // The line beside the profile names the capsule's recall tool, which a conversation has only when this deployment has no memory
    // engine: with one, a lookup is the engine's own.
    const capsuleCount = !shared && this.config?.memoryEngineEnabled !== true && typeof this.capsules?.lookupCount === "function"
      ? await this.capsules.lookupCount(userId, projectId, CAPSULE_PROFILE_FACT_KINDS).catch(() => 0) : 0;
    const nativeFiles = !shared && (this.config?.memoryOpeningByUseEnabled === true || this.config?.memoryStandingInstructionsEnabled === true) && this.nativeFiles
      ? await this.nativeFiles(userId, projectId, Math.max(0, Math.min(100, Math.trunc(Number(this.config.memoryOpeningTopK ?? 5)) || 0))).catch(() => []) : [];
    const nativeIndex = !shared && this.config?.memoryEngineEnabled === true && this.config?.memoryOpeningIndexEnabled === true && this.nativeIndex
      ? await this.nativeIndex(userId, projectId).then(index => ({ ...index, historySearchEnabled: this.config.memoryHistorySearchEnabled !== false })).catch(() => null) : null;
    const safetyFiles = !shared && this.config?.memoryEngineEnabled === true && this.config?.memorySafetyNotesEnabled === true && this.safetyNotes
      ? await this.safetyNotes(userId, projectId).catch(() => Object.assign([], { unavailable: true })) : [];
    const presentation = attended && !shared && sessionId && !pause.trial && this.config.memoryEngineEnabled && this.config.memoryAccountPresentationEnabled && this.presentation
      ? await this.presentation(userId, projectId, sessionId).catch(() => []) : [];
    const block = renderResidentProfile({ capsuleFacts, card, capsuleCount, maxRecords: this.maxRecords, nativeFiles, safetyFiles, presentation, config: this.config, nativeIndex });
    if (!block.text) return none("empty");
    if (block.omitted > 0) recordResidentOmitted(block.omitted);

    // An index-only opening must change when its counts or history availability do.
    const digestText = (block.index ? `${block.profile}\n${block.index}` : block.profile) + (block.safety ? `\n${block.safety}` : '') + (block.standing ? `\n${block.standing}` : '');
    const digest = createHash("sha256").update(shared ? JSON.stringify([contextPolicyIdentity(policy),digestText]) : digestText).digest("hex");
    // A conversation whose state cannot be read (an id the store cannot hold) is handed the profile and not recorded as
    // having been: it is the safe direction, and the next dispatch asks again.
    /** @type {{ digest: string | null, compactedSince: boolean } | null} */
    let state = null;
    if (sessionId && !peek) {
      try { state = await this.store.residentState(userId, projectId, sessionId); }
      catch (error) {
        if (/** @type {any} */ (error)?.code !== "memory_session_invalid") throw error;
      }
    }
    const reason = !state || state.digest === null ? "first"
      : state.digest !== digest ? "changed"
        : state.compactedSince ? "compacted" : "unchanged";
    const due = reason !== "unchanged";
    recordResidentProfile(reason);
    const memories = block.memos;
    return {
      text: block.text, memories, due, reason, omitted: block.omitted, digest,
      // A read-only projection of the already rendered opening; the normal dispatch result is unchanged.
      ...(peek ? { layers: {
        ...Object.fromEntries([['projectCard', 'project_card'], ['capsules', 'capsule'], ['mostUsed', 'native_most_used']].map(([name, type]) =>
          [name, (block.profile.match(/<evimed-memory\b[^>]*>[\s\S]*?<\/evimed-memory>/g) ?? []).filter((_text, index) => block.memos[index]?.memoryType === type).join('\n')])),
        standingPreferences: block.standing, index: block.index, safetyNotes: block.safety,
      } } : {}),
      // After the prompt that carried it was accepted, so a dispatch that failed leaves the next one to hand it over.
      delivered: async () => {
        if (!due || peek) return;
        if (state && sessionId) await this.store.noteResidentDelivered(userId, projectId, sessionId, digest, memories).catch(() => {});
      },
    };
  }

  /**
   * The block was handed to a conversation by the kernel's own first step (the capsule gateway's `session`), and the step has entered: the
   * conversation now holds it, so the next one is not handed it again. The second half of a hand-over made in two calls; a dispatch's
   * `delivered` is the same note made in one.
   * @param {string} userId @param {{ projectId: string, sessionId: string, digest: string, blockHash?: string, memories?: readonly { id: string, kind?: string, scope?: string }[] }} receipt
   */
  async acknowledge(userId, { projectId, sessionId, digest, blockHash = undefined, memories = [] }) {
    await this.store.noteResidentDelivered(userId, projectId, sessionId, digest, memories, blockHash);
  }
}
