import { matchSafetyStatements, safetyStatements, withdrawSafetyProjection } from './memorySafetyMigration.mjs';
import { statementSource, visibleStatementSources } from './memoryStatementSources.mjs';
import { withMemoryPayer } from './agentMemoryBilling.mjs';
import { filterCapturedMessage } from './memoryGateway.mjs';
import { isNeutralProfileHeading, profileMemoryStatements, profileAddressFieldValue, profileNameFieldValue, profileNameDuplicateLines, withoutProfileNameDuplicates, MEMORY_PROFILE_NEUTRAL_TITLES } from '@evimed/domain';
import { readStatus } from './memoryReadStatus.mjs';
import { mergePeopleFiles, undoPeopleMerge, redirectPeopleWrites } from './nativeMemoryPeopleStore.mjs';
import { personConsentRefusal, personPairId, personProjectScope } from './nativeMemoryPeople.mjs';
import { MapEdgeCorrections } from './memoryMapEdges.mjs';
import { orderStandingPreferences } from './memoryOpeningByUse.mjs';
import { personalMemoryTravels } from './openVikingLayout.mjs';
import { inferredChoiceMessage, choiceRows, choiceKey, normaliseChoice, aliasesFor, aliasVariants, personLabel, personNameReading, personHintNames, personNamesSuggestPair } from './nativeMemoryInduction.mjs';
import { forgetRequestId } from './nativeMemoryForgetRequests.mjs';
import { withMemorySummaryBatch, withMemorySummaryInvalidation, drainMemorySummaryInvalidations, fenceWithdrawnMemoryBody } from './nativeMemorySummaries.mjs';
import { nativeMemoryIndex } from "./memoryOpeningIndex.mjs";
import { safetyNoteFile, safetyNoteLines } from './memorySafetyNotes.mjs';
import { hardTokens, memoryNameVariants, tokenPresent } from './nativeMemoryHardTokens.mjs';
import { neutralMemoryUri, removalStatement, exactRemovalStatement, removalContentMatch, containsRemoved, similarity, removalRefusals, removalLines, removalText, lineDecisionKey } from './nativeMemoryRejections.mjs';
import { withNativeMemoryWrite } from './nativeMemoryWriteFence.mjs';
import { labelEarlierPreferences, markPreferenceOverlaps, preferenceCandidates, preferenceJudgementKey, preferenceStatementTimes } from './nativeMemoryPreferences.mjs';
import { createHash, randomUUID } from "node:crypto";
import { zipSync } from 'fflate';
import { forgetRequestStatus } from './memoryForgetStatus.mjs';
import { nativeExportTitle } from './nativeMemoryAccountExport.mjs';
import { memoryHistoryLine, carriesPlatformContext, identifierShapesIn, maskIdentifiers, platformIdentifiersIn, projectContextLine, sourcePrivacyOf, MEMORY_SAFETY_NOTES_ANCHOR } from "@evimed/domain";
import { actOf, duplicatesOf, withoutJudged } from "./nativeMemoryForgetEverywhere.mjs";
import { recordForgetDuplicates, recordMapReplaced, recordPastedInstructionCheck } from "./nativeMemoryMetrics.mjs";
import { freshnessOf } from "./memoryMapSources/common.mjs";
import { replacedStatements, statementForgotten } from "./memoryMapSources/replacedStatements.mjs";
import { contentHash, lineFingerprint, memoryLines, nativeMemoryRejectionType, normalisedStatement, originalSources } from "./nativeMemoryOverlay.mjs";
import { OPENVIKING_KNOWN_MEMORY_TYPES, OPENVIKING_PROJECT_MEMORY_TYPES } from "./openVikingLayout.mjs";
import { MEMORY_SEGMENT_OF_TYPE, OBSERVATIONS_SEGMENT, PROJECT_MEMORY_TYPES, nativeMemoryFile, observationFile, parseArchiveUri, platformSessionOf, unfinishedArchives } from "./openVikingSessions.mjs";
import { HttpError } from "./security.mjs";
import { sourceReceiptState } from './memorySourceReceipts.mjs';
import { NATIVE_RETRIEVAL, gatherCandidates, keepRelated, rankCandidates } from './nativeMemoryRetrieval.mjs';

/**
 * The memory page, the memory map and the account's own operations over an account's memory: OpenViking's native engine
 * (2026-10-13), which is the only place an account's memory lives since the legacy engine was deleted (2026-10-25).
 *
 * The engine holds the memories as files its own extraction writes; this module reads them, presents them in the record shape
 * the page reads (the shape the platform's own PostgreSQL records had, so the page changed little when it moved), and carries out
 * the person's edits, deletions and requests on them. What the engine has no place for is the overlay's
 * (`nativeMemoryOverlay.mjs`): revisions, the rejection list, project tags, source labels, the commit ledger.
 *
 * Hidden knowledge, each measured on v0.5.0 (`lab/memory/RESULTS.md` part 三):
 *  - **A record is a file, and the profile is a document.** Every type but the profile is one file per topic, project or
 *    entity; `profile.md` is one file whose lines are the facts. The profile is therefore served as one record per line,
 *    each naming its document, and an edit of a line is an edit of the document under the document's compare-and-swap.
 *  - **No compare-and-swap upstream.** `content/write` replaces without asking; `version` here is derived from the hash of
 *    the text this module last read, and every edit reads the file again and refuses a version that is not the current one.
 *  - **A new memory goes in through the engine** (`remember`: a session with one message and a commit), never as
 *    `content/write mode=create`: a created file carries no type and no tags and later extraction never updates it.
 *    The one place a file is created here is the undo of a forget, and what that loses is said there.
 *  - **Counts are counted here.** The engine's `stats/memories` is the whole account's.
 *
 * What the legacy records had and this does not (owner-accepted, README §5.4 of the course correction): no line of the
 * profile has its own origin, validity interval, confidence or conflict record; a revision is a file's, not a fact's; and
 * nothing is "pending" for the person to confirm — the engine writes, the person edits or deletes, and every change can be
 * undone in one step.
 *
 * @module nativeMemoryStore
 */

/**
 * What names the conversations a memory came out of: for each `{ projectId, sessionId }` (a platform conversation and the project
 * it was held in), its title, or `null` when the conversation was deleted. A conversation it cannot say anything about is absent.
 * @typedef {{ projectId: string, sessionId: string, namespaceId?: string | null, projectCreatedAt?: string | null }} NativeConversationReference
 * @typedef {(userId: string, refs: NativeConversationReference[]) => Promise<Record<string, string | null>>} ConversationTitles
 */

/** One identity through resolver, cache and evidence: public project names and
 * session ids can be reused, while a registered namespace names one incarnation.
 * @param {NativeConversationReference} ref
 */
export function nativeConversationTitleKey(ref) {
  return JSON.stringify([ref.projectId, ref.namespaceId ?? null, ref.projectCreatedAt ?? null, ref.sessionId]);
}

/** The kind the page labels a native type by (`memoryKinds.mjs`); `nativeType` carries the engine's own. A file's type is where it lives
 *  (`nativeMemoryFile`): the corrections template writes under `preferences/corrections/`, and that is `corrections` here. */
export const PAGE_KIND_OF_TYPE = Object.freeze({
  profile: "profile",
  people: "person",
  safety_notes: "note",
  notes: "note",
  preferences: "preference",
  corrections: "correction",
  decisions: "decision",
  follow_ups: "follow_up",
  recent_work: "project_fact",
  project_facts: "project_fact",
  project_context: "project_fact",
  entities: "project_fact",
});

/** What a native memory's id looks like: a file's, or a profile line's (the file's id and the line's fingerprint). */
export const NATIVE_RECORD_ID = /^nm_[a-f0-9]{24}(?:_[a-f0-9]{12})?$/;

/** The line the platform writes into a memory file when a source it names changed; never a statement, never rejected. */
export const SOURCE_LABEL_PREFIX = "> 来源变更：";

const AS_OF = /\s*[(（]as of (\d{4}-\d{2}-\d{2})[)）]\s*$/i;
/** The old statements the map draws at most for one account, newest first: what was replaced is the first the map folds, so this only bounds the read. */
const MAP_REPLACED_MARKS = 60;
/**
 * How long the map waits for the grey marks (the revisions behind them are read per file, and the rejection lists per type) before it draws
 * without them. The map's source answers inside `MAP_SOURCE_TIMEOUT_MS` or not at all, so a slow read of old words must not take the memories
 * the map draws from now with it: it costs the marks, and the counter says so.
 */
const MAP_REPLACED_DEADLINE_MS = 2_500;
const sha256 = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");

/** @param {string} uri */
export function nativeFileId(uri) {
  return `nm_${sha256(uri).slice(0, 24)}`;
}

/** A compare-and-swap token the page already knows how to send back: a positive integer from the text's hash. @param {string} hash */
export function versionOfHash(hash) {
  return Number.parseInt(String(hash).slice(0, 12), 16) + 1;
}

/** What the control plane says to the engine for a choice two conversations made: the person's explicit request to keep it as a preference about how
 * work is done (`keepRepeatedChoice`; the write-quality replay says it the same way). Named a preference because, said only as a choice to keep, the
 * engine wrote it into the profile in two of three lab samples (c22, 2026-10-25). @param {string} choice */
export const repeatedChoiceMessage = (choice) => `请记住我做事的一个偏好（我在两次不同的对话里都这样选，以后默认这样做）：${choice}`;

/** The id that ties together the revisions of one forget (`actOf` reads it back from a reason). */
const newAct = () => randomUUID().replace(/-/g, "").slice(0, 12);
/** The marker for a reason, or nothing when there is no act. @param {string | null} act */
const actSuffix = (act) => (act ? ` [act:${act}]` : "");

/** The most tasks the project card says were worked on last (`recent_work`). */
export const RECENT_WORK_LINES = 3;

/**
 * The card's 「最近在做」 row from a project's `recent_work` records: the newest file's lines first, three at most in all, each
 * a few words (the template writes no content of the work, and this cuts what is longer), joined into one sentence. Null when there are none.
 * @param {readonly any[]} records the project's `recent_work` records @returns {{ slot: string, recordId: string, text: string, updatedAt: string | null } | null}
 */
export function recentWorkRow(records, whole = false) {
  const newestFirst = [...records].sort((left, right) => String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")));
  /** @type {string[]} */
  const lines = [];
  for (const record of newestFirst) {
    for (const line of whole ? completeCardLines(record.value) : statements(record.value)) {
      if (whole && line.length > 120) continue;
      const text = whole ? line : line.replace(AS_OF, "").replace(/\s+/g, " ").trim().slice(0, 120);
      if (text && !lines.includes(text)) lines.push(text);
      if (lines.length >= RECENT_WORK_LINES) break;
    }
    if (lines.length >= RECENT_WORK_LINES) break;
  }
  return lines.length ? { slot: "recent_work", recordId: newestFirst[0].id, text: lines.join("；"), updatedAt: newestFirst[0].updatedAt ?? null } : null;
}

// Preserve wrapped Markdown continuations before applying any excerpt budget.
function cardUnits(body) {
  return String(body ?? '').split(/\n(?=\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s))/).map(line => line.trim());
}

function completeCardLines(body) {
  return cardUnits(body).filter(line => line && !line.startsWith('#') && !isLabelLine(line))
    .map(line => line.replace(/^(?:[-*+]|\d+[.)])\s+/, ''));
}

/** A label line, or a statement: label lines are the platform's and are not shown as facts. @param {string} line */
const isLabelLine = (line) => line.trim().startsWith(SOURCE_LABEL_PREFIX.trim());

/** The statements of a body, without the platform's label lines. @param {string} body */
function statements(body) {
  return memoryLines(String(body ?? "").split("\n").filter((line) => !isLabelLine(line)).join("\n"));
}

/** Named profile titles are user content; the template's unnamed heading is structure. */
export function profileStatements(body) {
  return profileMemoryStatements(String(body ?? '').split('\n').filter(line => !isLabelLine(line)).join('\n'));
}

/** Source cleanup uses the same profile identity rows as origin attribution.
 * @param {string} uri @param {unknown} body */
function sourceStatements(uri, body) {
  return uri.endsWith('/memories/profile.md') ? profileStatements(body) : memoryLines(body).filter(line => !/^#{1,6}\s/.test(line));
}

/** Keep only archive references for the statements being forgotten. The live origin index is pruned on write. */
function forgottenOrigins(file, origins, next = '') {
  const remaining = new Set(sourceStatements(file.uri, next).map(lineFingerprint));
  const removed = sourceStatements(file.uri, file.body).map(lineFingerprint).filter(print => !remaining.has(print));
  return Object.fromEntries(removed.map(print => [print,
    [...new Set(originalSources(origins.get(print)).map(source => source.archiveUri).filter(Boolean))]]));
}

/** The reasons of a revision that is itself a forget or a delete (`#write`, `forgetFile`): the version it took a line out of is what its undo goes back to. */
const FORGET_REASON = /^(?:forgotten|deleted)/iu;

/**
 * A text without the statements the person forgot or deleted, the other lines as they were. Whether a statement is one of them is
 * `statementForgotten`'s: the fingerprint of its words, or a rejection's words contained in it.
 * @param {string} text @param {readonly { fingerprint: string, text: string | null, pending?:boolean }[]} forgotten
 */
function withoutForgottenLines(text, forgotten) {
  if (!forgotten.length) return text;
  return text.split("\n").filter((line) => {
    const statement = line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "");
    return !statement || isLabelLine(line) || (!statementForgotten(statement.replace(/^#{1,6}\s+/, ''), forgotten)
      && !forgotten.some(row => row.pending && row.text && removalContentMatch(statement, row.text)));
  }).join("\n");
}

/** What a file is called on the page: the card's title for a project, else the topic or entity name in its file name. */
function titleOf(type, relPath, body) {
  if (type === "profile") return "";
  const heading = /^#\s+(.+)$/m.exec(String(body ?? ""));
  if (heading) return heading[1].trim();
  return relPath.split("/").at(-1)?.replace(/\.md$/, "") ?? relPath;
}

/** The sources a memory's text names: published works by DOI, knowledge-base documents by id. @param {string} text */
export function sourcesNamedIn(text) {
  /** @type {Map<string, { type: string, id: string }>} */
  const found = new Map();
  for (const match of String(text ?? "").matchAll(/\b10\.\d{4,9}\/[^\s"'<>，。；、）)\]]+/g)) {
    const id = match[0].replace(/[.,;:]+$/, "").toLowerCase();
    found.set(`doi:${id}`, { type: "doi", id });
  }
  for (const match of String(text ?? "").matchAll(/\bsrc_[a-f0-9]{32}\b/g)) found.set(`knowledge_source:${match[0]}`, { type: "knowledge_source", id: match[0] });
  return [...found.values()].slice(0, 16);
}

/** Run `fn` over items, at most `limit` at a time, in order. @template T, R @param {T[]} items @param {number} limit @param {(item: T) => Promise<R>} fn */
async function mapLimit(items, limit, fn) {
  /** @type {R[]} */
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index]);
    }
  }));
  return out;
}

/** An engine that did not answer is the memory service being unavailable, said so by name. @param {unknown} error */
function engineFailure(error) {
  const code = String(/** @type {any} */ (error)?.code ?? "");
  if (/^memory_index_(?:timeout|unavailable|upstream_error|auth_failed|response_invalid|url_|rate_limited)|_api_key_/.test(code)) {
    return new HttpError(503, "memory_engine_unavailable", "The memory service is unavailable.");
  }
  return error;
}

/**
 * What reading an account's memory costs the engine: one listing, then one read per file. The memory page asks for it three ways at
 * once (the list, a project's overview, what changed) and a conversation's tools ask again, so the same files were read three or four
 * times over, eight at a time, by one visit — on an account of a hundred files that is the page's first screen taking longer than a
 * browser's patience (the release walk of 2026-10-18: memory did not answer in 30 s on the owner's data).
 *
 *  - callers that arrive while a read of the same account is under way share it (nothing is kept once it ends: a read that begins after
 *    another has ended is its own, so nothing here is ever older than the call that asked);
 *  - a file whose `modTime` and size are what they were when it was last read is not read again; every write the store makes forgets the
 *    account's bodies, so the page that has just edited a memory reads it back as it is.
 */
const BODIES_PER_ACCOUNT = 400;

/**
 * The conversations a memory came out of, as the evidence the page's drawer already reads (`memorySource` takes the first one
 * for 「来源对话」): one per platform conversation whose commit the engine wrote the file in, oldest first — so the first is where
 * it began. The overlay holds what is needed and nothing more: each revision names the engine session (`dsh-<conversation>`) and
 * the archive of the commit; the ledger names the project. A session the platform did not derive (a replay, the
 * page's own 「记住这一条」) is no conversation and is left out. There is no quotation: the engine keeps none, and none is made up.
 *
 * For one line of the profile (`line`), only the commit that brought that line counts, found by what the revision's text did to it
 * — so a conversation that merely touched the file is not named as the source of every line in it, and a line already there when
 * the oldest revision the overlay still holds was written names nothing rather than a guess.
 * @param {any[]} history a file's revisions, oldest first @param {Map<string, string>} sessionProjects by engine session
 * @param {{ line?: string | null }} [options]
 */
/** The sessions the platform itself opens to write a memory, and what the drawer says of what they wrote: 「从其他 AI 导入」 and 「你在两次对话里都这样做」. */
export const PLATFORM_SESSION_SOURCES = Object.freeze([
  { prefix: "dsh-external_", sourceType: "external", label: "外部智能体" },
  { prefix: "evimed-stated-", sourceType: "external", label: "来自外部助手" },
  { prefix: "evimed-import-", sourceType: "import", label: "从其他 AI 导入" },
  { prefix: "evimed-promote-", sourceType: "repetition", label: "你在两次对话里都这样做" },
]);

/**
 * One piece of evidence for a write by an engine session: the conversation (`conversationEvidence`'s item) when the plugin derived the
 * session from one, a labelled source when the platform opened it for an import or a promotion, nothing for any other session.
 * @param {{ engineSession?: string | null, archiveUri?: string | null, observedAt?: string | null, fingerprint: string, projectId?: string | null }} write
 * @param {string | null} projectId
 */
function sessionEvidence({ engineSession, archiveUri, observedAt, fingerprint }, projectId) {
  const session = String(engineSession ?? "");
  const conversationId = platformSessionOf(session);
  if (conversationId && !/^external_[a-f0-9]{64}$/.test(conversationId)) {
    return {
      sourceType: "conversation", sourceRef: `sessions/${conversationId}/commits/${String(archiveUri ?? "").split("/").at(-1) || "archive"}`,
      quote: "", observedAt: observedAt ?? null, weight: 1, fingerprint, conversationId, ...(projectId ? { projectId } : {}),
    };
  }
  if (session.startsWith('evimed-segment-')) return { sourceType:'segment',archiveUri,observedAt,fingerprint,projectId };
  const platform = PLATFORM_SESSION_SOURCES.find((entry) => session.startsWith(entry.prefix));
  if (!platform) return null;
  return { sourceType: platform.sourceType, sourceRef: `${platform.sourceType === "external" ? "external" : platform.sourceType === "import" ? "imports" : "repetitions"}/${session}`, quote: "", observedAt: observedAt ?? null, weight: 1, fingerprint, label: platform.label, ...(platform.sourceType === 'external' ? { archiveUri, ...(projectId ? {projectId} : {}) } : {}) };
}

function conversationEvidence(history, sessionProjects, { line = null } = {}) {
  const print = line === null ? null : lineFingerprint(line);
  const printsOf = (/** @type {unknown} */ text) => new Set((line !== null && /^#\s/.test(line) ? profileStatements(text) : memoryLines(text ?? "")).map(lineFingerprint));
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {any[]} */
  const evidence = [];
  for (const revision of history) {
    if (revision.actor !== "engine" || (revision.change !== "added" && revision.change !== "updated") || !revision.engineSession) continue;
    // A shared GEO project's namespace keys its sessions by its own root: the same session name in two namespaces is two conversations.
    const archive = parseArchiveUri(revision.archiveUri);
    const projectId = archive?.userRoot.startsWith('viking://user/gp-')
      ? sessionProjects.get(`${archive.userRoot}\u0000${revision.engineSession}`) ?? null
      : sessionProjects.get(revision.engineSession) ?? revision.projectId ?? null;
    const item = sessionEvidence({ engineSession: revision.engineSession, archiveUri: revision.archiveUri, observedAt: revision.changedAt, fingerprint: `revision:${revision.id}` }, projectId);
    if (!item) continue;
    const key = /** @type {any} */ (item).conversationId ?? revision.engineSession;
    if (seen.has(key)) continue;
    if (print !== null && !(printsOf(revision.after).has(print) && !printsOf(revision.before).has(print))) continue;
    seen.add(key);
    evidence.push(item);
    if (evidence.length >= 8) break;
  }
  return evidence;
}
const BODY_ACCOUNTS = 100;
const MAX_NATIVE_PACK_BYTES = 128 * 1024 * 1024;

/**
 * The rows of a project's card (`{ slot, label?, recordId, text, updatedAt }`), read off the sections of the project's own project-context
 * files, whose headings are the card's words (the template writes them), then the project's last three tasks (`recent_work`).
 *
 * The labels the template has the engine write are Chinese in a Chinese conversation and these English ones in an English one
 * (`project_context.yaml`). A section whose heading is none of them — a card written in another language, or under a heading of the
 * model's own ("交付约定") — is a row of its own named by that heading, never dropped: it is what the person said about the project, and
 * the next conversation of the project is handed it as it is handed the rest.
 * `sections`: also the sections whose heading the closed list does not know, each as a row named by its heading (what a conversation of the
 * project is handed, `residentCard`); the memory page's 项目 tab keeps the card to the six slots and the clinical elements, as it always read it.
 * @param {readonly any[]} everything the account's records @param {string} projectId @param {{ sections?: boolean, whole?: boolean }} [options]
 * @returns {{ slot: string, label?: string, recordId: string, text: string, updatedAt: string | null }[]}
 */
export function projectCardRows(everything, projectId, { sections = false, whole = false } = {}) {
  const records = everything.filter((record) => record.nativeType === "project_context" && record.scopeId === projectId);
  const SLOT_OF_HEADING = { "目标": "goal", "范围或对象": "subject", "材料与数据": "data_source", "阶段": "stage", "约束": "constraints",
    "goal": "goal", "scope": "subject", "materials and data": "data_source", "stage": "stage", "constraints": "constraints" };
  const SLOT_OF_ELEMENT = { "人群": "population", "干预或暴露": "intervention", "对照": "comparator", "结局": "outcome", "设计": "design",
    "population": "population", "intervention or exposure": "intervention", "comparator": "comparator", "outcome": "outcome", "design": "design" };
  const ELEMENTS = new Set(["研究要素", "study elements"]);
  /** @type {Map<string, { slot: string, label?: string, recordId: string, text: string, updatedAt: string | null }>} */
  const card = new Map();
  /** The sections the closed list does not know, by their own heading. @type {Map<string, { slot: string, label: string, recordId: string, text: string, updatedAt: string | null }>} */
  const others = new Map();
  for (const record of records) {
    let section = "";
    let sectionLabel = "";
    for (const line of whole ? cardUnits(record.value) : String(record.value).split("\n")) {
      const trimmed = whole ? line.replace(/\s+/g, " ").trim() : line.trim();
      const heading = /^##\s+(.+)$/.exec(trimmed);
      if (heading) { sectionLabel = heading[1].replace(/[（(].*$/, "").trim(); section = sectionLabel.toLowerCase(); continue; }
      const field = /^(?:领域|field)[：:]\s*(.+)$/i.exec(trimmed);
      if (field && !card.has("field")) { card.set("field", { slot: "field", recordId: record.id, text: field[1].trim(), updatedAt: record.updatedAt }); continue; }
      if (!/^[-*+]\s+\S/.test(trimmed)) continue;
      const item = trimmed.replace(/^[-*+]\s+/, "");
      const history = memoryHistoryLine(item);
      const earlierField = history && /^(?:领域|field)[：:]\s*(.+)$/i.exec(history.value);
      if (earlierField) {
        const heldField = card.get('field');
        if (heldField?.recordId === record.id) card.set('field', { ...heldField,
          text: `${heldField.text}；${history.prefix}${earlierField[1].trim()}${history.suffix}`.slice(0, whole ? undefined : 600) });
        continue;
      }
      const element = /^([^：:]{1,24})[：:]\s*(.+)$/.exec(history?.value ?? item);
      const inElements = ELEMENTS.has(section) && element;
      const slot = inElements ? /** @type {Record<string, string>} */ (SLOT_OF_ELEMENT)[element[1].trim().toLowerCase()] : /** @type {Record<string, string>} */ (SLOT_OF_HEADING)[section];
      if (!slot) {
        if (sections && section && !ELEMENTS.has(section) && sectionLabel) {
          const held = others.get(sectionLabel);
          others.set(sectionLabel, held && held.recordId === record.id ? { ...held, text: `${held.text}；${item}`.slice(0, whole ? undefined : 600) }
            : held ?? { slot: "other", label: sectionLabel.slice(0, 24), recordId: record.id, text: item.slice(0, whole ? undefined : 600), updatedAt: record.updatedAt });
        }
        continue;
      }
      const value = inElements ? history ? `${history.prefix}${element[2].trim()}${history.suffix}` : element[2].trim() : item;
      const held = card.get(slot);
      card.set(slot, held && held.recordId === record.id ? { ...held, text: `${held.text}；${value}`.slice(0, whole ? undefined : 600) } : held ?? { slot, recordId: record.id, text: value.slice(0, whole ? undefined : 600), updatedAt: record.updatedAt });
    }
  }
  const order = ["field", "goal", "subject", "data_source", "stage", "constraints", "population", "intervention", "comparator", "outcome", "design"];
  const rows = [...order.filter((slot) => card.has(slot)).map((slot) => /** @type {any} */ (card.get(slot))), ...[...others.values()].slice(0, 8)];
  // What the project was last worked on (`recent_work`), after the card's own rows: its own files, never the card's.
  const recent = recentWorkRow(everything.filter((record) => record.nativeType === "recent_work" && record.scopeId === projectId), whole);
  return recent ? [...rows, recent] : rows;
}

/** The project's other standing files a conversation of it is handed (`residentCard`): the types, and the lines of each that one row carries. */
const PROJECT_EXTRA_TYPES = Object.freeze(["decisions", "project_facts", "follow_ups"]);
const PROJECT_EXTRA_LINES = 6;
const PROJECT_EXTRA_LINE_CHARS = 160;


/**
 * The producer of a record's source privacy (plan §3.4): nothing else sets `sourcePrivacy` on a native file. A `people` file is
 * private (decided by `sourcePrivacyOf` itself from the type). A line the engine extracted from the owner's own conversation, that
 * the owner wrote or confirmed on the memory page, or that came in through the person's own import is ordinary; a shared GEO
 * namespace (other members' words), a sensitive file and any line with no provable origin stay unclassified.
 * @param {any} file @param {string[]} origins the producers of the statement(s): engine, manual, imported, unknown
 * @returns {{ schemaVersion: 1, classification: 'ordinary', reasons: string[] } | undefined}
 */
function ownerSourcePrivacy(file, origins) {
  if (file.namespaceId || file.sensitive === true) return undefined;
  if (!origins.length || !origins.every(origin => ['engine', 'manual', 'imported'].includes(origin))) return undefined;
  return { schemaVersion: 1, classification: 'ordinary', reasons: [origins.includes('imported') ? 'own-import' : origins.includes('manual') ? 'own-edit' : 'own-conversation'] };
}

/**
 * One row for each of the project's decisions, working facts and open items: the lines of its files, the most recently changed file first,
 * each cut short, six at most to a row. A project with none has no row.
 * @param {readonly any[]} everything @param {string} projectId
 * @returns {{ slot: string, recordId: string, text: string, updatedAt: string | null }[]}
 */
export function projectExtraRows(everything, projectId, whole = false) {
  /** @type {{ slot: string, recordId: string, text: string, updatedAt: string | null }[]} */
  const rows = [];
  for (const type of PROJECT_EXTRA_TYPES) {
    const files = everything.filter((record) => record.nativeType === type && record.scopeId === projectId)
      .sort((left, right) => String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")));
    /** @type {string[]} */
    const lines = [];
    for (const record of files) {
      for (const line of whole ? completeCardLines(record.value) : statements(record.value)) {
        if (whole && line.length > PROJECT_EXTRA_LINE_CHARS) continue;
        const text = whole ? line : line.replace(AS_OF, "").replace(/\s+/g, " ").trim().slice(0, PROJECT_EXTRA_LINE_CHARS);
        if (text && !lines.includes(text)) lines.push(text);
        if (lines.length >= PROJECT_EXTRA_LINES) break;
      }
      if (lines.length >= PROJECT_EXTRA_LINES) break;
    }
    if (lines.length) rows.push({ slot: type, recordId: files[0].id, text: lines.join("；"), updatedAt: files[0].updatedAt ?? null });
  }
  return rows;
}

export class NativeMemoryStore {
  /** @type {Map<string, { epoch: number, promise: Promise<any[]> }>} */
  #reading = new Map();
  /** @type {Map<string, Map<string, { modTime: string, size: number, body: string }>>} */
  #bodies = new Map();
  /** @type {Map<string, number>} what each account's writes have counted: a read begun before a write is not shared after it */
  #epochs = new Map();

  /**
   * @param {{ sessions: import("./openVikingSessions.mjs").OpenVikingSessions, overlay: import("./nativeMemoryOverlay.mjs").NativeMemoryOverlay,
   *   memoryContexts?: import('./geoNativeMemoryContext.mjs').GeoNativeMemoryContext | null,
   *   now?: () => Date, conversationTitles?: ConversationTitles | null,
   *   rejectionJudge?: { same: (request: any) => Promise<{ same: Map<number, string>, stated: Set<number> }> } | null,
   *   preferenceJudge?: { available: boolean, overlaps: (request: any) => Promise<{ profile: number, preference: number }[]> } | null,
   *   report?: (line: string) => void, settleExtractionsMs?: number, sourceEnvelopeEnabled?: boolean, forgetTargetsEnabled?: boolean, personAliasHintEnabled?: boolean, personMergeEnabled?: boolean, profileNameDedupeEnabled?: boolean, preferenceReconcileEnabled?: boolean, standingInstructionsEnabled?: boolean, peopleAcrossProjectsEnabled?: boolean, replacedDeadlineMs?: number }} dependencies
   *   `conversationTitles` names the conversations a memory came out of (the run ledger knows them; this store does not). `rejectionJudge` is the
   *   rejection list's own judge (`nativeMemoryRejections.mjs`), asked which other lines say what a forgotten one said
   *   (`nativeMemoryForgetEverywhere.mjs`); absent, only the lines that contain a forgotten line's words go with it. `memoryContexts` names
   *   the registered namespaces (the account's own and each shared GEO project's, `geoNativeMemoryContext.mjs`).
   */
  constructor({ sessions, overlay, memoryContexts = null, now = () => new Date(), conversationTitles = null, rejectionJudge = null, preferenceJudge = null, report = () => {},
    settleExtractionsMs = 20_000, sourceEnvelopeEnabled = false, forgetTargetsEnabled = false, personAliasHintEnabled = false, personMergeEnabled = false, profileNameDedupeEnabled = false, preferenceReconcileEnabled = false, standingInstructionsEnabled = false, peopleAcrossProjectsEnabled = false, replacedDeadlineMs = MAP_REPLACED_DEADLINE_MS }) {
    this.sessions = sessions;
    this.sourceEnvelopeEnabled = sourceEnvelopeEnabled;
    this.preferenceReconcileEnabled = preferenceReconcileEnabled === true;
    this.profileNameDedupeEnabled = profileNameDedupeEnabled === true;
    this.preferenceJudge = preferenceJudge;
    this.preferenceJudgements = new Map();
    this.standingInstructionsEnabled = standingInstructionsEnabled;
    this.peopleAcrossProjectsEnabled = peopleAcrossProjectsEnabled;
    this.forgetTargetsEnabled = forgetTargetsEnabled === true;
    this.personMergeEnabled = personMergeEnabled === true;
    this.personEdges = new MapEdgeCorrections({ database: overlay.database });
    this.personAliasHintEnabled = personAliasHintEnabled === true;
    /** How long the map waits for its grey marks before drawing without them (`MAP_REPLACED_DEADLINE_MS`). */
    this.replacedDeadlineMs = replacedDeadlineMs;
    /** How long an account deletion waits for the account's running extractions before it is refused as in progress. */
    this.settleExtractionsMs = settleExtractionsMs;
    this.overlay = overlay;
    this.memoryContexts = memoryContexts;
    /** Durable raw-history lifecycle fences, set by the composition root. */
    this.history = null;
    /** @type {any} */ this.agentBilling = null;
    /** Composed by the native worker: every direct page edit and restore shares instruction attribution. @type {any} */
    this.instructionWriteCheck = null;
    /** @type {any} */ this.sourceDeletion = null;
    /** The memory reranker (`MemoryRerank`), set by the composition root; unset, a search keeps the order it gathered. @type {any} */
    this.rerank = null;
    /**
     * The decision on a search's semantic candidates, set by the composition root (the J24 judge site): `(userId, query, memories)`
     * answers one boolean per memory, true for related, or null when it did not decide. Unset, nothing is decided.
     * @type {((userId: string, query: string, memories: { id: string, text: string }[]) => Promise<boolean[] | null>) | null}
     */
    this.recallDecision = null;
    this.now = now;
    this.conversationTitles = conversationTitles;
    this.rejectionJudge = rejectionJudge;
    this.report = report;
  }

  get configured() {
    return Boolean(this.sessions?.configured && this.overlay?.configured);
  }

  #assertConfigured() {
    if (!this.configured) throw new HttpError(503, "memory_engine_unavailable", "The memory service is unavailable.");
  }

  /** @template T @param {() => Promise<T>} fn */
  async #engine(fn) {
    try { return await fn(); } catch (error) { throw engineFailure(error); }
  }

  #personalContext(userId) {
    return { kind: 'owned', ownerId: userId, namespaceId: this.sessions.engineUser(userId), projectId: null,
      userRoot: this.sessions.userRoot(userId), sessions: this.sessions };
  }

  async #ownedContext(userId) {
    return this.memoryContexts
      ? this.memoryContexts.withOwner(userId, created => this.memoryContexts.view(userId, created))
      : null;
  }

  async #contexts(userId) {
    return this.memoryContexts ? this.memoryContexts.all(userId) : [this.#personalContext(userId)];
  }

  async #projectContext(userId, projectId) {
    return this.memoryContexts && projectId ? this.memoryContexts.forProject({ userId, id: projectId }) : this.#personalContext(userId);
  }

  async #fileContext(userId, uri) {
    const context = this.memoryContexts ? await this.memoryContexts.forUri(userId, uri) : this.#personalContext(userId);
    const file = nativeMemoryFile(uri, context.sessions.memoryRoot(userId));
    if (!file || context.kind === 'geo-project' && !context.sessions.memoryTypes.includes(file.type)) {
      throw new HttpError(403, 'memory_scope_denied', 'The file is outside the registered memory context.');
    }
    return context;
  }

  #rejectionType(context, type) {
    return nativeMemoryRejectionType(type, context.kind === 'geo-project' ? context.namespaceId : null);
  }

  // ----------------------------------------------------------------- reading

  /** The account's own writes: its cached bodies and any read begun before now are not to be trusted after this. @param {string} userId */
  #touch(userId) {
    this.#epochs.set(userId, (this.#epochs.get(userId) ?? 0) + 1);
    this.#reading.delete(userId);
    this.#bodies.delete(userId);
  }

  /**
   * Every memory file of the account, with its body, type, project and what the overlay knows of it.
   * @param {string} userId @param {{ context?: any,uris?:string[]|null }} [options]
   */
  async files(userId, options = {}) {
    let files = await this.rawFiles(userId, options);
    if (this.overlay.memoryForgetBody || this.overlay.deferredSummaryRebuildEnabled === true) {
      files = (await mapLimit(files, 8, async file => {
        const body = await fenceWithdrawnMemoryBody(this.overlay, userId, file.uri, file.body, file.namespaceId);
        return body === null ? null : { ...file, body, hash: contentHash(body) };
      })).filter(file => file !== null);
    }
    if (files.some(file => file.type === 'safety_notes')) {
      const hidden = await this.overlay.sensitiveUris(userId, 10000, { derivedOnly: true });
      files = files.filter(file => file.type !== 'safety_notes' || !hidden.some(uri => file.uri === uri || file.uri.startsWith(uri + '/')));
    }
    if (!this.sourceDeletion) return files;
    const hidden = new Set(await this.sourceDeletion.hiddenMemoryUris(userId));
    return files.filter(file => ![...hidden].some(prefix=>file.uri===prefix||file.uri.startsWith(`${prefix}/`)));
  }

  /** Trusted cleanup reads the source-bearing body before removing its attributed lines.
   * @param {string} userId @param {{context?:any,uris?:string[]|null}} [options] */
  async rawFiles(userId, { context = null,uris=null } = {}) {
    this.#assertConfigured();
    if (context) {
      if (!this.memoryContexts || context.ownerId !== userId) throw new HttpError(403, 'memory_scope_denied', 'The memory context is unavailable.');
      await this.memoryContexts.assertKnown(context);
      return this.#readFiles(userId, this.#epochs.get(userId) ?? 0, [context],uris);
    }
    const epoch = this.#epochs.get(userId) ?? 0;
    if(uris)return this.#readFiles(userId,epoch,null,uris);
    const running = this.#reading.get(userId);
    if (running && running.epoch === epoch) return running.promise;
    const promise = this.#readFiles(userId, epoch);
    const entry = { epoch, promise };
    this.#reading.set(userId, entry);
    const forget = () => { if (this.#reading.get(userId) === entry) this.#reading.delete(userId); };
    promise.then(forget, forget);
    return promise;
  }

  /** @param {string} userId @param {number} epoch @param {any[] | null} scoped @param {string[]|null} uris */
  async #readFiles(userId, epoch, scoped = null,uris=null) {
    const contexts = scoped ?? await this.#contexts(userId);
    const listings = await mapLimit(contexts, 4, async context => {
      if (context.kind === 'geo-project') await this.#engine(() => this.memoryContexts.configure(context));
      const root = context.sessions.memoryRoot(userId);
      const nodes = await this.#engine(() => context.sessions.tree(userId, root, { levelLimit: 8 }));
      return nodes.filter(node => !node.isDir&&(!uris||uris.includes(node.uri))).map(node => {
        if (this.memoryContexts) this.memoryContexts.assertUri(context, node.uri);
        const file = nativeMemoryFile(node.uri, root);
        return { context, node, file: file && (context.kind !== 'geo-project' || context.sessions.memoryTypes.includes(file.type)) ? file : null };
      }).filter(entry => entry.file);
    });
    const known = await this.overlay.files(userId);
    const listed = listings.flat();
    const kept = new Map(this.#bodies.get(userId) ?? []);
    const files = await mapLimit(listed, 8, async ({ context, node, file }) => {
      const cached = node.modTime ? kept.get(node.uri) : undefined;
      const body = cached && cached.modTime === node.modTime && cached.size === node.size
        ? cached.body
        : (await this.#engine(() => context.sessions.read(userId, node.uri))) ?? "";
      if (node.modTime && !(cached && cached.body === body)) kept.set(node.uri, { modTime: node.modTime, size: node.size, body });
      const held = known.get(node.uri) ?? null;
      const tag = node.tags.find((item) => item.startsWith("project="))?.slice("project=".length) ?? null;
      return {
        ...(held?.safetySource ? { safetySource: held.safetySource } : {}),
        uri: node.uri, relPath: /** @type {any} */ (file).relPath, type: /** @type {any} */ (file).type, body, hash: contentHash(body),
        projectId: context.kind === 'geo-project' ? context.projectId : tag ?? held?.projectId ?? null,
        namespaceId: context.kind === 'geo-project' ? context.namespaceId : null,
        sensitive: held?.sensitive === true, labels: held?.labels ?? [], modTime: node.modTime,
        lastRecalledAt: held?.lastRecalledAt ?? null, recallCount: held?.recallCount ?? 0,
      };
    });
    // Only what is still true: a write since this read began has made these bodies old, and the listing is the engine's, not the cache's.
    if (!scoped && !uris && (this.#epochs.get(userId) ?? 0) === epoch) {
      const present = new Set(listed.map(({ node }) => node.uri));
      for (const uri of kept.keys()) if (!present.has(uri)) kept.delete(uri);
      while (kept.size > BODIES_PER_ACCOUNT) kept.delete(/** @type {string} */ (kept.keys().next().value));
      this.#bodies.delete(userId);
      this.#bodies.set(userId, kept);
      while (this.#bodies.size > BODY_ACCOUNTS) this.#bodies.delete(/** @type {string} */ (this.#bodies.keys().next().value));
    }
    return files;
  }

  /** Semantic pairs are cached only against the exact visible texts and revision times the judge saw. */
  async #preferencePairs(userId, records) {
    if (!this.preferenceReconcileEnabled || !this.preferenceJudge?.available) return [];
    const key = preferenceJudgementKey(records), cached = this.preferenceJudgements.get(userId);
    if (cached?.key === key && cached.until > this.now().getTime()) return cached.pairs;
    const { profile, preferences } = preferenceCandidates(records);
    if (!profile.length || !preferences.length) return [];
    const pairs = this.preferenceJudge.overlaps({ userId, profile: profile.map(record => record.value), preferences: preferences.map(row => row.text) }).catch(() => []);
    this.preferenceJudgements.delete(userId);
    this.preferenceJudgements.set(userId, { key, pairs, until: this.now().getTime() + 300_000 });
    while (this.preferenceJudgements.size > 20) this.preferenceJudgements.delete(this.preferenceJudgements.keys().next().value);
    return pairs;
  }

  async #personalPreferenceFiles(userId) {
    const context = await this.#ownedContext(userId);
    return (await this.files(userId, { context })).filter(file => !file.namespaceId && !file.sensitive
      && !personProjectScope(file.projectId) && ['profile', 'preferences'].includes(file.type));
  }

  /** Compare the full personal set even when a reader selected only one side. */
  async earlierPreferenceValues(userId) {
    const byUri = new Map();
    if (!this.preferenceReconcileEnabled || !this.preferenceJudge?.available) return byUri;
    const files = await this.#personalPreferenceFiles(userId);
    for (const record of await this.records(userId, { files })) {
      if (!record.earlierValues?.length) continue;
      if (!byUri.has(record.uri)) byUri.set(record.uri, []);
      byUri.get(record.uri).push(...record.earlierValues);
    }
    return byUri;
  }

  /** The same current/earlier labels on an explicit conversation read as on the page. */
  async preferenceRecallText(userId, uri, text) {
    if (!this.preferenceReconcileEnabled || !this.preferenceJudge?.available || typeof text !== 'string') return text;
    if (!['profile', 'preferences'].includes(nativeMemoryFile(uri, this.sessions.memoryRoot(userId))?.type)) return text;
    return labelEarlierPreferences(text, (await this.earlierPreferenceValues(userId)).get(uri));
  }

  /**
   * The account's memories as records (`publicRecord`'s shape plus `engine`, `nativeType`, `uri`, `contentHash` and, for a
   * profile line, `document`), newest change first.
   * @param {string} userId @param {{ files?: any[], context?: any, changedPreferenceUris?: string[] | null, includeForgetBeforeImages?:boolean }} [options]
   */
  async records(userId, { files = undefined, context = null, changedPreferenceUris = null, includeForgetBeforeImages = true } = {}) {
    const held = files ?? await this.files(userId, { context });
    const revisions = await this.overlay.revisionsOfMany(userId, held.map((file) => file.uri));
    const sources = await this.overlay.sources(userId, held.map((file) => file.uri));
    // The first commit that brought each line of the profile, kept beyond the revisions a file holds: an old line still names its source.
    const origins = await Promise.resolve().then(() => this.overlay.originsOf(userId, held.map((file) => file.uri))).catch(() => new Map());
    const archives=[...new Set([...revisions.values()].flatMap(rows=>rows.map(row=>row.archiveUri)).concat([...origins.values()].flatMap(lines=>[...lines.values()].map(origin=>origin.archiveUri))).filter(Boolean))];
    const attributionCommits=await this.overlay.attributionCommits(userId,archives);
    // The conversations the engine wrote these files in: its revisions name the engine session, the ledger names the project.
    const sessionProjects = await this.#sessionProjects(userId, revisions);
    // The lines the person forgot or deleted, which no earlier version of any file in their namespace may show.
    const forgotten = await this.#forgottenLines(userId, held.filter((file) => revisions.get(file.uri)?.length));
    const originProjects = await Promise.resolve().then(() => this.overlay.sessionProjects(userId, [...new Set([...origins.values()].flatMap((lines) => [...lines.values()].map((origin) => origin.engineSession).filter((name) => typeof name === "string" && platformSessionOf(name))))].map(String))).catch(() => new Map());
    /** @type {any[]} */
    const records = [];
    for (const file of held) {
      const history = (revisions.get(file.uri) ?? []).slice().reverse();
      const changed = sources.filter((source) => source.uri === file.uri && ["retracted", "changed", "expired", "removed"].includes(source.state));
      const base = this.#fileRecord(file, history, changed, conversationEvidence(history, sessionProjects),
        forgotten.has(file.namespaceId ?? null) ? forgotten.get(file.namespaceId ?? null) : [], includeForgetBeforeImages);
      if (file.type !== "profile") {
        records.push({ ...base, ...(this.sourceEnvelopeEnabled ? { statementSources: visibleStatementSources(base.value, origins.get(file.uri),
          { safetyProjection: Boolean(file.safetySource) }) } : {}), ...this.#attribution(file, history, origins.get(file.uri), attributionCommits) });
        continue;
      }
      // The profile is one document; its lines are the items the page lists.
      for (const line of profileStatements(this.profileNameDedupeEnabled ? withoutProfileNameDuplicates(file.body) : file.body)) {
        // A line's own conversation is the one whose commit brought it, not every conversation that touched the file: from the index of
        // origins when it has the line, else from the revisions the overlay still holds (a line already there when the oldest of them was
        // written, and unknown to the index, names nothing rather than a guess).
        const origin = origins.get(file.uri)?.get(lineFingerprint(line)) ?? null;
        const fromIndex = origin ? sessionEvidence({ engineSession: origin.engineSession, archiveUri: origin.archiveUri, observedAt: origin.addedAt, fingerprint: origin.revisionId ? `revision:${origin.revisionId}` : `origin:${lineFingerprint(line).slice(0, 12)}` },
          (origin.engineSession ? originProjects.get(origin.engineSession) : null) ?? origin.projectId ?? null) : null;
        const evidence = fromIndex ? [fromIndex] : conversationEvidence(history, sessionProjects, { line });
        records.push({
          ...base, id: `${base.id}_${lineFingerprint(line).slice(0, 12)}`, key: `profile.md#${lineFingerprint(line).slice(0, 12)}`,
          ...this.#attribution(file,history,origins.get(file.uri),attributionCommits,line),
          ...(this.sourceEnvelopeEnabled ? { sourceEnvelope: statementSource(line, origin), quoteUnit: line } : {}),
          value: line.replace(/^#\s+/, "").replace(AS_OF, "").trim(), summary: "",
          document: { id: base.id, uri: file.uri }, revisions: [], evidence, evidenceCount: evidence.length,
        });
      }
    }
    const external = typeof this.overlay.externalSources === 'function' ? await this.overlay.externalSources(userId, archives) : new Map();
    for (const record of records) record.evidence = record.evidence.flatMap(item => {
      if (item.sourceType === 'segment') {
        const ref = external.get(item.archiveUri);
        if (ref?.operation !== 'clinical-segment') return [];
        return [{sourceType:'conversation', sourceRef:`sessions/${ref.sessionId}/inputs/${ref.inputSeq}`, conversationId:ref.sessionId,
          projectId:item.projectId,runId:ref.runId,inputSeq:ref.inputSeq,quote:'',weight:1,
          observedAt:ref.saidAt,fingerprint:item.fingerprint}];
      }
      if (item.sourceType !== 'external') return [item];
      const source = external.get(item.archiveUri);
      if (!source) return [];
      const { archiveUri: _archive, ...evidence } = item;
      return [{ ...evidence, ...(source.operation === 'ingest' ? { label: `外部智能体 ${source.client}` } : {}), observedAt: source.saidAt, externalSource: { ...(source.operation === 'ingest' ? { operation: 'ingest' } : {}), client: source.client, sessionId: source.sessionId,
        ...(source.messageId ? { messageId: source.messageId } : {}), saidAt: source.saidAt } }];
    });
    for (const record of records) record.evidenceCount = record.evidence.length;
    const withdrawn = new Set(this.sourceDeletion ? await this.sourceDeletion.hiddenMemoryUris(userId) : []);
    const visible=records.filter(record=>![...withdrawn].some(prefix=>record.uri===prefix||record.uri.startsWith(`${prefix}/`)));
    const protectedRecords=this.sourceDeletion?await this.sourceDeletion.redactRecords(userId,visible):visible;
    if (this.personAliasHintEnabled && this.personMergeEnabled) {
      const dismissed = await this.personEdges.dismissed(userId).catch(() => null);
      const people = protectedRecords.filter(row => row.nativeType === 'people' && !row.sensitive);
      // Use only identities that survived the final page fences, including filename fallback.
      const candidates = [];
      for (const record of people) {
        const file = held.find(candidate => candidate.uri === record.uri);
        const label = personLabel(record.uri, record.value);
        if (await fenceWithdrawnMemoryBody(this.overlay, userId, record.uri, `# ${label}`, file.namespaceId) === null) continue;
        const names = personHintNames(label, record.value);
        candidates.push({ record, label, names, readings: names.map(personNameReading), file });
      }
      if (dismissed) for (const { record, names, readings, file } of candidates) {
        record.possibleSamePerson = candidates.filter(other => other.record.id !== record.id
          && other.file.namespaceId === file.namespaceId && personProjectScope(other.file.projectId) === personProjectScope(file.projectId)
          && !dismissed.has(personPairId(record.uri, other.record.uri))
          && personNamesSuggestPair(names, other.names, { left: readings, right: other.readings }))
          .slice(0, 8).map(other => ({ id: other.record.id, label: other.label }));
      }
    }
    if (this.preferenceReconcileEnabled && this.preferenceJudge?.available) {
      const eligible = held.filter(file => !file.namespaceId && !personProjectScope(file.projectId) && !file.sensitive
        && ['profile', 'preferences'].includes(file.type));
      const uris = new Set(eligible.map(file => file.uri));
      // A marked safety history in the profile is independent of ordinary preference changes.
      const safetyLines = new Set(eligible.filter(file => file.type === 'profile').flatMap(file => safetyNoteLines(file.body)).map(lineFingerprint));
      const candidates = protectedRecords.filter(record => uris.has(record.uri)
        && !(record.nativeType === 'profile' && safetyLines.has(lineFingerprint(record.value))));
      const times = preferenceStatementTimes(eligible, revisions, origins);
      const marked = markPreferenceOverlaps(candidates, await this.#preferencePairs(userId, candidates), times, changedPreferenceUris);
      const labels = new Map(marked.filter(row => row.earlierValues?.length).map(row => [row.id, row]));
      for (let i = 0; i < protectedRecords.length; i++) if (labels.has(protectedRecords[i].id)) protectedRecords[i] = labels.get(protectedRecords[i].id);
    }
    return protectedRecords.sort((left, right) => String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? "")));
  }

  /** Producer evidence is per statement. Editing one statement and restoring a version never confirm its neighbours. */
  #attribution(file,history,origins,commits,line=null) {
    const enumerate = file.type === 'profile' ? profileStatements : statements;
    const producer=(archive,actor)=>{
      const kind=archive?commits.get(archive):null;
      if(['import','migration'].includes(kind))return 'imported';
      return actor==='engine'||kind?'engine':'unknown';
    };
    const kinds=(line?[line]:enumerate(file.body)).map(text=>{
      const print=lineFingerprint(text),indexed=origins?.get(print);
      if(indexed?.archiveUri||indexed?.engineSession)return producer(indexed.archiveUri,'engine');
      for(const revision of [...history].reverse()) {
        if(!enumerate(revision.after??'').some(value=>lineFingerprint(value)===print)||enumerate(revision.before??'').some(value=>lineFingerprint(value)===print))continue;
        if(revision.actor==='user'&&revision.change==='updated'&&!String(revision.reason).startsWith('undo'))return 'manual';
        if(revision.actor==='engine')return producer(revision.archiveUri,revision.actor);
      }
      return 'unknown';
    });
    const distinct=[...new Set(kinds.length?kinds:['unknown'])];
    return {origin:distinct.length===1?distinct[0]:'mixed',confidence:null,lastConfirmedAt:null,
      attribution:{schemaVersion:1,origins:distinct,confirmed:false},sourcePrivacy:sourcePrivacyOf({nativeType:file.type,sourcePrivacy:file.sourcePrivacy??ownerSourcePrivacy(file,distinct)})};
  }

  /**
   * The project each engine session named by these revisions was held in, for the sessions a platform conversation wrote.
   * A ledger that cannot answer names none: the evidence then carries no project and the link opens in the project in view.
   * @param {string} userId @param {Map<string, any[]>} revisions
   * @returns {Promise<Map<string, string>>}
   */
  async #sessionProjects(userId, revisions) {
    const names = new Set();
    for (const list of revisions.values()) for (const revision of list) if (revision.engineSession && platformSessionOf(revision.engineSession)) names.add(revision.engineSession);
    const projects = names.size ? await this.overlay.sessionProjects(userId, [...names]).catch(() => new Map()) : new Map();
    if (this.memoryContexts) for (const [uri, list] of revisions) {
      const context = await this.#fileContext(userId, uri);
      if (context.kind !== 'geo-project') continue;
      for (const revision of list) {
        const archive = parseArchiveUri(revision.archiveUri);
        if (archive?.userRoot === context.userRoot && !archive.rest && archive.archiveUri === revision.archiveUri && archive.session === revision.engineSession) {
          projects.set(`${context.userRoot}\u0000${revision.engineSession}`, context.projectId);
        }
      }
    }
    return projects;
  }

  /**
   * What the conversations of the records on a page were about, by conversation id, and which of them are gone. Absent
   * resolver, absent titles: the page then says 「来源对话」 and nothing more. A conversation the person deleted is dropped from
   * the evidence of the records it names — a link to nothing is not provenance.
   * @param {string} userId @param {any[]} records
   * @returns {Promise<{ titles: Record<string, string>, records: any[] }>}
   */
  async #withConversationTitles(userId, records) {
    /** @type {Map<string, NativeConversationReference>} */
    const refs = new Map();
    /** @type {Map<string, Set<string>>} */
    const scopes = new Map();
    const contexts = this.memoryContexts ? await this.#contexts(userId) : [];
    const enriched = records.map(record => ({ ...record, evidence: (record.evidence ?? []).map(item => {
      if (item.sourceType !== 'conversation' || !item.conversationId) return item;
      const context = contexts.find(view => String(record.uri ?? '').startsWith(`${view.userRoot}/`));
      const ref = { projectId: item.projectId ?? '', sessionId: item.conversationId,
        ...(context?.kind === 'geo-project' ? { namespaceId: context.namespaceId, projectCreatedAt: context.policy?.projectCreatedAt ?? null } : {}) };
      const key = nativeConversationTitleKey(ref);
      const identities = scopes.get(ref.sessionId) ?? new Set();
      identities.add(key); scopes.set(ref.sessionId, identities);
      if (item.projectId) refs.set(key, ref);
      return { ...item, conversationTitleKey: key };
    }) }));
    // Count the complete query, not just a later batch of cache misses. A bare
    // legacy answer cannot distinguish two scopes with the same session id.
    const identities = new Map([...scopes].map(([id, keys]) => [id, keys.size]));
    if (!refs.size || typeof this.conversationTitles !== "function") return { titles: {}, records: enriched };
    /** @type {Record<string, string | null>} */
    let named = {};
    try { named = await this.#titlesCached(userId, [...refs.values()], identities); } catch { return { titles: {}, records: enriched }; }
    /** @type {Record<string, string>} */
    const titles = {};
    for (const [key, title] of Object.entries(named)) {
      if (typeof title !== 'string' || !title) continue;
      const ref = refs.get(key);
      if (ref) {
        titles[key] = title;
        if (identities.get(ref.sessionId) === 1) titles[ref.sessionId] = title;
      }
    }
    const gone = new Set(Object.entries(named).filter(([, title]) => title === null).map(([key]) => key));
    if (!gone.size) return { titles, records: enriched };
    return { titles, records: enriched.map((record) => {
      const evidence = (record.evidence ?? []).filter((/** @type {any} */ item) => !(item.sourceType === "conversation" && gone.has(item.conversationTitleKey)));
      return evidence.length === (record.evidence ?? []).length ? record : { ...record, evidence, evidenceCount: evidence.length };
    }) };
  }

  /** @type {Map<string, { at: number, value: string | null }>} the resolver's answers for a minute: the ledger it reads is a file per project */
  #titleCache = new Map();

  /** @param {string} userId @param {NativeConversationReference[]} refs @param {Map<string, number>} identities @returns {Promise<Record<string, string | null>>} */
  async #titlesCached(userId, refs, identities) {
    const now = this.now().getTime();
    /** @type {Record<string, string | null>} */
    const out = {};
    const missing = [];
    for (const ref of refs) {
      const key = nativeConversationTitleKey(ref);
      const held = this.#titleCache.get(`${userId}\u0000${key}`);
      if (!held || now - held.at >= 60_000) { missing.push(ref); continue; }
      if (held.value !== "") out[key] = held.value;
    }
    if (missing.length) {
      const answered = await /** @type {ConversationTitles} */ (this.conversationTitles)(userId, missing);
      for (const ref of missing) {
        const key = nativeConversationTitleKey(ref);
        // "": the resolver had nothing to say of this conversation (remembered, so that the ledger is not read again for it).
        const response = Object.hasOwn(answered, key) ? answered[key]
          : identities.get(ref.sessionId) === 1 && Object.hasOwn(answered, ref.sessionId) ? answered[ref.sessionId] : '';
        const value = response === null || typeof response === 'string' ? response : '';
        if (this.#titleCache.size > 2_000) this.#titleCache.clear();
        this.#titleCache.set(`${userId}\u0000${key}`, { at: now, value });
        if (value !== "") out[key] = value;
      }
    }
    return out;
  }

  /**
   * The lines the person forgot or deleted, by namespace, for the files that have a history to show (`overlay.forgottenLines`). A read that fails
   * answers `null` for its namespace: the page does not go down for it, but it does not list that namespace's earlier versions either, because
   * a version could show the words the person forgot and nothing here can tell which.
   * @param {string} userId @param {any[]} files
   * @returns {Promise<Map<string | null, { fingerprint: string, text: string | null, pending?:boolean }[] | null>>}
   */
  async #forgottenLines(userId, files) {
    /** @type {Map<string | null, { fingerprint: string, text: string | null, pending?:boolean }[] | null>} */
    const out = new Map();
    for (const namespace of new Set(files.map((file) => file.namespaceId ?? null))) {
      const types = (namespace === null ? OPENVIKING_KNOWN_MEMORY_TYPES : OPENVIKING_PROJECT_MEMORY_TYPES).map((type) => nativeMemoryRejectionType(type, namespace));
      out.set(namespace, await Promise.resolve().then(async () => {
        // Read provisional rows first so a concurrent promotion cannot fall between the two authority reads.
        const pending = namespace === null && this.memoryContexts && this.history?.ledger.pendingStatements
          ? await this.history.ledger.pendingStatements(await this.#ownedContext(userId)) : [];
        return [...await this.overlay.forgottenLines(userId, types),
          ...pending.map(text => ({ fingerprint: lineFingerprint(text), text, pending: true }))];
      }).catch(() => null));
    }
    return out;
  }

  /**
   * @param {any} file @param {any[]} history oldest first @param {any[]} changed sources in a changed state @param {any[]} [evidence] the conversations that wrote it
   * @param {{ fingerprint: string, text: string | null, pending?:boolean }[] | null} [forgotten] lines the person forgot or deleted: an earlier version of this file does not show them,
   *   except the version a forget itself took them out of (the one its undo goes back to); `null` when they could not be read, and then no earlier version is listed
   * @param {boolean} [includeForgetBeforeImages]
   */
  #fileRecord(file, history, changed, evidence = [], forgotten = [], includeForgetBeforeImages = true) {
    const first = history[0] ?? null;
    const last = history.at(-1) ?? null;
    const updatedAt = last?.changedAt ?? file.modTime ?? null;
    const projectScoped = (file.namespaceId || PROJECT_MEMORY_TYPES.includes(file.type)) && Boolean(file.projectId);
    return {
      id: nativeFileId(file.uri),
      ...(file.safetySource ? { safetySource: file.safetySource } : {}),
      scope: projectScoped ? "project" : "user",
      scopeId: projectScoped ? file.projectId : "",
      kind: /** @type {Record<string, string>} */ (PAGE_KIND_OF_TYPE)[file.type] ?? "project_fact",
      key: file.relPath,
      value: file.body,
      summary: titleOf(file.type, file.relPath, file.body),
      // Raw files lack a statement attestation; records enrich this with exact retained producer receipts.
      origin: "unknown",
      attribution:{schemaVersion:1,origins:["unknown"],confirmed:false},
      sourcePrivacy:sourcePrivacyOf({nativeType:file.type,sourcePrivacy:file.sourcePrivacy}),
      status: "active",
      confidence: null,
      importance: 0.5,
      sensitive: file.sensitive,
      evidenceCount: evidence.length,
      version: versionOfHash(file.hash),
      createdAt: first?.changedAt ?? file.modTime ?? null,
      updatedAt,
      lastConfirmedAt: null,
      expiresAt: null,
      supersededBy: null,
      invalidSince: null,
      validFrom: null,
      evidence,
      // What the file said before each change, oldest first, as the page's 「以前的版本」 reads them.
      revisions: forgotten === null ? [] : history.filter((revision) => revision.before !== null).map((revision, index) => ({
        ...(this.sourceDeletion?{sourceRevisionId:revision.id,sourceEngineSession:revision.engineSession,sourceArchiveUri:revision.archiveUri,sourceProjectId:revision.sourceProjectId??revision.projectId,sourceProjectCreatedAt:revision.sourceProjectCreatedAt,sourceActor:revision.actor}:{}),
        version: index + 1, value: withoutForgottenLines(String(revision.before ?? ""),
          includeForgetBeforeImages && FORGET_REASON.test(String(revision.reason ?? "")) ? forgotten.filter(row => row.pending) : forgotten),
        summary: "", status: "active", changedAt: revision.changedAt,
        reason: revision.reason, by: revision.actor === "engine" ? "extraction" : revision.actor === "platform" ? "system" : "user",
      })),
      ...(changed.length ? { relations: { validity: { from: null, until: null }, caveats: [], conflicts: [],
        sources: changed.map((source) => ({ type: source.type, id: source.id, state: source.state === "removed" ? "expired" : source.state })) } } : {}),
      nativeType: file.type,
      uri: file.uri,
      contentHash: file.hash,
      // When a search or read through the gateway last returned the file and how often: what a mark's brightness on the map says (`freshnessOf`), and
      // nothing else acts on it — recall does not read it.
      lastRecalledAt: file.lastRecalledAt ?? null,
      recallCount: file.recallCount ?? 0,
      freshness: freshnessOf({ kind: /** @type {Record<string, string>} */ (PAGE_KIND_OF_TYPE)[file.type] ?? "project_fact", projectId: projectScoped ? file.projectId : null, writtenAt: updatedAt, recalledAt: file.lastRecalledAt, recalls: file.recallCount }, this.now()),
    };
  }

  /** One record by id, or 404. @param {string} userId @param {string} id */
  async getRecord(userId, id) {
    const found = (await this.records(userId)).find((record) => record.id === id);
    if (found) return found;
    // A document id (the whole profile) is addressable too.
    const files = await this.files(userId);
    const document = files.find((file) => nativeFileId(file.uri) === id);
    if (!document) throw new HttpError(404, "memory_not_found", "Memory not found.");
    // The document names every conversation that wrote it, as a file does (its lines each name their own).
    const history = (await this.overlay.revisionsOf(userId, document.uri, { limit: 32 })).slice().reverse();
    return this.#fileRecord(document, [], [], conversationEvidence(history, await this.#sessionProjects(userId, new Map([[document.uri, history]]))));
  }

  /** The file a record id names, read now, with the line a profile-line id names. @param {string} userId @param {string} id */
  async #target(userId, id) {
    if (!NATIVE_RECORD_ID.test(String(id))) throw new HttpError(404, "memory_not_found", "Memory not found.");
    const [fileId, line] = [String(id).slice(0, 27), String(id).length > 27 ? String(id).slice(28) : null];
    const files = await this.files(userId);
    const file = files.find((candidate) => nativeFileId(candidate.uri) === fileId);
    if (!file) throw new HttpError(404, "memory_not_found", "Memory not found.");
    if (line === null) return { file, line: null };
    const raw = file.body.split("\n");
    const index = raw.findIndex((text) => !isLabelLine(text) && !isNeutralProfileHeading(text) && (!/^#{1,6}\s/.test(text.trim()) || file.type === 'profile' && /^#\s/.test(text.trim())) && text.trim()
      && lineFingerprint(text.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "")).slice(0, 12) === line);
    if (index < 0) throw new HttpError(404, "memory_not_found", "Memory not found.");
    return { file, line: { index, raw: raw[index] } };
  }

  /**
   * The memory page's list (`GET /api/memory/profile`), plus `pending`: what the person asked the page to remember that the engine
   * has not written yet.
   * @param {string} userId @param {{ holder?: { id: string, name: string } }} [options]
   */
  async profile(userId, { holder = undefined } = {}) {
    const files = await this.files(userId);
    const active = await this.records(userId, { files });
    // What the person forgot rides in the same list as `status: "archived"`: the page's 「已忘记的内容」 reads it from there, and
    // every other reader leaves an archived memory out.
    const scans = this.history && this.forgetTargetsEnabled ? await this.history.ledger.pendingForgetScans(userId, { includeScope: true }) : [];
    const [archived, pending, forgetRequests] = await Promise.all([
      this.forgotten(userId, { files, includeSources: true }).catch(() => []),
      this.pending(userId, { scans: scans.map(({ scope: _scope, ...scan }) => scan) }),
      this.forgetActivity(userId, scans.flatMap(scan => scan.scope ? [scan.scope] : [])),
    ]);
    const { titles, records } = await this.#withConversationTitles(userId, [...active, ...archived]);
    for (const record of records) {
      if (record.status !== 'archived') continue;
      record.evidence = record.evidence.filter(item => item.currentSourceProject || titles[item.conversationTitleKey])
        .map(({ currentSourceProject: _verified, ...item }) => item);
      record.evidenceCount = record.evidence.length;
      record.forgetStatus = scans.some(({ scope }) => scope && record.uri.startsWith(`${scope.root}/memories/`)
        && (record.act && record.act === scope.act || removalLines(record.value).some(line => lineFingerprint(line) === scope.fingerprint)))
        ? 'pending_verification' : 'executed';
    }
    /** @type {Record<string, any[]>} */
    const groups = {};
    for (const kind of new Set(Object.values(PAGE_KIND_OF_TYPE))) groups[kind] = [];
    for (const record of records) (groups[record.kind] ??= []).push(record);
    return {
      ...(holder ? { holder } : {}), records, groups, activeCount: active.length, pendingCount: this.instructionWriteCheck || this.forgetTargetsEnabled ? pending.length : 0, episodeCount: 0,
      conversations: titles, usage: {}, pending, forgetRequests,
    };
  }

  /** The owner's recorded requests, with execution status independent of what the assistant said.
   * @param {string} userId
   * @param {{root:string,fingerprint:string,act:string|null}[]} scans
   */
  async forgetActivity(userId, scans) {
    if (typeof this.overlay.forgetRequestCommits !== 'function') return [];
    const contexts = new Set((await this.#contexts(userId)).map(context => context.userRoot));
    const commits = await this.overlay.forgetRequestCommits(userId, { activity: true });
    const fences = commits.length && this.sourceDeletion ? await this.sourceDeletion.ledger.recordsForOwner(userId) : [];
    return commits.flatMap(commit => {
      const root = parseArchiveUri(commit.archiveUri)?.userRoot;
      if (!contexts.has(root)) return [];
      const plan = commit.extraction.forgetRequests;
      const source = parseArchiveUri(plan.sourceArchive ?? commit.archiveUri);
      const sessionId = source && platformSessionOf(source.session);
      if (sessionId && fences.some(fence => (!commit.projectId || fence.projectId === commit.projectId)
        && (fence.nativeRoots?.length ? fence.nativeRoots : [fence.memoryUserRoot]).includes(source.userRoot)
        && fence.sessionIds.includes(sessionId))) return [];
      return plan.requests.map((request, index) => {
        const status = forgetRequestStatus(request, plan);
        const prints = new Set([...(request.intents ?? []), ...(request.candidates ?? []).map(candidate => candidate.text)].map(lineFingerprint));
        const checkingCopies = status === 'executed' && scans.some(scan => scan.root === root
          && (scan.act && scan.act === request.key?.slice(0, 12) || prints.has(scan.fingerprint)));
        return { id: forgetRequestId(commit.archiveUri, index), text: request.quote,
          at: request.requestMessage?.at ?? commit.createdAt, status: checkingCopies ? 'pending_verification' : status };
      });
    }).slice(0, 100);
  }

  /** What the page asked the engine to remember and it has not written yet.
   * @param {string} userId
   * @param {{scans?: any[]}} [options]
   */
  async pending(userId, { scans = undefined } = {}) {
    const writes = (await this.overlay.pendingCommits(userId, { origins: ["page"] })).map((commit) => ({
      id: commit.archiveUri, text: commit.pendingText ?? "", at: commit.createdAt, state: commit.state === "failed" ? "retrying" : "pending",
    }));
    const contexts = new Map((await this.#contexts(userId)).map(context => [context.userRoot, context]));
    const confirmations = (await this.overlay.forgetRequestCommits(userId)).flatMap(commit => {
      const context = contexts.get(parseArchiveUri(commit.archiveUri)?.userRoot);
      if (!context) return [];
      const root = context.sessions.memoryRoot(userId);
      return (commit.extraction.forgetRequests.requests ?? []).flatMap((request, index) => request.status !== 'pending' ? [] : [{
        id: forgetRequestId(commit.archiveUri, index), text: request.quote, at: commit.createdAt, state: 'confirmation',
        choices: request.candidates.flatMap((candidate, choice) => !candidate.removed && candidate.uri.startsWith(`${root}/`)
          ? [{ index: choice, text: candidate.text }] : []),
      }]);
    });
    scans ??= this.history && this.forgetTargetsEnabled ? await this.history.ledger.pendingForgetScans(userId) : [];
    if (!this.instructionWriteCheck) return [...scans, ...confirmations, ...writes];
    const held = await this.overlay.pendingInstructionRevisions(userId);
    const files = await this.overlay.files(userId);
    /** @type {Set<string>} */
    const seen = new Set();
    return [...scans, ...confirmations, ...writes, ...held.flatMap(revision => {
      const kept = new Set([...removalLines(revision.after ?? ''), ...removalLines(files.get(revision.uri)?.body ?? '')].map(lineFingerprint));
      return removalLines(revision.before ?? '').filter(text => {
        const print = lineFingerprint(text), key = `${revision.uri}\0${print}`;
        if (kept.has(print) || seen.has(key) || revision.pendingFingerprints && !revision.pendingFingerprints.has(print)) return false;
        seen.add(key); return true;
      }).map(text => ({
        id: `instruction:${revision.id}:${lineFingerprint(text)}`, text: text.replace(AS_OF, '').trim(), at: revision.changedAt, state: 'pending', reason: 'instruction_origin_uncertain',
      }));
    })];
  }

  /** Group eligible historical no-source holds by URI; revisions with any non-unfounded missing line stay held.
   * @param {readonly any[]} revisions */
  #eligibleUnfoundedInstructionHolds(revisions) {
    /** @type {Map<string, any[]>} */
    const groups = new Map();
    for (const revision of revisions) {
      const after = new Set(removalLines(revision.after ?? '').map(lineFingerprint));
      const missing = removalLines(revision.before ?? '').filter(line => !after.has(lineFingerprint(line)));
      if (!missing.length || !missing.every(line => revision.unfoundedFingerprints.has(lineFingerprint(line)))) continue;
      groups.set(revision.uri, [...(groups.get(revision.uri) ?? []), revision]);
    }
    return groups;
  }

  /** Release only fully evidenced historical no-source holds, grouped per file and bounded by the overlay's page.
   * Reuse restore's engine/summary/provenance path, but never turn this automatic repair into a person's adoption or unforget.
   * @param {string} userId
   */
  async releaseUnfoundedInstructionHolds(userId) {
    if (typeof this.overlay.unfoundedInstructionRevisions !== 'function') return;
    // Check outside the exclusive fence first: every worker pass calls this for every known account,
    // so an account with no eligible holds must not acquire an exclusive writer lease that turns
    // concurrent user or engine writes away with 409 memory_source_cleanup_busy.
    if (!this.#eligibleUnfoundedInstructionHolds(await this.overlay.unfoundedInstructionRevisions(userId)).size) return;
    return withNativeMemoryWrite(this.overlay.database, userId, async () => {
      const groups = this.#eligibleUnfoundedInstructionHolds(await this.overlay.unfoundedInstructionRevisions(userId));
      if (!groups.size) return;
      for (const [uri, holds] of groups) {
        const context = await this.#fileContext(userId, uri);
        const latest = holds[0];
        const current = await context.sessions.read(userId, uri);
        const already = new Set(removalLines(current ?? '').map(lineFingerprint));
        const lines = [...new Map(holds.flatMap(row => {
          const kept = new Set(removalLines(row.after ?? '').map(lineFingerprint));
          return removalLines(row.before ?? '').filter(line => !kept.has(lineFingerprint(line)));
        }).map(line => [lineFingerprint(line), line])).values()];
        const rejected = await removalRefusals({ userId, overlay: this.overlay, namespaceId: context.kind === 'geo-project' ? context.namespaceId : null,
          candidates: lines.map(text => ({ text, sources: [] })), judge: this.rejectionJudge });
        const restore = lines.filter(line => !already.has(lineFingerprint(line)) && !rejected.has(lineFingerprint(line)));
        if (restore.length) await this.#restoreText(userId, { uri, text: [current ?? '', ...restore.map(line => `- ${line}`)].filter(Boolean).join('\n'),
          memoryType: latest.memoryType, projectId: latest.projectId, revisionId: latest.id, reason: 'instruction_source_released', automatic: true });
        for (const hold of holds) {
          await this.overlay.markUndone(userId, hold.id);
          recordPastedInstructionCheck('source_released');
        }
      }
      this.#touch(userId);
    }, { exclusive: true });
  }

  /** Targeted forgetting includes held before-images; use the existing exact/semantic duplicate comparison.
   * @param {string} userId @param {{sessions:import('./openVikingSessions.mjs').OpenVikingSessions}} context
   * @param {string|null} uri @param {string[]} lines @param {string|null} engineSession
   */
  async #forgetHeldLines(userId, context, uri, lines, engineSession) {
    const empty = { lines: /** @type {string[]} */ ([]), historyScanPending: false };
    if (typeof this.overlay.pendingInstructionRevisions !== 'function') return empty;
    const root = context.sessions.memoryRoot(userId);
    const holds = (await this.overlay.pendingInstructionRevisions(userId)).filter(row => row.uri.startsWith(`${root}/`) && (!uri || row.uri === uri));
    const files = holds.map(row => {
      const after = new Set(removalLines(row.after ?? '').map(lineFingerprint));
      return { uri: row.uri, type: row.memoryType, statements: removalLines(row.before ?? '').filter(line => !after.has(lineFingerprint(line))
        && (!row.pendingFingerprints || row.pendingFingerprints.has(lineFingerprint(line)))) };
    });
    const requested = new Set(lines.map(removalText).map(lineFingerprint));
    if (uri) {
      const available = new Set([...files.flatMap(file => file.statements), ...removalLines(await context.sessions.read(userId, uri) ?? '')].map(lineFingerprint));
      if ([...requested].some(print => !available.has(print))) return empty;
    }
    const plan = uri ? new Map(files.map(file => [file.uri, file.statements.filter(line => requested.has(lineFingerprint(line)))]))
      : await duplicatesOf({ userId, files, removed: lines, judge: this.rejectionJudge });
    const removed = [...new Map([...plan.values()].flat().map(line => [lineFingerprint(line), line])).values()];
    if (!removed.length) return empty;
    // Persist rejection plus the visible forgotten text before retiring any hold. A crash retries idempotently.
    const historyScanPending = await this.recordForgetIntent(userId, context, null, removed, { engineSession });
    for (const row of holds) {
      const selected = plan.get(row.uri);
      if (selected?.length) await this.overlay.resolveInstructionRevision(userId, row.id, selected);
    }
    this.#touch(userId);
    return { lines: removed, historyScanPending };
  }

  /** Confirm only the exact offered lines; stale or foreign candidates never broaden the removal. */
  async resolveForgetRequest(userId, id, { action, choices }) {
    return withNativeMemoryWrite(this.overlay.database, userId, async () => {
      const contexts = new Map((await this.#contexts(userId)).map(context => [context.userRoot, context]));
      const commits = await this.overlay.forgetRequestCommits(userId);
      const commit = commits.find(entry => contexts.has(parseArchiveUri(entry.archiveUri)?.userRoot)
        && entry.extraction.forgetRequests.requests.some((request, index) => request.status === 'pending' && forgetRequestId(entry.archiveUri, index) === id));
      if (!commit) throw new HttpError(404, 'not_found', 'The confirmation is no longer pending.');
      const context = contexts.get(parseArchiveUri(commit.archiveUri).userRoot);
      if (this.memoryContexts) await this.memoryContexts.assertLive(context);
      const plan = commit.extraction.forgetRequests;
      const request = plan.requests.find((_request, index) => forgetRequestId(commit.archiveUri, index) === id);
      if (!['confirm', 'dismiss'].includes(action) || !Array.isArray(choices) || new Set(choices).size !== choices.length
        || action === 'confirm' && !choices.length || choices.some(index => !Number.isInteger(index) || !request.candidates[index] || request.candidates[index].removed)) {
        throw new HttpError(400, 'memory_payload_invalid', 'Choose the lines to forget.');
      }
      if (action === 'confirm') {
        const selected = choices.map(index => request.candidates[index]);
        const files = await this.rawFiles(userId, { context: this.memoryContexts ? context : null });
        for (const candidate of selected) {
          const file = files.find(entry => entry.uri === candidate.uri);
          if (!file || file.hash !== candidate.hash) throw new HttpError(409, 'memory_source_body_changed', 'The memory changed. Review it again before forgetting.');
        }
        for (const uri of new Set(selected.map(candidate => candidate.uri))) {
          request.removed += await this.forgetLines(userId, files.find(file => file.uri === uri), selected.filter(candidate => candidate.uri === uri).map(candidate => candidate.text));
        }
        await this.fenceForgetRequest(userId, context, plan.sourceArchive ?? commit.archiveUri, request);
      }
      request.status = action === 'confirm' ? 'confirmed' : 'dismissed';
      await this.overlay.setForgetRequests(userId, commit.archiveUri, plan);
      return { resolved: true };
    });
  }

  /**
   * The page's list read with filters (`GET /api/memory/records`): scopes, kinds and a project.
   * @param {string} userId @param {{ scopes?: string[], statuses?: string[], kinds?: string[], scopeId?: string, query?: string, pageSize?: number, ownedOnly?: boolean, allowRecord?: (record: any) => boolean }} filters
   */
  async listRecords(userId, { scopes = [], statuses = [], kinds = [], scopeId = "", query = "", pageSize = 100, ownedOnly = false, allowRecord = () => true } = {}) {
    const words = String(query ?? "").trim().toLowerCase();
    const view = ownedOnly ? await this.#ownedContext(userId) : scopeId ? await this.#projectContext(userId, scopeId) : null;
    return (await this.records(userId, { context: ownedOnly || view?.kind === 'geo-project' ? view : null, includeForgetBeforeImages: !ownedOnly }))
      .filter(allowRecord)
      .filter((record) => !statuses.length || statuses.includes(record.status))
      .filter((record) => !scopes.length || scopes.includes(record.scope))
      .filter((record) => !kinds.length || kinds.includes(record.kind))
      .filter((record) => !scopeId || record.scopeId === scopeId)
      .filter((record) => !words || `${record.summary}\n${record.value}`.toLowerCase().includes(words))
      .slice(0, Math.max(1, Math.min(500, Math.trunc(Number(pageSize)) || 100)));
  }

  /**
   * The page's search box and the agent API's recall: the words over every memory's text, unioned with the engine's own semantic search,
   * each hit resolved back to the record the page lists — a hit on the profile brings its lines — then ordered by the reranker and, where
   * the decision model answers, the semantic candidates it finds unrelated left out (`nativeMemoryRetrieval.mjs`). A memory that contains
   * the words searched for is always found.
   * @param {string} userId @param {string} query
   * @param {{ ownedOnly?: boolean, allowRecord?: ((record: any) => boolean) | null }} [options] `allowRecord`: only these records are
   *   candidates (the agent API's egress rule, applied before ranking so a withheld record takes no place in the order)
   */
  async search(userId, query, { ownedOnly = false, allowRecord = null } = {}) {
    const text = String(query ?? "").trim();
    const owned = ownedOnly ? await this.#ownedContext(userId) : null;
    const all = (await this.#withConversationTitles(userId, await this.records(userId, { context: owned }))).records;
    const records = allowRecord ? all.filter(allowRecord) : all;
    let items = records, semantic = 0, failedChannels = 0, reranked = false, decided = false;
    if (text) {
      const views = owned ? [owned] : await this.#contexts(userId);
      const hits = (await mapLimit(views, 4, context => this.#engine(() => context.sessions.find(userId, text,
        { target: context.sessions.memoryRoot(userId), limit: NATIVE_RETRIEVAL.engineHits })).catch(error => { if (ownedOnly && error?.status === 402) throw error; failedChannels++; return []; }))).flat();
      const ranking = await rankCandidates(text, gatherCandidates({ query: text, records, hits }), this.rerank);
      const chosen = await keepRelated(text, ranking.ranked, this.recallDecision ? (asked, memories) => this.recallDecision(userId, asked, memories) : null);
      // A long memory carries the passage the search found it by (`passage`): the agent API returns that part of it.
      items = chosen.kept.map((candidate) => (candidate.passage ? { ...candidate.record, passage: candidate.passage } : candidate.record));
      semantic = chosen.kept.filter((candidate) => !candidate.literal).length;
      reranked = ranking.reranked;
      decided = chosen.decided;
    }
    // Search is recall, not the explicit undo/history view. A forget's private
    // before-image must not ride beside an otherwise current search result.
    const recalled = this.overlay.deferredSummaryRebuildEnabled === true ? items.map(record => ({ ...record, revisions: [] })) : items;
    return { items: recalled, readStatus: readStatus(failedChannels ? 'unavailable' : recalled.length ? 'searched' : 'empty', failedChannels ? 'partial_channels' : null), query: text, semantic, reranked, decided, conversations: (await this.#withConversationTitles(userId, items)).titles, usage: {} };
  }

  /**
   * The project tab's card (`GET /api/memory/projects/:id/overview` → `card`), as `{ slot, recordId, text, updatedAt }[]`: read off
   * the sections of the project's own project-context file, whose headings are the card's words (the template writes them).
   * @param {string} userId @param {string} projectId
   */
  async projectCard(userId, projectId) {
    return projectCardRows(await this.#projectRecords(userId, projectId), projectId);
  }

  /**
   * What a conversation of the project is handed up front: the card's rows as the page shows them (and its other sections, each under its own
   * heading: 已定事项 among them), then what the project's other standing files say — its decisions, its working facts and what is still open — in rows of their own (`projectExtraRows`). A rule the person
   * stated for the project (its language, its format, its house style, a date they set) is a line of the card when the engine files it
   * there and a line of one of those files when it does not, and the plugin's own start-of-session listing names neither (it lists
   * `profile.md`, `preferences/` and `entities/`): without these rows it would reach a new conversation only if the model went looking.
   * The memory page's 项目 tab lists those files itself and keeps reading `projectCard`. A shared GEO project's rows are read from its own
   * registered namespace, never from the owner's personal one.
   * @param {string} userId @param {string} projectId
   */
  async residentCard(userId, projectId) {
    const everything = await this.#projectRecords(userId, projectId);
    const whole = this.sourceEnvelopeEnabled;
    const records = whole ? everything.filter(record => record.sourceEnvelope?.conditions !== 'missing'
      && !record.statementSources?.some(row => row.source.conditions === 'missing')) : everything;
    const rows = [...projectCardRows(records, projectId, { sections: true, whole }), ...projectExtraRows(records, projectId, whole)];
    return rows.map(row => {
      const sources = records.filter(record => record.id === row.recordId || record.nativeType === row.slot);
      return { ...row, ...(whole ? { statementSources: sources.flatMap(record => record.statementSources ?? []) } : {}),
        originalSources: sources.map(record => ({ id: record.id, contentDigest: record.contentHash,
          sourcePrivacy: record.sourcePrivacy, attribution: record.attribution })) };
    });
  }

  /** Metadata-only owned index, with the gateway's privacy and project exclusions.
   * A failed exclusion lookup leaves no index; it never counts unfiltered files.
   * @param {string} userId @param {string} projectId */
  async openingIndex(userId, projectId) {
    const hiddenUris = [...await this.overlay.sensitiveUris(userId), ...await this.overlay.otherProjectUris(userId, projectId, 10000, { peopleAcrossProjects: this.peopleAcrossProjectsEnabled, memoryRoot: this.sessions.memoryRoot(userId) })];
    return nativeMemoryIndex((await this.overlay.files(userId)).values(), { memoryRoot: this.sessions.memoryRoot(userId), hiddenUris });
  }

  /** Dedicated safety files and legacy marked sections of owned people/profile files; no health keyword inference.
   * The ordinary file/record readers apply deletion fences, forgotten lines and producer receipts.
   * @param {string} userId @param {string} projectId */
  async safetyNotes(userId, projectId) {
    const scope = { memoryRoot: this.sessions.memoryRoot(userId), projectId, peopleAcrossProjects: this.peopleAcrossProjectsEnabled,
      hiddenUris: [...await this.overlay.sensitiveUris(userId), ...await this.overlay.otherProjectUris(userId, projectId, 10000, { peopleAcrossProjects: this.peopleAcrossProjectsEnabled, memoryRoot: this.sessions.memoryRoot(userId) })] };
    const inventoryByUri = await this.overlay.files(userId);
    const selected = [...inventoryByUri.values()].filter(file => safetyNoteFile(file, scope));
    if (!selected.length) return [];
    const files = (await this.files(userId, { uris: selected.map(file => file.uri) })).filter(file => safetyNoteFile(file, scope));
    const records = await this.records(userId, { files });
    let legacyUnclassified = 0;
    const result = files.flatMap(file => {
      const sources = records.filter(record => record.uri === file.uri);
      if (!sources.length) return [];
      let body = sources[0].value;
      if (file.type === 'profile') {
        // Profile records are individual statements. Reconstruct only marked lines still visible after redaction.
        const visible = new Set(sources.map(record => lineFingerprint(record.quoteUnit ?? record.value)));
        const lines = safetyNoteLines(file.body).filter(line => visible.has(lineFingerprint(line)));
        if (!lines.length) {
          if (!safetyNoteLines(file.body).length && sources.some(record => record.value.trim())) legacyUnclassified++;
          return [];
        }
        const heading = /^#\s+.+$/m.exec(file.body)?.[0] ?? `# ${MEMORY_PROFILE_NEUTRAL_TITLES.chinese}`;
        const section = file.body.split('\n').find(line => line.trim().startsWith('## ') && line.trim().endsWith(MEMORY_SAFETY_NOTES_ANCHOR));
        body = `${heading}\n${section}\n${lines.map(line => `- ${line}`).join('\n')}`;
      }
      const safetyLines = safetyNoteLines(body, file.type);
      if (!safetyLines.length) {
        if (body.trim() && file.type === 'people' && !safetyNoteLines(file.body, file.type).length) legacyUnclassified++;
        return [];
      }
      const binding = inventoryByUri.get(file.uri)?.safetySource;
      const originals = sources.map(record => ({ id: record.id, contentDigest: record.contentHash,
        sourcePrivacy: record.sourcePrivacy, attribution: record.attribution }));
      if (binding) originals.push({ id: nativeFileId(binding.uri), contentDigest: binding.sourceHash,
        sourcePrivacy: sources[0].sourcePrivacy, attribution: sources[0].attribution });
      const receipt = sourceReceiptState(originals, { trusted: true });
      const origins = [...new Set(sources.flatMap(record => record.attribution?.origins ?? ['unknown']))];
      return [{ ...file, body, ...(binding ? { sourceUri: binding.uri, lineHashes: binding.lineHashes } : {}),
        ...(this.sourceEnvelopeEnabled ? { statementSources: sources.flatMap(record => record.sourceEnvelope
          ? [{ text: record.quoteUnit ?? record.value, source: record.sourceEnvelope }] : record.statementSources ?? []).filter(row => safetyLines.some(line => line.includes(row.text))) } : {}),
        updatedAt: binding?.updatedAt ?? sources[0].updatedAt ?? file.modTime,
        originalSources: receipt.originalSources, sourcePrivacy: receipt.sourcePrivacy,
        origin: origins.length === 1 ? origins[0] : 'mixed', attribution: { schemaVersion: 1, origins, confirmed: false } }];
    });
    // Coverage is advice beside visible safety facts, never a claim that an ordinary
    // non-health account (or fully redacted source) has undisclosed safety history.
    return result.length && legacyUnclassified ? Object.assign(result, { legacyUnclassified }) : result;
  }

  /** Most-used owned files and opt-in own preference bodies, through deletion and producer-receipt readers.
   * Only the people/safety opt-in relaxes project labels; shared namespaces and sensitive files never enter.
   * @param {string} userId @param {string} projectId @param {number} [limit] */
  async openingFiles(userId, projectId, limit = 5) {
    const root = this.sessions.memoryRoot(userId);
    const hidden = [...await this.overlay.sensitiveUris(userId), ...await this.overlay.otherProjectUris(userId, projectId, 10000, { peopleAcrossProjects: this.peopleAcrossProjectsEnabled, memoryRoot: this.sessions.memoryRoot(userId) })];
    const visible = [...(await this.overlay.files(userId)).values()]
      .filter(file => !file.sensitive && nativeMemoryFile(file.uri, root)
        && (!file.projectId || file.projectId === projectId || personalMemoryTravels(file.uri, root, this.peopleAcrossProjectsEnabled))
        && !hidden.some(prefix => file.uri === prefix || file.uri.startsWith(`${prefix}/`)));
    const used = visible.filter(file => file.usedCount > 0)
      .sort((a, b) => b.usedCount - a.usedCount || String(b.lastUsedAt ?? '').localeCompare(String(a.lastUsedAt ?? '')) || a.uri.localeCompare(b.uri))
      .slice(0, Math.max(0, Math.min(100, limit)));
    const preferences = this.standingInstructionsEnabled ? orderStandingPreferences(visible) : [];
    const selected = [...new Map([...used, ...preferences].map(file => [file.uri, file])).values()];
    if (!selected.length) return [];
    const selectedUris = new Set(selected.map(file => file.uri));
    const uris = new Set(selectedUris);
    if (this.preferenceReconcileEnabled) for (const file of visible) {
      if (['profile', 'preferences'].includes(nativeMemoryFile(file.uri, root)?.type)) uris.add(file.uri);
    }
    const files = (await this.files(userId, { uris: [...uris] }))
      .filter(file => !file.sensitive && (!file.projectId || file.projectId === projectId
        || personalMemoryTravels(file.uri, root, this.peopleAcrossProjectsEnabled)) && nativeMemoryFile(file.uri, root));
    const records = await this.records(userId, { files });
    return files.filter(file => selectedUris.has(file.uri)).flatMap(file => {
      const sources = records.filter(record => record.uri === file.uri);
      if (!sources.length) return [];
      const receipt = sourceReceiptState(sources.map(record => ({ id: record.id, contentDigest: record.contentHash,
        sourcePrivacy: record.sourcePrivacy, attribution: record.attribution })), { trusted: true });
      const origins = [...new Set(sources.flatMap(record => record.attribution?.origins ?? ['unknown']))];
      return [{ ...selected.find(row => row.uri === file.uri), ...file,
        ...(this.sourceEnvelopeEnabled ? { statementSources: sources.flatMap(record => record.sourceEnvelope
          ? [{ text: record.quoteUnit ?? record.value, source: record.sourceEnvelope }] : record.statementSources ?? []) } : {}),
        body: sources.map(record => labelEarlierPreferences(record.quoteUnit ?? record.value, record.earlierValues)).join('\n'),
        originalSources: receipt.originalSources, sourcePrivacy: receipt.sourcePrivacy,
        attribution: { schemaVersion: 1, origins, confirmed: false } }];
    });
  }

  /** The records a project's card is read from: a shared GEO project's namespace, or the account's own memories. @param {string} userId @param {string} projectId */
  async #projectRecords(userId, projectId) {
    const context = await this.#projectContext(userId, projectId);
    return this.records(userId, { context: context.kind === 'geo-project' ? context : null });
  }

  /**
   * The memories the timeline derives its memory events from (`memoryTimeline`): the account's own and this project's, newest
   * change first, each with the revisions the overlay holds as the page's 「以前的版本」.
   * @param {string} userId @param {{ projectId?: string, limit?: number }} [options]
   */
  async timelineRecords(userId, { projectId = "", limit = 1000 } = {}) {
    const context = projectId ? await this.#projectContext(userId, projectId) : null;
    return (await this.records(userId, { context: context?.kind === 'geo-project' ? context : null }))
      .filter((record) => !record.sensitive && (record.scope === "user" || !projectId || record.scopeId === projectId))
      .slice(0, Math.max(1, Math.min(5_000, Math.trunc(Number(limit)) || 1000)))
      // A file's name is not what changed: the timeline says the words the file held, as a revision's own states do.
      .map((record) => ({ ...record, summary: "" }));
  }

  /**
   * What a set of files used to say, from the revisions, against everything the person has removed from memories of those files' namespaces: a line forgotten in one
   * type of memory stays forgotten when another type's history holds it.
   * @param {string} userId @param {any[]} files
   */
  async #replacedOf(userId, files) {
    const revisions = await this.overlay.revisionsOfMany(userId, files.map((file) => file.uri));
    /** @type {Map<string | null, { fingerprint: string, text: string | null }[]>} */
    const rejected = new Map();
    for (const namespace of new Set(files.filter((file) => revisions.get(file.uri)?.length).map((file) => file.namespaceId ?? null))) {
      const lists = await Promise.all((namespace === null ? OPENVIKING_KNOWN_MEMORY_TYPES : OPENVIKING_PROJECT_MEMORY_TYPES).map((type) => this.overlay.rejectedLines(userId, nativeMemoryRejectionType(type, namespace), { limit: 1_000 })));
      rejected.set(namespace, lists.flat());
    }
    return files.flatMap((file) => {
      const history = (revisions.get(file.uri) ?? []).slice().reverse();
      if (!history.length) return [];
      const fileId = nativeFileId(file.uri);
      return replacedStatements({
        fileId, body: file.body, history, perLine: file.type === "profile", statementsOf: file.type === "profile" ? profileStatements : statements,
        recordIdOfLine: (line) => `${fileId}_${lineFingerprint(line).slice(0, 12)}`, rejected: rejected.get(file.namespaceId ?? null) ?? [],
        // What the worker's checks take out of a memory (`lineRefusal`), which a line older than the checks or gone before they ran has only in the revisions.
        refused: (line) => identifierShapesIn(line).length > 0 || carriesPlatformContext(line) || platformIdentifiersIn(line).length > 0,
      }).map((statement) => ({ ...statement, uri: file.uri, memoryType: file.type, namespaceId: file.namespaceId ?? null }));
    });
  }

  /**
   * What the account's memories used to say, the newest `MAP_REPLACED_MARKS` of them. A read that fails costs these marks and nothing else: the map draws what is true now.
   * @param {string} userId @param {any[]} files
   */
  async #replacedStatements(userId, files) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), this.replacedDeadlineMs); });
    try {
      const found = await Promise.race([this.#replacedOf(userId, files.filter((file) => !file.sensitive)), late]);
      if (found === null) { recordMapReplaced("timeout"); return []; }
      recordMapReplaced("read");
      return /** @type {any[]} */ (found).sort((left, right) => String(right.until ?? "").localeCompare(String(left.until ?? ""))).slice(0, MAP_REPLACED_MARKS);
    } catch {
      recordMapReplaced("failed");
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The person asks that a memory's old words be gone (`DELETE /api/memory/records/:id/replaced/:statementId`): out of every revision, as a delete takes a line, and on the rejection list, so
   * the engine does not learn them back. The memory in force is left as it is. It cannot be undone, and nothing but a statement the map could draw can be named.
   * @param {string} userId @param {string} id the memory in force @param {string} statementId
   */
  async forgetReplaced(userId, id, statementId) {
    this.#touch(userId);
    const { file } = await this.#target(userId, id);
    const statement = (await this.#replacedOf(userId, [file])).find((candidate) => candidate.id === statementId);
    if (!statement) throw new HttpError(404, "memory_not_found", "Memory not found.");
    await this.overlay.reject(userId, nativeMemoryRejectionType(file.type, file.namespaceId ?? null), file.uri, statement.lines);
    await this.overlay.scrubLines(userId, file.uri, statement.lines);
    return { removed: true };
  }

  /** What the map draws (`createNativeMemorySource`): the records, the sources they rest on, what they used to say, no conflicts, no usage. @param {string} userId */
  async mapMemories(userId) {
    const files = await this.files(userId);
    const records = (await this.records(userId, { files })).filter((record) => !record.sensitive);
    const sources = await this.overlay.sources(userId);
    const idOf = new Map(records.map((record) => [record.uri, record.id]));
    return {
      records,
      replaced: await this.#replacedStatements(userId, files),
      sources: sources.filter((source) => idOf.has(source.uri)).map((source) => ({
        recordId: /** @type {string} */ (idOf.get(source.uri)), type: source.type, id: source.id,
        state: source.state === "removed" ? "expired" : source.state, linkedAt: source.stateAt,
      })),
      conflicts: [],
      usage: {},
    };
  }

  /**
   * The memory files that name a source, as rows the impact panel and the knowledge-change labelling read: the file's id, its scope
   * (a project's file or the account's), the kind the page files it under and the state of the link. Found by the recorded link and
   * nothing else (`overlay.filesNaming`).
   * @param {string} userId @param {{ type: string, id: string }} source
   * @returns {Promise<{ recordId: string, scope: string, scopeId: string, kind: string, status: string, state: string }[]>}
   */
  async dependentsOfSource(userId, source) {
    this.#assertConfigured();
    const rows = [];
    for (const link of await this.overlay.filesNaming(source, { userId })) {
      const file = await this.overlay.file(userId, link.uri);
      if (!file) continue;
      rows.push({
        recordId: nativeFileId(link.uri), scope: file.projectId ? "project" : "user", scopeId: file.projectId ?? "",
        kind: /** @type {Record<string, string>} */ (PAGE_KIND_OF_TYPE)[file.memoryType] ?? "project_fact", status: "active",
        state: link.state === "removed" ? "expired" : link.state,
      });
    }
    return rows;
  }

  /**
   * The memories of a list of ids, as the page's records: what a document's 「相关记忆」 panel says of each one it names. An id that is not
   * a memory of this account is left out.
   * @param {string} userId @param {readonly string[]} ids
   */
  async recordSummaries(userId, ids) {
    this.#assertConfigured();
    const wanted = new Set(ids.map(String));
    return (await this.records(userId)).filter((record) => wanted.has(record.id));
  }

  /** The sources one memory names, with the state each is in (`GET /api/memory/records/:id/sources`). @param {string} userId @param {string} id */
  async sourceLinks(userId, id) {
    const { file } = await this.#target(userId, id);
    return (await this.overlay.sources(userId, [file.uri])).map((source) => ({ type: source.type, id: source.id, state: source.state === "removed" ? "expired" : source.state }));
  }

  /**
   * What changed by itself since a moment (「刚记住了」): each item carries the version its
   * one-click undo names.
   * @param {string} userId @param {{ since?: string | null, sessionId?: string | null, projectId?: string | null, limit?: number }} options
   */
  async changes(userId, { since = null, sessionId = null, projectId = null, limit = 20 } = {}) {
    if (since && !Number.isFinite(Date.parse(since))) throw new HttpError(400, "memory_payload_invalid", "since is invalid.");
    if (sessionId && !/^[A-Za-z0-9_-]{1,160}$/.test(sessionId)) throw new HttpError(400, "memory_payload_invalid", "sessionId is invalid.");
    const context = projectId ? await this.#projectContext(userId, projectId) : null;
    const revisions = (await this.overlay.recentRevisions(userId, { since, engineSession: sessionId ? `dsh-${sessionId}` : null,
      ...(context?.kind === 'geo-project' ? { userRoot: context.userRoot } : {}), actors: ["engine"], limit: 50 })).filter((revision) => revision.reason !== "consolidation");
    const files = await this.overlay.files(userId);
    /** @type {Set<string>} */
    const seen = new Set();
    const out = [];
    for (const revision of revisions) {
      if (revision.change === "deleted" || seen.has(revision.uri)) continue;
      const file = files.get(revision.uri);
      if (!file?.contentHash) continue;
      const view = await this.#fileContext(userId, revision.uri);
      const summaryBody = await fenceWithdrawnMemoryBody(this.overlay, userId, revision.uri, revision.after ?? '',
        view.kind === 'geo-project' ? view.namespaceId : null);
      if (summaryBody === null) continue;
      seen.add(revision.uri);
      const scopedProject = view.kind === 'geo-project' ? view.projectId : file.projectId;
      const projectScoped = (view.kind === 'geo-project' || PROJECT_MEMORY_TYPES.includes(revision.memoryType)) && Boolean(scopedProject);
      out.push({
        id: nativeFileId(revision.uri), key: revision.uri.slice(revision.uri.indexOf("/memories/") + "/memories/".length),
        kind: /** @type {Record<string, string>} */ (PAGE_KIND_OF_TYPE)[revision.memoryType] ?? "project_fact",
        scope: projectScoped ? "project" : "user", scopeId: projectScoped ? scopedProject : "",
        summary: summaryBody.replace(/\s+/g, " ").trim().slice(0, 200), status: "active",
        change: revision.change === "added" ? "created" : "updated", changedAt: revision.changedAt, version: versionOfHash(file.contentHash),
      });
      if (out.length >= Math.max(1, Math.min(50, Number(limit) || 20))) break;
    }
    return out;
  }

  // ----------------------------------------------------------------- writing

  /** Keep only the newer of a judged profile/preference pair. This is an ordinary revision, never a forget rejection. */
  async reconcilePreferences(userId, changedUris = null) {
    if (!this.preferenceReconcileEnabled || !this.preferenceJudge?.available || changedUris?.length === 0) return { removed: 0 };
    return withNativeMemoryWrite(this.overlay.database, userId, async () => {
      this.#touch(userId);
      const files = await this.#personalPreferenceFiles(userId);
      const records = await this.records(userId, { files, changedPreferenceUris: changedUris });
      const older = records.filter(row => row.earlierValues?.length);
      if (!older.length) return { removed: 0 };
      // The model saw these exact bodies. A late engine update or a redacted view cannot authorize a rewrite.
      for (const file of files) {
        if (await this.sessions.read(userId, file.uri) !== file.body) return { removed: 0 };
      }
      let removed = 0;
      for (const file of files) {
        const prints = new Set(older.filter(row => row.uri === file.uri).flatMap(row => row.earlierValues.map(lineFingerprint)));
        if (!prints.size) continue;
        const lines = file.body.split('\n');
        const keep = lines.filter(line => /^#{1,6}\s/u.test(line.trim()) || !prints.has(lineFingerprint(removalText(line))));
        if (keep.length === lines.length) continue;
        const next = keep.join('\n');
        if (file.type === 'profile' || removalLines(next).length) await this.#write(userId, file, next, { actor: 'platform', reason: 'preference superseded across files' });
        else await this.forgetFile(userId, file, { keepText: true, actor: 'platform', reason: 'preference superseded across files', reject: false });
        removed += lines.length - keep.length;
      }
      return { removed };
    }, { exclusive: true });
  }

  /**
   * The person's own edit (`PATCH /api/memory/records/:id`): `value` replaces the file (a profile line replaces that line of
   * the document), `sensitive` keeps the file out of recall, `status: "archived"` is 「忘记」 with an undo. Compare-and-swap
   * on the text this module last read: a file that changed since is a 409, never an overwrite.
   * @param {string} userId @param {string} id @param {{ value?: string, sensitive?: boolean, status?: string, expectedVersion: number }} patch
   */
  async update(userId, id, patch) {
    const update = () => this.#updateOwned(userId, id, patch);
    if (this.preferenceReconcileEnabled && patch.value !== undefined || this.#pairedProfileId(userId, id)) {
      return withNativeMemoryWrite(this.overlay.database, userId, update, { exclusive: true });
    }
    return update();
  }

  #withoutRedundantAddress(type, text) {
    return this.profileNameDedupeEnabled && type === 'profile' ? withoutProfileNameDuplicates(text, { addressOnly: true }) : text;
  }

  #pairedProfileId(userId, id) {
    return this.profileNameDedupeEnabled && String(id).slice(0, 27) === nativeFileId(`${this.sessions.memoryRoot(userId)}/profile.md`);
  }

  async #updateOwned(userId, id, { value = undefined, sensitive = undefined, status = undefined, expectedVersion }) {
    /** @type {{ file: any, line: any }} */
    let target;
    try {
      target = await this.#target(userId, id);
    } catch (error) {
      // A memory the person forgot is not on the page any more, and its restore is the same call as any other change of status.
      if (status === "active" && value === undefined && sensitive === undefined && /** @type {any} */ (error)?.code === "memory_not_found") return this.#restoreForgotten(userId, id, expectedVersion);
      throw error;
    }
    const { file, line } = target;
    if (versionOfHash(file.hash) !== expectedVersion) throw new HttpError(409, "memory_conflict", "Structured memory changed before this update was applied.");
    if (status !== undefined && status !== "active") {
      if (status !== "archived") throw new HttpError(400, "memory_engine_unsupported", "On this memory engine a memory is kept or forgotten.");
      const removed = await this.remove(userId, id, { keepText: true, actor: "user" });
      // The version the drawer's undo names: the document as it is now (a line forgotten), or the file as it was (a file gone).
      const forgotten = this.#fileRecord(file, [], []);
      return {
        ...forgotten, status: "archived", version: versionOfHash(removed.hash ?? file.hash),
        ...(line ? { id: String(id), value: line.raw.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(AS_OF, ""), document: { id: forgotten.id, uri: file.uri } } : {}),
      };
    }
    if (sensitive !== undefined) {
      if (typeof sensitive !== "boolean") throw new HttpError(400, "memory_sensitive_invalid", "sensitive must be a boolean.");
      await this.overlay.upsertFile({ userId, uri: file.uri, memoryType: file.type, sensitive });
    }
    if (value !== undefined) {
      const text = String(value).trim();
      if (!text) throw new HttpError(400, "memory_content_empty", "Structured memory value must not be empty.");
      if (identifierShapesIn(text).length) throw new HttpError(400, "memory_content_refused", "A memory cannot carry a credential or a personal identifier.");
      let next;
      if (line) {
        const raw = file.body.split("\n");
        const duplicates = this.profileNameDedupeEnabled && /^#\s/.test(line.raw.trim()) ? new Set(profileNameDuplicateLines(file.body)) : new Set();
        const date = this.now().toISOString().slice(0, 10);
        raw[line.index] = /^#\s/.test(line.raw.trim()) ? `# ${text.replace(/^#+\s*/, '')}` : `- ${text.replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(AS_OF, "")} (as of ${date})`;
        next = raw.filter((row, index) => index === line.index || !duplicates.has(row.trim())).join("\n");
      } else {
        next = text;
      }
      next = this.#withoutRedundantAddress(file.type, next);
      await this.#write(userId, file, next, { actor: "user", reason: "edited on the memory page", origin: "edit" });
    }
    if (value !== undefined && this.preferenceReconcileEnabled && !file.namespaceId && ['profile', 'preferences'].includes(file.type)) {
      await this.reconcilePreferences(userId, [file.uri]).catch(() => this.report('native memory preference reconciliation unavailable'));
    }
    return this.getRecord(userId, line ? `${nativeFileId(file.uri)}_${lineFingerprint((/^#\s/.test(line.raw.trim()) ? `# ${String(value ?? '').trim().replace(/^#+\s*/, '')}` : String(value ?? '').trim()).replace(AS_OF, '')).slice(0, 12)}` : nativeFileId(file.uri))
      .catch(() => this.getRecord(userId, nativeFileId(file.uri))).catch(error => {
        if (!this.instructionWriteCheck || error?.code !== 'memory_not_found') throw error;
        return { id: nativeFileId(file.uri), status: 'pending', value: String(value ?? ''), pending: true };
      });
  }

  /** A user forget/undo preserves the scope of its before-image; a file label never reassigns another incarnation's lines. */
  async #bodySource(userId,file) {
    const origins=(await this.overlay.originsOf(userId,[file.uri])).get(file.uri),lines=memoryLines(file.body).filter(line=>!/^#/.test(line));
    const refs=lines.map(line=>origins?.get(lineFingerprint(line)));
    if(!refs.length||refs.some(ref=>!ref?.projectId||!ref?.projectCreatedAt))return {sourceProjectId:null,sourceProjectCreatedAt:null};
    const first=refs[0];if(refs.some(ref=>ref.projectId!==first.projectId||ref.projectCreatedAt!==first.projectCreatedAt))return {sourceProjectId:null,sourceProjectCreatedAt:null};
    return {sourceProjectId:first.projectId,sourceProjectCreatedAt:first.projectCreatedAt};
  }

  /**
   * Replace a file's text as `actor`, keep what it said before as a revision, and keep the rejection list in step: lines the
   * person removed are rejected (the engine writing them back verbatim removes them again), lines the person wrote are theirs.
   * `origin` is how the lines taken out are rejected (`overlay.reject`): `edit` for the person's own edit of the file, `forget` for the rest.
   * @param {string} userId @param {any} file @param {string} next @param {{ actor: string, reason: string, change?: string, origin?: "edit" | "forget", neutralizeRemovedPath?: boolean, engineSession?: string | null, memorySweep?: import('./memoryHistoryPersistence.mjs').MemorySweep|null }} how
   */
  async #write(userId, file, next, how) {
    return withNativeMemoryWrite(this.overlay.database,userId,async()=>{
      const context=await this.#fileContext(userId,file.uri);
      const current=await context.sessions.read(userId,file.uri);
      if(current===null || contentHash(current)!==file.hash)throw new HttpError(409,'memory_source_body_changed','The memory changed before it was updated.');
      return this.#writeOwned(userId,file,next,how);
    });
  }
  /** @param {string} userId @param {any} file @param {string} next @param {{actor:string,reason:string,change?:string,origin?:"edit"|"forget",neutralizeRemovedPath?:boolean,engineSession?:string|null,memorySweep?:import('./memoryHistoryPersistence.mjs').MemorySweep|null}} how */
  async #writeOwned(userId, file, next, { actor, reason, change = "updated", origin = "forget", neutralizeRemovedPath = false, engineSession = null, memorySweep = null }) {
    const context = await this.#fileContext(userId, file.uri);
    const rejectionType = this.#rejectionType(context, file.type);
    this.#touch(userId);
    const titleChanged = actor === 'user' && origin === 'edit' && file.type !== 'profile'
      && /^#\s+.+$/m.test(next) && titleOf(file.type, file.uri, next) !== titleOf(file.type, file.uri, file.body);
    const before = [...removalLines(file.body), ...(titleChanged ? memoryNameVariants(file.uri) : [])];
    const after = removalLines(next);
    const kept = new Set(after.map(lineFingerprint));
    const removed = await this.#aliasRemovalLines(userId, file, before.filter(text=>!kept.has(lineFingerprint(text))));
    const oldOrigins = (await this.overlay.originsOf(userId,[file.uri])).get(file.uri) ?? new Map();
    // Review and clean echoes while the original bytes can still be targeted on retry.
    if (reason !== 'legacy safety source withdrawn') await this.#withdrawSafetyCopies(userId, file, next, actor);
    if (actor === "user" || actor === "conversation" || reason === "source conversation deleted" || reason === "behavioural inference superseded") {
      // A deleted source already has its own history fence; recognizing its wording is not a second admission gate.
      const activate = async () => { await this.overlay.reject(userId, rejectionType, file.uri, removed, { origin }); };
      if (this.history && (actor === "user" || actor === "conversation")) {
        await this.history.rejectRemoved(context, file, removed, this.rejectionJudge, { activate, memorySweep, allowDeferred: Boolean(memorySweep || actOf(reason) && this.overlay.deferredSummaryRebuildEnabled === true) });
      } else await activate();
    }
    if (reason !== 'preference superseded across files') await this.history?.retireWriteSessions(context,oldOrigins,removed);
    const oldUri = file.uri, source = await this.#bodySource(userId,file);
    // A removed value in a filename is still returned by list/search. Keep the
    // edited document at an opaque address; the before-image remains undoable.
    const nextTokens = new Set(hardTokens(removalStatement(next)));
    const pathRemoved = (actor === "user" && origin === "edit" || neutralizeRemovedPath) && removed.some(text => hardTokens(removalStatement(text))
      .some(token => !nextTokens.has(token) && memoryNameVariants(oldUri).some(name => tokenPresent(token, name))));
    if (pathRemoved) file.uri = await neutralMemoryUri({ userId, overlay: this.overlay, uri: oldUri, projectId: file.projectId,
      namespaceId: context.kind === 'geo-project' ? context.namespaceId : null, judge: this.rejectionJudge });
    let revision;
    const record = () => this.overlay.addRevision({ userId, uri: file.uri, memoryType: file.type, change, actor, reason, engineSession, before: file.body, after: next, projectId: file.projectId,...source,
      ...(reason.startsWith('forgotten') ? { forgottenOrigins: forgottenOrigins(file, oldOrigins, next) } : {}) });
    const review = this.instructionWriteCheck && actor === 'user' ? async () => {
      revision = await record();
      next = await this.instructionWriteCheck(userId, file, next, context);
    } : null;
    // Attribution runs after the bytes change and before summary maintenance can throw.
    await this.#engine(() => withMemorySummaryInvalidation(context.sessions, this.overlay, userId, file.uri, () => context.sessions.replace(userId, file.uri, next), review));
    if (!review) revision = await record();
    if (next === null) return;
    await this.overlay.upsertFile({ userId, uri: file.uri, memoryType: file.type, body: next, projectId: file.projectId, sensitive: file.sensitive });
    await this.overlay.setSources(userId, file.uri, sourcesNamedIn(next));
    if (this.history && (removed.length || actor === 'user' && origin === 'edit') && (actor === 'user' || actor === 'conversation')) {
      const authority = await this.overlay.removals(userId, context.kind === 'geo-project' ? context.namespaceId : null);
      const covered = [...new Set(authority.map((/** @type {{fingerprint:string}} */ row) => row.fingerprint))].sort();
      const prior = new Set(before.map(lineFingerprint));
      for (const text of after.filter(line => actor === 'user' && origin === 'edit' || prior.has(lineFingerprint(line)))) {
        // The person's latest decision replaces their earlier one for this line; it covers only the removals that exist now.
        const edited = actor === 'user' && origin === 'edit' && !prior.has(lineFingerprint(text));
        await this.overlay.recordInstructionCheck(userId, lineDecisionKey(edited ? 'edit' : 'retained', file.uri, text),
          edited ? { explicitEdit: true, covered } : { retainedAfterRemoval: true, covered }, { replace: true });
      }
    }
    // A line the person took out leaves the index of origins with it; one they wrote names no conversation.
    if (pathRemoved) {
      await this.overlay.inheritOrigins(userId,file.uri,new Map([...oldOrigins].filter(([print])=>kept.has(print)).map(([print,ref])=>[print,originalSources(ref)])));
      await this.history?.ledger.queueWriteSession(context,oldUri);
      await this.#engine(() => withMemorySummaryInvalidation(context.sessions, this.overlay, userId, oldUri, () => context.sessions.remove(userId,oldUri)));
      await this.overlay.removeFile(userId,oldUri);
      if (file.projectId) await this.#engine(() => context.sessions.setTags(userId,file.uri,[`project=${file.projectId}`]));
    }
    await this.overlay.syncOrigins(userId, file.uri, { after: next, before: file.body, ...(actor === "user" && revision ? { origin: { revisionId: revision.id, at: revision.changedAt, projectId: file.projectId } } : {}) });
    await this.history?.drainDeletes(userId);
    this.#touch(userId);
  }

  /** Remove echoes before retiring the durable projection or changing the source. A failed
   * sibling write can then retry against the same binding and the same live source bytes. */
  async #withdrawSafetyCopies(userId, file, next, actor) {
    const personalChange = actor === 'user' || actor === 'conversation';
    if (!['people', 'profile', 'safety_notes'].includes(file.type) || file.namespaceId || !this.overlay.safetyCopies) return;
    const withdrawals = [];
    const references = [];
    const rows = safetyStatements(file.body, file.uri);
    const retained = new Set(safetyStatements(next, file.uri).map(row => lineFingerprint(row.scoped)));
    if (personalChange && file.type === 'safety_notes' || actor === 'conversation' && this.sessions.memoryTypes?.includes('safety_notes')) references.push(...rows.filter(row => !retained.has(lineFingerprint(row.scoped))));
    for (const { uri, binding } of await this.overlay.safetyCopies(userId, file.uri)) {
      const current = await this.sessions.read(userId, uri);
      const withdrawal = withdrawSafetyProjection(file.body, next, binding, current ?? '');
      if (!withdrawal) continue;
      withdrawals.push({ uri, current, withdrawal });
      references.push(...rows.filter(row => binding.lineHashes.includes(row.hash)));
    }
    if (references.length) {
      const projections = new Set(withdrawals.map(entry => entry.uri));
      const sourceHashes = new Set(references.map(row => row.hash));
      const root = this.sessions.memoryRoot(userId);
      const files = (await this.sessions.tree(userId, root + '/safety_notes')).filter(node =>
        !node.isDir && nativeMemoryFile(node.uri, root)?.type === 'safety_notes' && node.uri !== file.uri && !projections.has(node.uri));
      const origins = await this.overlay.originsOf(userId, files.map(node => node.uri));
      const cards = [];
      const candidates = [];
      for (const { uri } of files) {
        const current = await this.sessions.read(userId, uri);
        if (!current) continue;
        const entries = safetyStatements(current, uri);
        const bound = entries.filter(row => originalSources(origins.get(uri)?.get(lineFingerprint(row.text)))
          .some(origin => projections.has(origin.safetyProjectionUri)
            || origin.safetySourceUri === file.uri && sourceHashes.has(origin.safetyLineHash)
            || origin.safetyProjectionUri === file.uri && sourceHashes.has(origin.safetyLineHash)));
        const remaining = entries.filter(row => !bound.includes(row));
        // Source-deletion maintenance can retract proven lineage only. An independent source
        // saying the same thing is in scope only when the person withdrew the fact itself.
        if (personalChange) candidates.push(...remaining);
        cards.push({ uri, current, bound, remaining });
      }
      const matches = await matchSafetyStatements(userId, candidates, references, this.rejectionJudge);
      for (const { uri, current, bound, remaining } of cards) {
        const removed = [...bound, ...remaining.filter(row => matches.has(row))];
        if (!removed.length) continue;
        const positions = new Set(removed.map(row => row.index));
        const body = current.split('\n').filter((_line, index) => !positions.has(index)).join('\n');
        const sibling = { uri, type: 'safety_notes', body: current, hash: contentHash(current) };
        const reason = 'legacy safety source withdrawn';
        if (safetyStatements(body, uri).length) await this.#write(userId, sibling, body, { actor: 'platform', reason });
        else await this.forgetFile(userId, sibling, { actor: 'platform', reason, reject: false });
        await this.overlay.scrubLines(userId, uri, removed.map(row => row.text));
      }
    }
    for (const { uri, current, withdrawal } of withdrawals) {
      if (withdrawal.body) {
        if (current !== withdrawal.body) {
          await this.#write(userId, { uri, type: 'safety_notes', hash: contentHash(current), body: current },
            withdrawal.body, { actor: 'platform', reason: 'legacy safety source withdrawn' });
        }
        await this.overlay.scrubLines(userId, uri, withdrawal.words);
        await this.overlay.clearSafetySource(userId, uri);
      } else {
        await withMemorySummaryInvalidation(this.sessions, this.overlay, userId, uri, async () => {
          const latest = await this.sessions.read(userId, uri);
          if (latest === null) return;
          if (latest !== current) throw new HttpError(409, 'memory_source_body_changed', 'The safety projection changed during withdrawal.');
          await this.sessions.remove(userId, uri);
        });
        await this.overlay.forgetText(userId, uri);
        await this.overlay.removeFile(userId, uri);
      }
    }
  }

  /** Source history is derived from exact archive/session authority even when no current file or origin remains. */
  async sourceHistoryContributions(userId,projectId,sessionIds,userRoot,projectCreatedAt=null) {
    const rows=await this.overlay.sourceRevisions(userId,projectId,sessionIds,userRoot,projectCreatedAt),byUri=new Map();
    for(const row of rows){const before=new Set(sourceStatements(row.uri,row.before).map(lineFingerprint)),prior=byUri.get(row.uri)??[];
      byUri.set(row.uri,[...new Set([...prior,...sourceStatements(row.uri,row.after).filter(line=>!before.has(lineFingerprint(line)))])]);}
    const contributions=[...byUri].filter(([,lines])=>lines.length).map(([uri,lines])=>({uri,lines,unverifiedRoot:null,prints:lines.map(lineFingerprint),recordIds:[nativeFileId(uri),...lines.map(line=>`${nativeFileId(uri)}_${lineFingerprint(line).slice(0,12)}`)]}));
    const prints=new Set(contributions.flatMap(item=>item.prints));
    if(this.sourceDeletion)for(const fence of await this.sourceDeletion.ledger.recordsForOwner(userId))if(fence.projectId===projectId&&(fence.nativeRoots??[fence.memoryUserRoot]).includes(userRoot))for(const values of Object.values(fence.historyPrints??{}))for(const print of values)prints.add(print);
    const ambiguous=(await this.overlay.consolidationRevisions(userId,userRoot)).some(revision=>{
      const after=new Set(sourceStatements(revision.uri,revision.after).map(lineFingerprint));
      return sourceStatements(revision.uri,revision.before).some(line=>prints.has(lineFingerprint(line))&&!after.has(lineFingerprint(line)));
    });
    return ambiguous?[...contributions,{uri:userRoot,lines:[],prints:[],recordIds:[],unverifiedRoot:userRoot}]:contributions;
  }

  /** Remove only lines whose durable first-party origin names the deleted source, preserving every other line and file.
   * @param {string} userId @param {string} projectId @param {string[]} sessionIds @param {{userRoot?:string|null,cleanedRevisionId?:string|null,projectCreatedAt?:string|null}} [options] */
  async removeConversationSource(userId, projectId, sessionIds, { userRoot = null,cleanedRevisionId=null,projectCreatedAt=null } = {}) {
    const context = userRoot && this.memoryContexts ? await this.memoryContexts.forUri(userId, `${userRoot}/memories/profile.md`) : await this.#projectContext(userId, projectId);
    if (userRoot && context.userRoot && context.userRoot !== userRoot || context.kind === 'geo-project' && context.projectId !== projectId) throw new HttpError(403, 'memory_scope_denied', 'The frozen source namespace changed.');
    const sourceScope=projectCreatedAt?await this.overlay.conversationSourceScope(userId,projectId,sessionIds,context.userRoot??context.sessions.userRoot(userId),projectCreatedAt):null;
    if(sourceScope)for(const sessionId of sessionIds){
      const engineSession=`dsh-${sessionId}`;if(sourceScope.engineSessions.includes(engineSession))continue;
      let active=true;try{await context.sessions.readSession(userId,engineSession);}catch(error){if(error?.code==='memory_index_not_found')active=false;else throw error;}
      const retained=await context.sessions.tree(userId,context.sessions.sessionUri(userId,engineSession),{showHidden:true});
      if(active||retained.length)throw new HttpError(409,'memory_source_lineage_unverified','Native source bytes exist without an exact incarnation receipt.');
    }
    const contributions=await this.sourceHistoryContributions(userId,projectId,sessionIds,context.userRoot??context.sessions.userRoot(userId),projectCreatedAt);
    if(contributions.some(item=>item.unverifiedRoot))throw new HttpError(409,'memory_source_lineage_unverified','The native consolidation no longer proves which text came only from this source.');
    const files = await this.rawFiles(userId, { context: this.memoryContexts ? context : null });
    const origins = await this.overlay.originsOf(userId, files.map(file => file.uri));
    const deleted = new Set(sessionIds), affected = [];
    const historical = await this.overlay.sourceRevisions(userId,projectId,sessionIds,context.userRoot ?? context.sessions.userRoot(userId),projectCreatedAt);
    const historyLines = new Map();
    for (const revision of historical) {
      const before = new Set(sourceStatements(revision.uri, revision.before).map(lineFingerprint));
      const brought = sourceStatements(revision.uri, revision.after).filter(line => !before.has(lineFingerprint(line)));
      const prior = historyLines.get(revision.uri) ?? [];
      historyLines.set(revision.uri,[...new Set([...prior,...brought])]);
    }
    for (const [uri, lines] of historyLines) {
      const native = nativeMemoryFile(uri, context.sessions.memoryRoot(userId)) ?? observationFile(uri, context.sessions.memoryRoot(userId));
      if (native) await this.overlay.reject(userId, this.#rejectionType(context, native.type), uri, lines);
      await this.overlay.scrubLines(userId,uri,lines,{sourceDeleted:true});
      affected.push({uri,id:nativeFileId(uri),hash:null,recordIds:[nativeFileId(uri),...lines.map(line=>`${nativeFileId(uri)}_${lineFingerprint(line).slice(0,12)}`)]});
    }
    const historicalPrints=this.sourceDeletion?await this.sourceDeletion.historyFingerprints(userId):new Map([...historyLines].map(([uri,lines])=>[uri,new Set(lines.map(lineFingerprint))]));
    for (const file of files) {
      const prints = new Set();
      const latest=(await this.overlay.revisionsOf(userId,file.uri,{limit:1}))[0];
      if(latest?.actor==='user'&&(!cleanedRevisionId||BigInt(latest.id)<=BigInt(cleanedRevisionId))&&(String(latest.reason).split(' ')[0]==='undo'||String(latest.reason).startsWith('undo:'))) {
        for(const print of historicalPrints.get(file.uri)??[])if(!origins.get(file.uri)?.get(print)?.engineSession)prints.add(print);
      }
      for (const [print, origin] of origins.get(file.uri) ?? []) {
        for (const inherited of originalSources(origin)) {
          if (inherited.projectId !== projectId || projectCreatedAt&&inherited.projectCreatedAt&&inherited.projectCreatedAt!==projectCreatedAt) continue;
          const source = await this.overlay.conversationOf(userId, inherited.engineSession, inherited.archiveUri);
          if (deleted.has(source) || sourceScope?.archiveUris.includes(inherited.archiveUri)) prints.add(print);
        }
      }
      if (!prints.size) continue;
      const removed = [], kept = [];
      for (const line of file.body.split('\n')) {
        const statement = line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '');
        if (prints.has(lineFingerprint(statement))) removed.push(statement); else kept.push(line);
      }
      if (!removed.length) continue;
      // Source deletion removes attributed lines only; preserve every surviving byte as in revision scrubbing.
      const next = kept.join('\n');
      const currentBody = await context.sessions.read(userId,file.uri);
      if (currentBody === null || contentHash(currentBody) !== file.hash) throw new HttpError(409,'memory_source_body_changed','The memory changed while source cleanup was prepared.');
      // Engine reads and overlay undo/export reads must lose the same source text.
      if (sourceStatements(file.uri, next).length) await this.#write(userId, file, next, { actor: 'platform', reason: 'source conversation deleted' });
      else await this.forgetFile(userId, file, { keepText: false, actor: 'platform', reason: 'source conversation deleted' });
      await this.overlay.scrubLines(userId, file.uri, removed,{sourceDeleted:true});
      affected.push({ uri: file.uri, id: nativeFileId(file.uri), hash: file.hash, recordIds: [nativeFileId(file.uri), ...[...prints].map(print => `${nativeFileId(file.uri)}_${print.slice(0, 12)}`)] });
    }
    // The engine's raw archives are a second source copy. Delete only sessions whose overlay provenance matches this project.
    for (const sessionId of sessionIds) {
      const engineSession = `dsh-${sessionId}`;
      const knownProject = await this.overlay.projectOfSession(userId, engineSession, { userRoot: context.userRoot ?? context.sessions.userRoot(userId) });
      if (knownProject === projectId && (!sourceScope||sourceScope.engineSessions.includes(engineSession))) await context.sessions.deleteSession(userId, engineSession);
    }
    const withdrawnSessions = await this.overlay.withdrawConversationSource(userId, projectId, sessionIds, context.userRoot ?? context.sessions.userRoot(userId),projectCreatedAt);
    for (const session of withdrawnSessions) await context.sessions.deleteSession(userId, session);
    // A previous attempt may already have removed the file before maintenance failed.
    // Its source-deletion job must not be declared complete while that cleanup is owed.
    await drainMemorySummaryInvalidations(context.sessions, this.overlay, userId,
      this.memoryContexts ? async uri => (await this.memoryContexts.forUri(userId, uri)).sessions : null);
    this.#touch(userId);
    return affected;
  }

  /**
   * Forget a memory: the file leaves the engine, every line of it goes on the rejection list, and the history keeps the text
   * only when the forget can be undone (`keepText`, the drawer's 「忘记」); a delete keeps none. A profile line is removed
   * from its document.
   * @param {string} userId @param {string} id @param {{ keepText?: boolean, actor?: string }} [options]
   * @returns {Promise<{ removed: boolean, uri: string, hash?: string }>} `hash`: the document's text now, when a line left it
   */
  async remove(userId, id, options = {}) {
    const remove = () => this.#removeOwned(userId, id, options);
    return this.#pairedProfileId(userId, id) ? withNativeMemoryWrite(this.overlay.database, userId, remove, { exclusive: true }) : remove();
  }

  async #removeOwned(userId, id, { keepText = false, actor = "user" } = {}) {
    const { file, line } = await this.#target(userId, id);
    // What else says the same is found first, so that the act the revisions share is named in the first of them.
    const plan = await this.#duplicatesPlan(userId, line ? [removalText(line.raw)] : removalLines(file.body), file);
    const before = await this.#withheldBefore(userId, file.namespaceId ?? null);
    // A forget can be undone, so its first revision names the act that brings the newly withheld copies back with it; a delete keeps no text.
    const act = plan.size || before && keepText ? newAct() : null;
    // What the served reader newly withholds afterwards goes too, with the same forget/delete semantics.
    const withdrawFenced = async () => this.#forgetDuplicates(userId, await this.#fencedPlan(userId, file.namespaceId ?? null, before), { act: act ?? newAct(), keepText, actor });
    if (line) {
      const duplicates = new Set(this.profileNameDedupeEnabled && file.type === 'profile' ? profileNameDuplicateLines(file.body) : []);
      const paired = duplicates.size > 0 && (/^#\s/.test(line.raw.trim()) || duplicates.has(line.raw.trim()) && profileAddressFieldValue(line.raw) === null);
      const title = file.body.split("\n").find(row => /^#\s/.test(row.trim()));
      const raw = file.body.split("\n").filter((row, index) => index !== line.index && (!paired || row !== title && !duplicates.has(row.trim())));
      const next = raw.join("\n");
      await this.#write(userId, file, next, { actor, neutralizeRemovedPath: true, reason: `${keepText ? "forgotten on the memory page" : "deleted on the memory page"}${actSuffix(act)}` });
      // A delete takes the line out of the history too; a forget keeps it for the undo.
      if (!keepText) {
        const rows = paired ? [line.raw, ...duplicates, ...(title ? [title] : [])] : [line.raw];
        const wordings = await Promise.all(rows.map(row => this.#wordingsOf(userId, file.uri, row.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ""))));
        await this.overlay.scrubLines(userId, file.uri, wordings.flat());
      }
      const also = await this.#forgetDuplicates(userId, keepText ? plan : withoutJudged(plan), { act, keepText, actor }) + await withdrawFenced();
      return { removed: true, uri: file.uri, hash: contentHash(next), ...(also ? { alsoForgot: also } : {}) };
    }
    const forgotten = await this.forgetFile(userId, file, { keepText, actor, reason: act ? `${keepText ? "forgotten on the memory page" : "deleted"}${actSuffix(act)}` : "" });
    // A delete takes only what code decided says the same; a forget, which can be undone, also what the judge did (`withoutJudged`).
    const also = await this.#forgetDuplicates(userId, keepText ? plan : withoutJudged(plan), { act, keepText, actor }) + await withdrawFenced();
    return { ...forgotten, ...(also ? { alsoForgot: also } : {}) };
  }

  /** A new typed choice withdraws an older behavioural inference in that scope; explicit choices always win.
   * @param {string} userId @param {import('./nativeMemoryInduction.mjs').Choice[]} choices @param {boolean} explicit */
  async withdrawInferredChoices(userId, choices, explicit) {
    if (!choices.length) return;
    this.#touch(userId);
    for (const file of await this.files(userId)) {
      if (file.type !== 'preferences' || file.namespaceId || !file.body.includes('[Inferred from behaviour;')) continue;
      const inferred = choiceRows(file.body);
      if (!inferred.some(old => choices.some(fresh => old.kind === fresh.kind && normaliseChoice(old.scope) === normaliseChoice(fresh.scope)
        && (explicit || choiceKey(old) !== choiceKey(fresh))))) continue;
      // The protocol keeps one inference per file. Refuse ambiguous multi-choice files rather than remove an unrelated preference.
      if (new Set(inferred.map(choiceKey)).size !== 1) continue;
      const next = file.body.split('\n').filter(line => !choiceRows(line).length && !line.includes('[Inferred from behaviour;')).join('\n');
      if (!removalLines(next).length) await this.forgetFile(userId, file, { keepText: true, actor: 'platform', reason: 'behavioural inference superseded' });
      else await this.#write(userId, file, next, { actor: 'platform', reason: 'behavioural inference superseded' });
    }
  }

  /** Gateway-only entry: evidence is checked against the bound human conversation before this method is called.
   * @param {{id:string}} user @param {{id:string,userId:string}} project
   * @param {{a:string,b:string,distinct:boolean,engineSession:string,confirmation:string,question?:string,hinted?:boolean}} decision */
  async people(user, project, { a, b, distinct, engineSession, confirmation, question = '', hinted = false }) {
    if (!this.personMergeEnabled) throw new HttpError(400, 'memory_payload_invalid', 'People decisions are not enabled.');
    return withNativeMemoryWrite(this.overlay.database, user.id, async () => {
      this.#touch(user.id);
      const context = await this.#projectContext(user.id, project.id);
      if (project.userId !== user.id) throw new HttpError(403, 'memory_scope_denied', 'The conversation owner does not match.');
      if (this.memoryContexts) await this.memoryContexts.assertLive(context);
      for (const uri of [a, b]) {
        const actual = await this.#fileContext(user.id, uri);
        if (actual.namespaceId !== context.namespaceId || nativeMemoryFile(uri, context.sessions.memoryRoot(user.id))?.type !== 'people') {
          throw new HttpError(403, 'memory_scope_denied', 'Both files must belong to this writable people scope.');
        }
      }
      const hidden = await this.overlay.otherProjectUris(user.id, project.id, 10000, { memoryRoot: context.sessions.memoryRoot(user.id), peopleAcrossProjects: false });
      if ([a, b].some(uri => hidden.includes(uri))) throw new HttpError(403, 'memory_scope_denied', 'Another project’s memory is not writable here.');
      const files = await this.files(user.id, { context: this.memoryContexts ? context : null });
      const pending = distinct ? null : (await this.overlay.personMerges(user.id)).find(row => row.keepUri === a && row.mergeUri === b && row.state === 'pending');
      const keep = files.find(file => file.uri === a), merge = files.find(file => file.uri === b) ?? pending?.snapshot?.merge;
      if (!keep || !merge || a === b || keep.sensitive || merge.sensitive) throw new HttpError(400, 'memory_payload_invalid', 'Choose two available, different people files.');
      if (personProjectScope(keep.projectId) !== personProjectScope(merge.projectId)) throw new HttpError(403, 'memory_scope_denied', 'People files in different project scopes cannot be combined.');
      const labels = [personLabel(a, keep.body), personLabel(b, merge.body)];
      const ambiguous = labels[0] === labels[1] || files.some(file => file.type === 'people' && !file.sensitive && file.uri !== a && file.uri !== b
        && personProjectScope(file.projectId) === personProjectScope(keep.projectId) && labels.includes(personLabel(file.uri, file.body)));
      const [left, right] = ambiguous ? [a, b].map((uri, index) => `${labels[index]}（${uri.split('/').at(-1)}）`) : labels;
      const refusal = personConsentRefusal(left, right, distinct, confirmation, question, hinted);
      if (refusal) throw new HttpError(400, 'memory_payload_invalid', refusal);
      if (distinct) return this.personEdges.set(user.id, personPairId(a, b), true);
      const origins = await this.overlay.originsOf(user.id, [a, b]);
      /** @param {{uri:string,body:string,projectId?:string|null,sensitive?:boolean}} file @returns {import('./nativeMemoryPeople.mjs').PersonBefore} */
      const snapshot = file => ({ uri: file.uri, body: file.body, projectId: file.projectId ?? null, sensitive: file.sensitive === true, origins: [...(origins.get(file.uri) ?? [])] });
      await this.personEdges.set(user.id, personPairId(a, b), false);
      const result = await mergePeopleFiles({ userId: user.id, overlay: this.overlay, context, keep: snapshot(keep), merge: snapshot(merge), engineSession });
      this.#touch(user.id);
      return result;
    }, { exclusive: true });
  }

  /** Redirect only writes to an exact path retired by a human-confirmed tool operation.
   * @param {string} userId @param {import('./nativeMemoryPeopleStore.mjs').PeopleContext} context @param {string[]} uris */
  async redirectPeople(userId, context, uris) {
    if (!this.personMergeEnabled) return;
    await redirectPeopleWrites({ userId, overlay: this.overlay, context, uris });
    this.#touch(userId);
  }

  /** Confirmed aliases only; neither fuzzy hints nor a shared diagnosis confer removal authority.
   * @param {string} userId @param {{uri:string,body:string,type:string,namespaceId?:string|null}} file @param {string[]} lines */
  async #aliasRemovalLines(userId, file, lines) {
    if (!this.personAliasHintEnabled || file.type !== 'people') return lines;
    const peers = (await this.files(userId)).filter(candidate => candidate.type === 'people'
      && (candidate.namespaceId ?? null) === (file.namespaceId ?? null));
    const names = aliasesFor(peers, file);
    return [...new Set(lines.flatMap(line => aliasVariants(line, names)))];
  }

  /** Remove exactly the judged lines through the same revision/rejection/history path as the tool. */
  async forgetLines(userId, file, lines, { act = null, engineSession = null, sweep = true } = {}) {
    const prints = new Set(lines.map(removalText).map(lineFingerprint));
    if (this.profileNameDedupeEnabled && file.type === 'profile') {
      const duplicates = profileNameDuplicateLines(file.body), title = file.body.split('\n').find(row => /^#\s/.test(row.trim()));
      if (title && prints.has(lineFingerprint(removalText(title))) || duplicates.some(row => profileAddressFieldValue(row) === null && prints.has(lineFingerprint(removalText(row))))) {
        for (const row of [...duplicates, ...(title ? [title] : [])]) prints.add(lineFingerprint(removalText(row)));
      }
    }
    const removed = removalLines(file.body).filter(text => prints.has(lineFingerprint(text)));
    if (!removed.length) return 0;
    const sweeping = sweep && this.forgetTargetsEnabled && this.overlay.deferredSummaryRebuildEnabled === true && this.history;
    const aliasPlan = sweep && !sweeping && this.personAliasHintEnabled && file.type === 'people' ? await this.#duplicatesPlan(userId, removed, file) : new Map();
    if (!act && (aliasPlan.size || sweeping)) act = newAct();
    // The safety pass compares statements with their subjects and sections. A later generic
    // line-only sweep must not erase the same words about a different person.
    const scopedSafety = !file.namespaceId && (file.type === 'safety_notes'
      || ['people', 'profile'].includes(file.type) && this.sessions.memoryTypes?.includes('safety_notes'));
    const memorySweep = sweeping && act ? { act, removed: removed.map(lineFingerprint),
      files: await this.#sweepInventory(userId, file.namespaceId ?? null, removed, scopedSafety) } : null;
    const before = memorySweep ? await this.#withheldBefore(userId, file.namespaceId ?? null) : null;
    const next = file.body.split('\n').filter(line => !prints.has(lineFingerprint(removalText(line)))).join('\n');
    if (!removalLines(next).length) await this.forgetFile(userId, file, { keepText: true, actor: 'conversation', reason: `${engineSession ? 'forgotten in a conversation' : 'forgotten by conversation request'}${actSuffix(act)}`, engineSession, memorySweep });
    else await this.#write(userId, file, next, { actor: 'conversation', reason: `${engineSession ? 'forgotten in a conversation' : 'forgotten by conversation request'}${actSuffix(act)}`, neutralizeRemovedPath: true, engineSession, memorySweep });
    if (aliasPlan.size) await this.#forgetDuplicates(userId, aliasPlan, { act, keepText: true, actor: 'conversation' });
    if (memorySweep) await this.#exactSweep(userId, await this.#fileContext(userId, file.uri), removed, memorySweep.act, scopedSafety);
    if (memorySweep) await this.#forgetDuplicates(userId, await this.#fencedPlan(userId, file.namespaceId ?? null, before), { act: memorySweep.act, keepText: true, actor: 'conversation' });
    return removed.length;
  }

  /** An unstored fact can still be withdrawn. The synthetic URI has no engine file, only undoable removal authority. */
  async recordForgetIntent(userId, context, archiveUri, lines, { act = null, engineSession = null,
    request = /** @type {import('./memoryHistoryPersistence.mjs').StatementForget|null} */ (null) } = {}) {
    lines = [...new Map(lines.map(text => removalText(text).replace(/\s+/g, ' ')).filter(text => normalisedStatement(text))
      .map(text => [lineFingerprint(text), text])).values()];
    if (!lines.length) throw new HttpError(400, 'memory_payload_invalid', 'statement must contain text after formatting is removed.');
    const sweeping = this.forgetTargetsEnabled && this.overlay.deferredSummaryRebuildEnabled === true && this.history;
    const uri = `${context.sessions.memoryRoot(userId)}/notes/forget-${contentHash(JSON.stringify([archiveUri, lines])).slice(0, 24)}.md`;
    if ((request ? request.memory_sweep : sweeping) && !act) {
      const previous = (await this.overlay.revisionsOf?.(userId, uri, {limit:1}))?.[0];
      const existing = previous && !previous.undoneAt ? actOf(previous.reason) : null;
      act = existing ?? request?.memory_sweep?.act ?? newAct();
    }
    const memorySweep = request ? request.memory_sweep && { ...request.memory_sweep, act }
      : sweeping && act ? { act, removed: lines.map(lineFingerprint), files: await this.#sweepInventory(userId, context.kind === 'geo-project' ? context.namespaceId : null, lines) } : null;
    const actual = await this.#fileContext(userId, uri);
    const activate = async () => {
      if (request && !await this.history.ledger.executeStatementForget(request)) throw new Error('Statement forget claim lost.');
      const fresh = await this.overlay.claimForgetIntent(userId, this.#rejectionType(actual, 'notes'), uri, lines, request?.requested_at);
      if (fresh.length) await this.overlay.addRevision({ userId, uri, memoryType: 'notes', change: 'deleted', actor: 'conversation',
        reason: `${engineSession ? 'forgotten in a conversation' : 'forgotten by conversation request'}${actSuffix(act)}`, before: fresh.join('\n'), after: null, archiveUri, engineSession });
    };
    let pending = false;
    if (this.history) pending = (await this.history.rejectRemoved(actual, { uri, type: 'notes' }, lines, this.rejectionJudge,
      { archiveUri, activate, allowDeferred: this.forgetTargetsEnabled, memorySweep, requestedAt: request?.requested_at })) === true;
    else await this.overlay.database.transaction(client => this.overlay.database.withTransactionClient(client, activate));
    this.#touch(userId);
    if (memorySweep && !request) await this.#exactSweep(userId, actual, lines, memorySweep.act);
    return pending;
  }

  /** @param {import('./memoryHistoryPersistence.mjs').StatementForget} request */
  async executeStatementForget(request) {
    const userId = request.user_id;
    await withNativeMemoryWrite(this.overlay.database, userId, async () => {
      const context = await this.#fileContext(userId, `${request.user_root}/memories/notes/forget.md`);
      if (context.kind !== 'owned' || context.ownerCreatedAt !== request.owner_created_at || context.namespaceId !== request.namespace_id)
        throw new Error('Statement forget scope changed.');
      await this.recordForgetIntent(userId, context, null, [request.statement], { request });
    }, { exclusive: true });
  }

  /** @param {string} userId @param {string} requestId */
  async statementForgetStatus(userId, requestId) {
    return this.history?.ledger.statementForgetStatus(userId, requestId) ?? null;
  }

  /** @param {string} userId */
  async pendingStatementTexts(userId) {
    return this.history && this.memoryContexts ? this.history.ledger.pendingStatements(await this.#ownedContext(userId)) : [];
  }

  /** Freeze addresses and hashes, never text, before the withdrawal. A delayed search cannot delete later writes.
   * @param {string} userId @param {string|null} namespaceId @param {string[]} removed */
  async #sweepInventory(userId, namespaceId, removed, skipSafety = false) {
    const prints = new Set(removed.filter(text => containsRemoved(text, text)).map(exactRemovalStatement).map(lineFingerprint));
    return (await this.rawFiles(userId)).filter(file => (file.namespaceId ?? null) === namespaceId && !(skipSafety && file.type === 'safety_notes'))
      .map(file => ({uri:file.uri,hash:file.hash,afterExactHash:contentHash(file.body.split('\n')
        .filter(line => !prints.has(lineFingerprint(exactRemovalStatement(line)))).join('\n'))}));
  }

  /** Literal equality only: a longer safety statement containing these words is not the same fact.
   * @param {string} userId @param {{namespaceId?:string,kind?:string}} context @param {string[]} removed @param {string} act
   * @param {boolean} [skipSafety] @param {import('./memoryHistoryPersistence.mjs').MemorySweep['files']} [inventory] */
  async #exactSweep(userId, context, removed, act, skipSafety = false, inventory = undefined) {
    const prints = new Set(removed.filter(text => containsRemoved(text, text)).map(exactRemovalStatement).map(lineFingerprint));
    const namespace = context.kind === 'geo-project' ? context.namespaceId : null;
    for (const file of await this.rawFiles(userId)) {
      if ((file.namespaceId ?? null) !== namespace || skipSafety && file.type === 'safety_notes') continue;
      if (inventory && !inventory.some(entry => entry.uri === file.uri && entry.hash === file.hash)) continue;
      const lines = removalLines(file.body).filter(text => prints.has(lineFingerprint(exactRemovalStatement(text))));
      if (lines.length) await this.forgetLines(userId, file, lines, { act, sweep: false });
    }
  }

  /** Existing deferred loop owns discovery/retry. Candidate hashes freeze at most eight lines per withdrawal;
   * no source edge, keyword inference or model call in the forget reply.
   * @param {import('./memoryHistoryPersistence.mjs').ForgetScan} scan */
  async sweepForgottenMemory(scan) {
    if (!this.history || !this.forgetTargetsEnabled || this.overlay.deferredSummaryRebuildEnabled !== true) throw new Error('Memory sweep disabled.');
    const ledger = this.history.ledger;
    const sweep = scan.memory_sweep;
    if (!sweep || !await ledger.saveMemorySweep(scan, sweep)) return;
    const context = await this.#fileContext(scan.owner_id, `${scan.user_root}/memories/notes/forget.md`);
    const authority = (await this.overlay.removals(scan.owner_id, context.kind === 'geo-project' ? context.namespaceId : null))
      .filter(row => sweep.removed.includes(row.fingerprint) && row.text);
    if (sweep.exact) {
      await withNativeMemoryWrite(this.overlay.database, scan.owner_id, async () => {
        if (!await ledger.saveMemorySweep(scan, sweep)) return;
        await this.#exactSweep(scan.owner_id, context, authority.map(row => row.text), sweep.act, false, sweep.files);
        sweep.exact = false;
        await ledger.saveMemorySweep(scan, sweep);
      }, { exclusive: true });
    }
    if (!sweep.candidates) {
      const hits = await context.sessions.find(scan.owner_id, authority.map(row => row.text).join('\n'),
        { target: context.sessions.memoryRoot(scan.owner_id), limit: 8 });
      const uris = new Set(hits.map(hit => hit.uri));
      const files = (await this.rawFiles(scan.owner_id)).filter(file => uris.has(file.uri)
        && sweep.files?.some(original => original.uri === file.uri && (original.hash === file.hash || original.afterExactHash === file.hash))
        && (file.namespaceId ?? null) === (context.kind === 'geo-project' ? context.namespaceId : null));
      sweep.candidates = files.flatMap(file => removalLines(file.body).map(text => ({ uri: file.uri,
        fingerprint: lineFingerprint(text), hash: file.hash,
        score: Math.max(0, ...authority.map(row => similarity(text, row.text))) })))
        .sort((left, right) => right.score - left.score).slice(0, 8)
        .map(({uri,fingerprint,hash}) => ({uri,fingerprint,hash}));
      if (!await ledger.saveMemorySweep(scan, sweep)) return;
    }
    const files = await this.rawFiles(scan.owner_id);
    const candidates = sweep.candidates.flatMap(candidate => {
      const file = files.find(entry => entry.uri === candidate.uri && entry.hash === candidate.hash);
      const text = file && removalLines(file.body).find(line => lineFingerprint(line) === candidate.fingerprint);
      return file && text ? [{file,text}] : [];
    });
    if (candidates.length && authority.length) {
      if (!this.rejectionJudge) throw new Error('Memory judge unavailable.');
      const verdict = await this.rejectionJudge.same({ userId: scan.owner_id, requireAvailable: true,
        candidates: candidates.map(candidate => ({text:candidate.text,removed:authority})), said: [] });
      if (!(verdict?.same instanceof Map)) throw new Error('Invalid memory judgement.');
      // Group lines before writing: one accepted line must not invalidate a neighbour's before-image.
      /** @type {Map<string,string[]>} */
      const plan = new Map();
      candidates.forEach((candidate, index) => {
        if (authority.some(row => row.fingerprint === verdict.same.get(index)))
          plan.set(candidate.file.uri, [...(plan.get(candidate.file.uri) ?? []), candidate.text]);
      });
      await withNativeMemoryWrite(this.overlay.database, scan.owner_id, async () => {
        if (!await ledger.saveMemorySweep(scan, sweep)) return;
        for (const [uri, lines] of plan) {
          const file = files.find(entry => entry.uri === uri);
          await this.forgetLines(scan.owner_id, file, lines, {act:sweep.act,sweep:false});
        }
      }, {exclusive:true});
    }
    await ledger.saveMemorySweep(scan, {...sweep,done:true});
  }

  /** The withdrawal and its acknowledgement can themselves repeat part of the withdrawn fact. Undo lifts their existing rejection fence too. */
  async fenceForgetRequest(userId, context, archiveUri, request) {
    if (!this.history || !request.requestMessage) return;
    const prints = new Set([...request.intents, ...request.candidates.map(candidate => candidate.text)].map(lineFingerprint));
    const removals = (await this.overlay.removals(userId, context.kind === 'geo-project' ? context.namespaceId : null))
      .filter(row => prints.has(row.fingerprint));
    await this.history.rejectRequestExchange(context, archiveUri, request.requestMessage, removals);
  }

  /**
   * The statements of the account's other memories that say what the removed ones said (`nativeMemoryForgetEverywhere.mjs`). A failure to
   * find them is no failure of the forget: nothing else goes, and it is said.
   * Only the memories of the forgotten one's own namespace are read: forgetting in the account's memory never reaches a shared GEO
   * project's (which its members share), and forgetting in a project's never reaches the account's.
   * @param {string} userId @param {readonly string[]} removed @param {{ namespaceId?: string | null, uri?:string, body?:string, type?:string }} origin the forgotten file
   * @returns {Promise<Map<string, string[]>>} by file URI
   */
  async #duplicatesPlan(userId, removed, origin) {
    try {
      const removedPrints = new Set(removed.map(lineFingerprint));
      const inventory = (await this.rawFiles(userId)).filter(file => (file.namespaceId ?? null) === (origin?.namespaceId ?? null));
      const aliasScope = this.personAliasHintEnabled && origin.type === 'people' && origin.uri && origin.body
        ? aliasesFor(inventory.filter(file => file.type === 'people'), { uri: origin.uri, body: origin.body }) : null;
      const files = inventory.map(file => {
        const samePerson = aliasScope === null || file.type !== 'people' || file.uri === origin.uri
          || aliasScope.includes(personLabel(file.uri, file.body));
        return { uri: file.uri, type: file.type, statements: statements(file.body).filter(line => {
          const print = lineFingerprint(line);
          // Exact copies share the withdrawal everywhere; only confirmed aliases authorize semantic/name variants.
          return (samePerson || removedPrints.has(print)) && (file.uri !== origin.uri || !removedPrints.has(print));
        }) };
      });
      const plan = await duplicatesOf({ files, removed, judge: this.rejectionJudge, userId });
      if (aliasScope) {
        const names = aliasScope;
        if (names.length) {
          const variants = new Set(removed.flatMap(line => aliasVariants(line, names)).map(normalisedStatement));
          for (const file of inventory) {
            if (file.uri === origin.uri || file.type !== 'people' || !names.includes(personLabel(file.uri, file.body))) continue;
            const matched = statements(file.body).filter(line => variants.has(normalisedStatement(line)));
            if (matched.length) plan.set(file.uri, [...new Set([...(plan.get(file.uri) ?? []), ...matched])]);
          }
        }
      }
      return plan;
    } catch (error) {
      this.report(`native memory forget duplicates: ${String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? error).slice(0, 120)}`);
      return new Map();
    }
  }

  /**
   * Take the planned statements out of the files that hold them, as revisions of the act the forget began (their words go on the
   * rejection list under their own type, and a restore of any one of them brings them all back, `#restoreAct`). A file that would be left
   * with no statement is forgotten whole.
   * @param {string} userId @param {Map<string, string[]>} plan @param {{ act: string | null, keepText: boolean, actor: string }} how
   * @returns {Promise<number>} statements taken out
   */
  async #forgetDuplicates(userId, plan, { act, keepText, actor }) {
    if (!plan.size || !act) return 0;
    let taken = 0;
    for (const [uri, lines] of plan) {
      try {
        const file = (await this.rawFiles(userId)).find((candidate) => candidate.uri === uri);
        if (!file) continue;
        const prints = new Set(lines.map(lineFingerprint));
        const kept = [];
        /** @type {string[]} */
        const removedHere = [];
        for (const raw of file.body.split("\n")) {
          const text = raw.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "");
          if (text && !isLabelLine(raw) && !/^#{1,6}\s/.test(raw.trim()) && prints.has(lineFingerprint(text))) { removedHere.push(text); continue; }
          kept.push(raw);
        }
        if (!removedHere.length) continue;
        const next = kept.join("\n");
        const reason = `forgotten on the memory page, the same as another line${actSuffix(act)}`;
        if (!statements(next).length) {
          await this.forgetFile(userId, file, { keepText, actor, reason: keepText ? reason : `deleted${actSuffix(act)}` });
        } else {
          await this.#write(userId, file, next, { actor, reason: keepText ? reason : `deleted on the memory page${actSuffix(act)}` });
          if (!keepText) await this.overlay.scrubLines(userId, file.uri, removedHere);
        }
        // Whoever forgot them, what was removed stays removed: a conversation's forget rejects as the person's own does.
        await this.overlay.reject(userId, this.#rejectionType(await this.#fileContext(userId, file.uri), file.type), file.uri, removedHere);
        taken += removedHere.length;
      } catch (error) {
        // Duplicate discovery is advisory; an already-started destructive write is not.
        if ((await this.overlay.pendingSummaryInvalidations(userId)).length) throw error;
        this.report(`native memory forget duplicates: ${String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? error).slice(0, 120)}`);
      }
    }
    recordForgetDuplicates("removed", taken);
    return taken;
  }

  /**
   * A line and the wordings it had before the person's own edits made it what it is: an edit that took out exactly one line
   * and put exactly one in its place is one line changing, so deleting the line deletes its earlier wordings from the history
   * too. Nothing looser is guessed — whether two lines say the same thing is language.
   * @param {string} userId @param {string} uri @param {string} text
   */
  async #wordingsOf(userId, uri, text) {
    const wordings = [text];
    const prints = new Set([lineFingerprint(text)]);
    for (const revision of await this.overlay.revisionsOf(userId, uri, { limit: 200 })) {
      if (this.profileNameDedupeEnabled && uri.endsWith('/memories/profile.md') && /^#\s/.test(text)) {
        const name = lineFingerprint(removalText(text));
        for (const body of [revision.before, revision.after]) for (const raw of String(body ?? '').split('\n')) {
          const value = profileAddressFieldValue(raw) ?? profileNameFieldValue(raw);
          if (value && lineFingerprint(value) === name) wordings.push(removalText(raw));
        }
      }
      if (revision.actor !== "user" || revision.change !== "updated" || revision.before === null || revision.after === null) continue;
      const before = statements(revision.before);
      const after = statements(revision.after);
      const kept = new Set(after.map(lineFingerprint));
      const had = new Set(before.map(lineFingerprint));
      const removed = before.filter((candidate) => !kept.has(lineFingerprint(candidate)));
      const added = after.filter((candidate) => !had.has(lineFingerprint(candidate)));
      if (removed.length === 1 && added.length === 1 && prints.has(lineFingerprint(added[0]))) {
        wordings.push(removed[0]);
        prints.add(lineFingerprint(removed[0]));
      }
    }
    return wordings;
  }

  /** @param {string} userId @param {any} file @param {{ keepText?: boolean, actor?: string, reason?: string, reject?: boolean, engineSession?: string | null, memorySweep?: import('./memoryHistoryPersistence.mjs').MemorySweep|null }} [options] */
  async forgetFile(userId,file,options={}) {
    return withNativeMemoryWrite(this.overlay.database,userId,async()=>{
      const context=await this.#fileContext(userId,file.uri);
      const current=await context.sessions.read(userId,file.uri);
      if(current!==null && contentHash(current)!==file.hash)throw new HttpError(409,'memory_source_body_changed','The memory changed before it was removed.');
      return this.#forgetFileOwned(userId,file,options);
    });
  }
  async #forgetFileOwned(userId, file, { keepText = false, actor = "user", reason = "", reject = true, engineSession = null, memorySweep = /** @type {import('./memoryHistoryPersistence.mjs').MemorySweep|null} */ (null) } = {}) {
    const context = await this.#fileContext(userId, file.uri);
    this.#touch(userId);
    const oldOrigins = (await this.overlay.originsOf(userId,[file.uri])).get(file.uri) ?? new Map();
    const names = [...new Set([titleOf(file.type, file.uri, file.body), ...memoryNameVariants(file.uri)])].filter(name => hardTokens(name).length);
    const removedLines = await this.#aliasRemovalLines(userId, file, [...new Set([...removalLines(file.body), ...names])]);
    const activate = async () => { await this.overlay.reject(userId, this.#rejectionType(context, file.type), file.uri, removedLines); };
    if (reason !== 'legacy safety source withdrawn') await this.#withdrawSafetyCopies(userId, file, null, actor);
    if (reject && this.history && actor !== "platform") await this.history.rejectRemoved(context,file,
      [...new Map([...statements(file.body).map(removalText), ...names].map(text => [lineFingerprint(text), text])).values()],this.rejectionJudge, { activate, memorySweep, allowDeferred: Boolean(memorySweep || actOf(reason) && this.overlay.deferredSummaryRebuildEnabled === true) });
    else if (reject) await activate();
    if (reject) await this.history?.retireWriteSessions(context,oldOrigins,statements(file.body));
    const removed = await this.#engine(() => withMemorySummaryInvalidation(context.sessions, this.overlay, userId, file.uri, () => context.sessions.remove(userId, file.uri)));
    await this.overlay.addRevision({ userId, uri: file.uri, memoryType: file.type, change: "deleted", actor: /** @type {any} */ (actor),
      reason: reason || (keepText ? "forgotten on the memory page" : "deleted"), before: keepText ? file.body : null, after: null, engineSession, projectId: file.projectId,...await this.#bodySource(userId,file),
      ...(keepText ? { forgottenOrigins: forgottenOrigins(file, oldOrigins) } : {}) });
    if (!keepText) await this.overlay.forgetText(userId, file.uri);
    await this.overlay.removeFile(userId, file.uri);
    await this.history?.drainDeletes(userId);
    this.#touch(userId);
    return { removed, uri: file.uri };
  }

  /**
   * The conversation's `forget` tool, through the memory gateway (`memoryTool.forget`): the same forget as the page's, by URI,
   * with its undo — what the person asked a conversation to forget they can bring back from the page.
   * @param {any} user @param {any} project @param {string | null} uri @param {{ context?: any,lines?:string[],statement?:string,engineSession?:string|null,deferStatement?:boolean }} [options]
   */
  async forget(user, project, uri, { context = null, engineSession = null, lines, statement, deferStatement = false } = {}) {
    const targeted = lines !== undefined || statement !== undefined;
    const invalid = message => new HttpError(400, 'memory_payload_invalid', message);
    if (targeted && !this.forgetTargetsEnabled) throw invalid('lines and statement require targeted forgetting to be enabled.');
    if (lines !== undefined && (!uri || !Array.isArray(lines) || lines.length > 100
      || lines.some(line => typeof line !== 'string' || !line.trim() || /[\r\n]/.test(line) || line.length > 6000))) throw invalid('lines requires uri and an array of at most 100 non-empty complete lines, each at most 6000 characters without line breaks.');
    if (statement !== undefined && (uri || lines !== undefined || typeof statement !== 'string' || !statement.trim() || statement.length > 6000)) throw invalid('statement must be 1 to 6000 characters and cannot be combined with uri or lines.');
    if (!uri && statement === undefined) throw invalid('uri or statement is required.');
    const actual = uri ? await this.#fileContext(String(user.id), uri) : await this.#projectContext(String(user.id), project?.id);
    if (context) {
      if (!this.memoryContexts || context.ownerId !== user.id || project?.userId !== user.id || context.projectId !== project.id) {
        throw new HttpError(403, 'memory_scope_denied', 'The conversation memory context does not match.');
      }
      await this.memoryContexts.assertLive(context);
      if (actual.namespaceId !== context.namespaceId) throw new HttpError(403, 'memory_scope_denied', 'The file is outside this conversation.');
    } else if (this.memoryContexts) {
      const selected = await this.#projectContext(String(user.id), project?.id);
      if (selected.namespaceId !== actual.namespaceId) throw new HttpError(403, 'memory_scope_denied', 'The file is outside this conversation.');
    }
    const heldResult = targeted ? await withNativeMemoryWrite(this.overlay.database, String(user.id), () =>
      this.#forgetHeldLines(String(user.id), actual, uri, lines ?? [removalText(statement).replace(/\s+/g, ' ')], engineSession)) : { lines: [], historyScanPending: false };
    const heldLines = heldResult.lines;
    const heldScan = heldResult.historyScanPending ? { historyScanPending: true } : {};
    if (!uri) {
      if (heldLines.length) return { removed: true, removedLines: heldLines.length, historyRejected: true, ...heldScan };
      if (!this.history) throw new HttpError(503, 'memory_engine_unavailable', 'History rejection is unavailable.');
      if (deferStatement) {
        const text = removalText(statement).replace(/\s+/g, ' ');
        if (!normalisedStatement(text)) throw invalid('statement must contain text after formatting is removed.');
        const sweep = this.overlay.deferredSummaryRebuildEnabled === true ? {
          act: newAct(), removed: [lineFingerprint(text)], exact: true, files: await this.#sweepInventory(String(user.id), null, [text]),
        } : null;
        const requestId = await this.history.ledger.requestStatementForget(actual, text, sweep);
        if (!requestId) throw new HttpError(403, 'memory_scope_denied', 'The account has changed.');
        return { removed: false, historyRejected: true, historyScanPending: true, forgetStatus: 'requested', requestId };
      }
      const historyScanPending = await withNativeMemoryWrite(this.overlay.database, String(user.id), () =>
        this.recordForgetIntent(String(user.id), actual, null, [removalText(statement).replace(/\s+/g, ' ')], { engineSession }));
      return { removed: false, historyRejected: true, ...(historyScanPending ? { historyScanPending: true } : {}) };
    }
    const files = await this.files(String(user.id), { context: this.memoryContexts ? actual : null, uris: [uri] });
    const file = files.find((candidate) => candidate.uri === uri);
    if (!file) return { removed: heldLines.length > 0, ...(heldLines.length ? { removedLines: heldLines.length } : {}), ...heldScan };
    if (lines?.length) {
      const availableLines = removalLines(file.body);
      const available = new Set([...availableLines, ...heldLines].map(lineFingerprint));
      const missingLines = lines.filter(line => !available.has(lineFingerprint(removalText(line))));
      if (missingLines.length) return { removed: false, missingLines, availableLines };
      const liveRemoved = await withMemorySummaryBatch(this.overlay, String(user.id), () =>
        this.forgetLines(String(user.id), file, lines, { engineSession }));
      const removedLines = heldLines.length + liveRemoved;
      return { removed: removedLines > 0, removedLines, ...heldScan, ...(this.history && this.overlay.deferredSummaryRebuildEnabled === true ? {historyScanPending:true} : {}), fileRemoved: liveRemoved === availableLines.length };
    }
    const plan = await this.#duplicatesPlan(String(user.id), statements(file.body), file);
    const before = await this.#withheldBefore(String(user.id), file.namespaceId ?? null);
    const act = plan.size || before ? newAct() : null;
    await this.forgetFile(String(user.id), file, { keepText: true, actor: "conversation", reason: `forgotten in a conversation${actSuffix(act)}`, engineSession });
    await this.#forgetDuplicates(String(user.id), plan, { act, keepText: true, actor: "conversation" });
    await this.#forgetDuplicates(String(user.id), await this.#fencedPlan(String(user.id), file.namespaceId ?? null, before), { act, keepText: true, actor: "conversation" });
    return { removed: true };
  }

  /** Whether a forget also takes out of the engine what the served reader withholds after it (`#fencedPlan`): the same switches
   * as the deferred sweep, under which the served reader fences withdrawn lines. */
  #withdrawsFenced() {
    return Boolean(this.forgetTargetsEnabled && this.overlay.deferredSummaryRebuildEnabled === true && this.history);
  }

  /**
   * What the served reader (`files()` → `fenceWithdrawnMemoryBody`) withholds of the namespace's memories, by file: the lines that are
   * still stored but no longer shown. Safety notes keep their own subject-aware withdrawal and are not read here.
   * @param {string} userId @param {string|null} namespaceId @returns {Promise<Map<string, string[]>>} by file URI
   */
  async #withheld(userId, namespaceId) {
    /** @type {Map<string, string[]>} */
    const held = new Map();
    for (const file of await this.rawFiles(userId)) {
      if ((file.namespaceId ?? null) !== namespaceId || file.type === 'safety_notes') continue;
      const served = await fenceWithdrawnMemoryBody(this.overlay, userId, file.uri, file.body, file.namespaceId);
      const visible = new Set(statements(served ?? '').map(lineFingerprint));
      const lines = statements(file.body).filter(line => !visible.has(lineFingerprint(line)));
      if (lines.length) held.set(file.uri, lines);
    }
    return held;
  }

  /**
   * The lines a forget newly withholds in other memories (withheld now, not before it). They are taken out of the engine too, as
   * revisions of the forget's act (an undo brings them back), so no copy survives in an engine file, its vectors or the overlay body
   * that only the fence hides — a later forget of such a file would otherwise answer "not found" while its words stay stored. The
   * served reader decides; this adds no matching rule or model call. What an older forget left withheld is not attributed to this one.
   * @param {string} userId @param {string|null} namespaceId @param {Map<string, string[]> | null} before `#withheld` before the forget
   * @returns {Promise<Map<string, string[]>>} by file URI
   */
  async #fencedPlan(userId, namespaceId, before) {
    if (!before) return new Map();
    try {
      /** @type {Map<string, string[]>} */
      const plan = new Map();
      for (const [uri, lines] of await this.#withheld(userId, namespaceId)) {
        const earlier = new Set((before.get(uri) ?? []).map(lineFingerprint));
        const fresh = lines.filter(line => !earlier.has(lineFingerprint(line)));
        if (fresh.length) plan.set(uri, fresh);
      }
      return plan;
    } catch (error) {
      // The forget itself has landed and the fence still hides these lines; a failed cleanup is reported, never a failed forget.
      this.report(`native memory forget fenced copies: ${String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? error).slice(0, 120)}`);
      return new Map();
    }
  }

  /** `#withheld` before a forget when the forget will clean what it newly fences, else null. A failed read only skips the cleanup.
   * @param {string} userId @param {string|null} namespaceId */
  async #withheldBefore(userId, namespaceId) {
    if (!this.#withdrawsFenced()) return null;
    try { return await this.#withheld(userId, namespaceId); }
    catch (error) {
      this.report(`native memory forget fenced copies: ${String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? error).slice(0, 120)}`);
      return null;
    }
  }

  /**
   * Undo the last change to a memory (`POST /api/memory/records/:id/undo`): an engine's addition is removed and its lines
   * rejected; an update goes back to what the file said before it (the lines it added rejected); a forget is restored.
   * The restored file of a forget is written as a new file: the engine's own fields (its type) are not restored with it,
   * and the engine's later extraction writes beside it rather than into it — what a restore can give back is the text.
   * @param {string} userId @param {string} id @param {{ expectedVersion?: number }} options
   */
  async undo(userId,id,options={}) { return withNativeMemoryWrite(this.overlay.database,userId,()=>this.#undoOwned(userId,id,options), { exclusive: this.personMergeEnabled }); }
  async #undoOwned(userId, id, { expectedVersion = 0 } = {}) {
    this.#touch(userId);
    if (!NATIVE_RECORD_ID.test(String(id))) throw new HttpError(404, "memory_not_found", "Memory not found.");
    const fileId = String(id).slice(0, 27);
    const files = await this.files(userId);
    const live = files.find((candidate) => nativeFileId(candidate.uri) === fileId) ?? null;
    if (live && expectedVersion > 0 && versionOfHash(live.hash) !== expectedVersion) {
      throw new HttpError(409, "memory_conflict", "This memory changed since it was read.");
    }
    const uri = live?.uri ?? (await this.#uriOfId(userId, fileId));
    if (!uri) throw new HttpError(404, "memory_not_found", "Memory not found.");
    const context = await this.#fileContext(userId, uri);
    const last = (await this.overlay.revisionsOf(userId, uri, { limit: 20 })).find((revision) => !revision.undoneAt);
    if (!last) throw new HttpError(409, "memory_conflict", "There is no change of this memory to undo.");
    if(last.sourceDeletedText||String(last.reason).includes('[source-deleted]'))throw new HttpError(409,'memory_source_deleted','The source for this memory version was deleted.');
    const personMerge = (await this.overlay.personMerges?.(userId) ?? []).find(row => row.keepUri === uri
      && (row.revisionId === last.id || last.reason === 'undo' && row.snapshot?.after === live?.body));
    if (personMerge) {
      await undoPeopleMerge({ userId, overlay: this.overlay, context, operation: personMerge });
      this.#touch(userId);
      return { undone: 'restored', record: await this.getRecord(userId, nativeFileId(uri)).catch(() => null), restored: [nativeFileId(personMerge.mergeUri)] };
    }
    const memoryType = last.memoryType;
    const rejectionType = this.#rejectionType(context, memoryType);
    const projectId = context.kind === 'geo-project' ? context.projectId : last.projectId;
    if (last.change === "deleted") {
      if (last.before === null) throw new HttpError(409, "memory_conflict", "A deleted memory keeps no text to restore.");
      if (!live && expectedVersion > 0 && versionOfHash(contentHash(String(last.before))) !== expectedVersion) {
        throw new HttpError(409, 'memory_conflict', 'This forgotten memory changed since it was read.');
      }
      await this.#restoreText(userId, { uri, text: String(last.before), memoryType, projectId, revisionId: last.id, reason: "undo" });
      // A file forgotten with the lines elsewhere that said the same brings them back too.
      const act = actOf(last.reason);
      if (act) await this.#restoreAct(userId, act, last.id);
      return { undone: "restored", record: await this.getRecord(userId, nativeFileId(uri)).catch(() => null), restored: [] };
    }
    if (!live) throw new HttpError(404, "memory_not_found", "Memory not found.");
    if (last.change === "added" || last.change === "restored" || last.before === null) {
      await this.forgetFile(userId, live, { keepText: false, actor: "user", reason: "undo" });
      await this.overlay.markUndone(userId, last.id);
      return { undone: "removed", record: null, restored: [] };
    }
    // An update: back to what it said, the lines the change brought rejected and the lines it took away the person's again.
    const before = this.#withoutRedundantAddress(memoryType, String(last.before));
    const had = new Set(statements(before).map(lineFingerprint));
    await this.overlay.reject(userId, rejectionType, uri, statements(live.body).filter((text) => !had.has(lineFingerprint(text))));
    await this.overlay.unreject(userId, rejectionType, await this.#aliasRemovalLines(userId, { ...live, body: before }, removalLines(before)));
    let checkedBefore = before;
    const review = this.instructionWriteCheck ? async () => { checkedBefore = await this.instructionWriteCheck(userId, { ...live, uri, type: memoryType }, before, context); } : null;
    await this.#engine(() => withMemorySummaryInvalidation(context.sessions, this.overlay, userId, uri, () => context.sessions.replace(userId, uri, before), review));
    await this.overlay.addRevision({ userId, uri, memoryType, change: "updated", actor: "user", reason: "undo", before: live.body, after: before, projectId: live.projectId,sourceProjectId:last.sourceProjectId??last.projectId,sourceProjectCreatedAt:last.sourceProjectCreatedAt??null });
    if (checkedBefore !== null) {
      await this.overlay.upsertFile({ userId, uri, memoryType, body: checkedBefore, projectId });
      await this.overlay.syncOrigins(userId, uri, { after: checkedBefore });
    }
    await this.overlay.markUndone(userId, last.id);
    // A line forgotten together with others that said the same: the undo of one is the undo of the act.
    const act = actOf(last.reason);
    if (act) await this.#restoreAct(userId, act, last.id);
    return { undone: "restored", record: await this.getRecord(userId, nativeFileId(uri)).catch(() => null), restored: [] };
  }

  /**
   * Put a forgotten file's text back as a file, and take the forget off the list of what can be undone, with one `replace`. A
   * file the engine has written again at this address since the person forgot it is overwritten by the restore: `create` is a
   * plain alias of `replace` from v0.5.1, so there is no guard to rely on, and the person asked for this text back (the race is
   * accepted, not prevented). `replace` on a missing file creates it, parents included (measured on v0.5.1.1, under `memories/`).
   * What a restore can give back is the text: the engine's own fields (its type) are not restored with it, and its later
   * extraction writes beside the file rather than into it.
   * @param {string} userId
   * @param {{ uri: string, text: string, memoryType: string, projectId?: string | null, revisionId: string, reason: string, automatic?: boolean }} restore
   */
  async #restoreText(userId, { uri, text, memoryType, projectId = null, revisionId, reason, automatic = false }) {
    const context = await this.#fileContext(userId, uri);
    text = this.#withoutRedundantAddress(memoryType, text);
    if (context.kind === 'geo-project') projectId = context.projectId;
    const review = !automatic && this.instructionWriteCheck ? async () => { text = await this.instructionWriteCheck(userId, { uri, body: '', type: memoryType, projectId }, text, context); } : null;
    await this.#engine(() => withMemorySummaryInvalidation(context.sessions, this.overlay, userId, uri, () => context.sessions.replace(userId, uri, text), review));
    if (text === null) return;
    if (!automatic) await this.overlay.unreject(userId, this.#rejectionType(context, memoryType), await this.#aliasRemovalLines(userId,
      { uri, body: text, type: memoryType, namespaceId: context.kind === 'geo-project' ? context.namespaceId : null },
      [...removalLines(text), titleOf(memoryType, uri, text), ...memoryNameVariants(uri)]));
    await this.overlay.upsertFile({ userId, uri, memoryType, body: text, projectId: projectId ?? undefined });
    if (projectId) await this.#engine(() => context.sessions.setTags(userId, uri, [`project=${projectId}`])).catch(() => {});
    const sourceRevision=await this.overlay.revision(userId,revisionId);
    await this.overlay.addRevision({ userId, uri, memoryType, change: "restored", actor: automatic ? "platform" : "user", engineSession: automatic ? sourceRevision?.engineSession ?? null : null, reason, before: null, after: text, projectId,sourceProjectId:sourceRevision?.sourceProjectId??sourceRevision?.projectId??null,sourceProjectCreatedAt:sourceRevision?.sourceProjectCreatedAt??null });
    await this.overlay.markUndone(userId, revisionId);
  }

  /**
   * What the person forgot and can bring back, as the records the page's 「已忘记的内容」 lists (`status: "archived"`): the files
   * whose forget kept their text, and the lines a profile edit took out for the same reason, newest first. The overlay's revisions
   * are the only record of them — the engine no longer holds the file — and a forget that was undone, a hard delete (no text kept),
   * and what the platform's own checks removed are not here. A file that is live again at the same address, and a line the document
   * says again, are not forgotten any more.
   * @param {string} userId @param {{ files?: any[], includeSources?: boolean }} [options]
   * @returns {Promise<any[]>}
   */
  async forgotten(userId, { files = undefined, includeSources = false } = {}) {
    const live = new Map((files ?? await this.files(userId)).map((file) => [file.uri, file]));
    /** @type {Map<string, any>} */
    const found = new Map();
    const snapshots = new Map();
    for (const revision of await this.overlay.forgottenRevisions(userId)) {
      if (revision.forgottenOrigins) snapshots.set(revision.id, revision.forgottenOrigins);
      let context;
      try { context = await this.#fileContext(userId, revision.uri); }
      catch (error) { if (/** @type {any} */ (error)?.code === 'memory_scope_denied') continue; throw error; }
      const place = nativeMemoryFile(revision.uri, context.sessions.memoryRoot(userId));
      if (!place) continue;
      const projectId = context.kind === 'geo-project' ? context.projectId : PROJECT_MEMORY_TYPES.includes(place.type) ? revision.projectId ?? null : null;
      const base = { revision, place, scope: projectId ? "project" : "user", scopeId: projectId ?? "" };
      const kind = /** @type {Record<string, string>} */ (PAGE_KIND_OF_TYPE)[place.type] ?? "project_fact";
      const record = (/** @type {Record<string, any>} */ over) => ({
        scope: base.scope, scopeId: base.scopeId, kind, origin: "unknown", status: "archived", confidence: null, importance: 0.5, sensitive: false, evidenceCount: 0,
        createdAt: revision.changedAt, updatedAt: revision.changedAt, lastConfirmedAt: revision.changedAt, expiresAt: null, supersededBy: null, invalidSince: null, validFrom: null,
        evidence: [], revisions: [], nativeType: place.type, uri: revision.uri, forgottenRevision: revision.id,
        // What the owner (the page, the key or the conversation's forget tool) took out of their own memory is theirs to see and undo; a people
        // file stays private by its type and a shared namespace's lines are never marked as the owner's.
        sourcePrivacy: sourcePrivacyOf({ nativeType: place.type, sourcePrivacy: ['user', 'conversation'].includes(revision.actor) && context.kind !== 'geo-project' ? { schemaVersion: 1, classification: 'ordinary', reasons: ['own-forget'] } : undefined }), ...(actOf(revision.reason) ? { act: actOf(revision.reason) } : {}), ...over,
      });
      if (revision.change === "deleted") {
        if (live.has(revision.uri)) continue;
        const id = nativeFileId(revision.uri);
        if (!found.has(id)) {
          const text = String(revision.before ?? "");
          if (place.type === "profile" && !profileStatements(text).length) continue;
          found.set(id, record({ id, key: place.relPath, value: text, summary: titleOf(place.type, place.relPath, text), version: versionOfHash(contentHash(text)), contentHash: contentHash(text) }));
        }
        continue;
      }
      // A profile edit that forgot lines: the lines the revision took out, each a record of its own as it was while it lived.
      const enumerate = place.type === "profile" ? profileStatements : statements;
      const after = new Set(enumerate(String(revision.after ?? "")).map(lineFingerprint));
      const present = new Set(enumerate(live.get(revision.uri)?.body ?? "").map(lineFingerprint));
      const duplicateNames = new Set(this.profileNameDedupeEnabled && place.type === 'profile' ? profileNameDuplicateLines(revision.before ?? '') : []);
      for (const raw of String(revision.before ?? "").split("\n")) {
        const text = raw.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "");
        if (!text || duplicateNames.has(raw.trim()) || isLabelLine(raw) || place.type === 'profile' && isNeutralProfileHeading(raw) || /^#{1,6}\s/.test(raw.trim()) && !(place.type === 'profile' && /^#\s/.test(raw.trim()))) continue;
        const print = lineFingerprint(text);
        if (after.has(print) || present.has(print)) continue;
        const id = `${nativeFileId(revision.uri)}_${print.slice(0, 12)}`;
        if (found.has(id)) continue;
        found.set(id, record({ id, key: `profile.md#${print.slice(0, 12)}`, value: text.replace(/^#\s+/, "").replace(AS_OF, "").trim(), summary: "", raw: raw.trim(), version: versionOfHash(contentHash(text)),
          contentHash: contentHash(text), document: { id: nativeFileId(revision.uri), uri: revision.uri } }));
      }
    }
    const entries = [...found.values()].slice(0, 100);
    if (includeSources && entries.length) await this.#forgottenEvidence(userId, entries, snapshots)
      .catch(() => this.report('forgotten memory source lookup unavailable'));
    return entries.map(({ raw: _raw, ...entry }) => entry);
  }

  /** Read pre-receipt rows backwards to the write that introduced each still-present statement.
   * A later edit, delete/recreation or manual reintroduction cannot borrow an older conversation. */
  async #legacyForgottenOrigins(userId, uri, beforeId, prints) {
    const origins = Object.create(null);
    const pending = new Set(prints);
    while (pending.size) {
      const revisions = await this.overlay.revisionsOf(userId, uri, { beforeId, limit: 32 });
      for (const revision of revisions) {
        const after = new Set(sourceStatements(uri, revision.after).map(lineFingerprint));
        const before = new Set(sourceStatements(uri, revision.before).map(lineFingerprint));
        for (const print of pending) {
          if (after.has(print) && before.has(print)) continue;
          if (after.has(print) && revision.actor === 'engine' && revision.archiveUri) origins[print] = [revision.archiveUri];
          pending.delete(print);
        }
      }
      if (revisions.length < 32) break;
      beforeId = revisions.at(-1).id;
    }
    return origins;
  }

  async #forgottenEvidence(userId, entries, snapshots) {
    const byRevision = new Map();
    for (const entry of entries) {
      const group = byRevision.get(entry.forgottenRevision) ?? [];
      group.push(entry);
      byRevision.set(entry.forgottenRevision, group);
    }
    const printsOf = entry => sourceStatements(entry.uri, entry.raw ?? entry.value).map(lineFingerprint);
    const candidates = new Map();
    for (const [revisionId, group] of byRevision) {
      const uri = group[0].uri;
      const prints = group.flatMap(printsOf);
      const saved = snapshots.get(revisionId) ?? {};
      const missing = prints.filter(print => !Object.hasOwn(saved, print) || !saved[print].length);
      const legacy = missing.length ? await this.#legacyForgottenOrigins(userId, uri, revisionId, missing) : {};
      for (const entry of group) {
        const archives = printsOf(entry).flatMap(print => saved[print]?.length ? saved[print] : legacy[print] ?? []);
        candidates.set(entry, [...new Set(archives)].filter(archive => {
          const source = parseArchiveUri(archive);
          return source && !source.rest && uri.startsWith(source.userRoot + '/memories/');
        }));
      }
    }
    const bindings = await this.overlay.forgottenConversationBindings(userId, [...new Set([...candidates.values()].flat())]);
    const fences = bindings.size && this.sourceDeletion ? await this.sourceDeletion.ledger.recordsForOwner(userId) : [];
    for (const [entry, archives] of candidates) {
      const evidence = new Map();
      for (const archiveUri of archives) {
        const source = bindings.get(archiveUri);
        if (!source) continue;
        const item = sessionEvidence({ engineSession: source.engineSession, archiveUri, observedAt: source.observedAt,
          fingerprint: `revision:${entry.forgottenRevision}` }, source.projectId);
        if (!item || !('conversationId' in item) || fences.some(fence => fence.projectId === source.projectId && fence.sessionIds.includes(item.conversationId))) continue;
        evidence.set(JSON.stringify([source.projectId, item.conversationId]), { ...item, currentSourceProject: source.currentProject });
      }
      entry.evidence = [...evidence.values()];
      entry.evidenceCount = evidence.size;
    }
  }

  /**
   * Bring one forgotten memory back: the file written again from the text its forget kept, or the profile line added to the profile
   * document again, and the forget taken off the list. The version the page sends is the forgotten memory's own, so a list the page
   * read before something else changed it is a 409 and never a guess.
   * @param {string} userId @param {string} id @param {number} expectedVersion
   */
  async #restoreForgotten(userId, id, expectedVersion) {
    const entry = (await this.forgotten(userId)).find((candidate) => candidate.id === id);
    const restored = await this.#restoreOne(userId, id, expectedVersion);
    // What went with it when it was forgotten (the lines elsewhere that said the same) comes back with it.
    if (entry?.act) await this.#restoreAct(userId, entry.act, entry.forgottenRevision);
    return restored;
  }

  /**
   * Bring back the other members of an act: what was forgotten with the line the person has just restored, each from the text its own forget
   * kept. A member that cannot come back (a changed document, an older restore) is left, said, and never undoes the restore that was asked for.
   * @param {string} userId @param {string} act @param {string} exceptRevision the revision already restored
   */
  async #restoreAct(userId, act, exceptRevision) {
    for (const member of (await this.forgotten(userId)).filter((entry) => entry.act === act && entry.forgottenRevision !== exceptRevision)) {
      try { await this.#restoreOne(userId, member.id, member.version); }
      catch (error) { this.report(`native memory restore with: ${String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? error).slice(0, 120)}`); }
    }
  }

  /** @param {string} userId @param {string} id @param {number} expectedVersion */
  async #restoreOne(userId, id, expectedVersion) {
    const files = await this.files(userId);
    const entry = (await this.forgotten(userId, { files })).find((candidate) => candidate.id === id);
    if (!entry) throw new HttpError(404, "memory_not_found", "Memory not found.");
    if (entry.version !== expectedVersion) throw new HttpError(409, "memory_conflict", "This memory changed since it was read.");
    this.#touch(userId);
    const revisions = await this.overlay.revisionsOf(userId, entry.uri, { limit: 200 });
    const revision = revisions.find((candidate) => candidate.id === entry.forgottenRevision && !candidate.undoneAt);
    if (!revision) throw new HttpError(404, "memory_not_found", "Memory not found.");
    const memoryType = entry.nativeType;
    const projectId = revision.projectId ?? null;
    if (!entry.document) {
      // A file: written again from the text its forget kept.
      await this.#restoreText(userId, { uri: entry.uri, text: String(revision.before), memoryType, projectId, revisionId: revision.id, reason: "restored from forgotten" });
      return this.getRecord(userId, nativeFileId(entry.uri));
    }
    // A line: the line as the document had it, after the document's own lines.
    const raw = String(revision.before ?? "").split("\n").find((line) => lineFingerprint(line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "")).slice(0, 12) === String(entry.id).slice(28));
    const line = (raw ?? `- ${entry.value}`).trim();
    const duplicates = this.profileNameDedupeEnabled && memoryType === 'profile' ? profileNameDuplicateLines(revision.before) : [], beforeTitle = String(revision.before ?? '').split('\n').find(row => /^#\s/.test(row.trim()));
    const paired = duplicates.length > 0 && (duplicates.includes(line) || line === beforeTitle?.trim());
    const restoredLines = paired ? [...(beforeTitle ? [beforeTitle] : []), ...duplicates] : [line];
    const document = files.find((file) => file.uri === entry.uri);
    if (document) {
      const body = document.body.replace(/\s+$/, "");
      if (restoredLines.some(row => /^#\s/.test(row)) && /^#\s/m.test(body)) throw new HttpError(409, 'memory_conflict', 'The profile already has a title. Edit the current title instead.');
      const restored = restoredLines.some(row => /^#\s/.test(row)) ? `${restoredLines.join('\n')}\n${body}` : `${body}\n${restoredLines.join('\n')}`;
      await this.#write(userId, document, this.#withoutRedundantAddress(memoryType, restored), { actor: 'user', reason: 'restored from forgotten' });
      await this.overlay.unreject(userId, this.#rejectionType(await this.#fileContext(userId, document.uri), memoryType), paired ? restoredLines.map(removalText) : [entry.value]);
      // A judged request may remove several lines at once. Restoring one must leave the others available to restore too.
      const originallyKept = new Set(removalLines(revision.after ?? '').map(lineFingerprint));
      const nowKept = new Set(removalLines(restored).map(lineFingerprint));
      const stillForgotten = ['forgotten by conversation request', 'forgotten in a conversation'].some(prefix => revision.reason.startsWith(prefix))
        && removalLines(revision.before ?? '').some(text => !originallyKept.has(lineFingerprint(text)) && !nowKept.has(lineFingerprint(text)));
      if (!stillForgotten) await this.overlay.markUndone(userId, revision.id);
    } else {
      // The document itself was forgotten since: restore only the selected line, never another withdrawn title.
      await this.#restoreText(userId, { uri: entry.uri, text: restoredLines.join('\n'), memoryType, projectId, revisionId: revision.id, reason: "restored from forgotten" });
    }
    return this.getRecord(userId, id).catch(() => this.getRecord(userId, nativeFileId(entry.uri)));
  }

  /** @param {string} userId @param {string} fileId */
  async #uriOfId(userId, fileId) {
    for (const uri of (await this.overlay.files(userId)).keys()) if (nativeFileId(uri) === fileId) return uri;
    for (const revision of await this.overlay.recentRevisions(userId, { actors: ["engine", "user", "conversation", "platform"], limit: 100 })) {
      if (nativeFileId(revision.uri) === fileId) return revision.uri;
    }
    return null;
  }

  /** Confirm one external candidate revision through the existing extracting session path.
   * The durable admission is created before the first engine side effect.
   * @param {string} userId @param {{ candidateId: string, revision: number, text: string, projectId?: string | null }} input */
  async admitCandidate(userId, input) {
    this.#assertConfigured();
    const text = String(input.text ?? "").trim();
    if (!text || text.length > 262144) throw new HttpError(400, "memory_payload_invalid", "The candidate is empty or too large.");
    if (identifierShapesIn(text).length) throw new HttpError(400, "memory_content_refused", "A memory cannot carry a credential or a personal identifier.");
    const engineSession = `evimed-external-${createHash("sha256").update(JSON.stringify([userId,input.candidateId,input.revision])).digest("hex").slice(0,48)}`;
    const admission = await this.overlay.queueAdmission(userId, { ...input, text, engineSession });
    return this.processAdmission(userId, admission);
  }

  /** Recover admissions after restart and attach every resulting native file, never assuming one candidate produces one fact.
   * @param {string} userId */
  async processAdmissions(userId) {
    for (const admission of await this.overlay.openAdmissions(userId)) await this.processAdmission(userId, admission);
  }

  /** @param {string} userId @param {any} admission */
  async processAdmission(userId, admission) {
    const scope = admission.billing && this.agentBilling ? { payer: admission.billing, meter: this.agentBilling } : null;
    return withMemoryPayer(scope, () => admission.externalSource
      ? withNativeMemoryWrite(this.overlay.database, userId, () => this.#processAdmission(userId, admission))
      : this.#processAdmission(userId, admission));
  }

  async #processAdmission(userId, admission) {
    const receipt = (/** @type {any} */ row) => ({ candidateId: row.candidateId, revision: row.revision, state: row.state,
      engineSession: row.engineSession, archiveUri: row.archiveUri ?? null, taskId: row.taskId ?? null,
      recordIds: row.recordIds ?? [], ...(row.error ? { error: row.error } : {}) });
    const segment = admission.externalSource?.operation === 'clinical-segment';
    const segmentSource = segment ? { sourceSession: `dsh-${admission.externalSource.sessionId}` } : {};
    if (["completed", "cancelled"].includes(admission.state)) return receipt(admission);
    let row = typeof this.overlay.claimAdmission === "function"
      ? await this.overlay.claimAdmission(userId, admission.candidateId, admission.revision) : admission;
    if (!row) return receipt((await this.overlay.admission(userId, admission.candidateId, admission.revision)) ?? admission);
    const conversation = row.externalSource?.operation === 'ingest' && row.text ? JSON.parse(row.text) : null;
    const save = async (/** @type {any} */ patch) => {
      row = await this.overlay.updateAdmission(userId, admission.candidateId, admission.revision, patch);
      return row;
    };
    /** @param {string | null} [unattemptedPhase] */
    const authorized = async (unattemptedPhase = null) => {
      if (typeof this.overlay.admissionAuthority !== "function") return true;
      const policy = await this.overlay.admissionAuthority(userId, row);
      if (policy.allowed) {
        if (row.externalSource && row.text) {
          const refused = await removalRefusals({ userId, overlay: this.overlay, projectId: row.projectId, judge: this.rejectionJudge,
            candidates: (conversation ? conversation.flatMap(m => memoryLines(m.parts[0].text)) : memoryLines(row.text)).map(text => ({ text, sources: [] })) });
          if (refused.size) { await save({ state: 'cancelled', error: 'rejected_line', release: true }); return false; }
        }
        return true;
      }
      await save({ state: policy.state, error: policy.reason, phase: unattemptedPhase, release: true });
      return false;
    };
    try {
      if (!await authorized()) return receipt(row);
      const commits = await this.overlay.commitsOfSession(userId, row.engineSession);
      if (!row.archiveUri && commits.length) await save({ archiveUri: commits[0].archiveUri, taskId: commits[0].taskId, state: "pending" });
      if (!row.archiveUri) {
        if (!await authorized()) return receipt(row);
        if (row.billing && this.agentBilling) await this.agentBilling.reserveExtraction(row.billing, row);
        await this.sessions.register(userId);
        if (!await authorized()) return receipt(row);
        await this.sessions.createSession(userId, row.engineSession);
        await this.overlay.noteSession(userId, row.engineSession, row.projectId, row.externalSource?.projectCreatedAt);
        const status = (await this.sessions.readSession(userId, row.engineSession))?.result;
        // A timed-out commit can already have archived the batch. Discover it before considering another write.
        if (Number(status?.commit_count) > 0) {
          const nodes = await this.sessions.tree(userId, `${this.sessions.sessionUri(userId,row.engineSession)}/history`, { showHidden: true });
          const archive = nodes.map((node) => parseArchiveUri(node.uri)).find(parsed => parsed && (!row.externalSource
            || !parsed.rest && parsed.userRoot === this.sessions.userRoot(userId) && parsed.session === row.engineSession))?.archiveUri;
          if (!archive) { await save({ state: "uncertain", error: "commit_archive_not_visible", release: true }); return receipt(row); }
          const commit = await this.overlay.recordCommit({ userId, archiveUri: archive, engineSession: row.engineSession, projectId: row.projectId, ...segmentSource, origin: segment ? "gateway" : row.externalSource ? "page" : "tool",
            ...(row.externalSource ? { projectCreatedAt: row.externalSource.projectCreatedAt, pendingText: conversation ? null : row.text } : {}) });
          await save({ archiveUri: archive, taskId: commit.taskId, state: "pending" });
        } else {
          if (!status || !Number.isFinite(Number(status.message_count))) throw new HttpError(503, "memory_engine_unavailable", "The session state could not be inspected.");
          let messageCount = Number(status.message_count);
          if (conversation) {
            if (messageCount > conversation.length || !Number.isInteger(messageCount)) throw new HttpError(409, 'memory_conflict', 'Unexpected external transcript length.');
            while (messageCount < conversation.length) {
              const phase = `turn:${messageCount}`;
              if (row.phase === phase || row.phase === 'commit_submitting') {
                await save({ state: 'uncertain', error: 'submission_outcome_unknown', release: true }); return receipt(row);
              }
              const previous = row.phase;
              await save({ state: 'submitting', phase });
              if (!await authorized(previous)) return receipt(row);
              await this.sessions.addMessage(userId, row.engineSession, conversation[messageCount]);
              messageCount++;
            }
          } else {
            const projectLine = row.externalSource?.projectLine;
            const expectedCount = projectLine ? 2 : 1;
            if (projectLine && messageCount === 0) {
              if (['context_submitting', 'message_submitting', 'commit_submitting'].includes(row.phase)) {
                await save({ state: 'uncertain', error: 'submission_outcome_unknown', release: true }); return receipt(row);
              }
              const priorPhase = row.phase;
              await save({ state: 'submitting', phase: 'context_submitting' });
              if (!await authorized(priorPhase)) return receipt(row);
              await this.sessions.addMessage(userId, row.engineSession, { role: 'assistant', parts: [{ type: 'text', text: projectLine }] });
              messageCount++;
            }
            if (messageCount === expectedCount - 1) {
              // A timed-out append may still finish; a short read cannot authorize resending it.
              if (['message_submitting', 'commit_submitting'].includes(row.phase)) {
                await save({ state: 'uncertain', error: 'submission_outcome_unknown', release: true }); return receipt(row);
              }
              const priorPhase = row.phase;
              await save({ state: 'submitting', phase: 'message_submitting', error: '' });
              if (!await authorized(priorPhase)) return receipt(row);
              await this.sessions.addMessage(userId, row.engineSession, { role: 'user', created_at: row.externalSource?.saidAt ?? row.createdAt,
                parts: [{ type: 'text', text: row.externalSource && !segment ? `请记住：${row.text}` : maskIdentifiers(row.text) }] });
            } else if (messageCount !== expectedCount) {
              await save({ state: 'uncertain', error: 'unexpected_session_messages', release: true }); return receipt(row);
            }
          }
          if (row.externalSource && row.phase === 'commit_submitting') {
            await save({ state: 'uncertain', error: 'submission_outcome_unknown', release: true });
            return receipt(row);
          }
          const priorPhase = row.phase;
          await save({ state: "submitting", phase: "commit_submitting" });
          if (!await authorized(priorPhase)) return receipt(row);
          const result = (await this.sessions.commit(userId, row.engineSession))?.result;
          if (result?.status !== "accepted" || typeof result.archive_uri !== "string") throw new HttpError(503,"memory_engine_unavailable","The memory service did not accept the candidate.");
          const archive = parseArchiveUri(result.archive_uri);
          if (row.externalSource && (!archive || archive.rest || archive.userRoot !== this.sessions.userRoot(userId) || archive.session !== row.engineSession)) {
            throw new HttpError(403, 'memory_scope_denied', 'The archive does not belong to the submitted statement.');
          }
          const commit = await this.overlay.recordCommit({ userId, archiveUri: result.archive_uri, engineSession: row.engineSession,
            projectId: row.projectId, ...(row.externalSource ? { projectCreatedAt: row.externalSource.projectCreatedAt } : {}), ...segmentSource, origin: segment ? "gateway" : row.externalSource ? "page" : "tool", pendingText: row.externalSource && !conversation ? row.text : null, taskId: result.task_id ?? null });
          await save({ state: "pending", archiveUri: commit.archiveUri, taskId: commit.taskId, error: "" });
          this.#touch(userId);
        }
      }
      // The existing native worker owns task settlement and replay. Follow its archive chain instead of extracting twice.
      let commit = typeof this.overlay.commit === "function" ? await this.overlay.commit(userId, row.archiveUri) : null;
      for (let depth = 0; commit?.state === "replayed" && commit.replayedAs && depth < 100; depth++) {
        await save({ archiveUri: commit.replayedAs });
        commit = await this.overlay.commit(userId, commit.replayedAs);
      }
      if (commit?.state === "completed") {
        if (row.billing && this.agentBilling) await this.agentBilling.extraction(row.billing, { userId, sessions: this.sessions, commit, createdAt: row.createdAt, engineSession: row.engineSession });
        const revisions = await this.overlay.admissionRevisions(userId, commit.archiveUri);
        await save({ state: "completed", recordIds: [...new Set(revisions.filter((revision) => revision.change !== "deleted").map((revision) => nativeFileId(revision.uri)))], error: "", release: true });
      } else {
        await save({ state: commit?.state === "abandoned" ? "failed" : "pending", error: commit?.error ?? "", release: true });
      }
      return receipt(row);
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "memory_admission_gone") throw error;
      if (error?.status === 402) {
        await save({ state: 'suspended', error: 'billing_refused', release: true });
        throw error;
      }
      await save({ state: (String(row.phase ?? "").startsWith("turn:") || ["context_submitting","message_submitting","commit_submitting"].includes(row.phase)) ? "uncertain" : "failed",
        error: String(/** @type {any} */ (error)?.code ?? "memory_admission_failed").slice(0,200), release: true });
      return receipt(row);
    }
  }

  get externalRememberEnabled() { return Boolean(this.configured && this.memoryContexts && this.overlay.externalAdmissionPolicy); }

  /**
   * 「记住这一条」 from the page: the person's words go to the engine the way a conversation's do — one session, one message,
   * a commit — so what is written has its type, its tags and its place among the memories the engine keeps updating. It
   * appears when the engine has written it (about twelve seconds); until then the page shows it as pending.
   * @param {string} userId @param {{ text: string, projectId?: string | null, projectName?: string | null, externalSource?: any }} input
   */
  async remember(userId, { text, projectId = null, projectName = null, externalSource = null }) {
    const words = externalSource ? String(text ?? '') : String(text ?? '').trim();
    if (!words.trim() || words.length > 2_000) throw new HttpError(400, "memory_payload_invalid", "What to remember must be 1 to 2000 characters.");
    if (identifierShapesIn(words).length) throw new HttpError(400, "memory_content_refused", "A memory cannot carry a credential or a personal identifier.");
    if (externalSource) {
      if (!this.externalRememberEnabled) throw new HttpError(503, 'memory_engine_unavailable', 'External memory admission is unavailable.');
      const captured = filterCapturedMessage({ role: 'user', content: words });
      if ('drop' in captured || captured.masked || captured.forward.parts.map(part => part.text).join('\n') !== words) {
        throw new HttpError(400, 'memory_content_refused', 'The statement contains text that cannot be remembered.');
      }
      const refused = await removalRefusals({ userId, overlay: this.overlay, projectId, judge: this.rejectionJudge,
        candidates: memoryLines(words).map(line => ({ text: line, sources: [] })) });
      if (refused.size) throw new HttpError(409, 'memory_content_refused', 'The statement was previously withdrawn.');
    }
    // A shared GEO project's page writes into the project's own namespace (`#projectContext`), the account's page into the account's.
    const context = await this.#projectContext(userId, projectId);
    // Remembered from a named project's page in the account's own namespace: the engine is told which project, as a conversation of it is
    // (`projectContextLine`), so 「这个项目…」 goes on that project's card.
    const line = context.kind !== 'geo-project' && projectId && projectId !== "default" ? projectContextLine(projectName) : null;
    const commit = /** @type {any} */ (await this.#submitWords(userId, { content: `请记住：${maskIdentifiers(words)}`, projectId, origin: "page", prefix: "evimed-page-", pendingText: words,
      context, projectLine: line, externalSource }));
    if (externalSource) return { pending: { id: commit.archiveUri ?? commit.candidateId, text: words, at: externalSource.saidAt,
      state: commit.state, ...(commit.error ? { reason: commit.error } : {}) }, source: externalSource, storage: 'directly_stated' };
    return { pending: { id: commit.archiveUri, text: words, at: commit.createdAt, state: "pending" } };
  }

  /**
   * What the person kept from the other assistant's memory, one message to the engine in the form the templates read as an import
   * (`MEMORY_DECIDE_TEXT`): the statements they ticked as their own, and, apart, the ones they ticked from the keep-only-on-request tier,
   * which that is an explicit request to remember. The engine writes them under the same never-kept rules as anything else; this
   * is a session of its own (`evimed-import-…`) so that what it wrote reads 「从其他 AI 导入」 in the drawer.
   * @param {string} userId @param {{ ordinary: readonly string[], onRequest?: readonly string[] }} lines each one first-person statement
   * @returns {Promise<{ archiveUri: string }>}
   */
  async rememberImport(userId, { ordinary, onRequest = [] }) {
    const clean = (/** @type {readonly string[]} */ list) => list.map((line) => maskIdentifiers(String(line ?? "").replace(/\s+/g, " ").trim())).filter(Boolean);
    const plain = clean(ordinary);
    const asked = clean(onRequest);
    if (!plain.length && !asked.length) throw new HttpError(400, "memory_payload_invalid", "There is nothing to import.");
    const content = [
      "这是我在另一个 AI 助手里的记忆导出，请把它们导入到这里：",
      ...plain.map((line) => `- ${line}`),
      ...(asked.length ? ["我明确要求记住下面这几条：", ...asked.map((line) => `- ${line}`)] : []),
    ].join("\n");
    const commit = await this.#submitWords(userId, { content, projectId: null, origin: "import", prefix: "evimed-import-" });
    return { archiveUri: commit.archiveUri };
  }

  /**
   * A choice two different conversations made, as the person's explicit request to keep it (`nativeMemoryObservations.mjs`): the same
   * path as 「记住这一条」, in a session of its own (`evimed-promote-…`) so that the preference it writes reads 「你在两次对话里都这样做」.
   * @param {string} userId @param {string} choice the observation's own words, a line or a few
   * @param {any[]} [origins] original conversation messages, never the promotion's processing time
   * @param {{choice: import("./nativeMemoryInduction.mjs").Choice, dates:string[], count:number}} [evidence]
   * @returns {Promise<{ archiveUri: string, suppressed?: boolean }>}
   */
  async keepRepeatedChoice(userId, choice, origins = [], evidence) {
    if (evidence) {
      this.#touch(userId);
      for (const file of await this.files(userId)) {
        if (!['preferences', 'corrections'].includes(file.type) || file.namespaceId) continue;
        const stated = choiceRows(file.body.split('\n').filter(line => /^\s*- Stated choice: /.test(line)).join('\n').replace(/^\s*- Stated choice: /gm, '- Choice: '));
        if (stated.some(row => row.kind === evidence.choice.kind && normaliseChoice(row.scope) === normaliseChoice(evidence.choice.scope))) return { archiveUri: '', suppressed: true };
      }
    }
    const words = maskIdentifiers(String(choice ?? "").replace(/\s+/g, " ").trim()).slice(0, 600);
    if (!words) throw new HttpError(400, "memory_payload_invalid", "There is nothing to keep.");
    const commit = await this.#submitWords(userId, { content: evidence ? inferredChoiceMessage(evidence.choice, evidence.dates, evidence.count) : repeatedChoiceMessage(words), projectId: null, origin: "promotion", prefix: "evimed-promote-" });
    await this.overlay.linkRemovalSources(userId, commit.archiveUri, [...new Set(origins.map(origin => origin.archiveUri).filter(Boolean))]);
    return { archiveUri: commit.archiveUri };
  }

  /**
   * One message to the engine in a session of its own, and its commit entered in the ledger: the one way a memory is written from
   * outside a conversation (the page, an import, a promotion), so the engine's own templates apply to all of them.
   * `context` is the namespace written to: the account's own unless the page names a shared GEO project (only the page's write can).
   * @param {string} userId @param {{ content: string, projectId: string | null, origin: "page" | "import" | "promotion", prefix: string, pendingText?: string | null, context?: any, projectLine?: string | null, externalSource?: any }} write
   */
  async #submitWords(userId, { content, projectId, origin, prefix, pendingText = null, context = this.#personalContext(userId), projectLine = null, externalSource = null }) {
    this.#assertConfigured();
    this.#touch(userId);
    if (context.kind === 'geo-project' && origin !== "page") throw new HttpError(403, 'memory_scope_denied', 'Only the page writes into a project memory namespace.');
    if (externalSource) {
      if (context.kind !== 'owned') throw new HttpError(403, 'memory_scope_denied', 'External statements require an owned namespace.');
      const id = sha256(JSON.stringify([userId, externalSource.client, externalSource.sessionId, externalSource.messageId ?? sha256(pendingText ?? content)]));
      const source = { ...externalSource, operation: 'remember', digest: sha256(JSON.stringify([pendingText, projectId, externalSource])),
        projectCreatedAt: context.projectCreatedAt ?? null, projectLine };
      const queued = await this.overlay.queueAdmission(userId, { candidateId: `stated:${id}`, revision: 1,
        engineSession: `evimed-stated-${id}`, text: pendingText, projectId, externalSource: source });
      return this.processAdmission(userId, queued);
    }
    const sessions = context.sessions;
    const session = `${prefix}${randomUUID().replace(/-/g, "")}`;
    await this.#engine(async () => {
      if (context.kind === 'geo-project') {
        await this.memoryContexts.configure(context);
        await this.memoryContexts.noteInternal(context, session, { kind: 'page', operationRef: session });
      } else await sessions.register(userId).catch(() => false);
      await sessions.createSession(userId, session, { timeoutMs: sessions.timeoutMs });
      if (projectLine) await sessions.addMessage(userId, session, { role: "assistant", parts: [{ type: "text", text: projectLine }] });
      await sessions.addMessage(userId, session, { role: "user", parts: [{ type: "text", text: content }] });
    });
    const answer = await this.#engine(() => sessions.commit(userId, session));
    const result = answer?.result ?? {};
    if (result.status !== "accepted" || typeof result.archive_uri !== "string") throw new HttpError(503, "memory_engine_unavailable", "The memory service did not accept it.");
    const archive = parseArchiveUri(result.archive_uri);
    if (!archive || archive.rest || archive.archiveUri !== result.archive_uri || archive.userRoot !== context.userRoot || archive.session !== session) {
      throw new HttpError(403, 'memory_scope_denied', 'The memory archive does not match its request.');
    }
    return this.overlay.recordCommit({ userId, archiveUri: result.archive_uri, engineSession: session, projectId,projectCreatedAt:context.projectCreatedAt??context.policy?.projectCreatedAt??null, origin,
      taskId: typeof result.task_id === "string" ? result.task_id : null, pendingText });
  }

  /**
   * The person's switch, as the engine's own policy: learning paused means the engine extracts nothing from what reaches
   * it (the gateway also stops forwarding). Always with the whole type allowlist (`OpenVikingSessions.setLearning`).
   * @param {string} userId @param {boolean} learning
   */
  async setLearning(userId, learning) {
    this.#assertConfigured();
    const views = await this.#contexts(userId);
    let personal;
    for (const context of views) {
      const applied = await this.#engine(() => context.kind === 'geo-project'
        ? this.memoryContexts.configure(context, { learning }) : context.sessions.setLearning(userId, learning));
      if (context.kind === 'owned') personal = applied;
    }
    return personal;
  }

  // ------------------------------------------------------------ whole account

  /**
   * 「重置记忆」: every memory file and every session of the account in the engine, and everything the overlay holds of
   * them. The account stays registered; the derived index of PostgreSQL's records and the capsule facts beside the memories
   * are not native memory and are left to their own reset.
   * @param {string} userId
   */
  async reset(userId) {
    return withNativeMemoryWrite(this.overlay.database, userId, () => this.#resetOwned(userId));
  }
  async #resetOwned(userId) {
    this.#assertConfigured();
    if (this.history) await this.history.reset(userId);
    this.#touch(userId);
    const views = await this.#contexts(userId);
    if (this.memoryContexts) for (const context of views) await this.memoryContexts.assertKnown(context);
    // What the engine is still extracting is written down first, because the deletions below take its sessions and the overlay's ledger
    // with them and the extraction does not stop: whatever it writes after the reset is found by these tombstones and taken out
    // (`NativeMemoryWorker`'s sweep), however late it lands. Every registered namespace of the account, as the deletions below.
    await this.#tombstoneInFlight(userId, views);
    let files = 0, sessions = 0;
    for (const context of views) {
      const view = context.sessions, root = view.memoryRoot(userId);
      await this.#engine(async () => {
        for (const [type, segment] of Object.entries(MEMORY_SEGMENT_OF_TYPE)) {
          if (await withMemorySummaryInvalidation(view, this.overlay, userId, `${root}/${segment}`, () => view.remove(userId, `${root}/${segment}`, { recursive: type !== "profile" }))) files += 1;
        }
        // The observations are the account's own too, though no page lists them: a reset leaves none behind (a shared project's keeps none).
        if (context.kind !== 'geo-project' && await withMemorySummaryInvalidation(view, this.overlay, userId, `${root}/${OBSERVATIONS_SEGMENT}`, () => view.remove(userId, `${root}/${OBSERVATIONS_SEGMENT}`, { recursive: true }))) files += 1;
      });
      sessions += await this.#deleteSessions(userId, () => true, context);
    }
    const purged = await this.overlay.purgeUser(userId);
    return { files, sessions, revisions: purged.revisions };
  }

  /**
   * The commits a reset cannot wait for: the ledger's pending ones (with their tasks) and any archive of the engine's session tree that
   * nothing has finished yet (an idle commit the scan had not entered), in every namespace the reset deletes. A failure to list them is the
   * reset's failure: it is run again.
   * @param {string} userId @param {any[]} contexts
   */
  async #tombstoneInFlight(userId, contexts) {
    const resetAt = this.now();
    const pending = (await this.overlay.openCommits({ userId, limit: 500, now: resetAt })).filter((commit) => commit.state === "pending");
    const known = new Set(pending.map((commit) => commit.archiveUri));
    /** @type {{ archiveUri: string, engineSession: string, taskId: null }[]} */
    const unseen = [];
    for (const context of contexts) {
      const listed = await this.#engine(() => context.sessions.tree(userId, `${context.userRoot}/sessions`, { levelLimit: 4, showHidden: true }));
      unseen.push(...unfinishedArchives(listed).filter((archive) => !known.has(archive.archiveUri)).map((archive) => ({ archiveUri: archive.archiveUri, engineSession: archive.session, taskId: null })));
    }
    await this.overlay.tombstoneCommits(userId, [...pending.map((commit) => ({ archiveUri: commit.archiveUri, engineSession: commit.engineSession, taskId: commit.taskId })), ...unseen], resetAt);
  }

  /** Every selected engine session, deleted; a failed delete leaves discovery
   * intact for retry rather than reporting a successful account reset.
   * @param {string} userId @param {(name: string) => boolean} which @param {any} context
   */
  async #deleteSessions(userId, which = () => true, context = this.#personalContext(userId)) {
    const view = context.sessions, root = `${context.userRoot}/sessions`;
    const listed = await this.#engine(() => view.tree(userId, root, { levelLimit: 1 }));
    let deleted = 0;
    for (const node of listed.filter((entry) => entry.isDir)) {
      if (!node.uri.startsWith(`${root}/`)) throw new HttpError(403, 'memory_scope_denied', 'A listed session is outside its namespace.');
      const name = node.uri.slice(root.length + 1);
      if (!name || name.includes("/") || !which(name)) continue;
      if (await this.#engine(() => view.deleteSession(userId, name))) deleted += 1;
    }
    return deleted;
  }

  /**
   * A project was deleted: the memories tagged with it, and the sessions of its conversations. What is not tagged (the
   * profile, preferences, corrections) is the account's and stays.
   * @param {string} userId @param {string} projectId
   */
  async deleteProject(userId, projectId) {
    return withNativeMemoryWrite(this.overlay.database, userId, () => this.#deleteProjectOwned(userId, projectId));
  }
  async #deleteProjectOwned(userId, projectId) {
    this.#assertConfigured();
    if (this.history) await this.history.deleteProject(userId, projectId);
    this.#touch(userId);
    // Snapshot all exact registered incarnations whose policy rows will cascade
    // with this control project. Never discover them after the project delete.
    const views = await this.#contexts(userId);
    const personal = views.find(context => context.kind === 'owned');
    if (!personal) throw new HttpError(403, 'memory_scope_denied', 'The personal memory context is unavailable.');
    const registered = views.filter(context => context.kind === 'geo-project' && context.projectId === projectId);
    let files = 0, sessions = 0;
    for (const context of registered) {
      await this.memoryContexts.assertKnown(context);
      const root = context.sessions.memoryRoot(userId);
      const listed = await this.#engine(() => context.sessions.tree(userId, root, { levelLimit: 8 }));
      if (await this.#engine(() => withMemorySummaryInvalidation(context.sessions, this.overlay, userId, root, () => context.sessions.remove(userId, root, { recursive: true })))) files += listed.filter(node => !node.isDir).length;
      sessions += await this.#deleteSessions(userId, () => true, context);
      await this.overlay.purgeNamespace(userId, context.userRoot);
    }
    if (this.memoryContexts) await this.memoryContexts.assertKnown(personal);
    const root = personal.sessions.memoryRoot(userId);
    const tagged = await this.#engine(() => personal.sessions.tree(userId, root, { levelLimit: 8, tags: [`project=${projectId}`] }));
    const fromOverlay = await this.overlay.projectFiles(userId, projectId);
    const uris = new Set([...tagged.filter((node) => !node.isDir).map((node) => node.uri), ...fromOverlay.map((file) => file.uri)]
      .filter(uri => nativeMemoryFile(uri, root)));
    for (const uri of uris) if (await this.#engine(() => withMemorySummaryInvalidation(personal.sessions, this.overlay, userId, uri, () => personal.sessions.remove(userId, uri)))) files += 1;
    const engineSessions = new Set(await this.overlay.projectSessions(userId, projectId));
    sessions += await this.#deleteSessions(userId, (name) => engineSessions.has(name), personal);
    await this.overlay.purgeProject(userId, projectId);
    return { files, sessions };
  }

  /**
   * The account is being deleted: everything the engine holds of it (sessions, memories, vectors, usage rows), and the
   * overlay's record of its registration. Done when a request as the account stops answering 412.
   * @param {string} userId
   */
  async eraseAccount(userId) {
    this.#assertConfigured();
    if (this.history) await this.history.eraseAccount(userId);
    this.#touch(userId);
    const views = await this.#contexts(userId);
    await this.#settleExtractions(userId, views);
    let deleted = false;
    for (const context of views) {
      if (this.memoryContexts) await this.memoryContexts.assertKnown(context);
      const erased = await this.#engine(() => context.sessions.eraseUser(userId));
      if (erased.pending) throw new HttpError(503, 'memory_engine_unavailable', 'Memory deletion is still in progress. Retry before deleting the account.');
      deleted ||= erased.deleted;
    }
    await this.overlay.purgeUser(userId);
    await this.overlay.forgetAccount(userId);
    return { deleted, pending: false };
  }

  /**
   * No engine deletion is asked while an extraction of the account still runs. OpenViking's user deletion waits for the user's
   * tasks and fails when one outlives that wait; an extraction that met the deletion's fence never finished (v0.5.1.1), so the
   * deletion failed and every retry waited on the same task — three throwaway accounts stayed undeletable on 2026-10-27 until
   * the engine was restarted. The ledger's pending commits name their tasks; past `waitMs` the deletion is refused as still in
   * progress (the same 503 an unfinished engine deletion gives), to be asked again.
   * @param {string} userId @param {any[]} views
   */
  async #settleExtractions(userId, views, { waitMs = this.settleExtractionsMs, pollMs = 500 } = {}) {
    if (typeof this.overlay?.openCommits !== 'function') return;
    const open = (await this.overlay.openCommits({ userId, limit: 100 })).filter((commit) => commit.state === 'pending' && commit.taskId);
    if (!open.length) return;
    const context = views.find((view) => view.kind === 'owned') ?? views[0];
    if (typeof context?.sessions?.task !== 'function') return;
    const deadline = Date.now() + waitMs;
    for (const commit of open) {
      for (;;) {
        const task = await context.sessions.task(userId, commit.taskId).catch(() => null);
        if (!task || !['pending', 'running'].includes(String(task.status ?? '').toLowerCase())) break;
        if (Date.now() >= deadline) throw new HttpError(503, 'memory_engine_unavailable', 'Memory is still being written. Retry the deletion shortly.');
        await new Promise((resolve) => { setTimeout(resolve, pollMs); });
      }
    }
  }

  /** The account's memories as the engine's own pack, for the account export. @param {string} userId */
  async exportPack(userId) {
    this.#assertConfigured();
    await this.sourceDeletion?.assertNativeExportSafe(userId);
    const sourceVersion=this.sourceDeletion ? await this.sourceDeletion.version(userId) : null;
    const views = await this.#contexts(userId);
    /** @type {import('fflate').Zippable} */
    const entries = {};
    const manifest = [];
    let bytes = 0;
    for (const context of views) {
      if (this.memoryContexts) await this.memoryContexts.assertKnown(context);
      // Engine packs include stale summaries and raw files, outside the withdrawal readers.
      // Export readable current bodies when those readers are composed; never export undo before-images.
      let pack;
      if (this.history || this.overlay.memoryForgetBody || this.overlay.deferredSummaryRebuildEnabled === true) {
        /** @type {import('fflate').Zippable} */
        const current = {};
        /** @type {{path:string,type:string,sha256:string}[]} */
        const files = [];
        /** @type {{path:string,title:string|null}[]} */
        const titles = [];
        let contentBytes = 0;
        for (const file of await this.files(userId, {context:this.memoryContexts ? context : null})) {
          if (!file.uri.startsWith(`${context.userRoot}/memories/`)) continue;
          const body = await fenceWithdrawnMemoryBody(this.overlay, userId, file.uri, file.body, file.namespaceId);
          if (!body?.trim() || file.type === 'profile' && !profileStatements(body).length) continue;
          // Filenames can themselves state a removed fact. Opaque names are stable within this pack.
          const path = `memories/${contentHash(file.uri).slice(0,24)}.md`;
          const data = Buffer.from(body);
          contentBytes += data.byteLength;
          if (bytes + contentBytes > MAX_NATIVE_PACK_BYTES) throw new HttpError(413, 'memory_export_too_large', 'The native memory export exceeds the account archive limit.');
          current[path] = data;
          files.push({path,type:file.type,sha256:contentHash(body)});
          titles.push({ path, title: nativeExportTitle(body) });
        }
        current['titles.json'] = Buffer.from(JSON.stringify({ schemaVersion: 1, files: titles }, null, 2));
        current['manifest.json'] = Buffer.from(JSON.stringify({schemaVersion:1,files,titles:'titles.json',
          note:'仅包含当前可用的记忆；已撤回的内容和临时副本不在导出中。'}));
        pack = Buffer.from(zipSync(current));
      } else pack = await this.#engine(() => context.sessions.exportPack(userId));
      bytes += pack.byteLength;
      if (bytes > MAX_NATIVE_PACK_BYTES) throw new HttpError(413, 'memory_export_too_large', 'The native memory export exceeds the account archive limit.');
      if (views.length === 1) {
        await this.sourceDeletion?.assertNativeExportSafe(userId);
        if(this.sourceDeletion && await this.sourceDeletion.version(userId)!==sourceVersion)throw new HttpError(409,'memory_source_cleanup_busy','The memory sources changed during export.');
        return pack;
      }
      const name = context.kind === 'owned' ? 'personal.zip' : `projects/${context.namespaceId}.zip`;
      entries[name] = [pack, { level: 0 }];
      manifest.push({ path: name, namespaceId: context.namespaceId, projectId: context.projectId, policyRef: context.policyRef ?? null,
        bytes: pack.byteLength, sha256: createHash('sha256').update(pack).digest('hex') });
    }
    entries['manifest.json'] = Buffer.from(JSON.stringify({ schemaVersion: 1, packs: manifest }, null, 2));
    await this.sourceDeletion?.assertNativeExportSafe(userId);
    if(this.sourceDeletion && await this.sourceDeletion.version(userId)!==sourceVersion)throw new HttpError(409,'memory_source_cleanup_busy','The memory sources changed during export.');
    return Buffer.from(zipSync(entries));
  }
}
