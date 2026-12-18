import { REMOVED_CLAIMS_FENCE, revisionCopies } from "../../../packages/domain/src/revisionCopies.mjs";
import { mergeRecallReceipt } from './memoryRecallReceipt.mjs';
import { sourcePrivacyOf } from '@evimed/domain';
import { sourceReceiptState } from './memorySourceReceipts.mjs';
import {RuntimePromptStops} from './runtimePromptStops.mjs';
import { mergeInputAttribution } from "./geoNativeInputs.mjs";
import { normalizeDisabledPlatformSkills, normalizeDisabledBuiltinPlugins } from '@evimed/domain/platform-skill-policy';
import { reviewDeliveredRegister } from "./reportRegisterJudge.mjs";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ANALYSIS_NOT_RUN_CODE, FILE_DELIVERABLE_KIND, availableRunActions, availableRunStepActions, compareArtifacts, contractUsesClaimMatrix, fileFormatIssues, methodSourceIdentifierShapesIn, runIsStalled } from "@evimed/domain";
import { clinicalStudyIdentityChecks } from "@evimed/domain/clinical-evidence";
import {
  HttpError,
  assertNoSymlinkPath,
  normalizeWorkspaceRelativePath,
  openScopedFileNoFollow,
  openScopedDirectoryNoFollow,
  randomId,
  readTextFileNoFollow,
  readStableFileHandle,
  safeId,
  withProjectStorageMutation,
  writeFileAtomicNoFollow,
  writeFileExclusiveNoFollow,
} from "./security.mjs";
import {
  citationIntegrityIssues,
  claimVerification,
  clinicalEvidencePackageErrorCode,
  validateClinicalEvidencePackage,
} from "./clinicalEvidenceQuality.mjs";
import { delegatedChildrenOf, socketToolResult, transcriptToLedgerMessages } from "./dshRuntimeAdapter.mjs";
import { transcriptPath, readVerifiedRunTranscript } from "./runTranscripts.mjs";
import {
  clinicalSafetyCautionNotice,
  countTerminalNotices,
  describedQualityNotices,
  maxQualityNotices,
  normalizeQualityNotices,
  noticeCodePattern,
  noticeText,
  runNotice,
  runSideDegradedNotice,
} from "./runNotices.mjs";
import { describeRunArtifacts, describeRunArtifactRoles, isOrdinaryConversation } from "./runArtifacts.mjs";
import { withoutOtherRunsJobFiles, workspaceChangedFiles } from "./runWorkspaceChanges.mjs";
import { foreignDeliverableIds, overlappingRuns, withoutOtherSessionsFiles } from "./runArtifactAttribution.mjs";
import { isGoalContinuation } from "./researchGoalState.mjs";
import { SCHEDULE_ROUTE } from "./notificationService.mjs";
import { pickMainDocuments } from "./terminalPresentation.mjs";
import { normalizeRunEstimate } from "./runRoute.mjs";
import {
  assembleRunProgress,
  claimSummaryOf,
  foldToolEvent,
  normalizeRunUsage,
  normalizeStoredDeliverables,
  normalizeStoredProgress,
  observedCallsFromHistory,
  progressChildren,
  progressDigest,
  runDeliverables,
} from "./runProgress.mjs";
// The three classifications of a failure — repairable package, recoverable
// source, terminal source — moved into the domain when the run side started
// needing them too. They are re-exported here because the ledger's callers and
// its tests have always imported them from this module, and because a second
// definition is exactly the drift the move was made to stop. The ledger itself
// reads only the first: the run side retries on the second (`run-policy`), and
// no tool failure decides a run's verdict any more (`terminalFromMessages`).
import {
  CONNECTOR_CREDENTIAL_IDS,
  PLAN_ITEM_STATES,
  SOCKET_TOOL_NAMES,
  capabilityBriefTask,
  capabilityTitle,
  connectorForMissingCode,
  declaredOutputCopies,
  deliverablePath,
  deliverableIdOfPath,
  gateIssueSeverity,
  isContractKind,
  isMcpToolName,
  isRawToolCallText,
  isSocketToolName,
  mcpToolBaseName,
  mcpToolName,
  recoverableEvidenceSourceErrorCodes,
  repairableEvidencePackageErrorCodes,
  runPhase,
  terminalEvidenceSourceErrorCodes,
  toolViewPhrase,
  transition as domainTransition,
  transitionEvents,
  validateDeliveryReceipt,
  briefFileForSession,
  receiptFilesFor,
  runStateFileFor,
  runStateFileForSession,
  workspaceLayout,
} from "@evimed/domain";

// Pharmacist-authored cautions, shown to the reader as SAFETY notices (S5,
// 2026-09-18). Imported on a line of its own so the ledger's own import list
// stays as it is.
import { METHOD_MOUNT_REASONS, clinicalSafetyCautionHits, isResearcherOwnedWork, isVerificationRun, usagePurposeOfRun } from "@evimed/domain";
// The evidence type stamped beside each preserved capture (C8), which a
// claim's structured GRADE certainty is read against (S6, 2026-09-18). A line
// of its own for the same reason as the one above.
import { sourceTypeOfSidecar, sourceTypeSidecarPath } from "@evimed/domain";
import { PACKAGE_SOURCE_ARTIFACT_LIMIT } from "@evimed/domain/clinical-evidence";
// The manifest's `citedSourcesRecorded`, one implementation for both sides
// (2026-09-28): it used to be written out here, where the run never saw it.
import {
  EMPTY_SNAPSHOT_MESSAGE,
  EVIDENCE_SNAPSHOT_FILE,
  INVALID_SNAPSHOT_MESSAGE,
  NOT_OBJECT_SNAPSHOT_MESSAGE,
  UNRECORDED_LIMIT,
  auditCitedSources,
  citationUrlDefects,
  citationUrlDefectsByLine,
  platformCardCitationMessage,
  platformCardCitations,
  platformCardCitationsByLine,
  unrecordedCitationMessage,
  unretrievedCitationMessage,
} from "@evimed/domain";
import { recordPlatformContentCited } from "./evidenceCitationMetrics.mjs";
import { engineRunRecords, isRunRecordPath, topicJobOmitted, worstEngineRecord } from "./engineRunRecord.mjs";
import { firstUsefulFile, normalizeStoredResearchOutcome, researchOutcome } from "./runResearchOutcome.mjs";
import { DeadlineError, withDeadline } from "./deadline.mjs";
import { normalizePagesRead } from "./webReadPages.mjs";
import { noteIsolatedFailure } from "./isolatedFailure.mjs";

export { repairableEvidencePackageErrorCodes, recoverableEvidenceSourceErrorCodes, terminalEvidenceSourceErrorCodes };

/** @typedef {import('./runNotices.mjs').StoredNotice} StoredNotice */

// Exported for its own direct test: constructing a ledger event sequence that
// reaches this function while also being illegal under the *phase* table, but
// not under any of `foldEvents`' own (much stricter) corruption checks, is not
// reachable through the public `AgentRunStore` API — which is the point of
// those checks — so the adjacency logic itself needs a seam.
export { runPhaseHistory };

// Exported for its own test: the two-kernel resolution rule is not reachable
// from the public API without standing up a whole run, and the rule itself is
// what a future kernel change would break.
export { readRequiredFile as readRequiredFileForTest };
export { serializeNext as ledgerTextForTest };
// The offline UI fixture writes a synthetic terminal event under the same
// project lock; it must follow the ledger's segment and byte-budget rules too.
export { writeNextLedger as appendRunLedgerEvent };
// A notice the platform raises about a run, for the composition root's own
// notices (memory extraction) — one constructor, so a notice raised there is
// shaped like every other one.
export { runNotice };

const ledgerFileName = "runs.jsonl";
const terminalStatuses = new Set(["succeeded", "failed", "canceled"]);
/** The events a root session emits while one of its turns is going on. */
const ROOT_TURN_ACTIVITY = new Set(["turn/start", "step/start", "message/user", "message/assistant", "assistant/delta", "tool/call"]);
const startFields = new Set(["sessionId"]);
const dispatchFields = new Set([
  "sessionId",
  "dispatchId",
  "dispatchFingerprint",
  "automated",
  // A person is waiting on this dispatch (an interactive route, a messaging channel): waking the
  // runtime waits for a free slot instead of refusing. Read by `dispatch` itself, not recorded.
  "waitForRoom",
  "estimatedMinutes",
  "question",
  // The platform's whole brief, when it is not the question the reader asked: a scheduled task's execution shows the
  // researcher's instruction as its question and holds the episode's brief here, for the delivery gate and the run's context.
  "brief",
  "effectiveAgentId",
  "effectiveAgentVersion",
  "effectiveRuntimeAgent",
  "effectiveRouteReason",
  "effectiveProducts",
  // This dispatch is a turn of the capability it names although the conversation is bound to another: a module's own step run in
  // the study's conversation (the control plane's dispatcher alone sets it; the public dispatch route never takes it from a caller).
  "routedOverBinding",
]);
const dispatchStatuses = new Set(["dispatching", "accepted", "unknown", "rejected"]);
/** An evidence card's id (`evidenceOrigins.mjs`), the one shape a run's `originCardId` may take. */
const originCardIdPattern = /^ec_[A-Za-z0-9]{8,64}$/;
const defaultMaxRuns = 1000;
const defaultMaxBytes = 1024 * 1024;
// Derived prefix state only: bounded across projects, including unusually large histories.
const maxLedgerPrefixProjects = 8;
const maxLedgerPrefixBytes = 16 * 1024 * 1024;
// How many gate issues one deliverable frame carries. The repair loop sends the
// whole list to the run; a reader needs the shape of the problem, not 300 lines.
const maxDeliverableIssues = 40;
const maxArtifacts = 64;
/** How many folder levels below `deliverables/<id>/` a package's files are read from (`figures/`, `tables/a/`). */
const maxDeliverableDepth = 2;
/** The largest engine run record read at a run's end (`#researchFacts`). A run record is a few kilobytes; a larger file is no record. */
const ENGINE_RECORD_MAX_BYTES = 1024 * 1024;
const maxObservedChildSessions = 64;

// Which rule picked the agent: `matched:adr-analysis`, `matched:named:peer-review`
// `llm:0.83` or `jev:0.83`. Recording the decision without the reason makes a wrong route
// indistinguishable from a right one taken for the wrong reason — the regex
// firing on a stray word and the classifier answering at 0.76 look identical in
// the ledger, and there is no way to tell which layer to fix.
const routeReasonPattern = /^[a-z][a-z0-9_.:-]{0,63}$/;
// What an adopted run is marked with, in the one field a reader and
// `reserveRun` both look at.
const adoptedRouteReason = "adopted:runtime-ui";

/** A LoopX goal id as the kernel's continuation source carries it. */
const loopxGoalIdPattern = /^[A-Za-z0-9_.:-]{1,256}$/;

/**
 * Which goal an automatic turn works on and which run set that goal, read by shape like the fields around it.
 * @param {any} value @returns {{ id: string, runId: string | null } | null}
 */
function normalizeRunGoal(value) {
  if (!value || typeof value !== "object" || typeof value.id !== "string" || !loopxGoalIdPattern.test(value.id)) return null;
  return { id: value.id, runId: typeof value.runId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value.runId) ? value.runId : null };
}

/** Whether a transcript message names a LoopX goal id as a whole token — the `loopx` command that creates a goal prints it. */
function mentionsGoal(message, goalId) {
  // The id's own alphabet is letters, digits and `_.:-`; only the dot means anything to a pattern.
  const token = new RegExp(`(?<![A-Za-z0-9_.:-])${goalId.replace(/\./g, "\\.")}(?![A-Za-z0-9_.:-])`);
  return (message.parts ?? []).some((part) => part.type === "tool"
    ? token.test(part.output ?? "") || token.test(JSON.stringify(part.input ?? {}))
    : token.test(part.text ?? ""));
}

/**
 * The run a LoopX goal's automatic turn continues: the researcher's turn that set the goal, never merely the last turn — a
 * question asked between two automatic turns is a run of its own, and a continuation that took its question and contract would
 * be listed, routed and charged as that question. In order: an earlier automatic turn of the same goal (it names the goal's run);
 * the earliest turn of the session whose messages carry the goal's id (the `loopx` command that created the goal prints it); and,
 * when neither is there, the latest turn the researcher asked before this one.
 * @param {any[]} knownRuns @param {import('@evimed/domain').RunTranscript} transcript @param {string} sessionId
 * @param {{ startSeq: number, time: number }} turn @param {string | null} goalId
 */
function goalAnchorRun(knownRuns, transcript, sessionId, turn, goalId) {
  const own = knownRuns.filter((item) => item.sessionId === sessionId);
  const asked = (item) => item && !item.automated ? item : null;
  if (goalId) {
    const recorded = own.find((item) => item.goal?.id === goalId && item.goal.runId);
    const setter = recorded ? asked(own.find((item) => item.id === recorded.goal.runId)) : null;
    if (setter) return setter;
    const named = (transcript.turns ?? [])
      .filter((candidate) => candidate.startSeq < turn.startSeq)
      .sort((left, right) => left.startSeq - right.startSeq)
      .find((candidate) => transcript.messages.some((message) => message.turnStartSeq === candidate.startSeq
        && message.source !== "loopx-continuation" && mentionsGoal(message, goalId)));
    const creator = named ? asked(own.find((item) => item.nativeTurn?.startSeq === named.startSeq)) : null;
    if (creator) return creator;
  }
  return own.filter((item) => !item.automated && Date.parse(item.startedAt) <= turn.time)
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0] ?? null;
}

/**
 * The run whose question a late answer settles: the turn that made the `ask_user_question` call, found by the call's id in the
 * transcript. A turn the ledger has not adopted (or an id the transcript no longer holds) leaves the researcher's latest earlier
 * turn, so the work that follows is never filed as a question of its own.
 * @param {any[]} knownRuns @param {import('@evimed/domain').RunTranscript} transcript @param {string} sessionId
 * @param {{ startSeq: number, time: number }} turn @param {string | null} callId
 */
function replyAnchorRun(knownRuns, transcript, sessionId, turn, callId) {
  const own = knownRuns.filter((item) => item.sessionId === sessionId);
  if (callId) {
    const asking = transcript.messages.find((message) => Number.isSafeInteger(message.turnStartSeq)
      && Number(message.turnStartSeq) < turn.startSeq
      && (message.parts ?? []).some((part) => part.type === "tool" && part.callId === callId));
    const asker = asking ? own.find((item) => item.nativeTurn?.startSeq === asking.turnStartSeq) : null;
    if (asker) return asker;
  }
  return own.filter((item) => !item.automated && Date.parse(item.startedAt) <= turn.time)
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0] ?? null;
}

/**
 * The words of a late answer, for the one place a run needs a line to be called by when no earlier turn can lend its question:
 * the labels the person chose and what they typed, read out of the structured payload the kernel wrote.
 * @param {string} text
 */
function replyAnswerText(text) {
  try {
    const answers = JSON.parse(text)?.answers;
    if (!Array.isArray(answers)) return text;
    const said = answers.flatMap((answer) => [...(Array.isArray(answer?.selected) ? answer.selected : []), answer?.custom])
      .filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim());
    return said.length ? said.join("；") : text;
  } catch {
    return text;
  }
}

/**
 * How many mid-run corrections one run accepts.
 *
 * A bound rather than a preference. Every correction is another instruction the
 * run has to hold in a context it is already spending, and an unbounded stream
 * of them keeps a run alive for as long as somebody keeps typing — which is a
 * budget the dispatch-time limits cannot see. Three is generous for the thing
 * this exists for: noticing part-way through that the question was wrong.
 */
export const MAX_RUN_CORRECTIONS = 3;

function invalid(message) {
  return new HttpError(400, "invalid_agent_run", message);
}

function ledgerFile(project) {
  return path.join(project.metaDir, ledgerFileName);
}

function assertObject(value, message) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(message);
  return value;
}

function assertOnlyFields(value, allowed) {
  const unknown = Object.keys(value).filter((field) => !allowed.has(field));
  if (unknown.length > 0) throw invalid(`Unknown agent run field(s): ${unknown.sort().join(", ")}.`);
}

function normalizeStartInput(input) {
  assertObject(input, "Agent run start payload must be an object.");
  assertOnlyFields(input, startFields);
  return { sessionId: safeId(input.sessionId, "research session id") };
}

const maxQuestionPreview = 160;

function questionPreview(value) {
  if (typeof value !== "string") return null;
  // What the person asked, without the capability card's naming line: twelve
  // runs of one capability were listed under twelve copies of 「请以「X」能力完成
  // 以下任务：」 (B §4b). The capability itself is on the run as its route.
  const collapsed = capabilityBriefTask(value).task.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return collapsed.length > maxQuestionPreview ? `${collapsed.slice(0, maxQuestionPreview)}…` : collapsed;
}

/** What a run is called, and where that name came from (C3). */
const titleSources = new Set(["auto", "question", "user"]);
const maxRunTitle = 80;
const maxDerivedTitle = 40;

/**
 * A title a run may carry: one line, bounded, and not blank. The same rule
 * for the researcher's own and the model's, because both are shown in the
 * same place.
 * @param {unknown} value @returns {string | null}
 */
export function normalizeRunTitle(value) {
  if (typeof value !== "string") return null;
  const line = [...value].map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char)).join("")
    .replace(/\s+/g, " ").trim();
  if (!line || [...line].length > maxRunTitle) return null;
  return line;
}

/**
 * The title a run has before anyone named it: what was asked, else the
 * capability it was routed to, else a plain placeholder. Marked `question`,
 * which is what an automatic title replaces and a researcher's never is.
 * @param {Record<string, any>} run
 */
function derivedRunTitle(run) {
  const question = typeof run.question === "string" ? [...run.question] : [];
  if (question.length) {
    return question.length > maxDerivedTitle ? `${question.slice(0, maxDerivedTitle - 1).join("")}…` : question.join("");
  }
  return capabilityTitle(run.effectiveAgentId) ?? "未命名的任务";
}

const maxEffectiveProducts = 8;
const productKindPattern = /^[a-z][a-z0-9-]{0,62}$/;

/**
 * The contract kinds a dispatch names — the products of a capability that
 * produces several which this run is sent for (`AgentRegistry.get(id,
 * { products })` narrows the delivery gate to them). Null when none are named,
 * which is every run of a capability with one product. A dispatch that names
 * them badly is refused; a record read back that carries them badly reads as
 * naming none, so an old ledger can never be the reason a run is not listed.
 * @param {unknown} value @param {{ strict?: boolean }} [options]
 * @returns {readonly string[] | null}
 */
function normalizeEffectiveProducts(value, { strict = false } = {}) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > maxEffectiveProducts
    || value.some((kind) => typeof kind !== "string" || !productKindPattern.test(kind))) {
    if (strict) throw invalid("Effective products must be a short list of contract kinds.");
    return null;
  }
  const unique = [...new Set(value)];
  return unique.length > 0 ? Object.freeze(unique) : null;
}

/**
 * The products a run's delivery is held to: the ones its dispatch named
 * (`effectiveProducts`), and for a turn typed into the conversation — which no
 * orchestrator dispatched and so named none — the ones its own plan declared it
 * would deliver for the capability the conversation is bound to.
 *
 * A native turn bound to a capability that produces several (a 虚拟临床研究
 * conversation) was held to every one of its products, whatever it had planned:
 * a turn that planned the patients alone was marked for the comparability table
 * and the simulation report it never took on. Each planned item names its
 * capability and its contract kind, so the plan is the turn's own account of what
 * it owes. A plan that declares nothing for the bound capability — no plan, or
 * items of other capabilities only — narrows nothing, and the turn is held to all
 * of it, as it was; so is a kind the capability does not produce
 * (`AgentRegistry.get` ignores it).
 * @param {Record<string, any>} run
 * @returns {readonly string[] | null}
 */
function deliveryProducts(run) {
  if (run.effectiveProducts) return run.effectiveProducts;
  if (!run.nativeTurn || !run.effectiveAgentId) return null;
  const items = Array.isArray(run.nativeWorkflow?.plan?.items) ? run.nativeWorkflow.plan.items : [];
  const declared = items
    .filter((/** @type {any} */ item) => String(item?.capability ?? "").trim() === run.effectiveAgentId && typeof item?.contractKind === "string")
    .map((/** @type {any} */ item) => item.contractKind);
  return normalizeEffectiveProducts(declared);
}

/** @param {unknown} value */
function normalizeDispatchFingerprint(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw invalid("Dispatch fingerprint must be a SHA-256 digest.");
  return value;
}

/** Fingerprinted callers cannot reuse a request key for another payload or conversation.
 * @param {any} run @param {string} sessionId @param {string | null} fingerprint */
function assertDispatchIdentity(run, sessionId, fingerprint) {
  if ((fingerprint != null || run.dispatchFingerprint != null)
    && (run.sessionId !== sessionId || run.dispatchFingerprint !== fingerprint)) {
    throw new HttpError(409, "agent_run_dispatch_conflict", "This request id already belongs to another research request.");
  }
}

function normalizeDispatchInput(input) {
  assertObject(input, "Agent run dispatch payload must be an object.");
  assertOnlyFields(input, dispatchFields);
  const routeValues = [input.effectiveAgentId, input.effectiveAgentVersion, input.effectiveRuntimeAgent];
  if (routeValues.some((value) => value != null) && !routeValues.every((value) => typeof value === "string" && value.trim())) {
    throw invalid("Effective specialist identity must be supplied as one complete triple.");
  }
  if (input.effectiveAgentId != null && !/^[a-z0-9][a-z0-9-]{1,62}$/.test(input.effectiveAgentId)) {
    throw invalid("Effective specialist id is invalid.");
  }
  if (input.effectiveAgentVersion != null && !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(input.effectiveAgentVersion)) {
    throw invalid("Effective specialist version is invalid.");
  }
  if (input.effectiveRuntimeAgent != null && !/^evimed-[a-z0-9][a-z0-9-]{1,62}$/.test(input.effectiveRuntimeAgent)) {
    throw invalid("Effective runtime agent is invalid.");
  }
  if (input.effectiveRouteReason != null && !routeReasonPattern.test(input.effectiveRouteReason)) {
    throw invalid("Effective route reason is invalid.");
  }
  const effectiveProducts = normalizeEffectiveProducts(input.effectiveProducts, { strict: true });
  if (effectiveProducts && input.effectiveAgentId == null) throw invalid("Effective products need the specialist they belong to.");
  if (input.automated != null && typeof input.automated !== "boolean") throw invalid("automated must be a boolean.");
  if (input.routedOverBinding != null && typeof input.routedOverBinding !== "boolean") throw invalid("routedOverBinding must be a boolean.");
  if (input.routedOverBinding === true && input.effectiveAgentId == null) throw invalid("A turn routed over the binding needs the specialist it is a turn of.");
  if (input.waitForRoom != null && typeof input.waitForRoom !== "boolean") throw invalid("waitForRoom must be a boolean.");
  const estimatedMinutes = input.estimatedMinutes == null ? null : normalizeRunEstimate(input.estimatedMinutes);
  if (input.estimatedMinutes != null && !estimatedMinutes) throw invalid("estimatedMinutes must be { min, max } minutes.");
  return {
    sessionId: safeId(input.sessionId, "research session id"),
    dispatchId: safeId(input.dispatchId, "agent run dispatch id"),
    dispatchFingerprint: input.dispatchFingerprint == null ? null : normalizeDispatchFingerprint(input.dispatchFingerprint),
    // Started by a harness rather than a person; read by the inbox, which
    // records such a run's completion without notifying anyone (C1).
    automated: input.automated === true,
    // How long the route it took should take, as the dispatcher knew it (C3).
    estimatedMinutes,
    // What the reader asked, kept short. A run list identified only by
    // run_cf7f08fa4b78… is a list of hashes: thirty analyses side by side and
    // no way to tell which is which without opening each one.
    //
    // This is the only form of the question that reaches runs.jsonl. The ledger
    // has a byte ceiling (defaultMaxBytes) that a burst of progress events has
    // already burst once, at 1048462 of 1048576, and the run after it could not
    // start; briefs run to several thousand characters each.
    question: questionPreview(input.question),
    // The whole brief, for the delivery gate. Never serialized: it is held in
    // memory on the store (dispatchedBriefs) and passed straight to
    // validateClinicalEvidencePackage. It is the question unless the dispatcher
    // says the brief is more than what the reader asked (`brief`).
    briefText: typeof input.brief === "string" && input.brief.trim() ? input.brief
      : typeof input.question === "string" && input.question.trim() ? input.question : null,
    effectiveAgentId: input.effectiveAgentId ?? null,
    effectiveAgentVersion: input.effectiveAgentVersion ?? null,
    effectiveRuntimeAgent: input.effectiveRuntimeAgent ?? null,
    effectiveRouteReason: input.effectiveRouteReason ?? null,
    effectiveProducts,
    routedOverBinding: input.routedOverBinding === true,
  };
}

function sanitizeErrorCode(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw invalid("errorCode must be a string.");
  const normalized = value.trim().toLowerCase();
  return /^[a-z][a-z0-9_.-]{0,63}$/.test(normalized) ? normalized : "runtime_error";
}

// What the verification field is allowed to say, and the whole of it:
//
//   null         every layer of the gate ran, and none of them found anything.
//   "unverified" a layer ran and found something the package cannot self-prove.
//   "unchecked"  a layer did not run at all.
//
// The third value is the one this field was missing. A run whose brief the
// server no longer holds — the brief lived in memory only until 2026-09-18,
// so a restart lost it — has its per-question coverage check skipped entirely, and used to finish
// with verification null: byte-identical, in the one machine-readable field
// operations and the UI read, to a package that passed the check. The same
// package with the brief in hand finished "unverified" with the missing
// question named. Losing the exam paper made the grade go up.
const verificationValues = Object.freeze(["unverified", "unchecked"]);

/** @param {any} value */
function normalizeVerification(value) {
  return verificationValues.includes(value) ? value : null;
}


function normalizeArtifacts(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw invalid("artifacts must be an array.");
  if (value.length > maxArtifacts) throw invalid(`artifacts must contain at most ${maxArtifacts} paths.`);
  const normalized = value.map((item) => {
    try {
      return normalizeWorkspaceRelativePath(item, "artifact path");
    } catch (error) {
      if (error instanceof HttpError) throw invalid(error.message);
      throw error;
    }
  });
  return [...new Set(normalized)].sort();
}

// The byte budget belongs to a segment, not to a project's lifetime. Sealed
// prefixes remain ordinary JSONL; every reader folds the concatenated events.
async function ledgerSegments(project, { includeArchived = false } = {}) {
  await assertNoSymlinkPath(project.rootDir, project.metaDir, { allowMissingTail: true });
  let names;
  try { names = await readdir(project.metaDir); }
  catch (error) { if (error?.code === "ENOENT") return [ledgerFile(project)]; throw error; }
  const tails = names.filter(name => /^runs\.\d{6}\.jsonl$/.test(name)).sort();
  if (tails.some((name, index) => name !== `runs.${String(index + 1).padStart(6, "0")}.jsonl`)
    || (tails.length && !names.includes(ledgerFileName))) throw corrupt("Agent run ledger has missing segments.");
  // The archive also carries older numbered backups. They are never replayed by the run store.
  const archived = includeArchived ? names.filter(name => /^runs\.jsonl\.[1-9]\d*$/.test(name))
    .sort((a, b) => Number(b.split('.').at(-1)) - Number(a.split('.').at(-1))) : [];
  return [...archived.map(name => path.join(project.metaDir, name)), ledgerFile(project), ...tails.map(name => path.join(project.metaDir, name))];
}

async function readLedgerSegment(project, file, maxBytes, allowMissing = false, metadata = null) {
  let opened;
  try {
    opened = await openScopedFileNoFollow(project.rootDir, file);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "file_not_found") {
      if (allowMissing) return "";
      throw corrupt("Agent run ledger has a missing segment.");
    }
    throw error;
  }
  try {
    if (!opened.stat.isFile()) throw new HttpError(400, "not_a_file", "Agent run ledger is not a file.");
    if (opened.stat.size > maxBytes) {
      throw new HttpError(413, "agent_runs_too_large", "Agent run ledger exceeds its size limit.");
    }
    if (metadata) metadata.push(ledgerSegmentMetadata(file, await opened.handle.stat({ bigint: true })));
    return await opened.handle.readFile("utf8");
  } finally {
    await opened.handle.close();
  }
}

async function readLedgerText(project, maxBytes, files = null) {
  files ??= await ledgerSegments(project);
  const texts = [];
  for (const file of files) texts.push(await readLedgerSegment(project, file, maxBytes, files.length === 1));
  return texts.map(text => text && !text.endsWith("\n") ? `${text}\n` : text).join("");
}

/** Metadata is read through the same scoped, no-follow handles as the bytes.
 * ctime additionally detects same-size in-place edits whose mtime was restored.
 * A new tail changes the ordered names and makes the former tail part of this key. */
function ledgerSegmentMetadata(file, info) {
  return { bytes: Number(info.size), signature: [path.basename(file), info.size, info.mtimeNs, info.ctimeNs, info.ino, info.dev].join(":") };
}

function prefixSignature(files, rows) {
  return { signature: [...files.map(file => path.basename(file)), ...rows.map(row => row.signature)].join("|"),
    bytes: rows.reduce((sum, row) => sum + row.bytes, 0) };
}

async function ledgerPrefixSignature(project, files, maxBytes) {
  const rows = [];
  for (const file of files.slice(0, -1)) {
    const opened = await openScopedFileNoFollow(project.rootDir, file);
    try {
      const info = await opened.handle.stat({ bigint: true });
      if (!info.isFile() || info.size > BigInt(maxBytes)) throw corrupt("Agent run prefix metadata is invalid.");
      rows.push(ledgerSegmentMetadata(file, info));
    } finally { await opened.handle.close(); }
  }
  return prefixSignature(files, rows);
}

/** Group ledger events by run id in one linear pass (O(E)).
 * @param {readonly Record<string, any>[]} events */
function groupEventsByRun(events) {
  /** @type {Map<string, Record<string, any>[]>} */
  const grouped = new Map();
  for (const event of events) {
    if (typeof event?.id !== "string") continue;
    let list = grouped.get(event.id);
    if (!list) {
      list = [];
      grouped.set(event.id, list);
    }
    list.push(event);
  }
  return grouped;
}

function ledgerInputKey(id, requestId) {
  return `${String(id).length}:${id}${String(requestId).length}:${requestId}`;
}

/** Derived diagnostic and input-deduplication state, never retained raw events. */
function ledgerPrefixState(events, runs, sourceBytes) {
  const grouped = new Map();
  const inputKeys = new Set(), correctionKeys = new Set();
  for (const event of events) {
    const own = grouped.get(event.id) ?? [];
    own.push(event); grouped.set(event.id, own);
    if (event.event !== "kernel-request") continue;
    if (event.steerRequestId !== undefined) inputKeys.add(ledgerInputKey(event.id, event.steerRequestId));
    if (event.kind === "steer") {
      for (const id of [event.steerRequestId, ...(Array.isArray(event.requestIds) ? event.requestIds : [])]) {
        if (id !== undefined) correctionKeys.add(ledgerInputKey(event.id, id));
      }
    }
  }
  const phases = new Map([...grouped].map(([id, rows]) => [id, foldRunPhaseHistory(rows, id)]));
  // Estimate from bytes already stat'ed, with room for UTF-16 and object overhead.
  const bytes = 4 * sourceBytes + 512 * (runs.size + phases.size + inputKeys.size + correctionKeys.size);
  for (const row of runs.values()) deepFreezeLedgerRow(row);
  for (const row of phases.values()) deepFreezeLedgerRow(row);
  return { runs, phases, inputKeys, correctionKeys, bytes };
}

async function sweepLedgerTemps(project) {
  const parent = await openScopedDirectoryNoFollow(project.rootDir, project.metaDir, { create: true });
  try {
    for (const name of await readdir(parent.path)) {
      const writer = /^\.runs\.\d{6}\.jsonl\.(\d+)\.(\d+)\.tmp_[A-Za-z0-9_-]+$/.exec(name);
      if (writer && (Number(writer[1]) === process.pid || Number(writer[2]) < Date.now() - 5 * 60_000)) {
        await rm(path.join(parent.path, name), { force: true });
      }
    }
  } finally { await parent.handle.close(); }
}

/** All callers hold the process-local project storage mutation lock.
 * A rollover exclusively publishes a new segment; another process winning that
 * filename makes us reread the tail instead of replacing its events.
 * `pending` is the adopted placeholder's cancellation, committed with its replacement start. */
async function writeNextLedger(project, event, maxBytes, rotationEnabled = false, pending = [], invalidatePrefix = (..._files) => {}) {
  // The outer admission lock is keyed by product id. Publication also serializes
  // aliases of the same on-disk ledger in this process; multiple web writers on
  // one volume remain unsupported. Foreign temps have a five-minute grace period.
  const diskLock = { userId: "run-ledger-files", id: path.resolve(project.metaDir) };
  if (rotationEnabled) await withProjectStorageMutation(diskLock, () => sweepLedgerTemps(project));
  for (;;) {
    const files = await ledgerSegments(project);
    const tail = files.at(-1);
    const previousText = await readLedgerSegment(project, tail, maxBytes, files.length === 1);
    const events = parseEvents(previousText);
    let text;
    try { text = serializeNext([...events, ...pending], event, maxBytes); }
    catch (error) {
      if (!rotationEnabled || !(error instanceof HttpError) || error.code !== "agent_runs_too_large") throw error;
      // Validate the whole batch before publishing a new filename. An individual
      // oversized event still fails without partially mutating the ledger.
      text = serializeNext(pending, event, maxBytes);
      if (files.length > 999999) throw corrupt("Agent run ledger has too many segments.");
      const next = path.join(project.metaDir, `runs.${String(files.length).padStart(6, "0")}.jsonl`);
      invalidatePrefix(); // Includes a failed/conflicting publication and its retry.
      try {
        await withProjectStorageMutation(diskLock, async () => {
          // An exclusive empty claim has exactly one name, including if this
          // process dies here. Empty tails are valid for every ledger reader.
          const claim = await openScopedFileNoFollow(project.rootDir, next, {
            flags: fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, createParent: true,
          });
          try { await claim.handle.sync(); } finally { await claim.handle.close(); }
          await writeFileAtomicNoFollow(project.rootDir, next, text, { encoding: "utf8", mode: 0o600 });
          const parent = await openScopedDirectoryNoFollow(project.rootDir, project.metaDir);
          try { await parent.handle.sync(); } finally { await parent.handle.close(); }
        });
      } catch (conflict) {
        if (conflict?.code === "EEXIST") continue;
        throw conflict;
      }
      return {
        sealed: { name: path.basename(tail), bytes: Buffer.byteLength(previousText) },
        opened: { name: path.basename(next), bytes: Buffer.byteLength(text) },
      };
    }
    if (!rotationEnabled) {
      invalidatePrefix(tail);
      await writeFileAtomicNoFollow(project.rootDir, tail, text, { encoding: "utf8", mode: 0o600 });
      return;
    }
    const written = await withProjectStorageMutation(diskLock, async () => {
      // A competing local store may have filled an empty claim or appended since
      // our initial read. Retry the entire batch instead of replacing its bytes.
      if ((await ledgerSegments(project)).at(-1) !== tail
        || await readLedgerSegment(project, tail, maxBytes, files.length === 1) !== previousText) return false;
      invalidatePrefix(tail);
      await writeFileAtomicNoFollow(project.rootDir, tail, text, { encoding: "utf8", mode: 0o600 });
      return true;
    });
    if (written) return;
  }
}

function corrupt(message) {
  return new HttpError(500, "agent_runs_corrupt", message);
}

function parseEvents(text) {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => {
    try {
      const event = JSON.parse(line);
      if (!event || typeof event !== "object" || Array.isArray(event)) throw new Error("shape");
      return event;
    } catch {
      throw corrupt("Agent run ledger contains invalid JSONL.");
    }
  });
}

function storedTimestamp(value, label) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw corrupt(`Agent run ${label} is invalid.`);
  }
  return value;
}

// Cache-owned nested values are immutable. Folds replace rows; public accessors
// detach only the selected rows they return, never every row on a progress tick.
function deepFreezeLedgerRow(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) deepFreezeLedgerRow(value[key], seen);
  return Object.freeze(value);
}

let freezeTestLedgerRows = false;

// The test fixture enables this seam before constructing any store. Production
// keeps shallow row freezing; tests also catch nested in-place mutations.
export function freezeLedgerRowsForTest() {
  freezeTestLedgerRows = true;
}

/** @template {object} T @param {T} value @returns {T} */
function freezeFoldedLedgerRow(value) {
  return freezeTestLedgerRows ? deepFreezeLedgerRow(value) : Object.freeze(value);
}

const terminalBase = Symbol("terminalBase");
const terminalEvent = Symbol("terminalEvent");
const uncheckedAdmission = Symbol("uncheckedAdmission");

// Rows are replaced, never mutated: a shallow map copy resumes the exact same fold.
// Prefix snapshots skip final presentation, which must run only after the tail.
function foldEvents(events, prefix = new Map(), finalize = true) {
  const runs = new Map(prefix);
  for (const event of events) {
    if (event.event === "started") {
      const id = safeStoredId(event.id, "id");
      if (runs.has(id)) throw corrupt("Agent run ledger contains a duplicate start event.");
      const mode = event.mode;
      if (mode !== "open-domain" && mode !== "specialist") throw corrupt("Agent run mode is invalid.");
      const specialist = mode === "specialist";
      if (
        (specialist && ![event.agentId, event.agentVersion, event.runtimeAgent].every((item) => typeof item === "string" && item)) ||
        (!specialist && [event.agentId, event.agentVersion, event.runtimeAgent].some((item) => item !== null))
      ) throw corrupt("Agent run identity is invalid.");
      const effectiveAgentId = event.effectiveAgentId ?? (specialist ? event.agentId : null);
      const effectiveAgentVersion = event.effectiveAgentVersion ?? (specialist ? event.agentVersion : null);
      const effectiveRuntimeAgent = event.effectiveRuntimeAgent ?? (specialist ? event.runtimeAgent : null);
      const effectiveValues = [effectiveAgentId, effectiveAgentVersion, effectiveRuntimeAgent];
      if (effectiveValues.some((item) => item !== null) && !effectiveValues.every((item) => typeof item === "string" && item)) {
        throw corrupt("Agent run effective identity is invalid.");
      }
      if (specialist && (
        effectiveAgentId !== event.agentId
        || effectiveAgentVersion !== event.agentVersion
        || effectiveRuntimeAgent !== event.runtimeAgent
      )) throw corrupt("Specialist run effective identity does not match its session binding.");
      const effectiveRouteReason = event.effectiveRouteReason ?? null;
      if (effectiveRouteReason !== null && !(typeof effectiveRouteReason === "string" && routeReasonPattern.test(effectiveRouteReason))) {
        throw corrupt("Agent run effective route reason is invalid.");
      }
      if (typeof event.model !== "string" || !event.model) throw corrupt("Agent run model is invalid.");
      const startedAt = storedTimestamp(event.startedAt, "startedAt");
      const dispatchId = event.dispatchId == null ? null : safeStoredId(event.dispatchId, "dispatchId");
      const dispatchStatus = event.dispatchStatus ?? (dispatchId ? "dispatching" : "accepted");
      if (!dispatchStatuses.has(dispatchStatus)) throw corrupt("Agent run dispatch status is invalid.");
      runs.set(id, freezeFoldedLedgerRow({
        id,
        dispatchId,
        ...(event.dispatchFingerprint != null ? { dispatchFingerprint: normalizeDispatchFingerprint(event.dispatchFingerprint) } : {}),
        dispatchStatus,
        ...(Object.hasOwn(event, "baselineCursor") ? { baselineCursor: event.baselineCursor } : {}),
        // A dispatch answered before its runtime was up (R-PERF A1): the baseline cursor is read by the run's own task and recorded
        // by a `baseline` event; until then nothing may read this run's transcript, and none was sent.
        ...(event.baselinePending === true ? { baselinePending: true } : {}),
        ...(event.memoryInput ? { memoryInput: event.memoryInput } : {}),
        ...(event.nativeTurn ? { nativeTurn: validateNativeTurn(event.nativeTurn) } : {}),
        ...(event.kernelRequestIds ? { kernelRequestIds: event.kernelRequestIds.map(storedKernelRequestId) } : {}),
        ...(event.personalSkillGeneration ? { personalSkillGeneration: normalizePersonalSkillGeneration(event.personalSkillGeneration) } : {}),
        ...(event.runtimeStartupId ? { runtimeStartupId: safeStoredId(event.runtimeStartupId, "runtime startup id") } : {}),
        ...(event.methodsLoaded ? { methodsLoaded: normalizeMethodDigests(event.methodsLoaded) } : {}),
        sessionId: safeStoredId(event.sessionId, "sessionId"),
        mode,
        agentId: event.agentId,
        agentVersion: event.agentVersion,
        runtimeAgent: event.runtimeAgent,
        effectiveAgentId,
        effectiveAgentVersion,
        effectiveRuntimeAgent,
        effectiveRouteReason,
        ...(normalizeEffectiveProducts(event.effectiveProducts) ? { effectiveProducts: normalizeEffectiveProducts(event.effectiveProducts) } : {}),
        model: event.model,
        // Read through the same preamble rule a new dispatch writes with, so
        // a ledger written before it lists the same way.
        question: typeof event.question === "string" && event.question ? questionPreview(event.question) : null,
        ...(event.automated === true ? { automated: true } : {}),
        // The LoopX goal an automatic turn works on and the run that set it, so the next automatic turn finds that run again.
        ...(normalizeRunGoal(event.goal) ? { goal: normalizeRunGoal(event.goal) } : {}),
        ...(normalizeRunEstimate(event.estimatedMinutes) ? { estimatedMinutes: normalizeRunEstimate(event.estimatedMinutes) } : {}),
        // The session this run's session was forked from (C3), so a branch
        // can be followed back to the conversation it came from.
        ...(typeof event.forkedFrom === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(event.forkedFrom) ? { forkedFrom: event.forkedFrom } : {}),
        // The evidence card this conversation was started from (flywheel F06): read by shape, like the fields around it.
        ...(typeof event.originCardId === "string" && originCardIdPattern.test(event.originCardId) ? { originCardId: event.originCardId } : {}),
        status: "running",
        createdAt: storedTimestamp(event.createdAt, "createdAt"),
        startedAt,
        // The wall-clock instant past which the run is ended (E2-liveness-1, C-05), written once at reservation so a restart cannot
        // move it. A run recorded before it existed has none, and its deadline is computed from `startedAt` (`runDeadlineOf`).
        ...(typeof event.deadlineAt === "string" ? { deadlineAt: storedTimestamp(event.deadlineAt, "deadlineAt") } : {}),
        accountCreatedAt: event.accountCreatedAt == null ? null : storedTimestamp(event.accountCreatedAt, "accountCreatedAt"),
        finishedAt: null,
        durationMs: null,
        errorCode: null,
        artifacts: [],
        unverifiedArtifacts: [],
        verification: null,
        qualityNotices: [],
        observedMessages: 0,
        observedToolCalls: 0,
        observedRunSideActivity: null,
        observedKernelActivity: null,
        lastProgressAt: null,
      }));
      continue;
    }
    if (event.event === "runtime-turn" || event.event === "kernel-request") {
      const id = safeStoredId(event.id, "id");
      const current = runs.get(id);
      if (!current) throw corrupt("Runtime input refers to an unknown run.");
      runs.set(id, freezeFoldedLedgerRow({ ...current,
        ...(event.event === "runtime-turn" ? { nativeTurn: validateNativeTurn(event.nativeTurn) } : {}),
        ...(event.rebased === true ? { nativeWorkflow: null } : {}),
        // A field on an existing event rather than an event kind of its own.
        // `foldEvents` throws on a kind it does not know, so a new kind means a
        // ledger an older control plane cannot read at all; an unknown *field*
        // is simply not folded, which costs the count and nothing else.
        ...(event.kind === "steer" ? { corrections: (current.corrections ?? 0) + 1 } : {}),
        // What the researcher typed, with the request it arrived by and when: the learning loop's evidence (`learningEvidence.mjs`).
        // Bounded here, where the ledger meets its ceiling; the transcript keeps the words whole for as long as it is kept.
        ...(event.kind === "steer" && typeof event.steerText === "string" && event.steerText.trim()
          ? { steers: [...(current.steers ?? []), normalizeSteer(event)].slice(0, MAX_RUN_CORRECTIONS) } : {}),
        kernelRequestIds: [...new Set([...(current.kernelRequestIds ?? []), ...(event.requestIds ?? []).map(storedKernelRequestId)])],
      }));
      continue;
    }
    if (event.event === "native-workflow") {
      const current = runs.get(event.id);
      if (!current?.nativeTurn || event.evidence?.turnStartSeq !== current.nativeTurn.startSeq) throw corrupt("Native workflow proof has no matching input.");
      runs.set(event.id, freezeFoldedLedgerRow({ ...current, nativeWorkflow: event.evidence }));
      continue;
    }
    if (event.event === "baseline") {
      const id = safeStoredId(event.id, "id");
      const current = runs.get(id);
      if (!current || current.baselinePending !== true || (event.baselineCursor !== null && typeof event.baselineCursor !== "string")) {
        throw corrupt("Agent run ledger contains an invalid baseline event.");
      }
      const { baselinePending: _pending, ...rest } = current;
      runs.set(id, freezeFoldedLedgerRow({ ...rest, baselineCursor: event.baselineCursor }));
      continue;
    }
    if (event.event === "dispatch") {
      const id = safeStoredId(event.id, "id");
      const current = runs.get(id);
      if (!current || current.status !== "running" || current.dispatchStatus !== "dispatching") {
        throw corrupt("Agent run ledger contains an invalid dispatch event.");
      }
      if (!["accepted", "unknown", "rejected"].includes(event.status)) {
        throw corrupt("Agent run dispatch event is invalid.");
      }
      runs.set(id, freezeFoldedLedgerRow({ ...current, dispatchStatus: event.status }));
      continue;
    }
    if (event.event === "progress") {
      const id = safeStoredId(event.id, "id");
      const current = runs.get(id);
      // Progress is observational: it never changes a run's status, so a
      // malformed or late one is dropped rather than corrupting the ledger.
      if (!current || current.status !== "running") continue;
      if (!Number.isSafeInteger(event.messages) || event.messages < 0) continue;
      if (!Number.isSafeInteger(event.toolCalls) || event.toolCalls < 0) continue;
      // The run's plan and its progress aggregate, as last observed. Fields on
      // the existing gauge rather than an event kind of their own, so an older
      // control plane reads this ledger and simply does not fold them.
      const deliverables = normalizeStoredDeliverables(event.deliverables);
      const snapshot = normalizeStoredProgress(event.snapshot);
      runs.set(id, freezeFoldedLedgerRow({
        ...current,
        ...(deliverables ? { deliverables } : {}),
        ...(snapshot ? { progress: { deliverables: deliverables ?? current.deliverables ?? [], ...snapshot } } : {}),
        observedMessages: event.messages,
        observedToolCalls: event.toolCalls,
        // The run's own side of the same observation. Absent on a run that
        // writes no projection and on every row written before this field
        // existed, so it is carried only when present rather than defaulted —
        // a default would read as "we observed zero activity", which is a
        // different claim from "we have not been told".
        ...(typeof event.runSideActivity === "string" ? { observedRunSideActivity: event.runSideActivity } : {}),
        ...(typeof event.kernelActivity === "string" && /^[a-f0-9]{64}$/.test(event.kernelActivity)
          ? { observedKernelActivity: event.kernelActivity }
          : {}),
        lastProgressAt: storedTimestamp(event.at, "at"),
        ...(event.trustedProgressAt ? { lastTrustedProgressAt: storedTimestamp(event.trustedProgressAt, "trustedProgressAt") } : {}),
      }));
      continue;
    }
    if (event.event === "artifacts-refreshed") {
      const current = runs.get(event.id);
      if (!current || current.status === "running") throw corrupt("Artifact refresh has no finished run.");
      const artifacts = normalizeStoredArtifacts(event.artifacts);
      const presentedFiles = normalizeStoredArtifacts(event.presentedFiles ?? []);
      const unverifiedArtifacts = normalizeStoredArtifacts(event.unverifiedArtifacts ?? current.unverifiedArtifacts);
      const outputFiles = event.outputFiles ? normalizeStoredArtifacts(event.outputFiles) : null;
      if (!/^[a-f0-9]{64}$/.test(event.transcriptSha256 ?? "") || !/^[a-f0-9]{64}$/.test(event.inventorySha256 ?? "")
        || current.artifacts.some(file => !artifacts.includes(file)) || current.unverifiedArtifacts.some(file => !unverifiedArtifacts.includes(file))
        || (current.presentedFiles ?? []).some(file => !presentedFiles.includes(file))
        || (current.outputFiles ?? []).some(file => !outputFiles?.includes(file))) throw corrupt("Artifact refresh evidence is invalid.");
      runs.set(event.id, freezeFoldedLedgerRow({ ...current, artifacts, unverifiedArtifacts, ...(outputFiles ? { outputFiles } : {}), ...(presentedFiles.length ? { presentedFiles } : {}),
        artifactRefresh: { transcriptSha256: event.transcriptSha256, inventorySha256: event.inventorySha256, at: event.at } }));
      continue;
    }
    if (event.event === "finished") {
      const id = safeStoredId(event.id, "id");
      let current = runs.get(id);
      if (!current) throw corrupt("Agent run ledger contains an invalid terminal event.");
      if (!terminalStatuses.has(event.status)) throw corrupt("Agent run terminal status is invalid.");
      const finishedAt = storedTimestamp(event.finishedAt, "finishedAt");
      const errorCode = event.errorCode == null ? null : String(event.errorCode);
      const priorTerminal = current[terminalEvent];
      const outcome = { status: event.status, errorCode, finishedAt };
      let conflict = current.terminalConflict;
      let outcomes = current.terminalOutcomes;
      if (priorTerminal) {
        if (outcomes?.some(previous => isDeepStrictEqual(previous, outcome))) continue;
        if (event.status !== current.status || errorCode !== current.errorCode) {
          conflict = true;
          outcomes = [...(outcomes ?? [{ status: priorTerminal.status,
            errorCode: priorTerminal.errorCode == null ? null : String(priorTerminal.errorCode),
            finishedAt: priorTerminal.finishedAt }]), outcome];
        }
        // Equal timestamps keep file order. Identical outcomes add no diagnostic.
        if (Date.parse(finishedAt) >= Date.parse(current.finishedAt)) {
          if (conflict) runs.set(id, freezeFoldedLedgerRow({ ...current, terminalConflict: true, terminalOutcomes: outcomes }));
          continue;
        }
        // Restore fields supplied by the displaced terminal from its pre-terminal
        // row, so cancellation metadata cannot leak into an earlier success.
        const restored = { ...current };
        const base = current[terminalBase];
        for (const key of ["deliverables", "progress", "claimSummary", "canceledBy", "errorSubCode", "errorDetail", "connectorNeeds",
          "presentedFiles", "outputFiles", "research", "firstUsefulFileAt", "firstUsefulFile"]) {
          if (Object.hasOwn(base, key)) restored[key] = base[key]; else delete restored[key];
        }
        // An unchecked admission can arrive after the first terminal. Restoring
        // the pre-terminal row must never turn that admission into a clean bill.
        restored.verification = current.verification === "unchecked" || current[uncheckedAdmission]
          ? "unchecked" : base.verification;
        const displacedNotices = describedQualityNotices(priorTerminal.qualityNotices);
        restored.qualityNotices = current.qualityNotices.filter(notice => !displacedNotices.some(own => isDeepStrictEqual(own, notice)));
        for (const notice of base.qualityNotices) {
          if (!restored.qualityNotices.some(own => isDeepStrictEqual(own, notice))) restored.qualityNotices.push(notice);
        }
        current = restored;
      }
      if (!Number.isSafeInteger(event.durationMs) || event.durationMs < 0) throw corrupt("Agent run duration is invalid.");
      const artifacts = normalizeStoredArtifacts(event.artifacts);
      // The plan as the run ended it, and what its claims came to. Kept after
      // the end on purpose: which item was rejected and how many times it was
      // submitted is the record a researcher wants afterwards, and a finished
      // run's page used to have no way to show it (2026-09-18 review, B §4h).
      const deliverables = normalizeStoredDeliverables(event.deliverables);
      const snapshot = normalizeStoredProgress(event.snapshot);
      const claimSummary = normalizeClaimSummary(event.claimSummary);
      runs.set(id, freezeFoldedLedgerRow({
        ...current,
        [terminalBase]: current[terminalBase] ?? current,
        [terminalEvent]: event,
        ...(conflict ? { terminalConflict: true, terminalOutcomes: outcomes } : {}),
        ...(deliverables ? { deliverables } : {}),
        ...(snapshot ? { progress: { deliverables: deliverables ?? current.deliverables ?? [], ...snapshot } } : {}),
        ...(claimSummary ? { claimSummary } : {}),
        // Who stopped a cancelled run: the researcher, or the platform
        // shutting down. Absent when the kernel reported the stop itself.
        ...(event.canceledBy === "user" || event.canceledBy === "platform" ? { canceledBy: event.canceledBy } : {}),
        // The kernel's finer reason, written since the sub-code existed and read
        // back only now, so a reader can say what to do about it.
        ...(typeof event.errorSubCode === "string" && /^[a-z][a-z0-9_.-]{0,63}$/.test(event.errorSubCode) ? { errorSubCode: event.errorSubCode } : {}),
        // An analysis that did not run says why by the engine's own word, which is the sub-code; the domain's sentence for it
        // (`errorCodeMessage(code, detail)`) reads that word as `errorDetail`, so the row carries it under that name too.
        ...(errorCode === ANALYSIS_NOT_RUN_CODE && typeof event.errorSubCode === "string" && /^[a-z][a-z0-9_.-]{0,63}$/.test(event.errorSubCode)
          ? { errorDetail: event.errorSubCode } : {}),
        // The data sources the run went without — nobody had configured them
        // for this researcher. The run went on with the sources it had, so this
        // is not a failure: it is what the conversation offers a form for.
        ...(normalizeConnectorNeeds(event.connectorNeeds).length ? { connectorNeeds: normalizeConnectorNeeds(event.connectorNeeds) } : {}),
        status: event.status,
        finishedAt: storedTimestamp(event.finishedAt, "finishedAt"),
        durationMs: event.durationMs,
        errorCode,
        artifacts,
        // Read with the same normalizer and defaulted to `[]`, so a run written
        // by an older build folds to "none written" rather than to `undefined`
        // — the browser distinguishes the two and would otherwise have to say
        // "unknown" about every run in the existing ledger.
        // `?? []` before the normalizer, not inside it: every row already on
        // every production ledger predates this field, and
        // `normalizeStoredArtifacts` throws `corrupt` on a non-array — which
        // would not have degraded one run, it would have made the whole ledger
        // unreadable the moment this shipped.
        unverifiedArtifacts: normalizeStoredArtifacts(event.unverifiedArtifacts ?? []),
        // The files the run handed over with the kernel's `present` tool, which the kernel's own page draws as cards: the
        // run card leaves those to it. Absent on every run recorded before it existed, and on a run that presented none.
        ...(Array.isArray(event.presentedFiles) && event.presentedFiles.length ? { presentedFiles: normalizeStoredArtifacts(event.presentedFiles) } : {}),
        // The files of an ordinary conversation (or of a turn that was an answer), as the run named them when it ended.
        // Absent on a run that owed a capability's files, and on every run recorded before it existed — which the read
        // side classifies by the registry as it always did.
        ...(Array.isArray(event.outputFiles) && event.outputFiles.length ? { outputFiles: normalizeStoredArtifacts(event.outputFiles) } : {}),
        // What the run came to as research (`runResearchOutcome.mjs`), and when a reader first held a useful file. Absent on every
        // run recorded before they existed and on a run that left no such fact; a shape this build does not know reads as absent.
        ...(normalizeStoredResearchOutcome(event.research) ? { research: normalizeStoredResearchOutcome(event.research) } : {}),
        ...(storedFirstUsefulFile(event) ?? {}),
        // A judgement can land either side of the delivery decision, so both
        // orders must fold to the same run. An admission already on the record
        // survives a terminal event that says nothing; a terminal finding
        // outranks it.
        verification: normalizeVerification(event.verification)
          ?? (current.verification === "unchecked" || current[uncheckedAdmission] ? "unchecked" : null),
        // The run's own notices lead; anything appended after the fact — a
        // coverage judgement that was still running when the run finished —
        // follows, in whichever order the two events reached the ledger.
        // Described on read (C2): a stored notice, or a sentence an older
        // build wrote, becomes a titled item a reader can use.
        qualityNotices: [
          ...describedQualityNotices(event.qualityNotices),
          ...current.qualityNotices,
        ].slice(0, maxQualityNotices),
      }));
      continue;
    }
    // What the run left behind for the learning loop: where its transcript was
    // written, which methods were mounted and which were actually called, how
    // many repair rounds it took, and what the kernel compacted.
    //
    // Observational like `progress`, and for the same reason: none of it may
    // change a run's status, so a malformed one is dropped rather than
    // corrupting the ledger. It is also a *gauge* — `serializeNext` supersedes
    // the previous row for the same run — which is why every writer sends the
    // whole cumulative value rather than a delta. A history row here would grow
    // once per repair round and once per compaction, on a file with a 1 MiB
    // ceiling that has already been hit once.
    //
    // DEPLOYMENT CONSTRAINT, because `foldEvents` throws on an event kind it
    // does not know: once a project ledger has a `learning` row, a control
    // plane older than this branch cannot read that ledger at all — `list`,
    // `recover`, every dispatch and every monitor poll fail together with
    // `agent_runs_corrupt`, permanently, because the server cannot remove the
    // row. Rolling back past this change therefore requires either keeping this
    // branch's reader or removing the rows. The writer is unconditional on
    // purpose (the compaction distribution §6.5 needs measuring before any
    // policy changes), so this applies to a deployment that never turns the
    // learning loop on.
    if (event.event === "learning") {
      const id = safeStoredId(event.id, "id");
      const current = runs.get(id);
      if (!current) continue;
      const repairRounds = normalizeRepairRounds(event.repairRounds);
      runs.set(id, freezeFoldedLedgerRow({
        ...current,
        ...(!current.promptDispatchStartedAt&&typeof event.promptDispatchStartedAt==='string'&&Number.isFinite(Date.parse(event.promptDispatchStartedAt))?{promptDispatchStartedAt:event.promptDispatchStartedAt}:{}),
        ...(event.inputAttribution ? { inputAttribution: mergeInputAttribution(current.inputAttribution,event.inputAttribution) } : {}),
        ...(event.transcript ? { transcript: normalizeTranscriptReceipt(event.transcript) } : {}),
        ...(event.methodsLoaded ? { methodsLoaded: normalizeMethodDigests(event.methodsLoaded) } : {}),
        ...(event.methodsInvoked ? { methodsInvoked: normalizeMethodDigests(event.methodsInvoked) } : {}),
        ...(event.mountedSkills ? { mountedSkills: normalizeMountedSkills(event.mountedSkills) } : {}),
        ...(event.personalSkillGeneration ? { personalSkillGeneration: normalizePersonalSkillGeneration(event.personalSkillGeneration) } : {}),
        ...(event.memoryRecall?.version === 1 ? { memoryRecall: event.memoryRecall } : {}),
        ...(event.recalledMemories ? { recalledMemories: normalizeRecalledMemories(event.recalledMemories) } : {}),
        ...(event.originalSources?sourceReceiptState(event.originalSources,{trusted:true,inheritedPrivacy:event.sourcePrivacy}):{}),
        // The web pages the run read (contract X5), and how many in all when
        // the list was capped (webReadPages.mjs).
        ...(event.pagesRead ? { pagesRead: normalizePagesRead(event.pagesRead) } : {}),
        ...(Number.isSafeInteger(event.pagesReadTotal) && event.pagesReadTotal > 0 ? { pagesReadTotal: event.pagesReadTotal } : {}),
        // `attempts` has been published to the browser since the repair loop
        // shipped and has always been 0, because nothing ever folded it. The
        // repair count is the number it was always meant to carry.
        ...(repairRounds ? { repairRounds, attempts: repairRounds.content + repairRounds.structural } : {}),
        ...(event.compaction ? { compaction: normalizeCompactionRecords(event.compaction) } : {}),
      }));
      continue;
    }
    // A finding that arrived after the delivery decision was made. It appends
    // to what the reader is told and may admit that a layer went unchecked; it
    // can never change a run's status, its error code or its artifacts, and it
    // can never turn "unverified" back into a clean bill.
    if (event.event === "notice") {
      const id = safeStoredId(event.id, "id");
      const current = runs.get(id);
      if (!current) throw corrupt("Agent run ledger contains a notice for an unknown run.");
      const described = describedQualityNotices(event.qualityNotices);
      // A notice the run already carries is not carried twice. A cycle that kept failing the same way appended the same
      // notice every 15 s -- 70 identical rows on one run of 2026-10-27 -- and each fold filled the run's notices toward
      // their cap with copies, crowding out the ones that said something. Read here as well as refused at the append, so
      // a ledger written before the refusal folds clean.
      const added = described.filter(notice => !current.qualityNotices.some(held => held.code === notice.code && held.text === notice.text));
      // What the run is called and what it asked, when either was learned
      // after the start (C3). Fields on this event rather than a kind of their
      // own, so a control plane older than them reads the ledger and ignores
      // them. A researcher's title is locked: nothing but another of theirs
      // replaces it. A question is filled once and never rewritten.
      const title = normalizeRunTitle(event.title);
      const titleSource = titleSources.has(event.titleSource) ? event.titleSource : null;
      const labelled = title && titleSource && titleSource !== "question"
        && (current.titleSource !== "user" || titleSource === "user");
      const question = current.question == null && typeof event.question === "string" ? questionPreview(event.question) : null;
      // Put away or removed from the lists, by the researcher (2026-09-22:
      // 「项目会话，删除 归档啥的咋都没有」). Both are flags on the run, never
      // a removal from the ledger: what a run spent, wrote and was told stays
      // readable by everything that reads the ledger, and only the
      // conversation lists leave it out. Archiving is undone by another
      // notice; deletion is not, because the word promises it.
      const archived = typeof event.archived === "boolean" ? event.archived : null;
      const deleted = event.deleted === true;
      runs.set(id, freezeFoldedLedgerRow({
        ...current,
        ...(labelled ? { title, titleSource } : {}),
        ...(question ? { question } : {}),
        ...(archived === null ? {} : { archived }),
        ...(deleted ? { deleted: true } : {}),
        // Keep the admission even while a terminal finding outranks it. An
        // earlier clean terminal may later displace that finding.
        ...(event.verification === "unchecked" ? { [uncheckedAdmission]: true } : {}),
        verification: event.verification === "unchecked" && current.verification === null
          ? "unchecked"
          : current.verification,
        qualityNotices: [...current.qualityNotices, ...added].slice(0, maxQualityNotices),
        ...(described.some(notice => notice.code === "run_stall_observed") ? { lastStallAt: event.at } : {}),
      }));
      continue;
    }
    throw corrupt("Agent run ledger contains an unsupported event.");
  }
  if (!finalize) return runs;
  // Every run has a name (C3). One nobody gave a title is called by what it
  // asked; that is `question`, the source an automatic title may replace.
  for (const [id, folded] of runs) {
    const run = folded;
    if (run.titleSource === "auto" || run.titleSource === "user") continue;
    runs.set(id, freezeFoldedLedgerRow({ ...run, title: derivedRunTitle(run), titleSource: "question" }));
  }
  return runs;
}

/** How many method mounts and calls one run may record. The mount cap is the
 *  capsule's own (32); a run that reports more is reporting something else. */
const maxLearningMethods = 64;
const maxCompactionRecords = 64;

/** @param {any} value @returns {{path: string, completeness: string, bytes: number, sha256: string, messages: number} | undefined} */
function normalizeTranscriptReceipt(value) {
  if (!value || typeof value !== "object") return undefined;
  const completeness = String(value.completeness ?? "");
  if (!["complete", "partial", "unavailable"].includes(completeness)) return undefined;
  if (typeof value.path !== "string" || !value.path || value.path.length > 512) return undefined;
  if (typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256)) return undefined;
  const missing = normalizeTranscriptGaps(value.missing);
  return {
    path: value.path,
    completeness,
    bytes: Number.isSafeInteger(value.bytes) && value.bytes >= 0 ? value.bytes : 0,
    sha256: value.sha256,
    messages: Number.isSafeInteger(value.messages) && value.messages >= 0 ? value.messages : 0,
    ...(missing ? { missing } : {}),
  };
}

/**
 * Why a transcript is not complete, carried onto the run.
 *
 * `persistRunTranscript` has always returned the gaps and this normalizer has
 * always dropped them, so the run record said `partial` and nothing else. The
 * reason lived only in the header line of a file inside the project's data
 * volume: diagnosing the kernel refusing a subagent addressed at its own id took
 * an ssh session into the host, and a paired evaluation excluding a cell as
 * `transcript_partial` could not say which child, or why, in its own results.
 *
 * Bounded like everything else written to the ledger: a run with a hundred
 * unreadable children records the first sixteen, and every string has a cap.
 *
 * @param {unknown} value
 * @returns {{sessionId: string, fromSeq: number, reason: string, detail?: string}[] | undefined}
 */
function normalizeTranscriptGaps(value) {
  if (!Array.isArray(value)) return undefined;
  /** @type {{sessionId: string, fromSeq: number, reason: string, detail?: string}[]} */
  const gaps = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const sessionId = typeof item.sessionId === "string" ? item.sessionId.slice(0, 120) : "";
    const reason = typeof item.reason === "string" ? item.reason.slice(0, 48) : "";
    if (!sessionId || !reason) continue;
    gaps.push({
      sessionId,
      fromSeq: Number.isSafeInteger(item.fromSeq) && item.fromSeq >= 0 ? item.fromSeq : 0,
      reason,
      ...(typeof item.detail === "string" && item.detail ? { detail: item.detail.slice(0, 200) } : {}),
    });
    if (gaps.length >= 16) break;
  }
  return gaps.length > 0 ? gaps : undefined;
}

/** @param {any} value @returns {{name: string, digest: string, seq?: number}[] | undefined} */
/**
 * Skill names the control plane put into this run's prompt.
 *
 * Non-throwing on a bad shape, like `normalizeQualityNotices` and unlike
 * `normalizeStoredArtifacts`: this is a completion input, and a ledger line
 * that will not parse must degrade to "nothing mounted" rather than make every
 * run in the file unreadable.
 * @param {any} value @returns {string[] | undefined}
 */
function normalizeMountedSkills(value) {
  if (!Array.isArray(value)) return undefined;
  const names = value
    .filter((item) => typeof item === "string" && item.trim())
    .map((item) => item.trim().slice(0, 160));
  return names.length > 0 ? [...new Set(names)].slice(0, 32) : undefined;
}

/** Exact observed personal revisions, without resources, instructions or
 * filesystem locations. Malformed observational metadata cannot break a run.
 * @param {any} value */
function normalizePersonalSkillGeneration(value) {
  if (!value || !/^[a-f0-9]{64}$/.test(value.generationId ?? "") || !Array.isArray(value.pins) || value.pins.length > 64) return undefined;
  const pins = [], seen = new Set();
  for (const pin of value.pins) {
    if (!pin || typeof pin.skillId !== "string" || !/^skill:[a-f0-9-]{36}$/.test(pin.skillId)
      || !Number.isSafeInteger(pin.revision) || pin.revision < 1 || !/^sha256:[a-f0-9]{64}$/.test(pin.digest)
      || !/^personal-[a-z0-9-]+$/.test(pin.nativeName ?? "") || pin.nativeName.length > 160 || pin.source !== "personal" || seen.has(pin.skillId)) return undefined;
    seen.add(pin.skillId);
    pins.push({ skillId: pin.skillId, revision: pin.revision, digest: pin.digest, nativeName: pin.nativeName, source: "personal" });
  }
  let platformSkills;
  if (value.platformSkills) {
    try { platformSkills = { disabled: normalizeDisabledPlatformSkills(value.platformSkills.disabled),
      ...(value.platformSkills.disabledPlugins !== undefined ? { disabledPlugins: normalizeDisabledBuiltinPlugins(value.platformSkills.disabledPlugins) } : {}) }; }
    catch { /* Optional observational metadata cannot break an existing run. */ }
  }
  return { generationId: value.generationId, pins, ...(platformSkills ? { platformSkills } : {}) };
}

/**
 * The durable memories a dispatch recalled, as the run detail shows them.
 *
 * Ids, kinds and scopes only — never the values. The ledger is a file in the
 * project workspace and a memory's content belongs in one place, the memory
 * store, where deleting it deletes it. What a reader needs here is "three
 * things you told us were used", with a link to go read them.
 */
function normalizeRecalledMemories(value, trusted=false) {
  if (!Array.isArray(value)) return undefined;
  const rows = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim().slice(0, 120) : "";
    if (!id) continue;
    rows.push(Object.freeze({
      id,
      kind: typeof item.kind === "string" ? item.kind.trim().slice(0, 48) : "note",
      scope: typeof item.scope === "string" ? item.scope.trim().slice(0, 16) : "user",
      ...(Array.isArray(item.originalSources)?sourceReceiptState(item.originalSources,{trusted,inheritedPrivacy:item.sourcePrivacy}):{}),
    }));
  }
  // 40, not the 16 a dispatch's recall alone fits in: the recall tool adds to
  // it over a conversation, and the panel that lists them must list them all.
  // Still bounded — the row is rewritten on every learning write.
  return rows.length > 0 ? rows.slice(0, 40) : undefined;
}

function normalizeMethodDigests(value) {
  if (!Array.isArray(value)) return undefined;
  /** @type {{name: string, digest: string, seq?: number, trial?: boolean, reason?: string}[]} */
  const entries = [];
  for (const item of value.slice(0, maxLearningMethods)) {
    if (!item || typeof item.name !== "string" || !item.name) continue;
    if (typeof item.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(item.digest)) continue;
    entries.push({
      name: item.name.slice(0, 128),
      digest: item.digest,
      ...(Number.isSafeInteger(item.seq) && item.seq >= 0 ? { seq: item.seq } : {}),
      // Whether this method was on trial rather than approved. Dropped here
      // once, and the ledger could no longer tell a measured arm from an
      // ordinary run -- so every later comparison would quietly mix the two.
      ...(item.trial === true ? { trial: true } : {}),
      // Why a loaded method's card was in front of the run (`METHOD_MOUNT_REASONS`), so a later count can be split by it.
      ...(typeof item.reason === "string" && METHOD_MOUNT_REASONS.includes(item.reason) ? { reason: item.reason } : {}),
    });
  }
  return entries;
}

/**
 * A session's observed calls with a fresh read laid over them: the read wins
 * for every call it holds, and a call only the stream has seen so far is kept.
 * @param {Map<string, import('./runProgress.mjs').ObservedCall> | undefined} existing
 * @param {import('./runProgress.mjs').ObservedCall[]} read
 */
function mergeObservedCalls(existing, read) {
  const calls = existing ?? new Map();
  for (const call of read) if (call.callId) calls.set(call.callId, call);
  return calls;
}

/** The aggregate as the ledger stores it: the plan lives beside it, not in it.
 *  @param {import('./runProgress.mjs').RunProgress} progress */
function withoutDeliverables(progress) {
  const { deliverables: _deliverables, ...rest } = progress;
  return rest;
}

/** @param {any} value @returns {{ total: number, verified: number, unverified: number } | undefined} */
function normalizeClaimSummary(value) {
  if (!value || typeof value !== "object") return undefined;
  const read = (/** @type {unknown} */ number) => (Number.isSafeInteger(number) && Number(number) >= 0 ? Number(number) : 0);
  const total = read(value.total);
  if (!total) return undefined;
  return { total, verified: Math.min(total, read(value.verified)), unverified: Math.min(total, read(value.unverified)) };
}

/**
 * When a reader first held a useful file, from the ledger's `finished` event (`firstUsefulFile`): both fields or neither, a
 * readable instant and a workspace path; anything else reads as not recorded.
 * @param {Record<string, any>} event @returns {{ firstUsefulFileAt: string, firstUsefulFile: string } | null}
 */
function storedFirstUsefulFile(event) {
  const at = typeof event?.firstUsefulFileAt === "string" ? Date.parse(event.firstUsefulFileAt) : NaN;
  let file = null;
  try { file = typeof event?.firstUsefulFile === "string" ? normalizeWorkspaceRelativePath(event.firstUsefulFile, "artifact path") : null; } catch { file = null; }
  return Number.isFinite(at) && file ? { firstUsefulFileAt: new Date(at).toISOString(), firstUsefulFile: file } : null;
}

/**
 * The data sources a run went without, from the ledger's `finished` event: a
 * closed list of registry ids, deduplicated, in the order they were met.
 * Anything else a stored row carries is dropped rather than trusted.
 * @param {unknown} value @returns {string[]}
 */
function normalizeConnectorNeeds(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === "string" && CONNECTOR_CREDENTIAL_IDS.has(id)))].slice(0, 16);
}

/** @param {any} value @returns {{content: number, structural: number} | undefined} */
function normalizeRepairRounds(value) {
  if (!value || typeof value !== "object") return undefined;
  const content = Number.isSafeInteger(value.content) && value.content >= 0 ? value.content : 0;
  const structural = Number.isSafeInteger(value.structural) && value.structural >= 0 ? value.structural : 0;
  return { content, structural };
}

/** @param {any} value @returns {{at: string, seq: number, replaced: number, tokens: number}[] | undefined} */
function normalizeCompactionRecords(value) {
  if (!Array.isArray(value)) return undefined;
  /** @type {{at: string, seq: number, replaced: number, tokens: number}[]} */
  const entries = [];
  for (const item of value.slice(-maxCompactionRecords)) {
    if (!item || typeof item !== "object") continue;
    if (!Number.isSafeInteger(item.seq) || item.seq < 0) continue;
    entries.push({
      at: typeof item.at === "string" ? item.at.slice(0, 40) : "",
      seq: item.seq,
      replaced: Number.isSafeInteger(item.replaced) && item.replaced >= 0 ? item.replaced : 0,
      tokens: Number.isSafeInteger(item.tokens) && item.tokens >= 0 ? item.tokens : 0,
    });
  }
  return entries;
}

function safeStoredId(value, label) {
  try {
    return safeId(value, `agent run ${label}`);
  } catch {
    throw corrupt(`Agent run ${label} is invalid.`);
  }
}

function normalizeStoredArtifacts(value) {
  if (!Array.isArray(value) || value.length > maxArtifacts) throw corrupt("Agent run artifacts are invalid.");
  try {
    const normalized = value.map((item) => normalizeWorkspaceRelativePath(item, "artifact path"));
    if (new Set(normalized).size !== normalized.length) throw new Error("duplicates");
    return normalized;
  } catch {
    throw corrupt("Agent run artifacts are invalid.");
  }
}

/**
 * Whether `to` is reachable from `from` in the `run` phase table by any single
 * event — not by a specific one, because the raw ledger event that produced a
 * phase change (`dispatch` / `progress` / `finished`) does not name the phase
 * table's own event vocabulary (`deliver` / `accept` / `degrade` / …) directly,
 * and mapping one to the other one-for-one would be a second, narrower
 * definition of the same table this function already has.
 * @param {string} from @param {string} to @returns {boolean}
 */
function isLegalRunPhaseMove(from, to) {
  if (from === to) return true
  return transitionEvents("run", from).some((event) => domainTransition("run", from, event) === to)
}

/**
 * The phase sequence a run's own events produce, walked independently of
 * `foldEvents` (§7.1.1, decision 2026-08-24 #20).
 *
 * Deliberately a second, simpler pass rather than instrumentation added inside
 * `foldEvents` itself: that function's job is deciding whether the ledger is
 * corrupt, and it throws when it is. This one's job is a diagnostic count that
 * must never do that — a phase sequence that looks illegal is exactly the
 * "historical data must not crash reads" case the projection design calls out
 * — so it stays lenient by construction, on its own copy of the handful of
 * fields phase computation needs, rather than reusing a function that is
 * strict on purpose.
 *
 * @param {readonly Record<string, any>[]} events @param {string} runId @param {any} [prefix]
 * @returns {{ phase: string, illegalTransitions: number, notices: string[] }}
 */
function runPhaseHistory(events, runId, prefix = undefined) {
  const { phase, illegalTransitions, notices } = foldRunPhaseHistory(events, runId, prefix);
  return { phase, illegalTransitions, notices };
}

/** The diagnostic's resumable state includes its last record, not just its displayed phase.
 * @param {readonly Record<string, any>[]} events @param {string} runId @param {any} [prefix] */
function foldRunPhaseHistory(events, runId, prefix = undefined) {
  /** @type {Record<string, any> | null} */
  let record = prefix?.record ?? null
  let phase = prefix?.phase ?? "reserved"
  let illegalTransitions = prefix?.illegalTransitions ?? 0
  /** @type {string[]} */
  const notices = [...(prefix?.notices ?? [])]
  for (const event of events) {
    if (event?.id !== runId) continue
    if (event.event === "started") {
      record = { status: "running", dispatchStatus: event.dispatchStatus ?? (event.dispatchId ? "dispatching" : "accepted"), hasProgressEvent: false, verification: null }
    } else if (!record) {
      continue // an event for a run this walk has not seen "started" for is not this function's problem to diagnose
    } else if (event.event === "dispatch") {
      record = { ...record, dispatchStatus: event.status }
    } else if (event.event === "progress") {
      record = { ...record, hasProgressEvent: true }
    } else if (event.event === "finished") {
      if (terminalStatuses.has(record.status) && Date.parse(event.finishedAt) >= Date.parse(record.finishedAt)) continue;
      record = { ...record, status: event.status, finishedAt: event.finishedAt, verification: event.verification ?? null }
    } else {
      continue
    }
    let next
    try {
      // `record` is built incrementally across four different branches above,
      // so its inferred type is wider than what `runPhase` accepts; the fields
      // that matter are exactly the ones assigned in this function, never
      // anything wider, so the cast just tells the checker what this loop
      // already guarantees by construction.
      next = runPhase(/** @type {Parameters<typeof runPhase>[0]} */ (record))
    } catch {
      continue // an unrecognized status is foldEvents' corruption check to raise, not this diagnostic's
    }
    if (!isLegalRunPhaseMove(phase, next)) {
      illegalTransitions += 1
      notices.push(`illegal_state_transition: ${phase} -> ${next}`)
    }
    phase = next
  }
  return { record, phase, illegalTransitions, notices }
}

/**
 * The ledger with one more event on it, minus the progress rows that event
 * supersedes.
 *
 * Progress is a live gauge: only a run's latest observation says anything, and
 * the ones before it are a record of how often the monitor woke up. The
 * started, dispatch and finished rows are the run's history and are never
 * dropped.
 *
 * The rule used to live at the progress call site alone, which fixed the path
 * that produced the bloat and left the path that has to survive it. A project
 * reached 7,800 progress rows across 31 runs and stopped 114 bytes under the
 * cap: progress kept writing, because it made its own room, and `finished`
 * could not, because it did not -- so a run that had actually completed could
 * never record that it had, and its monitor retried once a minute forever.
 * Holding the rule here means no call site can be the one that forgets.
 */
function serializeNext(events, event, maxBytes) {
  const superseded = new Set();
  const keep = [...events, event];
  for (let index = keep.length - 1; index >= 0; index -= 1) {
    const item = keep[index];
    // `learning` joins the gauges: every writer sends the whole cumulative
    // receipt, so only the last one is worth keeping. Adding it to the history
    // side instead would put one row per repair round and one per compaction on
    // a file that has already hit its ceiling once.
    if (item?.event !== "progress" && item?.event !== "native-workflow" && item?.event !== "learning") continue;
    const key = `${item.event}:${item.id}`;
    if (superseded.has(key)) keep[index] = null;
    else superseded.add(key);
  }
  const retained = keep.filter(Boolean);
  const text = `${retained.map((item) => JSON.stringify(item)).join("\n")}\n`;
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new HttpError(413, "agent_runs_too_large", "Agent run ledger exceeds its size limit.");
  }
  return text;
}

function messageRole(message) {
  return message?.info?.role ?? message?.role;
}

/** @param {any} value */
function validateNativeTurn(value) {
  if (!value || !Number.isSafeInteger(value.startSeq) || value.startSeq < 0
    || !Number.isSafeInteger(value.userSeq) || value.userSeq <= value.startSeq) {
    throw corrupt("Native run input has no valid log boundary.");
  }
  return { startSeq: value.startSeq, userSeq: value.userSeq };
}

/** The longest steer kept on a run: the ledger carries a run for as long as it lives and holds at most a megabyte of every project's. */
const STEER_TEXT_CHARS = 1500;

/**
 * The words of a steer as the ledger may hold them: trimmed and cut, and none at all when they carry a credential or an identifier by
 * shape (`methodSourceIdentifierShapesIn`: the memory path's check plus contact formats, because a steer is learning material and a method
 * must not carry a person; not a word list) — the count and the request id still say it happened.
 * @param {unknown} text @returns {string}
 */
function steerTextOf(text) {
  const value = typeof text === "string" ? text.trim().slice(0, STEER_TEXT_CHARS) : "";
  return value && !methodSourceIdentifierShapesIn(value).length ? value : "";
}

/**
 * One steer as the run keeps it: the words (cut, never reworded), the request id they arrived by and the moment they were seen.
 * @param {any} event a `kernel-request` event of kind `steer`
 * @returns {{ requestId: string, text: string, at: string }}
 */
function normalizeSteer(event) {
  const requestId = typeof event.steerRequestId === "string" && event.steerRequestId ? event.steerRequestId
    : Array.isArray(event.requestIds) && typeof event.requestIds[0] === "string" ? event.requestIds[0] : "";
  const at = Number.isFinite(Date.parse(String(event.steerAt ?? ""))) ? new Date(event.steerAt).toISOString() : new Date(0).toISOString();
  const input = event.inputReceipt;
  const receipt = input && /^gni_[a-f0-9]{64}$/u.test(input.referenceId ?? '') && input.actor?.kind === "human"
    && typeof input.actor.id === "string" && typeof input.actor.createdAt === "string" && Number.isSafeInteger(input.inputSeq)
    && Number.isSafeInteger(input.turnStartSeq) && /^[a-f0-9]{64}$/u.test(input.originalTextDigest ?? "")
    ? { referenceId: input.referenceId, actor: {kind:"human",id:input.actor.id,createdAt:input.actor.createdAt},
      inputSeq:input.inputSeq,turnStartSeq:input.turnStartSeq,originalTextDigest:input.originalTextDigest } : null;
  return { requestId: requestId.slice(0, 512), text: event.steerText.trim().slice(0, STEER_TEXT_CHARS), at,
    ...(receipt ? {inputReceipt:receipt} : {}) };
}

/** Native request identities are opaque strings, not our short resource ids. */
function storedKernelRequestId(value) {
  if (typeof value !== "string" || !value || value.length > 512 || [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    throw corrupt("Runtime request identity is invalid.");
  }
  return value;
}

const ORPHANED_NATIVE_TURN_GRACE_MS = 60_000;

/** The kernel's ask-user tool (`dsh-tool-ask-user`, `name: "ask_user_question"`): a closed tool name, not language. */
const ASK_USER_TOOL = "ask_user_question";

/**
 * The call id of the question a run's history shows it waiting on: the last `ask_user_question` call with no result yet. In the
 * attended mode the kernel holds the turn until the person answers, so a pending call is the turn waiting for them. Null when none.
 * @param {readonly any[]} history ledger messages (`transcriptToLedgerMessages`)
 * @returns {string | null}
 */
export function pendingQuestionCall(history) {
  /** @type {string | null} */
  let pending = null;
  for (const message of history ?? []) {
    for (const part of message?.parts ?? []) {
      if (part?.type !== "tool" || part.tool !== ASK_USER_TOOL) continue;
      const id = typeof part.callID === "string" && part.callID ? part.callID : null;
      if (part.state?.status === "pending" && id) pending = id;
      else if (id && pending === id) pending = null;
    }
  }
  return pending;
}

/** How long the hooks of a finished run (inbox, learning, billing settle) are waited for before `finishInternal` returns without them. */
const RUN_FINISHED_HOOK_DEADLINE_MS = 120_000;
// Keep the registered retry message and outcome; the subcode distinguishes startup from a prompt in flight.
const STARTUP_TIMEOUT = Object.freeze({ errorCode: "dispatch_timeout", errorSubCode: "runtime_never_started" });

/**
 * Whether a native turn with no `turn/end` can never get one (B2-5, 2026-12-10): the runtime it began in is gone, replaced by another
 * start, and the transcript has been silent past the grace. Idle and silent alone prove nothing - an attended question waits for its
 * answer, a managed sub-agent settles, a long tool writes no transcript - and a live run was recorded failed that later went on. A
 * turn whose runtime identity was never recorded is left to the monitor's own ceiling (`monitorMaxPolls`), which ends every run.
 * @param {{ bornIn: string | null, now: string | null, silentMs: number }} observation
 */
export function orphanedNativeTurn({ bornIn, now, silentMs }) {
  return bornIn != null && now != null && bornIn !== now && silentMs >= ORPHANED_NATIVE_TURN_GRACE_MS;
}

/**
 * Latest observed epoch millisecond of a turn from its transcript messages,
 * falling back to `run.startedAt`. Distinguishes a fresh native turn from an
 * orphaned historical turn whose container stopped before writing `turn/end`.
 * @param {any} run @param {any[]} history @returns {number | null}
 */
function lastHistoryActivityMs(run, history) {
  let latest = Number.NaN;
  const note = (value) => {
    const ms = typeof value === "number" ? value : Date.parse(String(value ?? ""));
    if (Number.isFinite(ms) && ms > 0 && !(ms <= latest)) latest = ms;
  };
  note(run?.startedAt);
  for (const message of history ?? []) {
    note(message?.info?.time?.created);
    note(message?.info?.time?.completed);
    for (const part of message?.parts ?? []) {
      note(part?.time?.start);
      note(part?.time?.end);
    }
  }
  return Number.isFinite(latest) ? latest : null;
}

/** The log, not elapsed time or matching text, assigns messages to a run. */
export function runHistory(run, history) {
  const turns = new Set(history.filter((message) => workloadInput(message) && (run.kernelRequestIds ?? []).includes(message.info?.sourceRequestId))
    .map((message) => message.info?.turnStartSeq).filter((seq) => Number.isSafeInteger(seq)));
  if (run.nativeTurn && !run.kernelRequestIds?.length) turns.add(run.nativeTurn.startSeq);
  if (turns.size) return history.filter((message) => turns.has(message.info?.turnStartSeq));
  // A lost acceptance is not permission to claim the next unrelated input.
  // Histories predating the DSH normalization retain their baseline behavior.
  return run.kernelRequestIds?.length && history.some((message) => message.info?.turnStartSeq != null) ? [] : history;
}

function actualUserMessage(message) {
  return messageRole(message) === "user" && message.info?.source === "user";
}

/**
 * LoopX's recorded automatic turns use the same ledger without becoming user intent, and so does the late answer to a question the
 * model left pending (`ask_user_question` in timed mode): the person answered, the kernel steered the answer in as a message of its
 * own kind, and when the agent was idle that message started a turn nobody dispatched. It is workload, never the person's words —
 * what it carries is a structured answer to the model's own question.
 */
function workloadInput(message) {
  if (actualUserMessage(message)) return true;
  if (messageRole(message) !== "user") return false;
  const request = String(message.info?.sourceRequestId ?? "");
  return (message.info?.source === "loopx-continuation" && request.startsWith("loopx:"))
    || (message.info?.source === "user-question-reply" && request.startsWith("reply:"))
    || message.info?.source === "schedule";
}

/**
 * The instruction a scheduled delivery carries, out of the kernel's wrapper (`[SCHEDULE REMINDER]`, one JSON string on a line of its
 * own). A format, read as one; anything else is shown as it came. Several tasks due at once share one message: the first names it.
 * @param {string} text @returns {string}
 */
export function scheduledInstruction(text) {
  const line = /^reminder_prompt_json: (".*")$/m.exec(text);
  if (!line) return text;
  try { return String(JSON.parse(line[1])); } catch { return text; }
}

/**
 * What the person typed first in this run's own turns, as plain text: the
 * question a run adopted before it could be read was asked. By sender, not by
 * role — injected context is a user-role message too.
 * @param {Record<string, any>} run @param {any[]} history
 */
function firstUserText(run, history) {
  const message = runHistory(run, history).find(actualUserMessage);
  return (message?.parts ?? []).filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text).join(" ").trim();
}

/**
 * Only completed control tools in the owned turn may establish workflow provenance.
 *
 * An ordinary file (`file-deliverable`) is not a workflow item. It names no capability, owes no acceptance and has no contract
 * a turn could be judged by, so a plan of such files is, for everything that reads this proof, no plan: the turn is not
 * "planned and never submitted", a conversation bound to a capability does not owe its files because the model also wrote a
 * script, and nothing is marked unverified for a file nobody asked to have verified (course correction 2026-10-12, GA16).
 * The files themselves are the ledger's through the workspace (`runWorkspaceChanges.mjs`).
 */
function nativeWorkflowEvidence(run, history) {
  const found = scanWorkflowTools(history);
  if (!found) return null;
  const { plan, kernelRunId, submissions, delegates, writtenPlanIds } = found;
  if (!plan && !submissions.size && !delegates.size) return null;
  const throughSeq = history.reduce((head, message) => Math.max(head,
    Number(messageId(message)?.replace(/^seq_/, "")) || 0,
    Number(message.info?.turnEnd?.seq) || 0,
    (message.parts ?? []).reduce((seq, part) => Math.max(seq, Number(part.state?.completedSeq) || 0), 0),
  ), run.nativeTurn.startSeq);
  return { turnStartSeq: run.nativeTurn.startSeq, throughSeq, throughMessage: messageId(history.at(-1)), endTime: history.at(-1)?.info?.turnEnd?.time ?? null,
    ...(kernelRunId ? { kernelRunId } : {}),
    plan, writtenPlanIds: [...writtenPlanIds], submissions: [...submissions.values()], delegates: [...delegates] };
}

/**
 * What the completed workflow tool calls in a transcript say: the plan a turn wrote, the deliverables it submitted and the ones it
 * delegated. One scan for a native turn (`nativeWorkflowEvidence`) and for a dispatched run alike (`startedDeliveryInMessages`, W4-19),
 * so "this turn started a delivery" is read one way. `null`: two plans of different runs in one transcript, which no proof can
 * be built from.
 * @param {any[]} history
 */
function scanWorkflowTools(history) {
  let plan = null;
  let kernelRunId = null;
  const submissions = new Map();
  const delegates = new Set();
  /** @type {Set<string>} */
  const writtenPlanIds = new Set();
  /** The ids of the current plan's ordinary files: what a submission of one of them is not evidence of. @type {Set<string>} */
  let ordinaryFiles = new Set();
  for (const message of history) for (const part of message.parts ?? []) {
    if (part.type !== "tool" || part.state?.status !== "completed") continue;
    // The kernel's rendered text, not bare JSON: see `socketToolResult`.
    const result = socketToolResult(part.state?.output);
    if (!result || typeof result.ok !== "boolean") continue;
    const start = Number(message.info?.time?.created);
    const end = Number(part.state.completedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    const args = part.state.input ?? {};
    const span = { start, end, callId: String(part.callID ?? ""), messageId: messageId(message) };
    if (part.tool === "evimed_plan" && result.ok && ["write", "status"].includes(args.action)) {
      const items = args.action === "write" ? result.data?.deliverables : result.data?.items;
      if (!Number.isSafeInteger(result.data?.revision) || !Array.isArray(items)) continue;
      ordinaryFiles = new Set(items.filter((item) => typeof item?.id === "string" && item.contractKind === FILE_DELIVERABLE_KIND).map((item) => item.id));
      const definitions = items.filter((item) => typeof item?.id === "string" && isContractKind(item.contractKind) && item.contractKind !== FILE_DELIVERABLE_KIND)
        .map((item) => ({ id: item.id, contractKind: item.contractKind, capability: String(item.capability ?? "") }));
      if (args.action === "write" && !definitions.every((item) => args.deliverables?.some((input) => input.id === item.id && input.contractKind === item.contractKind && input.capability === item.capability))) continue;
      if (typeof result.data?.runId !== "string" || !result.data.runId || result.data.runId.length > 256) continue;
      if (kernelRunId && kernelRunId !== result.data.runId) return null;
      kernelRunId = result.data.runId;
      if (args.action === "write") for (const item of definitions) {
        if (writtenPlanIds.size < 256) writtenPlanIds.add(item.id);
      }
      plan = { revision: result.data.revision, written: args.action === "write", items: definitions, ...span };
    }
    if (part.tool === "evimed_submit_deliverable" && typeof args.deliverableId === "string"
      && !ordinaryFiles.has(args.deliverableId) && result.data?.contractKind !== FILE_DELIVERABLE_KIND) {
      const id = args.deliverableId;
      const entry = submissions.get(id) ?? { id, attempts: 0, accepted: null, rejected: null };
      entry.attempts++;
      if (result.ok && result.data?.deliverableId === id && isContractKind(result.data?.contractKind)) {
        // An accepted submission's notices are the run-side gate's advisory
        // messages; the tool reply carries their text only.
        entry.accepted = { ...span, contractKind: result.data.contractKind,
          notices: normalizeQualityNotices((Array.isArray(result.data.notices) ? result.data.notices : []).map((text) => (
            typeof text === "string" ? runNotice("gate_advisory", text) : text))) };
      } else if (!result.ok) {
        // A rejection's issues keep their code and severity: the rendered
        // reply carries both (`- (<severity>) <code> <message>`).
        entry.rejected = { ...span, code: String(result.code ?? ""), notices: normalizeQualityNotices(result.issues ?? []) };
      }
      submissions.set(id, entry);
    }
    if (part.tool === "evimed_delegate" && result.ok && result.data?.deliverableId === args.deliverableId) delegates.add(args.deliverableId);
  }
  return { plan, kernelRunId, submissions, delegates, writtenPlanIds };
}

/**
 * Whether a transcript shows a delivery begun: a plan that names a deliverable, a delegation or a submission. The dispatched run's
 * twin of `nativeTurnStartedDelivery` (which reads the recorded proof of a native turn). Unreadable evidence is "begun": a turn that
 * cannot be shown to have only answered is judged by its contract, as before.
 * @param {any[]} messages
 */
export function startedDeliveryInMessages(messages) {
  const found = scanWorkflowTools(messages);
  if (!found) return true;
  return (found.plan?.items ?? []).length > 0 || found.delegates.size > 0 || found.submissions.size > 0;
}

function nativeWorkflowNotices(proof) {
  return normalizeQualityNotices([
    ...(proof?.submissions ?? []).flatMap((item) => [...(item.accepted?.notices ?? []), ...(item.rejected?.notices ?? [])]),
  ]);
}

/** Progress states a live run's own plan index may report as they are. None of
 *  them claims the work passed: that is `accepted`, which stays gated. */
const liveProjectionStates = new Set(["queued", "delegated", "submitted", "rejected", "failed"]);

/**
 * Match plan revision and item identity, never a projection's refresh timestamp.
 *
 * Two readings of one file, decided by whether the run is still going.
 *
 * Once the run has ended, every item's state is rebuilt from the tool calls the
 * parent session was seen to complete — the attribution a terminal verdict and
 * a skill receipt rest on, because the projection is a document the model's
 * workspace holds.
 *
 * While it is going, that rebuild is structurally wrong for delegated work and
 * it was the whole of F4 (2026-09-18): the child does the submitting, so its
 * `evimed_submit_deliverable` never appears in the parent's transcript, and a
 * blocking `evimed_delegate` does not complete until the child finishes, so the
 * parent's proof named no delegation either. Every item read `planned` with 0
 * attempts for 25 minutes while the plan index said item 1 was `rejected,
 * attempts 2`; and because the same rebuild emptied `subagents`, the monitor
 * never read a child's heartbeat and announced a stall. So a live run takes its
 * progress states — delegated, submitted, rejected — and its attempt counts
 * from the plan index, and keeps its children.
 *
 * `accepted` is the one state the proof exists to protect, and it stays gated
 * on evidence either way: an acceptance the parent was seen to receive, or a
 * delivery receipt for this kernel run whose files still match the digests
 * they were accepted at (`receiptAccepted`, read by the caller). A plan index
 * that says `accepted` without either reads as `submitted`.
 *
 * @param {Record<string, any>} projection @param {Record<string, any>} run
 * @param {{ receiptAccepted?: ReadonlySet<string> | null }} [options]
 * @returns {Record<string, any> | null}
 */
function scopeNativeProjection(projection, run, { receiptAccepted = null } = {}) {
  const proof = run.nativeWorkflow;
  if (!proof || projection.sessionId !== run.sessionId || !projection.runId) return null;
  if (proof.kernelRunId && projection.runId !== proof.kernelRunId) return null;
  const rawItems = Array.isArray(projection.plan?.items) ? projection.plan.items : [];
  const invoked = new Set([...(proof.submissions ?? []).map((item) => item.id), ...(proof.delegates ?? [])]);
  const definitions = (proof.plan?.written ? proof.plan.items : (proof.plan?.items ?? []).filter((item) => invoked.has(item.id))).map((item) => ({ ...item }));
  for (const submission of proof.submissions ?? []) if (submission.accepted && !definitions.some((item) => item.id === submission.id)) {
    definitions.push({ id: submission.id, contractKind: submission.accepted.contractKind, capability: "" });
  }
  if (proof.plan?.written && projection.plan?.revision !== proof.plan.revision) return null;
  if (!definitions.length || !definitions.every((item) => rawItems.some((raw) => raw.id === item.id && raw.contractKind === item.contractKind && (!item.capability || raw.capability === item.capability)))) return null;
  const live = run.status === "running";
  const items = definitions.map((definition) => {
    const raw = rawItems.find((item) => item.id === definition.id);
    const submission = proof.submissions.find((item) => item.id === definition.id);
    const witnessed = submission?.accepted ? "accepted" : submission?.rejected ? "submitted" : proof.delegates.includes(definition.id) ? "delegated" : "planned";
    if (!live) {
      // A delegated item its child got accepted: the receipt's evidence, as
      // while the run was going (see `scopeNativeReceipt`).
      const received = witnessed === "delegated" && receiptAccepted?.has(definition.id) === true;
      const attempts = Math.max(submission?.attempts ?? 0, received && Number.isSafeInteger(raw?.attempts) ? raw.attempts : 0);
      return { ...raw, status: received ? "accepted" : witnessed, attempts };
    }
    const reported = String(raw?.status ?? "planned");
    const accepted = witnessed === "accepted" || (reported === "accepted" && receiptAccepted?.has(definition.id) === true);
    const status = accepted ? "accepted"
      : liveProjectionStates.has(reported) ? reported
        : reported === "accepted" ? "submitted"
          : witnessed;
    const attempts = Math.max(submission?.attempts ?? 0, Number.isSafeInteger(raw?.attempts) && raw.attempts > 0 ? raw.attempts : 0);
    return { ...raw, status, attempts };
  });
  const planned = new Set(definitions.map((item) => item.id));
  const gateRuns = (Array.isArray(projection.gateRuns) ? projection.gateRuns : []).filter((gate) => (live
    ? planned.has(gate.deliverableId)
    : proof.submissions.some((item) => item.id === gate.deliverableId
      && [item.accepted, item.rejected].some((attempt) => attempt && Date.parse(gate.at) >= attempt.start && Date.parse(gate.at) <= attempt.end))));
  const subagents = (Array.isArray(projection.subagents) ? projection.subagents : []).filter((child) => (live || proof.delegates.includes(child.deliverableId))
    && definitions.some((item) => item.id === child.deliverableId && (live && !item.capability ? true : item.capability === child.capability)));
  return { ...projection, plan: { revision: proof.plan?.revision ?? projection.plan?.revision, items }, gateRuns, subagents,
    qualityNotices: nativeWorkflowNotices(proof), degraded: [] };
}

/** A receipt is cumulative. Only acceptance witnessed in this input's tool call belongs here. */
function scopeNativeReceipt(receipt, run) {
  const proof = run.nativeWorkflow;
  if (!proof || (proof.kernelRunId && proof.kernelRunId !== receipt.runId)) return null;
  const end = typeof proof.endTime === "number" ? proof.endTime : Date.parse(String(proof.endTime ?? ""));
  const entries = receipt.entries.filter((entry) => {
    const definition = proof.plan?.items?.find((item) => item.id === entry.deliverableId);
    const at = Date.parse(entry.acceptedAt);
    const witnessed = proof.submissions.some((submission) => {
      const accepted = submission.accepted;
      return accepted && submission.id === entry.deliverableId && accepted.contractKind === entry.contractKind
        && (!definition?.capability || definition.capability === entry.capability)
        && at >= accepted.start && at <= accepted.end;
    });
    if (witnessed) return true;
    // A delegated deliverable is submitted by its child, and the child's
    // `evimed_submit_deliverable` never reaches the parent's transcript. So an
    // accepted package of a task asked in the conversation window read as
    // 「已交付，但有核验没有通过」 with no finding to show (2026-09-19 live
    // walk: both deliverables accepted at their first submission). The live
    // projection already admits such an entry on the receipt's own evidence
    // (`receiptAcceptedDeliverables`); this is the same rule once the run has
    // ended: this turn's kernel run, a deliverable this turn planned and
    // delegated, accepted after the plan and before the turn ended. The
    // caller re-hashes every file the entry names (`verifiedReceiptArtifacts`).
    return Boolean(proof.kernelRunId) && proof.kernelRunId === receipt.runId
      && (proof.delegates ?? []).includes(entry.deliverableId)
      && Boolean(definition) && definition.contractKind === entry.contractKind
      && (!definition.capability || definition.capability === entry.capability)
      && Number.isFinite(at) && at >= Number(proof.plan?.start) && (!Number.isFinite(end) || at <= end);
  });
  return entries.length ? { ...receipt, entries } : null;
}

function messageId(message) {
  const value = message?.info?.id ?? message?.id;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function historyCursor(history) {
  if (!Array.isArray(history)) {
    throw new HttpError(502, "runtime_history_invalid", "Runtime session history is invalid.");
  }
  if (history.length === 0) return null;
  const cursor = messageId(history.at(-1));
  if (!cursor) {
    throw new HttpError(502, "runtime_history_cursor_invalid", "Runtime session history has no stable cursor.");
  }
  return cursor;
}

function assistantFinished(message) {
  return Boolean(message?.info?.time?.completed ?? message?.completed ?? message?.info?.error);
}

/** @param {any} message */
function endsWithRawToolCall(message) {
  const parts = message?.parts ?? [];
  return !parts.some((part) => part.type === "tool") && isRawToolCallText(parts
    .filter((part) => part.type === "text").map((part) => part.text).join("\n"));
}

function parsedToolResult(part) {
  const output = part?.state?.output;
  if (typeof output !== "string" || !output.trim().startsWith("{")) return null;
  try {
    const value = JSON.parse(output);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function parsedToolResultStatus(part) {
  const value = parsedToolResult(part);
  return typeof value?.status === "string" ? value.status : null;
}

/**
 * Child session ids witnessed in successful delegation tool receipts — the
 * delegate call's own answer and every collecting call's (a retried child is
 * named only by the latter; see `delegatedChildrenOf`).
 */
function delegatedChildSessionIds(messages) {
  const ids = [];
  for (const message of messages) {
    for (const part of message?.parts ?? []) {
      if (part?.type !== "tool" || part?.state?.status !== "completed") continue;
      for (const child of delegatedChildrenOf(part?.tool, part?.state?.output)) {
        try {
          const id = storedKernelRequestId(child.childSessionId);
          if (!ids.includes(id)) ids.push(id);
        } catch { /* malformed child identities prove nothing */ }
      }
    }
  }
  return ids.slice(0, 32);
}

/**
 * Read authenticated kernel histories for delegated children, including nested
 * children.
 *
 * Each child is read under its parent's address. It used to be read at its own
 * id, which the kernel refuses for a subagent session — and the refusal was
 * swallowed here, so the delivery gate built its source-provenance map from the
 * root session alone. A clinical-evidence run whose child fetched a full text
 * was then refused for listing "a path no evidence tool reported preserving",
 * about a file that child had preserved: on 2026-09-16 that one sentence failed
 * ten of the twelve runs of a paired evaluation, the first of them in a fresh
 * project where nothing else could have written the file.
 *
 * A child that still cannot be read is returned by name rather than skipped in
 * silence, so the gate can say its verdict rests on an incomplete run.
 *
 * `sessions` is the same messages grouped by the session that wrote them, for
 * the one reader that must not let one session's success correct another's
 * failure (`uncorrectedToolFailures`).
 *
 * @param {Record<string, any>} project
 * @param {any[]} parentMessages
 * @param {(project: Record<string, any>, sessionId: string, options: {wake: boolean, parentSessionId: string | null}) => Promise<any>} readSessionHistory
 * @param {string | null} [rootSessionId] the session `parentMessages` belong to
 * @returns {Promise<{ assistants: any[], sessions: any[][], unreadable: string[] }>}
 */
async function readDelegatedAssistantMessages(project, parentMessages, readSessionHistory, rootSessionId = null) {
  /** @type {{ sessionId: string, parentSessionId: string | null }[]} */
  const queue = delegatedChildSessionIds(parentMessages).map((sessionId) => ({ sessionId, parentSessionId: rootSessionId }));
  const seen = new Set();
  const assistants = [];
  /** @type {any[][]} */
  const sessions = [];
  /** @type {string[]} */
  const unreadable = [];
  while (queue.length && seen.size < 32) {
    const next = /** @type {{ sessionId: string, parentSessionId: string | null }} */ (queue.shift());
    if (!next.sessionId || seen.has(next.sessionId)) continue;
    seen.add(next.sessionId);
    let history;
    try {
      history = await readSessionHistory(project, next.sessionId, { wake: false, parentSessionId: next.parentSessionId });
    } catch {
      unreadable.push(next.sessionId);
      continue;
    }
    if (!Array.isArray(history)) {
      unreadable.push(next.sessionId);
      continue;
    }
    const completed = history.filter((message) => messageId(message) && messageRole(message) === "assistant" && assistantFinished(message));
    assistants.push(...completed);
    sessions.push(completed);
    for (const child of delegatedChildSessionIds(completed)) {
      if (!seen.has(child) && !queue.some((item) => item.sessionId === child) && seen.size + queue.length < 32) {
        queue.push({ sessionId: child, parentSessionId: next.sessionId });
      }
    }
  }
  return { assistants, sessions, unreadable };
}

// Tools whose job is to go and fetch from outside. Whether one succeeds depends
// on hosts nobody here controls, so its failures are graded differently from a
// tool that computes on data the run already holds. Searching was missing from
// this list, so one upstream returning 502 failed a run that had already found
// its evidence elsewhere and written every deliverable.
const evidenceSourceToolSuffixes = Object.freeze([
  "web_read",
  "open_access_full_text",
  "identifier_resolve",
  "clinical_trial_snapshot",
  "dailymed_label",
  "literature_search",
  "guideline_search",
  "biomedical_source_search",
  "drug_label_search",
  "pharmacy_reference_search",
  "clinical_trial_search",
  "patent_search",
]);
function evidenceSourceTool(tool) {
  if (typeof tool !== "string") return false;
  return evidenceSourceToolSuffixes.some((suffix) => tool === suffix || tool.endsWith(`_${suffix}`));
}

/**
 * The `.evimed-sources/` files this run's evidence tools reported writing, with
 * the sha256 each reported for them.
 *
 * `warning` counts as well as `success`. A warning is a caveat about the
 * retrieval — a guideline search answers `warning` for every result, "verify
 * the version before use" — not a claim that nothing was written; the digest
 * is what proves the bytes. Requiring `success` refused every package that
 * quoted a preserved guideline, in nine of twelve v8 ablation cells
 * (2026-09-16), while the run-side gate had accepted them.
 */
function successfulEvidenceSourceArtifacts(messages, runtimeWorkspaceRoot) {
  const artifacts = new Map();
  const runtimeRoot = path.resolve(runtimeWorkspaceRoot);
  for (const message of messages) {
    for (const part of message?.parts ?? []) {
      if (part?.type !== "tool" || part?.state?.status !== "completed" || !evidenceSourceTool(part.tool)) continue;
      const result = parsedToolResult(part);
      const hashes = result?.data?.artifactSha256s;
      if (
        (result?.status !== "success" && result?.status !== "warning")
        || !Array.isArray(result.artifacts)
        || !hashes
        || typeof hashes !== "object"
        || Array.isArray(hashes)
      ) continue;
      for (const value of result.artifacts) {
        if (typeof value !== "string") continue;
        try {
          const relative = path.isAbsolute(value)
            ? path.relative(runtimeRoot, path.resolve(value)).replace(/\\/g, "/")
            : value.replace(/\\/g, "/");
          if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) continue;
          const normalized = normalizeWorkspaceRelativePath(relative, "source artifact path");
          const digest = hashes[value];
          if (normalized.startsWith(".evimed-sources/") && /^[0-9a-f]{64}$/.test(digest ?? "")) {
            artifacts.set(normalized, digest);
          }
        } catch { /* untrusted tool metadata is omitted */ }
      }
    }
  }
  return artifacts;
}

/**
 * Skill names this run's own durable record says were injected.
 *
 * Under pre-injection a capability's skill bodies travel inside the child's
 * prompt, so the model never calls the `skill` tool and a transcript scan for
 * that call concludes the skill was missing — for every run, always. The
 * capability manifest requires `skills[]` precisely so delegation can inject
 * them, which is what makes the check answerable by construction instead of by
 * asking the model to confirm it loaded something.
 * @param {Record<string, any> | null | undefined} projection
 * @returns {Set<string>}
 */
function injectedSkills(projection) {
  const injected = new Set();
  for (const record of projection?.subagents ?? []) {
    for (const name of record?.skills ?? []) {
      if (typeof name === "string" && name.trim()) injected.add(name.trim());
    }
  }
  // Skills the composition put into the session's own system prompt rather
  // than leaving the model to fetch. Written by the run (the socket's
  // `evimed-guidance` provides the list and `evimed-store` projects it), so
  // this is the run's own receipt that the method was in front of it — the
  // same authority the delegation records above carry, not a claim from
  // configuration. Absent in an older runtime image, which reads as "nothing
  // was injected" and leaves the check exactly as it was.
  for (const name of projection?.injectedSkills ?? []) {
    if (typeof name === "string" && name.trim()) injected.add(name.trim());
  }
  return injected;
}

/**
 * Skill names the model loaded with the `skill` tool and actually received.
 *
 * The kernel's skill tool has one model-facing success shape, the
 * `<skill_content name="…">` block, and it renders a thrown lookup failure —
 * `skill "x" is unknown or no longer available` — as the text result of a
 * call that the session then reports as completed. Counting every completed
 * call as a load passed an evidence-appraisal run whose one `skill` call for
 * its own capability had returned exactly that error: the gate certified a
 * method the model never saw. A call is a load only when its result is the
 * block for the name that was asked for.
 * @param {any[]} messages @returns {Set<string>}
 */
function successfullyLoadedSkills(messages) {
  const loaded = new Set();
  for (const message of messages) {
    for (const part of message?.parts ?? []) {
      if (
        part?.type !== "tool"
        || part?.tool !== "skill"
        || part?.state?.status !== "completed"
      ) continue;
      const name = part?.state?.input?.name;
      if (typeof name !== "string" || !name.trim()) continue;
      if (skillContentDelivered(part?.state?.output, name.trim())) loaded.add(name.trim());
    }
  }
  return loaded;
}

/**
 * Whether a `skill` tool result is the kernel's rendered block for `name`.
 * The marker is the kernel's own output format, not prose: `dsh-skill`
 * renders `<skill_content name="<escaped name>">` first on every successful
 * path, and skill names admit no character that escaping would change.
 * @param {unknown} output @param {string} name
 */
function skillContentDelivered(output, name) {
  if (typeof output !== "string") return false;
  return output.trimStart().startsWith(`<skill_content name="${name}">`);
}

/**
 * Refusals a repair prompt is sent again for. Both can clear within seconds —
 * the kernel still settling the turn that just ended, a plugin configuration
 * being applied — and a refused repair costs the run its whole package.
 */
const TRANSIENT_REPAIR_REFUSALS = new Set(["runtime_session_error", "plugin_apply_in_progress", "memory_source_cleanup_busy"]);

/**
 * Send one repair prompt, again after a short wait when the refusal can be
 * transient, a bounded number of times.
 *
 * On 2026-09-16 a repair was refused 68 ms after it was authorized, half a
 * second after the run's last message, and the send sat in an empty catch — so
 * the run failed with its package and nothing anywhere said why. Every attempt
 * that fails is returned, so the run can name the refusal.
 *
 * @param {(text: string, input?: {requestIds:string[]}) => Promise<any>} sender @param {string} text @param {number[]} delaysMs
 * @returns {Promise<{ accepted: boolean, failures: unknown[] }>}
 */
async function sendRepair(sender, text, delaysMs) {
  /** @type {unknown[]} */
  const failures = [];
  for (let attempt = 0; ; attempt += 1) {
    try {
      const result = await sender(text);
      if (result?.accepted !== false) return { accepted: true, failures };
      failures.push(null);
      return { accepted: false, failures };
    } catch (error) {
      failures.push(error);
      const code = /** @type {any} */ (error)?.code;
      if (/** @type {any} */ (error)?.definitivelyRejected === true || !TRANSIENT_REPAIR_REFUSALS.has(code) || attempt >= delaysMs.length) {
        return { accepted: false, failures };
      }
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(delaysMs[attempt]) || 0)));
    }
  }
}

/**
 * Why a repair prompt did not reach the run, as one notice line: how many
 * times it was sent, and the last refusal's code and a bounded message.
 * @param {unknown[]} failures
 */
function repairDispatchFailure(failures) {
  const last = /** @type {any} */ (failures.at(-1));
  const tries = failures.length === 1 ? "" : ` after ${failures.length} attempts`;
  if (!last) return `The repair request was not accepted by the runtime${tries} (accepted: false), so no repair was attempted.`;
  const code = typeof last?.code === "string" ? last.code : "unknown";
  const message = String(last?.message ?? last).replace(/\s+/g, " ").slice(0, 240);
  return `The repair request could not be dispatched${tries} (${code}: ${message}), so no repair was attempted.`;
}

function parsedToolErrorCode(part) {
  const candidates = [part?.state?.error, parsedToolResult(part)];
  for (const candidate of candidates) {
    let value = candidate;
    if (typeof value === "string" && value.trim().startsWith("{")) {
      try {
        value = JSON.parse(value);
      } catch {
        continue;
      }
    }
    const code = value?.error?.code ?? value?.code;
    if (typeof code === "string" && code.trim()) return code.trim();
  }
  return null;
}

/**
 * How one tool call ended: it `failed`, it `succeeded`, or it is still `open`.
 *
 * A call can have "completed" for the kernel and still have failed. An MCP tool
 * answers bare JSON `{status: "error"}`; a socket tool answers rendered text,
 * `failed: <code>` (`socketToolResult`). `socket` says which of the two the
 * tool speaks.
 * @param {any} part @param {boolean} socket
 * @returns {"failed" | "succeeded" | "open"}
 */
function toolPartOutcome(part, socket) {
  const status = part?.state?.status;
  if (status === "error") return "failed";
  if (status !== "completed") return "open";
  if (socket) return socketToolResult(part?.state?.output)?.ok === false ? "failed" : "succeeded";
  return parsedToolResultStatus(part) === "error" ? "failed" : "succeeded";
}

/**
 * The kernel's code for a call to a tool the session does not mount — its
 * `ToolNotFoundError`, which the ledger's tool parts carry in `state.error`.
 * The kernel words the same failure `unknown tool "<name>"`.
 */
const UNKNOWN_TOOL_CODE = "UNKNOWN_TOOL";

/**
 * Whether a failed call named a tool this session does not mount.
 *
 * By the kernel's code, or by its own template with the call's own name in it —
 * a format the kernel writes, read as a format and never as prose, so that a
 * history that kept only the message still tells the two apart.
 * @param {any} part
 */
function unknownToolCall(part) {
  if (part?.state?.error === UNKNOWN_TOOL_CODE) return true;
  const said = `unknown tool "${part?.tool}"`;
  return [part?.state?.error, part?.state?.output].some((text) => typeof text === "string" && text.includes(said));
}

/**
 * The socket's two advisory tools — the independent review and the method
 * capsule — by the code each answers with when it cannot be had, and what the
 * reader is told. They are consulted and never relied on: that one was
 * unavailable is a fact about the run, not a fault of it.
 */
const advisoryToolUnavailable = Object.freeze({
  review_unavailable: "独立复核这次没有做成；它只给建议，交付结果不受影响。",
  capsule_unavailable: "方法胶囊这次没有取到；运行按常规方法继续，交付结果不受影响。",
});

/**
 * The data sources a run's research calls went without: the connectors whose
 * "not configured" code a tool answered with (`connectorForMissingCode` — the
 * gateway's `public_source_<connector>_credential_missing`, or the MR engine's
 * refusal naming OpenGWAS), and any a tool says it left out and carried on
 * without (`data.notConfigured`, as a literature search that fell back to
 * PubMed does). A closed list of registry ids read from structured results,
 * never from prose.
 *
 * A source nobody configured is not a reason for a run to fail
 * (`recoverableEvidenceSourceErrorCodes`); it is what the conversation then
 * offers the researcher a form for, so the ledger keeps it.
 * @param {any[]} messages @returns {string[]}
 */
function connectorNeedsFromMessages(messages) {
  /** @type {Set<string>} */
  const needs = new Set();
  for (const message of messages) {
    for (const part of message?.parts ?? []) {
      if (part?.type !== "tool" || typeof part.tool !== "string" || !isMcpToolName(part.tool)) continue;
      const named = connectorForMissingCode(parsedToolErrorCode(part));
      if (named) needs.add(named);
      const carriedOn = parsedToolResult(part)?.data?.notConfigured;
      if (Array.isArray(carriedOn)) for (const id of carriedOn) if (typeof id === "string" && CONNECTOR_CREDENTIAL_IDS.has(id)) needs.add(id);
    }
  }
  return [...needs].slice(0, 16);
}

/**
 * The terminal outcome a turn's own end decides: it was stopped, the spending
 * limit refused a model call, the session failed, or it ended on its own —
 * `succeeded` here, and what it delivered is for the callers' delivery decision,
 * which adds to this (`verification`, `qualityNotices`, …), hence open.
 *
 * No tool failure is read. A turn that ended on its own is decided by what it
 * produced, never by a tool call it got past — a source that would not answer,
 * a page that would not load, a call to a tool this session does not mount.
 * Three specimens of that were each fixed by widening a list: a `read` past the
 * end of a file failed a complete peer review, an openFDA HTTP 400 failed a run
 * with every deliverable, and a call to `web_read`, which the session did not
 * mount, failed a complete, accepted adverse-event package (2026-10-04). A list
 * of failures always lags the failures. `uncorrectedToolFailures` says what went
 * wrong, as notices; whether files exist is `specialist_required_output_missing`.
 * @param {any[]} messages
 * @returns {{ status: string, errorCode: string | null, errorSubCode: string | null } & Record<string, any>}
 */
export function terminalFromMessages(messages) {
  for (const message of messages) {
    const error = message?.info?.error;
    // A stop is what the kernel's own structured ending says (its turn ends `aborted`, which the wire maps to the code
    // `runtime_canceled`), never a word found anywhere in the error object: its message and stack are free text, and a provider
    // failure that says "upstream request aborted: context length exceeded" is a failure, not a user's stop (R-CLASS CL-54).
    if (error && (error.code === "runtime_canceled" || error.name === "aborted")) {
      return { status: "canceled", errorCode: "runtime_canceled", errorSubCode: null };
    }
    // The sub-code the kernel already told us and the ledger threw away.
    // `runtime_session_error` covered a context overflow and an ordinary
    // session fault with the same string, so the one failure whose remedy is a
    // different context policy was indistinguishable from every other — which
    // is exactly the measurement the compaction decision needs.
    if (error) {
      const subCode = typeof error.subCode === "string" && error.subCode ? error.subCode : null;
      // A model call the spending limit refused is its own outcome: retrying,
      // which is what a session error tells the reader, changes nothing.
      if (error.code === "runtime_spend_limit_reached") {
        return { status: "failed", errorCode: "runtime_spend_limit_reached", errorSubCode: null };
      }
      return { status: "failed", errorCode: "runtime_session_error", errorSubCode: subCode };
    }
  }
  return { status: "succeeded", errorCode: null, errorSubCode: null };
}

/**
 * @typedef {object} ToolFailure
 * @property {string} tool the research tool's base name, or the advisory socket tool's own name
 * @property {"failed" | "unavailable" | "advisory"} kind
 *   `failed`: it answered with an error; `unavailable`: the session does not
 *   mount it (the kernel's `unknown tool`); `advisory`: an advisory tool said it cannot be had
 * @property {string | null} code the last error code it gave, when it gave one
 * @property {number} count how many calls ended this way
 */

/**
 * Which tool a call belongs to, for the one rule below: a research tool by its
 * base name — it has four spellings, and they are one tool — or a socket tool by
 * its own name. Null for anything else. Editor and shell tools fail routinely
 * while an agent explores, and a socket tool's refusals are the submit loop at
 * its work, which the delivery decision reads as what it settled on.
 * @param {unknown} tool
 * @returns {{ id: string, socket: boolean } | null}
 */
function reportedTool(tool) {
  if (typeof tool !== "string") return null;
  const research = mcpToolBaseName(tool);
  if (research) return { id: research, socket: false };
  return isSocketToolName(tool) ? { id: tool, socket: true } : null;
}

/**
 * What a failed call says went wrong, when it is something to report.
 * @param {any} part @param {boolean} socket
 * @returns {{ kind: ToolFailure["kind"], code: string | null } | null}
 */
function reportableToolFailure(part, socket) {
  if (socket) {
    // The rendered answer names its code; a history that kept only the kernel's
    // own error code for the call names it in `state.error`.
    const answer = socketToolResult(part?.state?.output);
    const code = answer?.ok === false ? String(answer.code ?? "") : String(part?.state?.error ?? "");
    return Object.hasOwn(advisoryToolUnavailable, code) ? { kind: "advisory", code } : null;
  }
  if (unknownToolCall(part)) return { kind: "unavailable", code: null };
  const code = parsedToolErrorCode(part);
  // A data source nobody configured is a named state of its own, not a failure:
  // the conversation offers the researcher a form for it (`connectorNeeds`).
  if (connectorForMissingCode(code)) return null;
  return { kind: "failed", code };
}

/**
 * What the run's tools could not give it, and nothing later did — one row per
 * tool, with how many calls ended that way and the last error code it gave.
 *
 * One rule decides: a failure is corrected by a later success of the same tool in
 * the same session. The model asked again, or differently, and got through; a
 * tool that never succeeded after failing is what the run went without. Two
 * lists of exceptions stood in front of it while a failure could fail the run —
 * the codes of a source with nothing to give, and the transport timeouts that
 * carry no code — and neither is needed now that none does. A source nobody
 * configured is not a failure at all but a named state (`connectorNeeds`).
 *
 * A research tool is read by its vocabulary, not by substring, so the bare
 * spelling a model may call is the same tool as the prefixed one it may succeed
 * with next. A call to a tool the session does not mount can never succeed, so
 * it is reported as what it is, `unavailable`, and a later call of the mounted
 * spelling corrects it like any other.
 *
 * @param {readonly (readonly any[])[]} sessions the messages of each session, in order — a
 *   failure in one session is not corrected by a success in another
 * @returns {ToolFailure[]}
 */
function uncorrectedToolFailures(sessions) {
  /** @type {Map<string, ToolFailure>} */
  const found = new Map();
  for (const messages of sessions) {
    const parts = messages.flatMap((message) => message?.parts ?? []);
    /** @type {Set<string>} */
    const succeeded = new Set();
    // Backwards, so "a later call of the same tool succeeded" is a set lookup.
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      const part = parts[index];
      if (part?.type !== "tool") continue;
      const tool = reportedTool(part.tool);
      if (!tool) continue;
      const outcome = toolPartOutcome(part, tool.socket);
      if (outcome === "succeeded") {
        succeeded.add(tool.id);
        continue;
      }
      if (outcome !== "failed" || succeeded.has(tool.id)) continue;
      const failure = reportableToolFailure(part, tool.socket);
      if (!failure) continue;
      const row = found.get(tool.id);
      if (!row) {
        found.set(tool.id, { tool: tool.id, kind: failure.kind, code: failure.code, count: 1 });
        continue;
      }
      row.count += 1;
      // The latest code is the first one met going backwards; an earlier call
      // fills it only when the latest gave none.
      row.code ??= failure.code;
      if (failure.kind === "failed") row.kind = "failed";
    }
  }
  return [...found.values()].sort((left, right) => right.count - left.count || left.tool.localeCompare(right.tool));
}

/** How many tools one run's notices name; a run that went without more has more to say than this. */
const maxToolFailureNotices = 8;

/**
 * The notices for what the run's tools could not give it: one per tool, with its
 * name, its error code when it gave one, how many times, and the reader's
 * sentence. Said once the delivery decision is known, because what the reader
 * needs from it is different in the three situations `outcome` names:
 *
 *   `delivered`        the files shipped; this says what the run went without
 *   `nothing-written`  the run planned files and wrote none; the tool is the
 *                      likely cause, and the notice says so as one
 *   `other`            the run failed for a reason of its own; this is a fact beside it
 *
 * @param {readonly ToolFailure[]} failures
 * @param {"delivered" | "nothing-written" | "other"} outcome
 * @returns {StoredNotice[]}
 */
function toolFailureNotices(failures, outcome) {
  const tail = outcome === "delivered" ? "；成果照常交付，涉及它的部分请留意是否完整。"
    : outcome === "nothing-written" ? "；这可能是这次没有写出交付文件的原因。" : "。";
  return failures.slice(0, maxToolFailureNotices).map(({ tool, kind, code, count }) => {
    if (kind === "advisory") {
      return runNotice(String(code), `The advisory tool ${tool} answered ${code} ${count} time(s) and no later call of it succeeded.`, {
        detail: advisoryToolUnavailable[/** @type {keyof typeof advisoryToolUnavailable} */ (String(code))],
      });
    }
    // The verb a conversation row is drawn with (「读网页」), never the tool's name.
    const label = toolViewPhrase(mcpToolName(tool))?.verb ?? "一项检索或分析工具";
    if (kind === "unavailable") {
      return runNotice("run_tool_unavailable", `Research tool ${tool} is not mounted in this session: ${count} call(s) answered unknown tool.`, {
        detail: `这次运行没有提供「${label}」，它被调用了 ${count} 次，这一步没有执行${tail}`,
      });
    }
    return runNotice("run_tool_failed", `Research tool ${tool} failed ${count} time(s)${code ? ` (${code})` : ""} and no later call of it succeeded.`, {
      detail: `「${label}」有 ${count} 次没有成功，之后也没有成功的同类调用${tail}`,
    });
  });
}

/** @param {any} issues @param {any} shrinkage @param {boolean} revisionRequired @param {boolean} [hasCompanions] */
function clinicalEvidenceRepairPrompt(issues, shrinkage = null, revisionRequired = true, hasCompanions = false) {
  const bounded = issues
    .filter((issue) => typeof issue === "string" && issue.trim())
    .slice(0, 40)
    .map((issue) => `- ${issue.slice(0, 300)}`)
    .join("\n");
  const measured = shrinkage
    ? [`Your last revision removed ${shrinkage.lost} characters from clinical-evidence-report.md (${shrinkage.startSize} down to ${shrinkage.currentSize}). Restore that material with the support it was missing. Deleting a further line to clear a remaining issue is not an acceptable resolution.`]
    : [];
  return [
    "The server-side clinical evidence gate rejected the current package.",
    "When a capability child wrote the package, this resumed root session is its authenticated repair successor. Continue from the existing files and preserved sources; do not delegate any file or source to another child.",
    ...measured,
    ...(revisionRequired ? ["This deliverable was delivered by an earlier turn and its bytes are frozen under a receipt. Before changing any file, call evimed_revise_deliverable with the deliverable id and this server verdict as the reason. The server has already retained the delivered bytes outside the runtime workspace; the tool opens a new revision, after which you must repair and resubmit the new bytes."] : []),
    hasCompanions
      ? "Revise the named report, matrix or companion files in the existing academic package in place."
      : "Revise the named files in the existing academic package in place: clinical-evidence-report.md or clinical-evidence-matrix.json.",
    "Patch clinical-evidence-report.md with the edit tool, changing only the lines the issues name. Do not rewrite it with the write tool: replacing the whole file regenerates it from what you still hold in context, which after a long run is a compressed recollection, so the report comes back shorter and you cannot tell that it did. Measured across four production repairs, every whole-file rewrite lost content — one shed 1,863 characters and the next 4,125 — while targeted edits held the report steady and ended slightly longer.",
    "The same applies to the matrix: change what an issue names and leave the rest alone, preserving already valid evidence and source metadata. Rewriting it whole is warranted only when its structure is what the issue rejects, such as JSON that no longer parses.",
    "The matrix must remain strict JSON. Escape embedded quotation marks correctly instead of changing scientific wording to work around JSON syntax.",
    "Never create or modify a .evimed-sources artifact. When a material claim lacks usable support, go and retrieve one with the approved evidence tools. Deleting the claim is the last resort, not the first: it satisfies the gate while making the analysis smaller, and a report that answers the question is worth more than a shorter one that passes. If you do drop a claim, say in your reply which claim went and why no source could support it.",
    "Treat repeated numeric-fact messages as one report-wide audit task. For each number, first attach it to the citation and hidden matrix claim marker that support it; drop only the numbers that are genuinely incidental to the argument. Do not resolve this by stripping the report of its quantitative content — effect estimates, sample sizes and confidence intervals are the analysis, not decoration.",
    "This revision must not leave the report thinner than it was. You are repairing traceability, not trimming to fit; if the corrected report is materially shorter, you have removed evidence instead of grounding it.",
    "Improve scientific synthesis, comparison, clinical reasoning, evidence appraisal, and applicability where the issues identify a substantive gap. A weighed cross-source conclusion (a synthesized claim backed by at least two supporting sources) is preferable to a chain of single-source restatements, and the report must state its bottom line early in readable prose. Do not pad the report, repeat conclusions, or add claims merely to increase counts.",
    "Every evidence-matrix claim must appear in the report on a line with its exact numbered citation and hidden claim marker. Emergency-call support quotes must include both the call action and the qualifying symptom condition.",
    "Keep only limitations that materially affect interpretation, and synthesize them rather than writing a checklist. Remove tool names, gateway names, and first-person retrieval diaries from the analysis; a material limit on evidence accessibility (for example, a guideline whose full text is not openly available) belongs in the Limitations section, stated as a property of the evidence base rather than a narration of the retrieval run.",
    "The safety-first practical section must come before the reference list. Remove unsupported self-care details; every numbered step and bullet must have direct support, a numbered citation, and a matching hidden claim marker.",
    // The check is a tool call now, not a script.
    //
    // This used to name `$XDG_CONFIG_HOME/opencode/skills/.../preflight.py` —
    // an OpenCode path, for a script this repository no longer contains. Every
    // clinical repair therefore opened by ordering the run to execute something
    // that is not there, and spent one of its bounded attempts finding out. The
    // run-side gate is what preflight became: submitting is how a package asks
    // whether it passes, and its issues are the same issues.
    "After fixing the files, submit the package again with evimed_submit_deliverable.",
    "Fix every issue it returns and resubmit until it accepts, then read every required deliverable back before finishing:",
    bounded,
  ].join("\n");
}

/**
 * The repair prompt for the other fifteen capabilities.
 *
 * `canRepair` used to require `effectiveAgentId === "clinical-evidence-synthesis"`,
 * so a bibliometric or dataset-scoping run whose contract rejected it failed
 * outright — with the same actionable issue text the clinical loop repairs
 * from. The issues were never clinical: `requiredSpecialistArtifacts` produces
 * `specialist_required_output_missing` and `_stale` for every capability that
 * declares required outputs, which is all of them.
 *
 * The clinical prompt could not simply be reused. It names
 * `clinical-evidence-report.md`, the evidence matrix and the citation ledger by
 * hand, so sending it to a bibliometric run would order that run to repair
 * files it does not have and spend a bounded attempt discovering that — the
 * same failure as the OpenCode `preflight.py` path this file already fixed
 * once. What is shared is the part that is about repair rather than about
 * clinical evidence, and that part is the whole of this function.
 *
 * The issue list leads and is verbatim. Structured feedback that carries
 * position, observed value and an acceptable alternative raises repair success
 * by 42–44 points, and the gain comes from the third element (arXiv 2607.14167);
 * the gate's issues already have that shape, so restating them would only lose
 * it.
 *
 * @param {any} agent the capability record, for its own required outputs
 * @param {readonly string[]} issues
 * @param {boolean} revisionRequired
 * @param {boolean} [reconcileOnly]
 */
function specialistRepairPrompt(agent, issues, revisionRequired = false, reconcileOnly = false) {
  const bounded = issues
    .filter((issue) => typeof issue === "string" && issue.trim())
    .slice(0, 40)
    .map((issue) => `- ${issue.slice(0, 300)}`)
    .join("\n");
  // The capability's own manifest, not a list written here: `outputs` is what
  // `requiredSpecialistArtifacts` checked against, so naming anything else
  // would send the run after files the gate is not asking for.
  const required = (agent?.outputs ?? [])
    .filter((output) => output?.required && typeof output.path === "string" && output.path)
    .map((output) => output.path)
    .slice(0, 20);
  return [
    reconcileOnly
      ? "The server found possible duplicate outputs or stale copies in companion files."
      : `The server-side delivery gate rejected this ${agent?.id ?? "capability"} package.`,
    "When a capability child wrote the package, this resumed root session is its authenticated repair successor. Continue from the existing files; do not delegate any file to another child.",
    ...(revisionRequired ? ["This deliverable was delivered by an earlier turn and its bytes are frozen under a receipt. Before changing any file, call evimed_revise_deliverable with the deliverable id and this server verdict as the reason. The server has already retained the delivered bytes outside the runtime workspace; the tool opens a new revision, after which you must repair and resubmit the new bytes."] : []),
    ...(required.length ? [`Revise the existing package in place. Its required deliverables are: ${required.join(", ")}.`] : ["Revise the existing package in place."]),
    // Capability-independent, and measured: four production clinical repairs
    // showed every whole-file rewrite losing content (1,863 and 4,125
    // characters in two of them) while targeted edits held steady. Nothing in
    // that mechanism is about clinical evidence — it is about regenerating a
    // long document from a compressed recollection.
    "Patch prose deliverables with the edit tool, changing only what the issues name. Do not rewrite a whole file with the write tool: replacing it regenerates it from what you still hold in context, which after a long run is a compressed recollection, so it comes back shorter and you cannot tell that it did. Rewriting a whole file is warranted only when its structure is what the issue rejects, such as a JSON deliverable that no longer parses.",
    "Every JSON deliverable must remain strict JSON. Escape embedded quotation marks correctly instead of changing wording to work around JSON syntax.",
    "Deleting content is the last resort, not the first: it satisfies the gate while making the work smaller. If you do drop something, say in your reply what went and why it could not be supported.",
    "After fixing the files, submit the package again with evimed_submit_deliverable.",
    "Fix every issue it returns and resubmit until it accepts, then read every required deliverable back before finishing:",
    bounded,
  ].join("\n");
}

/** @param {readonly string[]} deliverableIds */
function clinicalEvidenceResubmitPrompt(deliverableIds) {
  return [
    "The server-side clinical evidence gate accepted the current bytes, but the run ended without a local delivery receipt.",
    "Do not edit, rewrite, rename, or delete any deliverable file. The package already passed on the bytes now on disk.",
    `Call evimed_submit_deliverable once for each of ${deliverableIds.join(", ")} so the run-side gate can write the missing receipt.`,
    "If that submission accepts, you are done: finish your reply. If it rejects, follow only the returned issue and preserve the current files.",
  ].join("\n");
}

function artifactCandidates(message, runtimeWorkspaceRoot) {
  const candidates = [];
  for (const part of message?.parts ?? []) {
    if (
      part?.type !== "tool" ||
      !["write", "edit"].includes(part.tool) ||
      part?.state?.status !== "completed"
    ) continue;
    // `file_path` is what the model actually sends. DSH's `write` and `edit`
    // declare `{ file_path, content }` / `{ file_path, old_string, ... }` and
    // camel-case it internally in `parseWriteArgs`/`parseEditArgs` — the
    // transcript records the raw model-facing arguments, so `filePath` is the
    // spelling that never arrives. Reading only it recognised no artifact from
    // any DSH write, which is indistinguishable from a run that wrote nothing.
    //
    // The older spellings stay for the kernel on its way out.
    const input = part?.state?.input;
    const candidate = workspaceRelativeCandidate(input?.file_path ?? input?.filePath ?? input?.path, runtimeWorkspaceRoot);
    if (candidate) candidates.push(candidate);
  }
  return [...new Set(candidates)].slice(0, maxArtifacts).sort();
}

/**
 * The files a run handed to its person with the kernel's own `present` tool (mounted 2026-10-12): `{ files: [{ path,
 * description }] }`, absolute or relative to the workspace. A presented file is the run's output whatever wrote it and
 * whenever it was written — handing over an existing file is an answer too — so unlike a write, it is not held to the run's
 * window (`existingArtifacts` is asked without the run for these).
 * @param {any} message @param {string} runtimeWorkspaceRoot
 * @returns {string[]}
 */
function presentedCandidates(message, runtimeWorkspaceRoot) {
  const candidates = [];
  for (const part of message?.parts ?? []) {
    if (!isSuccessfulPresent(part)) continue;
    const files = part.state?.input?.files;
    for (const file of Array.isArray(files) ? files : []) {
      const candidate = workspaceRelativeCandidate(typeof file === "string" ? file : file?.path, runtimeWorkspaceRoot);
      if (candidate) candidates.push(candidate);
    }
  }
  return [...new Set(candidates)].slice(0, maxArtifacts).sort();
}

/** A `present` call that handed its files over. @param {any} part */
function isSuccessfulPresent(part) {
  return part?.type === "tool" && part.tool === "present" && toolPartOutcome(part, false) === "succeeded" && !part.state?.error
    && socketToolResult(part.state?.output)?.ok !== false && parsedToolResult(part)?.ok !== false;
}

/**
 * When each file was first handed over with `present` (epoch ms): the call's own completion time, or its message's when the
 * call carries none. What `firstUsefulFile` reads as the moment a reader held the file.
 * @param {readonly any[]} messages @param {string} runtimeWorkspaceRoot
 * @returns {Record<string, number>}
 */
export function presentedTimes(messages, runtimeWorkspaceRoot) {
  /** @type {Record<string, number>} */
  const times = {};
  for (const message of messages ?? []) {
    for (const part of message?.parts ?? []) {
      if (!isSuccessfulPresent(part)) continue;
      const ms = [part.state?.completedAt, message?.info?.time?.completed, message?.info?.time?.created].map(Number).find((value) => Number.isFinite(value) && value > 0);
      if (ms === undefined) continue;
      const files = part.state?.input?.files;
      for (const file of Array.isArray(files) ? files : []) {
        const candidate = workspaceRelativeCandidate(typeof file === "string" ? file : file?.path, runtimeWorkspaceRoot);
        if (candidate && (!(candidate in times) || ms < times[candidate])) times[candidate] = ms;
      }
    }
  }
  return times;
}

/**
 * A path a tool received, as a workspace-relative artifact path, or null when it names nothing inside the workspace.
 * Untrusted tool metadata: anything that does not normalise is omitted.
 * @param {unknown} value @param {string} runtimeWorkspaceRoot
 * @returns {string | null}
 */
function workspaceRelativeCandidate(value, runtimeWorkspaceRoot) {
  if (typeof value !== "string") return null;
  const runtimeRoot = path.resolve(runtimeWorkspaceRoot);
  try {
    const relative = path.isAbsolute(value)
      ? path.relative(runtimeRoot, path.resolve(value)).replace(/\\/g, "/")
      : value.replace(/\\/g, "/");
    if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) return null;
    return normalizeWorkspaceRelativePath(relative, "artifact path");
  } catch {
    return null;
  }
}

async function existingArtifacts(project, candidates, run = null, endTime = null, strictWindow = false) {
  const result = [];
  for (const relative of candidates) {
    let opened;
    try {
      opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative));
      if (opened.stat.isFile() && ((!run?.nativeTurn && !strictWindow) || (opened.stat.mtimeMs >= Date.parse(run.startedAt)
        && (endTime == null || opened.stat.mtimeMs <= endTime + 1)))) result.push(relative);
    } catch { /* missing, escaped, or linked artifacts are not recorded */ }
    finally { await opened?.handle.close().catch(() => {}); }
  }
  return result;
}

/**
 * Whether a run is an ordinary conversation (`isOrdinaryConversation`): read from the run's own plan, its capability's declared
 * outputs in the registry, and nothing about what it wrote.
 * @param {any} run @param {any} registry the loaded agent registry
 */
function isOrdinaryRun(run, registry) {
  const plan = Array.isArray(run.deliverables) && run.deliverables.length ? run.deliverables : (run.nativeWorkflow?.plan?.items ?? []);
  const agentId = run.effectiveAgentId ? String(run.effectiveAgentId) : "";
  const outputs = agentId ? registry?.get?.(agentId)?.outputs : null;
  const declared = Array.isArray(outputs) ? new Set(outputs.map((/** @type {any} */ output) => String(output?.path ?? ""))) : null;
  return isOrdinaryConversation(run, declared, Array.isArray(plan) ? plan : []);
}

/**
 * What an ordinary conversation produced, by what the workspace and the transcript both witness: the files that are new or
 * changed in the workspace since the run began (`runWorkspaceChanges.mjs` — whichever tool wrote them, `bash` and a Python
 * script included) and the files it handed over with `present`, with the generic file contract's checks run over each (they
 * open as the format they claim — advice, never a verdict on the run).
 *
 * Only for a conversation with no capability contract (`isOrdinaryConversation`), or a turn that was an answer: a run that
 * owes a capability's files is judged by that capability, and what it left in the workspace besides is its own scratch.
 *
 * These are the files the answer-mode contract delivers. They are named here and not inside `specialistCompletionOutcome`
 * because a conversation with no capability at all never reaches that function, and because the files are known by the
 * workspace and the transcript, which this is handed and that is not.
 *
 * `answered`: a turn of a conversation bound to a capability that took no contract on (it planned, delegated and submitted
 * nothing and left none of the capability's files) is an answer, so its files are an ordinary conversation's.
 *
 * @param {{ project: any, run: any, registry: any, assistants: readonly any[], runtimeWorkspaceRoot: string, endTime: number | null | undefined, answered?: boolean, excludedDeliverableIds?: ReadonlySet<string> }} input
 * @returns {Promise<{ files: string[], presented: string[], notices: any[] }>}
 */
async function ordinaryConversationOutputs({ project, run, registry, assistants, runtimeWorkspaceRoot, endTime, answered = false, excludedDeliverableIds = new Set() }) {
  const none = { files: [], presented: [], notices: [] };
  if (!answered && !isOrdinaryRun(run, registry)) return none;
  const startedAt = Date.parse(String(run.startedAt ?? ""));
  const until = typeof endTime === "number" && Number.isFinite(endTime) ? endTime : Date.now();
  const changed = withoutOtherRunsJobFiles(
    Number.isFinite(startedAt) ? await workspaceChangedFiles(project.workspaceDir, { since: startedAt, until, excludedDeliverableIds }) : [],
    assistants,
  );
  const handedOver = [...new Set(assistants.flatMap((message) => presentedCandidates(message, runtimeWorkspaceRoot)))].slice(0, maxArtifacts);
  const files = [...new Set([
    ...await existingArtifacts(project, changed, run, endTime),
    // No run: a file handed over is the answer whenever it was written.
    ...await existingArtifacts(project, handedOver),
  ])].sort().slice(0, maxArtifacts);
  // Only what is still a file of this run: a presented path that was not found is not recorded as handed over.
  const presented = (await existingArtifacts(project, handedOver)).filter((file) => files.includes(file));
  return { files, presented, notices: await outputFormatNotices(project, files) };
}

/** The files of an ordinary conversation that are read for the generic contract's format checks, and the largest one read. */
const OUTPUT_FORMAT_CHECK_FILES = 12;
const OUTPUT_FORMAT_CHECK_BYTES = 32 * 1024 * 1024;

/**
 * The generic file contract's checks, run over an ordinary conversation's own files: each opens as the format its name claims.
 * One notice per file that does not (the model had its chance in its own turn; this tells the reader, in the platform's
 * Chinese), nothing for one that does. Advice: a file that fails is still delivered.
 * @param {any} project @param {readonly string[]} files
 * @returns {Promise<any[]>}
 */
async function outputFormatNotices(project, files) {
  const notices = [];
  const ordered = [...files].sort((left, right) => compareArtifacts({ path: left }, { path: right })).slice(0, OUTPUT_FORMAT_CHECK_FILES);
  for (const relative of ordered) {
    let opened;
    try {
      opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative));
      if (!opened.stat.isFile() || opened.stat.size > OUTPUT_FORMAT_CHECK_BYTES) continue;
      const bytes = new Uint8Array(await opened.handle.readFile());
      for (const found of fileFormatIssues(relative, bytes)) {
        notices.push(runNotice(found.code, found.message, { check: found.check, file: relative, detail: found.message }));
      }
    } catch { /* unreadable, escaped or linked: the file is delivered unchecked */ }
    finally { await opened?.handle.close().catch(() => {}); }
  }
  return notices;
}

/** Ephemeral edit witnesses. The ledger only receives file locations.
 * @param {any[]} messages @param {string} root */
function revisionEdits(messages, root) {
  /** @type {{file: string, before: string}[]} */
  const edits = [];
  for (const message of messages) for (const part of message.parts ?? []) {
    if (part.type !== "tool" || part.tool !== "edit" || part.state?.status !== "completed") continue;
    const input = part.state.input;
    if (typeof input?.old_string !== "string") continue;
    const file = workspaceRelativeCandidate(input.file_path ?? input.filePath ?? input.path, root);
    if (file && [".md", ".markdown", ".txt"].includes(path.extname(file).toLowerCase())
      && path.basename(file) !== workspaceLayout.revisionNotesFile) edits.push({ file, before: input.old_string });
  }
  return edits;
}

/**
 * Check current files before a repair and after receipt refresh, including summaries omitted
 * by the manifest. Never open a path supplied by notes or by an edit argument.
 * @param {any} project @param {string[]} artifacts @param {{file: string, before: string}[]} edits
 */
async function deliveryRevisionNotices(project, artifacts, edits) {
  const formats = new Set([".md", ".markdown", ".txt", ".json", ".jsonl", ".csv", ".tsv"]);
  /** @type {Map<string, string[]>} */
  const packages = new Map();
  for (const file of artifacts) {
    if (!formats.has(path.extname(file).toLowerCase())) continue;
    const id = deliverableIdOfPath(file);
    const prefix = id ? `${workspaceLayout.deliverablesDir}/${id}/` : "";
    if (!packages.has(prefix)) packages.set(prefix, []);
    packages.get(prefix)?.push(file.slice(prefix.length));
  }
  const notices = [];
  let unchecked = false;
  let remaining = 8 * 1024 * 1024;
  for (const [prefix, names] of packages) {
    const own = edits.filter(edit => edit.file.startsWith(prefix) && names.includes(edit.file.slice(prefix.length)));
    // Most revision notes are prose. Read them first and skip the other files
    // unless an actual withdrawal or an observed edit calls for comparison.
    const notes = workspaceLayout.revisionNotesFile;
    if (!own.length && !names.includes(notes)) continue;
    const files = new Map();
    const ordered = names.includes(notes) ? [notes, ...names.filter(name => name !== notes)] : names;
    for (const name of ordered) {
      if (!own.length && name !== notes && !files.get(notes)?.includes(REMOVED_CLAIMS_FENCE)) break;
      let opened;
      try {
        opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, prefix + name));
        if (!opened.stat.isFile() || opened.stat.size > remaining) { unchecked = true; continue; }
        remaining -= opened.stat.size;
        const bytes = await readStableFileHandle(opened.handle, opened.stat);
        files.set(name, new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch { unchecked = true; }
      finally { await opened?.handle.close().catch(() => {}); }
    }
    if (own.length > 128) unchecked = true;
    const audit = revisionCopies(files, own.slice(0, 128).map(({ file, before }) => ({ path: file.slice(prefix.length), before })));
    unchecked ||= audit.unchecked;
    for (const copy of audit.copies) {
      const file = prefix + copy.path;
      const detail = `${file} · ${copy.location}`;
      notices.push(runNotice("run_revision_copy", detail, { severity: "must-fix", file, detail }));
    }
  }
  return { notices, unchecked };
}

// Use the same run-scoped plan as the terminal record. Never break a tie
// between independently planned products by directory or submission order.
/** @param {any} project @param {any} run */
async function outputOwner(project, run) {
  const recorded = run.deliverables?.length ? run.deliverables : run.nativeWorkflow?.plan?.items;
  const items = recorded?.length ? recorded : (await readRunStateProjection(project, project.workspaceDir, run)).projection?.plan?.items;
  const planned = Array.isArray(items) ? items.filter(item => item?.id) : [];
  if (!planned.length) {
    const receipt = await readDeliveryReceipt(project, run).catch(() => null);
    for (const entry of receipt?.entries ?? []) planned.push({ id: entry.deliverableId, capability: entry.capability });
  }
  const matching = planned.filter(item => item.capability === run.effectiveAgentId);
  const id = matching.length === 1 ? matching[0].id : null;
  if (typeof id !== "string" || !id || id === "." || id === ".." || /[/\\]/.test(id)) return null;
  return { id, planned: new Set(planned.map(item => String(item.id))) };
}

/** @param {any} project @param {any} run @param {any} agent @param {string[]} paths */
async function outputCopies(project, run, agent, paths) {
  const names = new Set((agent?.outputs ?? []).map((/** @type {any} */ output) => output.path));
  const files = new Set(paths.filter(file => names.has(path.basename(file))));
  if (files.size === new Set([...files].map(file => path.basename(file))).size) return [];
  const owner = await outputOwner(project, run);
  if (owner) {
    const copies = declaredOutputCopies(files, names, owner.id, owner.planned);
    const originals = await fileSizes(project, copies.map(copy => copy.canonical));
    return copies.filter(copy => originals.some(file => file.path === copy.canonical && file.size > 0));
  }

  // Legacy runs and plans with multiple products can still have an exact
  // root mirror. Collapse only proven aliases, never distinct versions.
  const copies = [];
  let remaining = 32 * 1024 * 1024;
  const digest = async (/** @type {string} */ file) => {
    let opened;
    try {
      opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, file));
      if (!opened.stat.isFile() || !opened.stat.size || opened.stat.size > remaining) return null;
      remaining -= opened.stat.size;
      return createHash("sha256").update(await readStableFileHandle(opened.handle, opened.stat)).digest("hex");
    } catch { return null; }
    finally { await opened?.handle.close().catch(() => {}); }
  };
  for (const canonical of files) {
    if (!names.has(canonical)) continue;
    const siblings = [...files].filter(file => deliverableIdOfPath(file) && path.basename(file) === canonical);
    if (!siblings.length) continue;
    const hash = await digest(canonical);
    if (hash) for (const file of siblings) {
      if (await digest(file) === hash) copies.push({ file, canonical });
    }
  }
  return copies;
}

async function readRequiredFile(project, relative, freshSince = null, excludedDeliverableIds = new Set()) {
  // Prefer a file this run actually wrote.
  //
  // The root lookup below is first because a capability declares bare names and
  // nothing forbids writing them at the root. But a workspace is reused across
  // runs, so a same-named file left at the root by an earlier run shadows the
  // package today's run wrote into `deliverables/<id>/` — and because the root
  // file is returned before anything looks further, the run is then failed
  // `specialist_required_output_stale` for a file it did not write while its own
  // complete package sits one directory away, untouched.
  //
  // That is not hypothetical: it is what happened to the 2026-09-08 clinical
  // acceptance. A 70-minute run produced a full synthesis at
  // `deliverables/empa-kidney-durability/clinical-evidence-report.md`, and a
  // `clinical-evidence-report.md` from 2026-07-23 at the workspace root failed
  // it. The native-turn path above already iterates candidates and takes the
  // fresh one — with a comment saying "a root file from yesterday must not hide
  // today's nested deliverable" — so the rule existed and only one of the two
  // paths had it.
  //
  // Freshness decides only *which* candidate; it never invents one. When no
  // candidate is fresh the original order stands, so a genuinely stale package
  // still reaches the staleness verdict with the same file it always did.
  if (freshSince != null) {
    for (const candidate of [relative, ...await deliverableCandidatePaths(project, relative, excludedDeliverableIds)]) {
      const found = await openWorkspaceText(project, candidate);
      if (found && found.stat.mtimeMs + 1_000 >= freshSince) return found;
    }
  }
  const direct = await openWorkspaceText(project, relative);
  if (direct) return direct;
  // Then under the deliverable directories.
  //
  // A capability declares its outputs as bare names — `clinical-evidence-report
  // .md` — and the gate's own message still says "at the workspace root",
  // because that is where the OpenCode composition wrote them. The DSH
  // composition writes each package into `deliverables/<deliverableId>/`: one
  // run can deliver several, the path guard fences each one, and §9.5 makes
  // that directory the only input its validator accepts. So one declared
  // name has two possible homes, and the gate that knew only the root
  // reported every DSH package as missing. The root lookup stays first
  // because the declared name is bare and nothing forbids writing it there.
  //
  // Resolved rather than configured: the deliverable id belongs to the run, not
  // to the deployment, and the receipt that names it is not always present —
  // this path also runs while the container is still alive.
  for (const candidate of await deliverableCandidatePaths(project, relative, excludedDeliverableIds)) {
    const found = await openWorkspaceText(project, candidate);
    if (found) return found;
  }
  return null;
}

/** @param {Record<string, any>} project @param {string} relative */
async function openWorkspaceText(project, relative) {
  let opened;
  try {
    opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative));
    if (!opened.stat.isFile() || opened.stat.size <= 0 || opened.stat.size > 8 * 1024 * 1024) return null;
    return { text: await opened.handle.readFile("utf8"), stat: opened.stat, relativePath: relative };
  } catch {
    return null;
  } finally {
    await opened?.handle.close().catch(() => {});
  }
}

/**
 * What a run's evidence matrices say about their own claims, by the same rule
 * the reader's 「依据」 marks use (`claimVerification`, the gate's own quote
 * comparison), so a count on a run row and the marks in its report cannot
 * disagree.
 *
 * Reads each matrix and at most `PACKAGE_SOURCE_ARTIFACT_LIMIT` preserved sources it quotes, like the gate.
 * `previousKey` makes an unchanged set of matrices free: the caller polls, and
 * re-reading every source on every poll would be most of the monitor's work.
 *
 * @param {Record<string, any>} project @param {readonly string[]} relativePaths
 * @param {string | null} [previousKey]
 * @returns {Promise<{ key: string, total: number, verified: number, unverified: number } | null>}
 *   null when nothing changed since `previousKey`
 */
async function matrixClaimSummary(project, relativePaths, previousKey = null) {
  /** @type {{ relative: string, file: { text: string, stat: import('node:fs').Stats } }[]} */
  const found = [];
  for (const relative of relativePaths) {
    const file = await openWorkspaceText(project, relative);
    if (file) found.push({ relative, file });
  }
  const key = found.map(({ relative, file }) => `${relative}:${file.stat.size}:${file.stat.mtimeMs}`).join("|");
  if (previousKey !== null && key === previousKey) return null;
  const totals = { key, total: 0, verified: 0, unverified: 0, sources: 0 };
  // The preserved sources the delivered claims actually cite and that exist:
  // what a reader means by 「纳入」. The evidence ledger's own `ready` count
  // read zero on a delegated run that cited twenty-eight preserved sources
  // (2026-09-21, 0921a), because what a child preserved never reached it.
  /** @type {Set<string>} */
  const cited = new Set();
  for (const { file } of found) {
    let matrix;
    try { matrix = JSON.parse(file.text); } catch { continue; }
    const named = (Array.isArray(matrix?.claims) ? matrix.claims : []).flatMap((/** @type {any} */ claim) => [
      claim?.artifactPath,
      ...(Array.isArray(claim?.supportingSources) ? claim.supportingSources.map((/** @type {any} */ source) => source?.artifactPath) : []),
    ]).filter((value) => typeof value === "string" && value.startsWith(".evimed-sources/"));
    /** @type {Record<string, string>} */
    const sourceArtifacts = {};
    for (const artifactPath of [...new Set(named)].slice(0, PACKAGE_SOURCE_ARTIFACT_LIMIT)) {
      let relative;
      try { relative = normalizeWorkspaceRelativePath(artifactPath, "source artifact path"); } catch { continue; }
      const source = await openWorkspaceText(project, relative);
      if (source) {
        sourceArtifacts[artifactPath] = source.text;
        cited.add(artifactPath);
      }
    }
    const summary = claimSummaryOf(claimVerification({ matrix, sourceArtifacts }));
    if (!summary) continue;
    totals.total += summary.total;
    totals.verified += summary.verified;
    totals.unverified += summary.unverified;
  }
  totals.sources = cited.size;
  return totals;
}

/**
 * `deliverables/<id>/<name>` for every deliverable directory the run made.
 * @param {Record<string, any>} project @param {string} relative
 * @returns {Promise<string[]>}
 */
async function deliverableCandidatePaths(project, relative, excludedDeliverableIds = new Set()) {
  if (relative.includes("/")) return [];
  let entries;
  try {
    entries = await readdir(path.join(project.workspaceDir, workspaceLayout.deliverablesDir), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !excludedDeliverableIds.has(entry.name))
    .map((entry) => `${workspaceLayout.deliverablesDir}/${entry.name}/${relative}`)
    .sort();
}



// Deliverables replaced wholesale after a repair was asked for. Patching with
// edit keeps everything the issues did not name; replacing the file regenerates
// it from what the run still holds in context, which late in a long run is a
// compressed recollection of its own evidence. The size notice reports that the
// report ended smaller; this reports why, and catches a rewrite that happens to
// come back the same length while having lost its detail.
function wholeFileRewritesDuringRepair(messages) {
  const rewrites = [];
  let repairing = false;
  for (const message of messages) {
    for (const part of message?.parts ?? []) {
      if (
        message?.info?.role === "user" && part?.type === "text"
        && String(part.text ?? "").includes("clinical evidence gate rejected")
      ) {
        repairing = true;
        continue;
      }
      if (!repairing || part?.type !== "tool" || part.tool !== "write") continue;
      const target = String(part?.state?.input?.filePath ?? part?.state?.input?.path ?? "");
      if (/clinical-evidence-report\.md$/.test(target)) rewrites.push(target);
    }
  }
  return rewrites;
}

// Subagent calls that were asked to read a retrieved-evidence file rather than
// to answer a question. The runtime writes an oversized tool result to
// tool-output/<id>, so a delegation prompt naming that path is by definition a
// delegated read of evidence the caller will go on to quote.
/**
 * Both halves have to widen together, and widening only one is worse than
 * widening neither.
 *
 * `task` is OpenCode's delegation tool. Under DSH no tool of that name exists:
 * the preset registers `@deepseek-ai/dsh-tool-subagent` as `subagent`, and the
 * socket registers its own `evimed_delegate`. The adapter passes the kernel's
 * tool name through verbatim, so `part.tool` is never `task` and this returned
 * `[]` for every DSH run — which silently unreachable three things: the
 * `specialist_delegated_evidence_read` verdict, one of the two triggers for
 * `qualityUnverified`, and the `MUST FIX —` lead line that tells a repair loop
 * the cause rather than only the symptom.
 *
 * And `evimed_delegate` takes `{deliverableId, brief, inputs}` — there is no
 * `prompt` key. Renaming the tool without also reading `brief` would fix the
 * kernel's own route and leave every socket delegation reading `""`, which is
 * the same silence with a shorter list of causes.
 */
const delegationToolNames = new Set(["task", "subagent", SOCKET_TOOL_NAMES.delegate]);

function delegatedDocumentReads(messages) {
  return messages
    .flatMap((message) => message?.parts ?? [])
    .filter((part) => part?.type === "tool" && delegationToolNames.has(part.tool))
    .filter((part) => {
      const input = part?.state?.input;
      const prompt = String(input?.prompt ?? input?.brief ?? "");
      return /tool-output\//.test(prompt) || /\.evimed-sources\//.test(prompt);
    });
}

function assistantProse(messages) {
  return messages
    .flatMap((message) => message?.parts ?? [])
    .filter((part) => part?.type === "text" && typeof part?.text === "string")
    .map((part) => part.text)
    .join("\n");
}

/**
 * The specialist completion verdict, named once.
 *
 * It was declared on `requiredSpecialistArtifacts` and inferred on the function
 * that produces it, which held only while the domain's own checks returned
 * `any`. Once those were typed, the inferred union stopped matching the
 * declaration and the disagreement surfaced here rather than in whatever read
 * the field later. One typedef, both ends.
 *
 * @typedef {{
 *   artifacts: any[],
 *   errorCode: string|null,
 *   qualityIssues?: string[],
 *   qualityFindings?: StoredNotice[],
 *   qualityStructural?: boolean,
 *   qualityDegradable?: boolean,
 *   qualityUnverified?: boolean,
 *   qualityUnchecked?: boolean,
 *   qualityNotices?: StoredNotice[],
 *   answered?: boolean,
 *   otherCapabilityDelivered?: boolean,
 *   engineNotRun?: { path: string, code: string },
 *   engineState?: { path: string, state: string, code: string | null },
 * }} SpecialistCompletionVerdict
 *
 * `qualityIssues` are the strings the repair loop hands back to the run,
 * verbatim; `qualityFindings` are the same findings with their identity, for
 * the record. `qualityNotices` are findings that decide nothing.
 */

/**
 * `qualityStructural` marks the rejections whose whole issue list is one fact:
 * the deliverable did not parse, or a required file is not in the workspace.
 * Every site that sets it returns immediately with the issues it names, so the
 * flag is a statement about that return, not a guess about a mixed list — a
 * verdict carrying content findings alongside can never be marked here.
 *
 * The repair loop charges those rounds against a separate, finite allowance
 * (see reconcileSession). It changes no verdict and no issue text: the same
 * package is rejected with the same words, only the round is billed elsewhere.
 */

/** What a capability's contract says about a turn that produced nothing of it. */
const NATIVE_ANSWER_WHEN_NOTHING_STARTED = new Set([
  "specialist_required_output_missing",
  "specialist_required_output_stale",
  "specialist_required_skill_missing",
]);

/**
 * Whether a native turn began delivering: it wrote or read a plan that names a
 * deliverable, delegated one, or submitted one (the parent's own tool calls,
 * `nativeWorkflow`). A plan with no deliverable is not a delivery: on
 * 2026-09-25 a follow-up in a GEO content conversation asked to re-register
 * the targets and the rivals, did both, wrote an empty plan on the way, and
 * was recorded as a failed geo-content delivery.
 * @param {Record<string, any>} run
 */
export function nativeTurnStartedDelivery(run) {
  const proof = run.nativeWorkflow;
  return Boolean(proof && ((proof.plan?.items ?? []).length > 0 || (proof.delegates ?? []).length > 0 || (proof.submissions ?? []).length > 0));
}

/** TypeScript infers a destructured parameter as exactly the shape its
 *  defaults name, which rejects every other property a caller passes.
 *  @param {any} project
 *  @param {any} run
 *  @param {any} agentRegistry
 *  @param {any} sourceArtifactProvenance
 *  @param {any} assistantMessages
 *  @returns {Promise<SpecialistCompletionVerdict>}
 */
async function requiredSpecialistArtifacts(
  project,
  run,
  agentRegistry,
  sourceArtifactProvenance = new Map(),
  assistantMessages = [],
  briefText = null,
  excludedDeliverableIds = new Set(),
  followUp = false,
) {
  // Notices a check raises that do not decide the verdict. Collected here
  // because the checks below each return the moment they conclude, so a finding
  // that is not a reason to withhold anything has nowhere else to survive.
  /** @type {StoredNotice[]} */
  const advisories = [];
  // Layers that did not run. Separate from the advisories because "we looked
  // and found nothing to say" and "we did not look" are different facts, and
  // only the second one has to reach the machine-readable verdict.
  /** @type {string[]} */
  const skippedChecks = [];
  // A turn is judged by the deliverables it took on, not by the conversation
  // it was typed into. A conversation's binding is the capability its first
  // run was for; a later turn in it may plan a different one. On 2026-09-25
  // (信尔美, run_3fca60b67487) a follow-up asking to fill two journey columns
  // landed in the conversation the GEO orchestrator had opened for geo-content,
  // planned and delegated a geo-insight deliverable, had it accepted by its own
  // contract three times — and was failed for the geo-content.md it never
  // promised. Every planned item names its capability, and each was graded
  // run-side by its own contract (the receipt the digests are checked against
  // below); the binding's required files are not this turn's to deliver.
  const planned = run.nativeTurn && Array.isArray(run.nativeWorkflow?.plan?.items) ? run.nativeWorkflow.plan.items : [];
  const plannedCapabilities = [...new Set(planned.map((item) => (typeof item?.capability === "string" ? item.capability.trim() : "")))];
  if (run.effectiveAgentId && planned.length > 0 && !plannedCapabilities.includes("")
    && !plannedCapabilities.includes(String(run.effectiveAgentId))) {
    const sentence = `这一轮计划交付的是「${plannedCapabilities.join("、")}」，不是这个对话绑定的「${run.effectiveAgentId}」；`
      + `交付物按它们各自的契约核验，不按「${run.effectiveAgentId}」的必需文件判定。`;
    return {
      artifacts: [],
      errorCode: null,
      otherCapabilityDelivered: true,
      qualityNotices: [runNotice("run_other_capability_delivered", sentence, { detail: sentence })],
    };
  }
  /** What the capability's own engine records say, collected by the outcome below (`engineRunRecords`). @type {{ path: string, state: any, code: string | null }[]} */
  const engineRecords = [];
  const outcome = await specialistCompletionOutcome(
    project,
    run,
    agentRegistry,
    sourceArtifactProvenance,
    assistantMessages,
    advisories,
    briefText,
    skippedChecks,
    excludedDeliverableIds,
    engineRecords,
  );
  // The worst state any record states is the run's (`worstEngineRecord`): a record that says nothing was analysed, or that the
  // engine had not finished, labels the run whatever another record says.
  const engineState = worstEngineRecord(engineRecords);
  if (engineState) outcome.engineState = engineState;
  if (engineState && (engineState.state === "not_run" || engineState.state === "incomplete") && engineState.code) {
    outcome.engineNotRun = { path: engineState.path, code: engineState.code };
  }
  // A turn asked in the conversation window that started no delivery — no
  // plan, no delegation, no submission — and left none of the capability's
  // outputs is an answer, whatever the classifier guessed the question was.
  // There the research assistant decides whether to deliver files; the route
  // is a guess about the question, not a contract the turn took on. On
  // 2026-09-19 a follow-up in a finished aspirin conversation was routed to
  // clinical-evidence-synthesis (llm 0.76), answered in two sentences that
  // pointed at the report already delivered, and recorded as 「失败：运行时未载入
  // 能力方法」. A turn that did produce the capability's files, or that planned,
  // delegated or submitted, is judged by the contract exactly as before. A turn the control plane dispatched into a conversation
  // bound to a capability is the same case (W4-19, 2026-12-10): it has no recorded proof to read, so its own transcript is read
  // the same way (`startedDeliveryInMessages`), and one that began no delivery is an answer, not a failed delivery. Only a FOLLOW-UP
  // is that: the turn that commissions the work (the conversation's first) owes the contract's files or fails, as before.
  const startedNothing = run.nativeTurn
    ? !nativeTurnStartedDelivery(run)
    : run.mode === "specialist" && followUp && !startedDeliveryInMessages(assistantMessages);
  if ((run.nativeTurn || (run.mode === "specialist" && followUp)) && (outcome.artifacts ?? []).length === 0
    && NATIVE_ANSWER_WHEN_NOTHING_STARTED.has(String(outcome.errorCode)) && startedNothing) {
    // `answered`: the turn took no contract on, so what it left in the workspace is the person's own file, not the
    // capability's scratch — whichever capability the conversation happens to be bound to.
    return { artifacts: [], errorCode: null, answered: true };
  }
  const unchecked = skippedChecks.length > 0 ? { qualityUnchecked: true } : {};
  // The structured twin of `qualityIssues`, for the reader. The strings stay
  // exactly what they were, because the repair loop hands them back to the run
  // verbatim; the findings carry each one's identity, so the record can title
  // it in Chinese without translating the sentence (C2).
  const findings = qualityFindingsOf(outcome);
  // A card page cited as a source is said once: the manifest's citation check and the clinical gate read the same
  // report, and an invalid package carries the gate's own finding of the same link in the same words.
  const said = new Set(findings.map((finding) => finding.text));
  for (let index = advisories.length - 1; index >= 0; index -= 1) {
    if (advisories[index].code === "platform_card_cited" && said.has(advisories[index].text)) advisories.splice(index, 1);
  }
  // Rule 2's counter (plan §11): distinct citations, once per run.
  recordPlatformContentCited(String(run.id), new Set([...findings, ...advisories]
    .filter((notice) => notice.check === "platform-card-citation" || notice.code === "platform_card_cited").map((notice) => notice.text)).size);
  if (advisories.length === 0) return { ...outcome, ...unchecked, ...(findings.length ? { qualityFindings: findings } : {}) };
  // An advisory riding along is a second fact, so the rejection is no longer
  // attributable to the structural cause alone and must be charged normally.
  // Marking the return site was the honest place to decide it; this is the one
  // place that can add to that list afterwards, so it is the one place that has
  // to take the mark back.
  return outcome.errorCode
    ? { ...outcome, ...unchecked, qualityStructural: false,
      qualityIssues: [...(outcome.qualityIssues ?? []), ...advisories.map(noticeText)],
      qualityFindings: [...findings, ...advisories] }
    : { ...outcome, ...unchecked, qualityNotices: advisories };
}

/**
 * Verdict codes whose issues are defects in the evidence a reader cannot see
 * for themselves — `must-fix`. Every other verdict's issues are advice: a
 * process gap, a bookkeeping gap, something the reader can check.
 */
const mustFixVerdictCodes = new Set([
  "specialist_citation_invalid",
  "specialist_citation_integrity_failed",
  "specialist_cited_source_unrecorded",
  "specialist_evidence_snapshot_missing",
  "specialist_evidence_snapshot_invalid",
  "specialist_evidence_snapshot_empty",
  "specialist_evidence_traceability_failed",
  "specialist_evidence_provenance_failed",
  "specialist_evidence_integrity_failed",
  "specialist_delegated_evidence_read",
  "specialist_required_output_missing",
  "specialist_required_output_stale",
]);

/**
 * The structured findings of a completion verdict: the ones the verdict built
 * itself (the clinical path, which knows each finding's check), or one per
 * issue string, identified by the verdict's own code.
 * @param {SpecialistCompletionVerdict} outcome @returns {StoredNotice[]}
 */
function qualityFindingsOf(outcome) {
  if (Array.isArray(outcome.qualityFindings)) return outcome.qualityFindings;
  const code = outcome.errorCode ?? "gate_notice";
  const severity = mustFixVerdictCodes.has(code) ? "must-fix" : "advice";
  return (outcome.qualityIssues ?? []).filter((issue) => typeof issue === "string" && issue.trim()).map((issue) => (
    issue.startsWith("SAFETY — ") ? runNotice(code, issue, { severity: "safety" })
      : issue.startsWith("MUST FIX — ") ? runNotice(code, issue, { severity: "must-fix" })
        : runNotice(code, issue, { severity })
  ));
}

/**
 * Every skill this run actually had, by any of the three routes: the model
 * loaded it with the `skill` tool, delegation injected its body into a child's
 * prompt, or the control plane mounted the body into the system prompt itself.
 * All three are "the capability's method was in front of the model"; only the
 * first leaves a tool call to scan for.
 *
 * The mounted names come from this store's own ledger rather than the run-side
 * projection, because the control plane is the party that did the mounting —
 * asking the runtime to confirm it would put the answer back in the hands of
 * the side that cannot know.
 * @param {any} project @param {any} assistantMessages @returns {Promise<Set<string>>}
 */
async function loadedOrInjectedSkills(project, assistantMessages, run = null) {
  const loaded = successfullyLoadedSkills(assistantMessages);
  for (const name of run?.mountedSkills ?? []) {
    if (typeof name === "string" && name.trim()) loaded.add(name.trim());
  }
  const read = await readRunStateProjection(project, project.workspaceDir, run);
  if (read.state !== "read") {
    // A native turn with no plan has nothing for `scopeNativeProjection` to
    // admit — a plain question the researcher typed into the kernel's page —
    // yet the composition put the answer persona into that session's system
    // prompt and the run's own index records it. Read the index as written
    // and take its injected skills, and nothing else, when it names this very
    // session: every plain question asked on the adopted path was delivered
    // 未核验 with 「运行时未载入能力方法」 (2026-09-15, again 2026-09-19).
    if (run?.nativeTurn && read.state === "unattributed" && run.sessionId) {
      const raw = await readRunStateProjection(project, project.workspaceDir, { ...run, nativeTurn: null, nativeWorkflow: run.nativeWorkflow ?? {}, id: run.nativeWorkflow?.kernelRunId ?? "" });
      if (raw.state === "read" && raw.projection?.runId && raw.projection?.sessionId === run.sessionId) {
        for (const name of raw.projection?.injectedSkills ?? []) {
          if (typeof name === "string" && name.trim()) loaded.add(name.trim());
        }
      }
    }
    return loaded;
  }
  // A skill receipt is completion authority, so unlike display-only legacy
  // projections it must identify this exact control-plane run. A native turn's
  // projection already does: `scopeNativeProjection` admitted it by session
  // and kernel run, and its id is the kernel's (`native_…`), never the
  // ledger's. Comparing that id with the run's discarded the children's
  // injected methods on every adopted run and marked the first live aspirin
  // run of 2026-09-19 — both deliverables accepted first time — 未核验.
  if (run && !run.nativeTurn && read.projection?.runId !== run.id) return loaded;
  for (const name of injectedSkills(read.projection)) loaded.add(name);
  return loaded;
}

/** @param {any} project
 *  @param {any} run
 *  @param {any} agentRegistry
 *  @param {any} sourceArtifactProvenance
 *  @param {any} assistantMessages
 *  @param {StoredNotice[]} advisories
 *  @param {any} briefText
 *  @param {string[]} skippedChecks
 *  @returns {Promise<SpecialistCompletionVerdict>}
 */
async function specialistCompletionOutcome(
  project,
  run,
  agentRegistry,
  sourceArtifactProvenance,
  assistantMessages,
  advisories,
  briefText,
  skippedChecks = [],
  excludedDeliverableIds = new Set(),
  engineRecords = [],
) {
  if (!run.effectiveAgentId) return { artifacts: [], errorCode: null };
  const registry = await agentRegistry;
  // Held to the products it was dispatched for: a run sent for one product of a
  // capability that produces several owes that product's files and checks, not
  // everything the capability can produce. A run that named none is held to all —
  // unless it is a turn in the conversation whose plan declared the products it
  // would deliver (`deliveryProducts`).
  const agent = registry?.get?.(run.effectiveAgentId, { products: deliveryProducts(run) });
  if (!agent || agent.version !== run.effectiveAgentVersion || agent.runtimeAgent !== run.effectiveRuntimeAgent) {
    return { artifacts: [], errorCode: "specialist_contract_unavailable" };
  }
  const owner = agent.outputs?.length ? await outputOwner(project, run) : null;
  /** Where this run's copy of one declared output is, if it wrote one. @param {string} relative */
  const locate = async (relative) => {
    let file = null;
    let artifactPath = relative;
    let outsideNativeTurn = false;
    // Grade the same fresh bytes that will be delivered.
    if (owner && !excludedDeliverableIds.has(owner.id) && !relative.includes("/")) {
      const preferred = await openWorkspaceText(project, deliverablePath(owner.id, relative));
      if (preferred && preferred.stat.mtimeMs + (run.nativeTurn ? 0 : 1_000) >= Date.parse(run.startedAt)
        && (run.nativeTurn?.endTime == null || preferred.stat.mtimeMs <= run.nativeTurn.endTime + 1)) {
        return { file: preferred, artifactPath: preferred.relativePath, outsideNativeTurn };
      }
    }
    if (run.nativeTurn) {
      // The same workspace holds every turn's files. Apply the existing
      // freshness rule to the log's actual interval, not the later sweep time;
      // a root file from yesterday must not hide today's nested deliverable.
      const candidates = [relative, ...await deliverableCandidatePaths(project, relative, excludedDeliverableIds)];
      for (const candidate of candidates) {
        const found = await openWorkspaceText(project, candidate);
        if (found && found.stat.mtimeMs >= Date.parse(run.startedAt)
          && (run.nativeTurn.endTime == null || found.stat.mtimeMs <= run.nativeTurn.endTime + 1)) {
          file = found;
          artifactPath = candidate;
          break;
        }
        if (found) outsideNativeTurn = true;
      }
    } else {
      file = await readRequiredFile(project, relative, Date.parse(run.startedAt), excludedDeliverableIds);
      if (file) artifactPath = file.relativePath;
    }
    return { file, artifactPath, outsideNativeTurn };
  };
  if (!agent.completionChecks.includes("requiredOutputsExist")) {
    // Capabilities without `requiredOutputsExist` (e.g. `statistical-analysis`, `dataset-research-scoping`,
    // `gene-expression-analysis`) still declare optional outputs and execution receipts (`analysis-run.json`):
    // collect any fresh files they wrote and read their engine records, without requiring any file to exist.
    /** @type {string[]} */
    const optionalArtifacts = [];
    if (Array.isArray(agent.outputs) && agent.outputs.length > 0) {
      const optionalFiles = new Map();
      for (const output of agent.outputs) {
        const relative = String(output?.path ?? "");
        if (!relative) continue;
        const { file, artifactPath } = await locate(relative);
        if (!file || file.stat.mtimeMs + 1_000 < Date.parse(run.startedAt)) continue;
        optionalFiles.set(relative, file.text);
        optionalArtifacts.push(artifactPath);
      }
      if (optionalFiles.size > 0) engineRecords.push(...engineRunRecords(agent.outputs, optionalFiles));
    }
    // Answer-mode contract: the deliverable is the assistant reply itself, not
    // workspace files, and the conversation is a general one — an e-mail, a
    // script, a look-up on an official site. The package's skill is the
    // evidence method the model loads when a question is medical or asks what
    // the literature shows, and the floor below is that method's: any citation
    // URL in the reply prose must be one a reader can open (no credentials,
    // nothing internal to this deployment), and a reference list must agree
    // with the text that cites it. It is asked of a reply written with the
    // method in front of the model, by any of the three routes it arrives by,
    // and of no other.
    //
    // Until 2026-10-12 the method was the persona of every conversation and
    // not having loaded it marked the reply 未核验 (「本轮没有加载
    // 「open-domain-answer」方法」): a correct general answer was held to a
    // medical persona it had no reason to read, and the reference rules read
    // `http://localhost:3000` in a coding answer as a citation that points
    // inside this deployment. A direct answer with no method and no citation
    // is the ordinary case, and it is delivered as it stands.
    const loadedSkills = await loadedOrInjectedSkills(project, assistantMessages, run);
    const method = [...(agent.companionSkills ?? []), agent.skill];
    if (method.some((skill) => !loadedSkills.has(skill))) return { artifacts: optionalArtifacts, errorCode: null };
    if (agent.completionChecks.includes("citationsResolvable")) {
      const prose = assistantProse(assistantMessages);
      const { blocking, advisory } = citationUrlDefects(prose);
      advisories.push(...advisory.map((text) => runNotice("citation_plain_http", text)));
      // One of EviMed's own card pages cited as a source: advice, never a reason to withhold (plan §4.3 rule 2).
      for (const { url } of platformCardCitations(prose)) {
        advisories.push(runNotice("platform_card_cited", platformCardCitationMessage({ path: "回答", url }), { check: "platform-card-citation" }));
      }
      if (blocking.length > 0) {
        return {
          artifacts: optionalArtifacts,
          errorCode: "specialist_citation_invalid",
          qualityDegradable: true,
          qualityUnverified: true,
          qualityIssues: blocking,
        };
      }
    }
    if (agent.completionChecks.includes("citationIntegrity")) {
      const issues = citationIntegrityIssues(assistantProse(assistantMessages));
      if (issues.length > 0) {
        return {
          artifacts: optionalArtifacts,
          errorCode: "specialist_citation_integrity_failed",
          qualityDegradable: true,
          qualityUnverified: true,
          qualityIssues: issues,
        };
      }
    }
    return { artifacts: optionalArtifacts, errorCode: null };
  }
  let skillGap = "";
  if (agent.completionChecks.includes("skillsLoaded")) {
    const loadedSkills = await loadedOrInjectedSkills(project, assistantMessages, run);
    const requiredSkills = [...(agent.companionSkills ?? []), agent.skill];
    const missing = requiredSkills.filter((skill) => !loadedSkills.has(skill));
    if (missing.length > 0) {
      // Name what was missing and the route that supplies it. A capability's
      // method bodies travel inside the delegated child's prompt; the root
      // session cannot fetch them with the `skill` tool, so a run that did the
      // work itself instead of delegating ends here after producing every
      // file — a verdict that, without this line, reads as a mystery.
      //
      // Held until the outputs have been read (2026-09-17). A process gap, as
      // on the answer line: a run that wrote its files is delivered with this
      // said and the mark on it; one that wrote nothing has nothing to deliver
      // and fails with this as the reason.
      skillGap = `The run finished without the ${missing.join(", ")} method(s) in front of the model. `
        + `Delegating the deliverable to the ${agent.id} capability with evimed_delegate injects every method its manifest lists; `
        + "the skill tool cannot load a capability method into the root session.";
    }
  }
  const required = agent.outputs.filter((output) => output.required).map((output) => output.path);
  // Declared and not demanded: read when the run wrote them, so the checks
  // below see the file that exists rather than an absence, and never a reason
  // to send a run back.
  const optional = new Set(agent.outputs.filter((output) => !output.required).map((output) => output.path));
  const artifacts = [];
  const files = new Map();
  const declared = [...required, ...optional];
  for (const [index, relative] of declared.entries()) {
    const { file, artifactPath, outsideNativeTurn } = await locate(relative);
    if (optional.has(relative) && (!file || file.stat.mtimeMs + 1_000 < Date.parse(run.startedAt))) continue;
    if (!file && skillGap && artifacts.length === 0) {
      return { artifacts: [], errorCode: "specialist_required_skill_missing", qualityIssues: [skillGap] };
    }
    // The rest of the package, as the run wrote it: what this run has on disk
    // among its required outputs, the ones before this file and the ones after.
    // A missing or stale file is a finding about a package that exists, not a
    // reason to withhold it (2026-09-17): only a run that wrote none of its
    // required outputs has nothing to hand over. This returned `failed` whenever
    // the first required file was the absent one, whatever else was on disk,
    // and the stale branches below did the same until 2026-09-29 (a GEO
    // insight run into a project that already held the previous run's
    // question-map.json wrote four files and was failed for the fifth). Notes
    // alone (an optional file) are not a package.
    const writtenSoFar = async () => {
      const written = [...artifacts];
      for (const later of declared.slice(index + 1).filter((output) => !optional.has(output))) {
        const found = await locate(later);
        if (found.file && found.file.stat.mtimeMs + 1_000 >= Date.parse(run.startedAt)) written.push(found.artifactPath);
      }
      return written;
    };
    if (!file) {
      if (outsideNativeTurn) {
        const written = await writtenSoFar();
        return { artifacts: written, errorCode: "specialist_required_output_stale",
          ...(written.length > 0 ? { qualityStructural: true, qualityDegradable: true, qualityUnverified: true } : {}),
          qualityIssues: [
            `${relative} exists outside this native turn's log interval, so it cannot be delivered as this turn's output.`,
          ] };
      }
      const written = await writtenSoFar();
      return {
        artifacts: written,
        errorCode: "specialist_required_output_missing",
        // One absent file, whatever else the package would have been judged on:
        // no content rule below has run yet.
        qualityStructural: true,
        // With none of the capability's outputs on disk there is nothing to
        // hand over. With any of them present, what exists is delivered and
        // marked: the reader gets the files and is told which one is missing.
        ...(written.length > 0 ? { qualityDegradable: true, qualityUnverified: true } : {}),
        qualityIssues: [
          `The required deliverable ${relative} is not in the workspace. Write it at exactly that name, either at the workspace root or inside this deliverable\u0027s ${workspaceLayout.deliverablesDir}/<id>/ directory, before finishing.`,
        ],
      };
    }
    if (file.stat.mtimeMs + 1_000 < Date.parse(run.startedAt)) {
      const written = await writtenSoFar();
      return {
        artifacts: written,
        errorCode: "specialist_required_output_stale",
        // The package this run wrote is delivered and marked; the reader is
        // told which file is the previous run's. Nothing fresh on disk stays a failure.
        ...(written.length > 0 ? { qualityStructural: true, qualityDegradable: true, qualityUnverified: true } : {}),
        qualityIssues: [
          `${relative} predates this run, so it is a previous run's file rather than this one's output. Regenerate it from this run's own work.`,
        ],
      };
    }
    files.set(relative, file.text);
    artifacts.push(artifactPath);
  }
  // What the capability's own record of its engine says about whether anything was analysed (D4-5 / D5-1): a label on the run,
  // read from the record's machine fields. The package is delivered whatever it says.
  engineRecords.push(...engineRunRecords(agent.outputs, files));
  if (skillGap) {
    return { artifacts, errorCode: "specialist_required_skill_missing", qualityDegradable: true, qualityUnverified: true, qualityIssues: [skillGap] };
  }
  if (agent.completionChecks.includes("citationsResolvable")) {
    const markdown = [...files].filter(([relative]) => relative.endsWith(".md"));
    const defects = markdown.map(([, text]) => citationUrlDefects(text));
    // Advice by file and line, in the run-side gate's own words: worded
    // alike, the receipt's copy of the same link is recognised as the notice
    // already admitted instead of arriving as a second one.
    for (const [relative, text] of markdown) {
      for (const { line, message } of citationUrlDefectsByLine(relative, text).advisory) {
        advisories.push(runNotice("citation_plain_http", message, { file: relative, line }));
      }
      // One of EviMed's own card pages cited as a source: advice, never a reason to withhold (plan §4.3 rule 2).
      for (const { line, message } of platformCardCitationsByLine(relative, text)) {
        advisories.push(runNotice("platform_card_cited", message, { file: relative, line, check: "platform-card-citation" }));
      }
    }
    const blocking = defects.flatMap((defect) => defect.blocking);
    if (blocking.length > 0) {
      // Naming the URL, as every other gate message here does. This returned a
      // bare error code, so a run died with nothing to act on and the reason
      // had to be recovered by replaying the predicate over the transcript.
      return { artifacts, errorCode: "specialist_citation_invalid", qualityDegradable: true, qualityUnverified: true, qualityIssues: blocking };
    }
  }
  if (agent.completionChecks.includes("citationIntegrity")) {
    const markdown = [...files].filter(([relative]) => relative.endsWith(".md")).map(([, text]) => text);
    const issues = markdown.flatMap((text) => citationIntegrityIssues(text));
    if (issues.length > 0) {
      return {
        artifacts,
        errorCode: "specialist_citation_integrity_failed",
        qualityDegradable: true,
        qualityUnverified: true,
        qualityIssues: issues,
      };
    }
  }
  // The manifest's "sources recorded" check, from the domain: every link the
  // report carries must be a source evidence-snapshot.json records — the
  // run's own list or the platform's `retrieved` record, which submission
  // writes into the snapshot from what the run's retrieval tools returned.
  // The run's gate applies the same audit at every submission, so what is
  // named here is what the run was told and did not fix.
  if (agent.completionChecks.includes("citedSourcesRecorded")) {
    const snapshotEntry = [...files].find(([relative]) => relative.endsWith(EVIDENCE_SNAPSHOT_FILE));
    if (!snapshotEntry) {
      return {
        artifacts,
        errorCode: "specialist_evidence_snapshot_missing",
        qualityStructural: true,
        qualityDegradable: true,
        qualityUnverified: true,
        qualityIssues: [
          "This package must include evidence-snapshot.json — the frozen record of every source the report cites. Write it before finishing.",
        ],
      };
    }
    const audit = auditCitedSources({
      reports: [...files].filter(([relative]) => relative.endsWith(".md")).map(([relative, text]) => ({ path: relative, text })),
      snapshotText: snapshotEntry[1],
    });
    if (audit.status === "invalid" || audit.status === "not-object") {
      return {
        artifacts,
        errorCode: "specialist_evidence_snapshot_invalid",
        qualityStructural: true,
        qualityDegradable: true,
        qualityUnverified: true,
        qualityIssues: [audit.status === "invalid" ? INVALID_SNAPSHOT_MESSAGE : NOT_OBJECT_SNAPSHOT_MESSAGE],
      };
    }
    if (audit.status === "empty") {
      return {
        artifacts,
        errorCode: "specialist_evidence_snapshot_empty",
        qualityDegradable: true,
        qualityUnverified: true,
        qualityIssues: [EMPTY_SNAPSHOT_MESSAGE],
      };
    }
    // A link only the run's own list records is a notice (principle 4).
    advisories.push(...audit.unretrieved.slice(0, UNRECORDED_LIMIT)
      .map((entry) => runNotice("cited_source_unretrieved", unretrievedCitationMessage(entry))));
    if (audit.unrecorded.length > 0) {
      // Naming them, with the line. Told only that some citation was
      // unrecorded, a run has no way to find which of forty it is.
      return {
        artifacts,
        errorCode: "specialist_cited_source_unrecorded",
        qualityDegradable: true,
        qualityUnverified: true,
        qualityIssues: audit.unrecorded.slice(0, UNRECORDED_LIMIT).map((entry) => unrecordedCitationMessage(entry)),
      };
    }
  }
  if (agent.completionChecks.includes("evidenceClaimsTraceable")) {
    // A delegated read is where verbatim quotation dies. Search results too
    // large for the conversation are written to a tool-output file, and handing
    // that file to a subagent returns prose about the records instead of the
    // records: abstracts paraphrased, identifiers dropped. Quotes taken from
    // that reply cannot be found in the source, which the matrix check below
    // eventually catches — but only as "this quote does not match", long after
    // the cause. Name the cause instead.
    //
    // It names the cause, so it is carried into the verdict rather than
    // returned as one. Delegation is what makes quotations go wrong; it is not
    // itself a wrong quotation. When the matrix checks below find nothing —
    // every quote matched its preserved source — the package is traceable on
    // the evidence, and withholding it over how the agent got there delivers
    // nothing for a defect that did not occur. When they do find something,
    // this notice leads and explains it.
    const delegatedReads = delegatedDocumentReads(assistantMessages);
    const delegationNotice = delegatedReads.length > 0
      ? `Reading retrieved evidence was delegated to a subagent ${delegatedReads.length} time(s); a subagent replies in prose, so quotations taken from it are not the source's wording. Read tool-output files with the read tool. Delegate a question, never a document.`
      : null;
    let matrix;
    try {
      matrix = JSON.parse(files.get("clinical-evidence-matrix.json") ?? "");
    } catch {
      return {
        artifacts,
        errorCode: "specialist_evidence_traceability_failed",
        // The 2026-08-26 shape: the matrix would not parse, so every claim in
        // it was unreadable and the package came back as a wall of content
        // findings that were all one syntax error.
        qualityStructural: true,
        // The report is on disk and is delivered; without a readable matrix
        // none of its claims could be checked, and the mark says so.
        qualityDegradable: true,
        qualityUnverified: true,
        qualityIssues: [
          "clinical-evidence-matrix.json must contain strict valid JSON; escape quotation marks correctly inside string values.",
        ],
      };
    }
    const sourceArtifacts = new Map();
    const sourceTypes = new Map();
    // Which preserved sources to read: the ones the claims name, and nothing
    // else. It used to be a list in the run's own receipt, which failed a run
    // whole over one omitted field and let a path no claim cited decide the
    // verdict; the receipt is gone. A path with no provenance, or no file, is
    // named and the rest are still read — a claim resting on a source that
    // could not be read is reported by the validator as one this run did not
    // preserve, never as a misquotation.
    const namedPaths = [
      ...(Array.isArray(matrix?.claims) ? matrix.claims : []).flatMap((/** @type {any} */ claim) => [
        claim?.artifactPath,
        ...(Array.isArray(claim?.supportingSources) ? claim.supportingSources.map((/** @type {any} */ source) => source?.artifactPath) : []),
      ]),
    ].filter((value) => typeof value === "string" && value.trim());
    const sourcePaths = [...new Set(namedPaths)];
    /** @type {string[]} */
    const sourceGaps = [];
    /** The same gaps with their cause and file, for the record. @type {StoredNotice[]} */
    const sourceGapFindings = [];
    /** @param {string} text @param {string} code @param {string} [file] */
    const gap = (text, code, file) => {
      sourceGaps.push(text);
      sourceGapFindings.push(runNotice(code, text, { severity: "must-fix", ...(file ? { file } : {}) }));
    };
    let provenanceGap = false;
    if (sourcePaths.length > PACKAGE_SOURCE_ARTIFACT_LIMIT) {
      gap(`The package names ${sourcePaths.length} source artifacts; the first ${PACKAGE_SOURCE_ARTIFACT_LIMIT} were read. Cite one canonical path per distinct document rather than every companion file.`, "specialist_evidence_traceability_failed");
    }
    for (const rawPath of sourcePaths.slice(0, PACKAGE_SOURCE_ARTIFACT_LIMIT)) {
      let relative;
      try {
        relative = normalizeWorkspaceRelativePath(rawPath, "source artifact path");
      } catch {
        gap(`${JSON.stringify(rawPath)} is named as a source artifact and is not a safe workspace path, so it was not read.`, "specialist_evidence_traceability_failed");
        continue;
      }
      if (relative !== rawPath || !relative.startsWith(".evimed-sources/")) {
        gap(`${JSON.stringify(rawPath)} is named as a source artifact; it must be the exact .evimed-sources/... path a preserving tool returned, copied rather than typed. It was not read.`, "specialist_evidence_traceability_failed");
        continue;
      }
      const expectedDigest = sourceArtifactProvenance.get(relative);
      if (!expectedDigest) {
        // The package names a file no preserving tool reported writing in this
        // run — a path typed from memory, a leftover from an earlier run, or a
        // file the run created itself.
        provenanceGap = true;
        gap(`The evidence matrix cites ${relative}, but no evidence tool reported preserving that file during this run. Cite only the exact .evimed-sources/... paths the preserving tools returned in this run, copied from their output rather than typed.`, "specialist_evidence_provenance_failed", relative);
        continue;
      }
      const sourceFile = await readRequiredFile(project, relative);
      if (!sourceFile) {
        gap(`The source artifact ${relative} named by the package does not exist in the workspace.`, "specialist_evidence_traceability_failed", relative);
        continue;
      }
      // The current run's preserving-tool receipt binds these bytes. Immutable
      // captures retain their first publication mtime when retrieved again;
      // that filesystem timestamp is not the time of this run's retrieval.
      //
      // The one source finding that still withholds the package: the bytes a
      // tool preserved were changed afterwards, so nothing quoted from them can
      // be trusted and a reader has no way to see it.
      if (createHash("sha256").update(sourceFile.text, "utf8").digest("hex") !== expectedDigest) {
        return {
          artifacts,
          errorCode: "specialist_evidence_integrity_failed",
          qualityIssues: [
            `${relative} no longer matches what the preserving tool wrote, so quotations taken from it are not the source's wording. Do not edit, truncate or reformat preserved sources; retrieve the document again if it must be refreshed.`,
          ],
        };
      }
      sourceArtifacts.set(relative, sourceFile.text);
      // The design a GRADE upgrade depends on: the same `source.json` the run
      // side and the reader's claim_verification read, so all three agree.
      const sidecar = sourceTypeSidecarPath(relative);
      const stamped = sidecar ? sourceTypeOfSidecar((await openWorkspaceText(project, sidecar))?.text) : null;
      if (stamped) sourceTypes.set(relative, stamped);
    }
    const validation = validateClinicalEvidencePackage({
      reportText: files.get("clinical-evidence-report.md") ?? "",
      matrix,
      sourceArtifacts,
      sourceTypes,
      briefText,
    });
    // A well-established risk of the scene the report discusses that it never
    // mentions (clinical-safety-rules.json `cautionRules`): shown to the reader
    // as a SAFETY notice, never a reason to withhold the package — owner
    // decision 5 (2026-09-18). The run was advised of the same caution while it
    // could still add the sentence.
    for (const hit of clinicalSafetyCautionHits({ reportText: files.get("clinical-evidence-report.md") ?? "", question: briefText ?? undefined })) {
      advisories.push(clinicalSafetyCautionNotice(hit));
    }
    // A rule that did not run is said, not implied. The question-scoped safety
    // rule reads the brief as the dispatcher kept it; a run whose kept copy is
    // missing (dispatched before briefs were kept beside the ledger, or the
    // copy unreadable) is judged without it — and a package judged without a
    // rule must not read like one that passed it.
    if (briefText == null) {
      const sentence = "本次交付没有按原始题面核对「报告是否引入了题面没有提到的药品」：服务端没有找到这次运行保存的题面"
        + "（运行早于题面单独保存，或保存的那份无法读取）。其余检查照常完成。";
      advisories.push(runNotice("run_brief_lost", sentence, { detail: sentence }));
      skippedChecks.push("question-scoped-safety-rules");
    }
    // Which defect leads when a source named by the package had no tool
    // vouching for it: the same code that case has always carried.
    const provenanceVerdict = provenanceGap ? { errorCode: "specialist_evidence_provenance_failed" } : null;
    if (sourceGaps.length > 0 && validation.valid) {
      // Every claim that could be checked held, and some source named by the
      // package could not be read: delivered, and said.
      return {
        artifacts,
        errorCode: "specialist_evidence_traceability_failed",
        ...provenanceVerdict,
        qualityIssues: sourceGaps,
        qualityFindings: sourceGapFindings,
        qualityDegradable: true,
        qualityUnverified: true,
      };
    }
    if (!validation.valid) {
      // The analysis is on disk and every required deliverable exists. Ending
      // here as a bare failure threw all of it away and returned an error code:
      // across seven production runs the report was written every time and
      // delivered none of them. A reader given the analysis and told which
      // three quotations could not be matched to their sources is better served
      // than one given nothing, and the checks are worth more as a statement
      // attached to the work than as a reason to withhold it.
      //
      // Blocking issues lead, because they are the ones a reader cannot see for
      // themselves: a quotation absent from the source it names, or a clinical
      // framing that is unsafe. They are not hidden — they are the headline.
      const blocking = [...validation.blockingIssues];
      const rest = validation.issues.filter((issue) => !blocking.includes(issue));
      // Which check raised each finding, read off the validator's own record
      // (`issueChecks`, same texts, same order) rather than recovered from the
      // sentence. `clinical_evidence_issue` / `_notice` are the codes the
      // run-side gate gives the same findings.
      const checkOf = new Map((validation.issueChecks ?? []).map((/** @type {{ check: string | null, text: string }} */ entry) => [entry.text, entry.check]));
      // These findings ask for a matrix revision without adding a blocking
      // contract check. Their messages already carry the repair label.
      /** @param {string} issue @param {'safety'|'must-fix'|'advice'} severity @param {string} text */
      const finding = (issue, severity, text) => runNotice(severity === "advice" ? "clinical_evidence_notice" : "clinical_evidence_issue", text, {
        severity,
        ...(checkOf.get(issue) ? { check: String(checkOf.get(issue)) } : {}),
      });
      return {
        artifacts,
        // Which defect this is, so the repair loop hands the run the named
        // numbers instead of one code that means "something in the package".
        // Every code the gate can name is repairable: the package is complete
        // and the issue is actionable inside it.
        errorCode: clinicalEvidencePackageErrorCode(blocking),
        ...provenanceVerdict,
        qualityIssues: [
          // What a reader is shown first: clinical framing that could hurt
          // somebody, then what they cannot see for themselves.
          ...validation.safetyIssues.map((/** @type {string} */ issue) => `SAFETY — ${issue}`),
          ...(delegationNotice ? [`MUST FIX — ${delegationNotice}`] : []),
          ...sourceGaps.map((issue) => `MUST FIX — ${issue}`),
          ...blocking.filter((/** @type {string} */ issue) => !validation.safetyIssues.includes(issue)).map((/** @type {string} */ issue) => `MUST FIX — ${issue}`),
          ...rest,
        ],
        qualityFindings: [
          ...validation.safetyIssues.map((/** @type {string} */ issue) => finding(issue, "safety", `SAFETY — ${issue}`)),
          ...(delegationNotice ? [runNotice("specialist_delegated_evidence_read", `MUST FIX — ${delegationNotice}`, { severity: "must-fix" })] : []),
          ...sourceGapFindings,
          ...blocking.filter((/** @type {string} */ issue) => !validation.safetyIssues.includes(issue)).map((/** @type {string} */ issue) => finding(issue, "must-fix", `MUST FIX — ${issue}`)),
          ...rest.map((/** @type {string} */ issue) => finding(issue, clinicalStudyIdentityChecks.includes(checkOf.get(issue) ?? "") ? "must-fix" : "advice", issue)),
        ],
        qualityDegradable: true,
        // "Unverified" is a statement about the evidence, so only a finding
        // about the evidence earns it. It used to fire on any remaining issue,
        // so a package whose only two notices were a gate bug of ours carried
        // the same mark as one with a quotation absent from its source — and a
        // mark that means everything means nothing. Bookkeeping still ships
        // attached to the run; it just no longer stamps it.
        qualityUnverified: blocking.length > 0 || sourceGaps.length > 0 || Boolean(delegationNotice),
      };
    }
    if (delegationNotice) {
      return {
        artifacts,
        errorCode: "specialist_delegated_evidence_read",
        qualityIssues: [delegationNotice],
        qualityDegradable: true,
        qualityUnverified: true,
      };
    }
  }
  return { artifacts, errorCode: null };
}

/**
 * The run's own projection of itself, read from the workspace.
 *
 * Hidden knowledge: what the control plane may and may not learn about a run in
 * flight, and why this file rather than the kernel's storage. DSH's storage
 * format carries no compatibility promise — rc.8 changed it with no migration —
 * so the socket projects its durable tables into `.evimed-run/state.json`
 * and that is what is read here for progress. It is scoped against observed
 * workflow receipts and is never used as final source-SHA authority; that
 * authority comes from authenticated kernel histories.
 *
 * Three outcomes, deliberately, because collapsing them is the bug this whole
 * area keeps producing:
 *
 * - `missing` — a run that writes no projection is normal. An answer-mode run
 *   has no plan, no evidence table and no deliverables, so there is nothing to
 *   project. This must never read as "not progressing".
 * - `unreadable` — the file is there and does not parse. That is a named
 *   failure worth surfacing (§14 rule 18), and it is emphatically not evidence
 *   of a stall: treating it as one would mean the fix for stall misjudgement
 *   introduced a fresh source of it.
 * - `read` — the projection, with the counters that move.
 *
 * @param {Record<string, any>} project @param {string} workspaceRoot
 * @returns {Promise<{ state: 'missing'|'unreadable'|'read', projection?: Record<string, any> }>}
 */
/**
 * The delivery receipt, or null when the run left none.
 *
 * Read from the project's own workspace on the host — not from the container
 * path the runtime reports. Those are two different meanings of "the
 * workspace": one is where a tool's own paths are relative to, the other is a
 * directory this process can open, and using the first for the second is how
 * the run-state projection came to read `/workspace` on a host that has no
 * such directory.
 *
 * @param {Record<string, any>} project
 * @returns {Promise<import('@evimed/domain').DeliveryReceipt|null>}
 */
export async function readDeliveryReceipt(project, run = null) {
  return (await readVerifiedDelivery(project, run))?.receipt ?? null;
}

// Keep the resolved file list for callers that need it as well as the receipt.
async function readVerifiedDelivery(project, run) {
  const validated = await readValidatedReceipt(project, receiptRunIds(run));
  if (!validated) return null;
  // Another run's receipt is no receipt. Only native turns were ever checked
  // against their run; every other run trusted the workspace's one receipt file
  // whole, and that file was shared by every run of the project — so a run could
  // be credited, or snapshotted, with a package a previous run had delivered.
  // A dispatched run's receipt carries the control plane's own run id, which is
  // what this compares. Each run has a file of its own now, but the check stays:
  // the project-wide file older runs wrote is still read for a run without one.
  if (run && !run.nativeTurn && run.id && validated.runId !== run.id) return null;
  const receipt = run?.nativeTurn ? scopeNativeReceipt(validated, run) : validated;
  return receipt ? verifiedReceiptArtifacts(project, receipt) : null;
}

/** Exact receipt for an explicit capture repair. Unlike delivery's partial recovery, no changed file is omitted.
 * @param {any} project @param {any} run */
export async function readCaptureRepairReceipt(project, run) {
  for (const relativePath of receiptFilesFor(receiptRunIds(run))) {
    let opened;
    try {
      opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relativePath));
      if (opened.stat.size > 2 * 1024 * 1024) throw new HttpError(413, "result_capture_receipt_invalid", "The delivery receipt is too large.");
      const bytes = await readStableFileHandle(opened.handle, opened.stat);
      let parsed;
      try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { throw new HttpError(409, "result_capture_receipt_invalid", "The delivery receipt is unreadable."); }
      const validated = validateDeliveryReceipt(parsed);
      if (!validated.ok || (!run.nativeTurn && validated.receipt.runId !== run.id)) throw new HttpError(409, "result_capture_receipt_invalid", "The delivery receipt does not belong to this run.");
      const receipt = run.nativeTurn ? scopeNativeReceipt(validated.receipt, run) : validated.receipt;
      if (!receipt?.entries?.length) throw new HttpError(409, "result_capture_receipt_invalid", "The run has no scoped receipt entries.");
      return { receipt, relativePath, sha256: createHash("sha256").update(bytes).digest("hex") };
    } catch (error) { if (!["ENOENT", "file_not_found"].includes(error?.code)) throw error; }
    finally { await opened?.handle.close(); }
  }
  throw new HttpError(404, "result_capture_receipt_unavailable", "The original delivery receipt is unavailable.");
}

/**
 * The ids a run's receipt may be filed under. A dispatched run is filed under
 * its own id, the one the run side was told in the brief index; a conversation
 * turn under the id the run side gave its workflow, which the transcript's plan
 * results carry (`nativeWorkflow.kernelRunId`). No run, no id: only the
 * project-wide file older runs wrote is left to look in.
 * @param {Record<string, any> | null | undefined} run @returns {string[]}
 */
function receiptRunIds(run) {
  if (!run) return [];
  /** @type {string[]} */
  const ids = [];
  const kernelRunId = run.nativeWorkflow?.kernelRunId;
  if (typeof kernelRunId === "string" && kernelRunId) ids.push(kernelRunId);
  if (!run.nativeTurn && run.id) ids.push(String(run.id));
  return ids;
}

/**
 * The receipt of the first of these runs that has one — each run's own file,
 * then the project-wide file older runs wrote — parsed and validated, and not
 * yet scoped to any run. Validated, not trusted: the receipt is written inside
 * the sandbox, and a malformed one must read as "no receipt" rather than as an
 * accepted run.
 * @param {Record<string, any>} project @param {readonly string[]} runIds
 * @returns {Promise<import('@evimed/domain').DeliveryReceipt|null>}
 */
async function readValidatedReceipt(project, runIds) {
  let text = "";
  try {
    for (const relative of receiptFilesFor(runIds)) {
      text = await readTextFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative), "");
      if (text) break;
    }
  } catch {
    return null;
  }
  if (!text) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const validated = validateDeliveryReceipt(parsed);
  return validated.ok ? validated.receipt : null;
}

/**
 * The receipt's files, confirmed present and unchanged since they were graded.
 *
 * `mismatched` is every file that is not the graded one, and says nothing about
 * why. `changed` is the part of it that is still there under another digest —
 * the run kept editing after its package was accepted — with the path it is
 * there under, which is the part a reader can open. The two were one list, and
 * every caller that wanted the files had to treat a file the run changed and a
 * file that is gone the same.
 * @param {Record<string, any>} project
 * @param {import('@evimed/domain').DeliveryReceipt} receipt
 * @returns {Promise<{ artifacts: string[], mismatched: string[], changed: { name: string, path: string }[], receipt: import('@evimed/domain').DeliveryReceipt }>}
 */
async function verifiedReceiptArtifacts(project, receipt) {
  /** @type {string[]} */
  const artifacts = [];
  /** @type {string[]} */
  const mismatched = [];
  /** @type {{ name: string, path: string }[]} */
  const changed = [];
  const entries = [];
  for (const entry of receipt.entries ?? []) {
    const files = [];
    for (const file of entry.files ?? []) {
      let resolved = String(file.path ?? "");
      let matched = false;
      /** @type {string | null} */
      let present = null;
      try {
        const relative = normalizeWorkspaceRelativePath(resolved, "receipt artifact path");
        const id = String(entry.deliverableId ?? "");
        if (!id || id === "." || id === ".." || /[/\\]/.test(id)) throw new Error("Invalid deliverable identity.");
        const prefix = `${workspaceLayout.deliverablesDir}/${id}/`;
        if (relative.startsWith(`${workspaceLayout.deliverablesDir}/`) && !relative.startsWith(prefix)) throw new Error("Receipt crosses deliverable identity.");
        const candidates = [relative];
        // Version-one writers hashed logical names but wrote the files under
        // this one declared deliverable. Never search other deliverables.
        if (receipt.formatVersion <= 1 && !relative.startsWith(`${workspaceLayout.deliverablesDir}/`)) {
          candidates.push(normalizeWorkspaceRelativePath(`${prefix}${relative}`, "legacy receipt artifact path"));
        }
        for (const candidate of candidates) {
          let opened;
          try {
            opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, candidate));
            if (!opened.stat.isFile()) continue;
            const digest = createHash("sha256").update(await opened.handle.readFile()).digest("hex");
            if (digest === String(file.sha256 ?? "")) {
              resolved = candidate;
              matched = true;
              artifacts.push(candidate);
              break;
            }
            present ??= candidate;
          } catch { /* only these two explicitly scoped locations are candidates */ }
          finally { await opened?.handle.close().catch(() => {}); }
        }
      } catch { /* malformed and cross-deliverable paths never resolve */ }
      if (!matched) {
        mismatched.push(resolved);
        if (present) changed.push({ name: resolved, path: present });
      }
      files.push({ ...file, path: resolved });
    }
    entries.push({ ...entry, files });
  }
  return {
    artifacts: [...new Set(artifacts)].slice(0, maxArtifacts).sort(),
    mismatched: [...new Set(mismatched)],
    changed: changed.filter((item, index) => changed.findIndex((other) => other.name === item.name) === index).slice(0, maxArtifacts),
    receipt: { ...receipt, entries },
  };
}

/** The file name a repair grant for one accepted receipt entry is kept under.
 *  The same three values `consumeRepairAuthorization` is handed by the run.
 *  @param {string} runId @param {Record<string, any>} entry */
function repairGrantKey(runId, entry) {
  const acceptedDigest = createHash("sha256").update(JSON.stringify(entry)).digest("hex");
  return createHash("sha256").update(JSON.stringify([runId, entry.deliverableId, acceptedDigest])).digest("hex");
}

/**
 * Whether a receipt's drift is a revision the control plane authorized.
 *
 * A repair round mints a one-time grant per accepted clinical report. The run
 * consumes it to reopen the frozen deliverable, and from then until a
 * resubmission is accepted its files differ from the receipt, which still
 * names the accepted bytes — preserved outside the workspace when the grant
 * was minted. That drift is the revision, not tampering. `revising` holds the
 * deliverables whose grant was consumed; `explained` says every mismatched file
 * belongs to one of them.
 * @param {Record<string, any>} project
 * @param {{ mismatched: string[], receipt: Record<string, any> }} verified
 * @returns {Promise<{ revising: Set<string>, explained: boolean }>}
 */
async function revisionDrift(project, verified) {
  const revising = new Set();
  for (const entry of verified.receipt.entries ?? []) {
    if (entry.contractKind !== "clinical-evidence-report") continue;
    const claim = path.join(project.metaDir, "repair-authorizations", `${repairGrantKey(verified.receipt.runId, entry)}.claimed.json`);
    if (await readTextFileNoFollow(project.rootDir, claim, "").catch(() => "")) revising.add(String(entry.deliverableId));
  }
  const explained = verified.mismatched.length > 0 && verified.mismatched.every((filePath) => (verified.receipt.entries ?? []).some((entry) => (
    revising.has(String(entry.deliverableId)) && (entry.files ?? []).some((/** @type {any} */ file) => file.path === filePath)
  )));
  return { revising, explained };
}

/** What the ledger says about an authorized revision that did not pass.
 *  @param {{ mismatched: string[], receipt: Record<string, any> }} verified @param {Set<string>} revising
 *  @returns {StoredNotice} */
function revisionNotAcceptedNotice(verified, revising) {
  const sentence = `交付物「${[...revising].join("、")}」按服务端门禁的要求开启了修订，改动了 ${verified.mismatched.length} 个文件，修订版没有通过门禁，所以没有新的回执；被接受时的版本另存在控制面。`;
  return runNotice("run_revision_not_accepted", sentence, { detail: sentence });
}

/**
 * The run's own admissions from its projection: `degraded` lines say part of
 * its bookkeeping could not be kept, `qualityNotices` lines are its own notes.
 * Both are the socket's technical English, kept as `text` only.
 * @param {Record<string, any>} projection @returns {StoredNotice[]}
 */
function runSideNotices(projection) {
  // A native run's scoped projection carries the parent's own gate findings,
  // already structured (`scopeNativeProjection`); the socket's own lines are
  // plain strings.
  /** @param {unknown} value @param {(line: string) => StoredNotice} named @returns {StoredNotice[]} */
  const entries = (value, named) => (Array.isArray(value) ? value : []).flatMap((item) => (
    typeof item === "string" ? (item ? [named(item)] : []) : normalizeQualityNotices([item])));
  return [
    // Each degraded line by the template it was written with, so a reader
    // sees what went missing rather than 「另有技术提示」.
    ...entries(projection?.degraded, runSideDegradedNotice),
    ...entries(projection?.qualityNotices, (line) => runNotice("run_side_notice", line)),
  ];
}

/** The kernel could not tie this run's work state to this request. @returns {StoredNotice} */
function unattributedNotice() {
  const sentence = "内核没有把这次运行的工作状态对应到本次请求，因此无法确认交付是否通过验收。";
  return runNotice("run_unattributed", sentence, { detail: sentence });
}

/**
 * What a receipt says of the files it names that are no longer the graded ones.
 *
 * A receipt is our own record of what was graded. Where the bytes on disk are
 * not those bytes it has nothing to say about them, and that is a fact to put
 * on the delivery (2026-10-04) — never a reason to withhold the files or to
 * report that nothing was produced. A file the run changed ships as it is now;
 * a file that is gone is only said to be gone.
 *
 * @param {{ mismatched: string[], changed: { name: string }[] }} verified
 * @param {{ text: string, detail: string }} outcome what became of the changed
 *   files, in the notice's own words (English for `text`, Chinese for `detail`)
 * @returns {StoredNotice[]}
 */
function receiptMismatchNotices(verified, outcome) {
  const there = new Set(verified.changed.map((item) => item.name));
  return verified.mismatched.slice(0, 10).map((entry) => (there.has(entry)
    ? runNotice("run_receipt_mismatch", `delivery-receipt.json names ${entry} with a digest the file no longer matches, ${outcome.text}`,
      { file: entry, detail: `回执记下的文件在通过之后被改动，${outcome.detail}` })
    : runNotice("run_receipt_mismatch", `delivery-receipt.json names ${entry}, which is no longer in the workspace`,
      { file: entry, detail: "回执记下的文件已经不在工作区里。" })));
}

/**
 * The files a receipt names as they are on disk now — the graded ones and the
 * ones changed since — for a delivery that ships what exists.
 * @param {{ artifacts: string[], changed: { path: string }[] }} verified
 * @returns {string[]}
 */
function receiptFilesNow(verified) {
  return [...new Set([...verified.artifacts, ...verified.changed.map((item) => item.path)])].slice(0, maxArtifacts).sort();
}

/**
 * Files delivered because the runtime stopped before the run could grade them:
 * the platform's own reason for the unverified mark.
 * @returns {StoredNotice}
 */
function runtimeStoppedUnverifiedNotice() {
  const sentence = "运行时在核验之前已经停止，没能核验已生成的文件。文件已保留，可以查看和下载，标记为「未经核验」，其中的内容仍需核对。";
  return runNotice("run_unverified_delivery", sentence, { detail: sentence });
}

/**
 * An answer the control plane holds whose checks could not run, because the
 * runtime stopped after the turn finished.
 * @returns {StoredNotice}
 */
function stoppedAfterAnswerNotice() {
  const sentence = "运行时在这一轮结束之后停止了，回答已完整保留；回答之后本应进行的检查没有运行，内容仍需自行核对。";
  return runNotice("run_stopped_after_answer", sentence, { detail: sentence });
}

/**
 * The run-side gate's advisory findings on an accepted package, with their
 * identity back.
 *
 * The receipt keeps each finding's message only. The gate run that accepted
 * the package keeps the whole finding in the run's projection, so a note whose
 * text is exactly one of those findings' messages takes that finding's code,
 * check and position — a lookup by the finding's own text, never a reading of
 * it. A note no gate run carries is advice under `gate_advisory`.
 * @param {readonly any[]} entries receipt entries
 * @param {Record<string, any> | null} projection
 * @returns {StoredNotice[]}
 */
function receiptNotices(entries, projection) {
  /** @type {Map<string, Record<string, any>>} */
  const known = new Map();
  for (const gate of Array.isArray(projection?.gateRuns) ? projection.gateRuns : []) {
    for (const issue of Array.isArray(gate?.issues) ? gate.issues : []) {
      if (issue && typeof issue.message === "string" && !known.has(issue.message)) known.set(issue.message, issue);
    }
  }
  return (entries ?? []).flatMap((entry) => (Array.isArray(entry?.notices) ? entry.notices : []))
    .filter((line) => typeof line === "string" && line)
    // "No action is required": said to the run, which can move the file under a clinical contract if it advises on the
    // medicine. A reader was shown 「提及高警示药品，请核对」 on a Meta topic report for naming colchicine (2026-11-02).
    .filter((line) => known.get(line)?.code !== "clinical_high_risk_entity_notice")
    .map((line) => {
      const issue = known.get(line);
      if (!issue) return runNotice("gate_advisory", line);
      return runNotice(noticeCodePattern.test(String(issue.code ?? "")) ? String(issue.code) : "gate_advisory", line, {
        severity: gateIssueSeverity(issue),
        ...(typeof issue.check === "string" && issue.check ? { check: issue.check } : {}),
        ...(typeof issue.path === "string" && issue.path ? { file: issue.path } : {}),
        ...(Number.isSafeInteger(issue.line) && issue.line > 0 ? { line: issue.line } : {}),
      });
    });
}

/**
 * Preserve locally accepted bytes in control-plane-only project metadata before
 * repair, and mint the grant that lets the run reopen a frozen deliverable.
 *
 * Called once per repair round. From the second round on, a deliverable's
 * revision may already be open: the earlier grant was consumed, the files
 * changed, and the resubmission was not accepted. That round needs no second
 * grant — the run-side item is no longer frozen — and the drift is not a
 * reason to refuse the repair. Refusing it ("accepted receipt drifted before
 * repair") ended a v8 ablation cell after one round as
 * `specialist_receipt_digest_mismatch` with no files (2026-09-16). Drift in a
 * deliverable nobody authorized is still refused.
 *
 * That refusal is of the grant, never of the delivery. A grant lets the run
 * reopen frozen bytes, and bytes that moved without one cannot be vouched for,
 * so none is minted; the caller then says why no repair was sent
 * (`run_repair_not_dispatched`) and goes on to the same delivery decision as a
 * package that was never sent back, which ships what is on disk. It is only
 * reached when server repair rounds are on (`OPEN_SCIENCE_GATE_REPAIR_ROUNDS`,
 * default 0): with none, no repair is dispatched.
 */
async function snapshotAcceptedPackageForRepair(project, run, runtimeGeneration = null) {
  const receipt = await readDeliveryReceipt(project, run);
  if (!receipt) return { revisionRequired: false, snapshotPath: null };
  if (typeof runtimeGeneration !== "string" || !runtimeGeneration || runtimeGeneration.length > 256) {
    throw new Error("active runtime generation is unavailable for repair authorization");
  }
  const verified = await verifiedReceiptArtifacts(project, receipt);
  const { revising, explained } = await revisionDrift(project, verified);
  if (verified.mismatched.length > 0 && !explained) {
    throw new Error(`accepted receipt drifted before repair: ${verified.mismatched.slice(0, 6).join(", ")}`);
  }
  const acceptedDigest = createHash("sha256").update(JSON.stringify(verified.receipt)).digest("hex");
  const directory = path.join(project.metaDir, "repair-revisions");
  const snapshotPath = path.join(directory, `${safeId(run.id, "run id")}-${acceptedDigest}.json`);
  // Kept when it exists: an earlier round took it before any revision changed
  // the files, and what is on disk now is less than it holds.
  if (!(await readTextFileNoFollow(project.rootDir, snapshotPath, "").catch(() => ""))) {
    const metadata = new Map(verified.receipt.entries.flatMap((entry) => entry.files.map((file) => [file.path, file])));
    const files = [];
    for (const relative of verified.artifacts) {
      const value = await readRequiredFile(project, relative);
      const recorded = metadata.get(relative);
      if (!value || !recorded) throw new Error(`accepted repair source disappeared: ${relative}`);
      const digest = createHash("sha256").update(value.text, "utf8").digest("hex");
      if (digest !== recorded.sha256 || Buffer.byteLength(value.text) !== recorded.bytes) {
        throw new Error(`accepted repair source changed during snapshot: ${relative}`);
      }
      files.push({ path: relative, sha256: digest, bytes: recorded.bytes, text: value.text });
    }
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFileAtomicNoFollow(project.rootDir, snapshotPath, `${JSON.stringify({
      formatVersion: 1,
      controlPlaneRunId: run.id,
      acceptedDigest,
      acceptedReceipt: verified.receipt,
      files,
      preservedAt: new Date().toISOString(),
    }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  }
  const authorizationDirectory = path.join(project.metaDir, "repair-authorizations");
  await mkdir(authorizationDirectory, { recursive: true, mode: 0o700 });
  const authorizations = [];
  for (const entry of verified.receipt.entries.filter((candidate) => candidate.contractKind === "clinical-evidence-report")) {
    if (revising.has(String(entry.deliverableId))) continue;
    const authorization = {
      formatVersion: 1,
      controlPlaneRunId: run.id,
      runtimeGeneration,
      runId: verified.receipt.runId,
      deliverableId: entry.deliverableId,
      acceptedDigest: createHash("sha256").update(JSON.stringify(entry)).digest("hex"),
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      consumedAt: null,
    };
    const key = repairGrantKey(verified.receipt.runId, entry);
    const target = path.join(authorizationDirectory, `${key}.json`);
    const claim = path.join(authorizationDirectory, `${key}.claimed.json`);
    await withProjectStorageMutation(project, async () => {
      if (await readTextFileNoFollow(project.rootDir, claim, "").catch(() => "")) {
        throw new Error("repair authorization for these accepted bytes was already consumed");
      }
      const existing = await readTextFileNoFollow(project.rootDir, target, "").catch(() => "");
      if (existing) {
        let current;
        try { current = JSON.parse(existing); } catch { throw new Error("existing repair authorization is unreadable"); }
        if (
          current?.runId !== authorization.runId
          || current?.deliverableId !== authorization.deliverableId
          || current?.acceptedDigest !== authorization.acceptedDigest
        ) throw new Error("existing repair authorization conflicts with current accepted bytes");
        if (current.consumedAt !== null) throw new Error("repair authorization for these accepted bytes was already consumed");
        // Still usable: the same runtime can consume it inside its window.
        // One minted for a runtime that has since been replaced, or one left
        // unused past its window, can never be consumed, and refusing to
        // replace it left every later round without a grant.
        if (current.runtimeGeneration === runtimeGeneration
          && Number.isFinite(Date.parse(current.expiresAt)) && Date.parse(current.expiresAt) > Date.now()) return;
      }
      await writeFileAtomicNoFollow(project.rootDir, target, `${JSON.stringify(authorization, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    });
    authorizations.push({
      runId: authorization.runId,
      deliverableId: authorization.deliverableId,
      acceptedDigest: authorization.acceptedDigest,
    });
  }
  return { revisionRequired: authorizations.length > 0, snapshotPath, authorizations };
}

/** Consume one repair authorization whose accepted bytes already have a private snapshot.
 * @param {Record<string, any>} project @param {Record<string, any>} input
 * @param {{ runtimeGeneration?: string|null, controlRunRepairing?: (controlPlaneRunId: string) => Promise<boolean>, revalidateRuntimeGeneration?: () => Promise<string|null> }} [options] */
async function consumeRepairAuthorization(project, input, {
  runtimeGeneration = null,
  controlRunRepairing = async () => false,
  revalidateRuntimeGeneration = async () => null,
} = {}) {
  const runId = typeof input?.runId === "string" ? input.runId : "";
  const deliverableId = typeof input?.deliverableId === "string" ? input.deliverableId : "";
  const acceptedDigest = typeof input?.acceptedDigest === "string" ? input.acceptedDigest : "";
  if (!runId || runId.length > 256 || !deliverableId || deliverableId.length > 128 || !/^[0-9a-f]{64}$/.test(acceptedDigest)) {
    return { authorized: false };
  }
  const key = createHash("sha256").update(JSON.stringify([runId, deliverableId, acceptedDigest])).digest("hex");
  const directory = path.join(project.metaDir, "repair-authorizations");
  const target = path.join(directory, `${key}.json`);
  const claim = path.join(directory, `${key}.claimed.json`);
  return withProjectStorageMutation(project, async () => {
    const text = await readTextFileNoFollow(project.rootDir, target, "").catch(() => "");
    if (!text) return { authorized: false };
    let authorization;
    try { authorization = JSON.parse(text); } catch { return { authorized: false }; }
    if (
      authorization?.formatVersion !== 1
      || authorization.runId !== runId
      || authorization.deliverableId !== deliverableId
      || authorization.acceptedDigest !== acceptedDigest
      || authorization.runtimeGeneration !== runtimeGeneration
      || authorization.consumedAt !== null
      || !Number.isFinite(Date.parse(authorization.expiresAt))
      || Date.parse(authorization.expiresAt) <= Date.now()
    ) return { authorized: false };
    if (!(await controlRunRepairing(authorization.controlPlaneRunId))) return { authorized: false };
    if (await revalidateRuntimeGeneration() !== runtimeGeneration) return { authorized: false };
    try {
      await writeFileExclusiveNoFollow(project.rootDir, claim, `${JSON.stringify({
        formatVersion: 1,
        controlPlaneRunId: authorization.controlPlaneRunId,
        runtimeGeneration,
        runId,
        deliverableId,
        acceptedDigest,
        claimedAt: new Date().toISOString(),
      }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      if (error?.code === "EEXIST") return { authorized: false };
      throw error;
    }
    authorization.consumedAt = new Date().toISOString();
    await writeFileAtomicNoFollow(project.rootDir, target, `${JSON.stringify(authorization, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    return { authorized: true };
  });
}

/**
 * Every file the run actually wrote under `deliverables/`, as artifact paths.
 *
 * Read from the workspace rather than from a receipt, because this is the
 * question a receipt cannot answer: a run that never submitted, or whose
 * submission the gate refused, has no receipt and still has files.
 *
 * Bounded by `maxArtifacts`. The ids come out of directories the container
 * created, so they are input — the same single-segment rule
 * `deliverableCandidatePaths` and `unsubmittedDeliverables` apply, for the same
 * reason: joined unchecked, `..` here names a path outside the workspace.
 *
 * A package's own subfolders count (`figures/`, `tables/`, `manuscript/`, up to
 * `maxDeliverableDepth` below the id): 2026-12-13, a bibliometric report linked
 * 49 files in its figures/ and tables/ folders and the run registered 3 of them,
 * so the downloaded package and the release battery had a report whose figures
 * and tables were missing, on the serving release and the candidate alike. Files
 * directly in the id folder come first, then each level in name order, so the
 * report keeps its place when the cap is reached. Entries are read as directory
 * entries, never followed: a symbolic link is neither a file nor a folder here,
 * and names starting with "." or `__pycache__` are scratch, not deliverables.
 *
 * @param {Record<string, any>} project
 * @returns {Promise<string[]>}
 */
/**
 * @param {any} project
 * @param {number | null} [since] epoch ms the run started; a file last written
 *   before it is an earlier run's, in the same workspace
 * @param {number | null} [until] epoch ms the run's turn ended, when it is
 *   known; a file written after it is a later turn's of the same conversation
 */
export async function writtenDeliverableFiles(project, since = null, until = null, excludedDeliverableIds = new Set()) {
  /** @type {string[]} */
  const found = [];
  /** @type {import('node:fs').Dirent[]} */
  let ids;
  try {
    ids = await readdir(path.join(project.workspaceDir, workspaceLayout.deliverablesDir), { withFileTypes: true });
  } catch {
    return found;
  }
  const scratch = (/** @type {string} */ name) => name.startsWith(".") || name === "__pycache__";
  for (const entry of ids) {
    if (found.length >= maxArtifacts) break;
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    if (excludedDeliverableIds.has(id)) continue;
    if (!id || id.includes("/") || id.includes("\\") || id === "." || id === "..") continue;
    // Breadth first: the id folder's own files, then its subfolders level by level.
    /** @type {string[]} */
    let level = [`${workspaceLayout.deliverablesDir}/${id}`];
    for (let depth = 0; depth <= maxDeliverableDepth && level.length && found.length < maxArtifacts; depth += 1) {
      /** @type {string[]} */
      const next = [];
      for (const folder of level) {
        if (found.length >= maxArtifacts) break;
        let entries;
        try {
          entries = (await readdir(path.join(project.workspaceDir, folder), { withFileTypes: true }))
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        } catch {
          continue;
        }
        for (const file of entries) {
          if (found.length >= maxArtifacts) break;
          if (depth > 0 && scratch(file.name)) continue;
          if (file.isDirectory()) {
            if (depth < maxDeliverableDepth && !scratch(file.name)) next.push(`${folder}/${file.name}`);
            continue;
          }
          if (!file.isFile()) continue;
          if (since != null || until != null) {
            // The same second of slack the required-output freshness rule allows.
            const written = await stat(path.join(project.workspaceDir, folder, file.name)).catch(() => null);
            if (!written || (since != null && written.mtimeMs + 1_000 < since)
              || (until != null && written.mtimeMs > until + 1)) continue;
          }
          found.push(`${folder}/${file.name}`);
        }
      }
      level = next;
    }
  }
  return found;
}

/**
 * The sentence a recovered package carries, so "unverified" is a label on work
 * that exists rather than a synonym for nothing.
 */
const UNVERIFIED_DELIVERY_NOTICE = "已生成的文件已保留，可以查看和下载。"
  + "这些文件标记为「未经核验」，其中的内容仍需核对。";

/**
 * A run that ended because something stopped it, not because its turn finished: cancelled by anyone (the researcher, the
 * platform, a monitor reading an aborted turn), or a runtime that went away under it. Its turn never handed anything over.
 * @param {{ status: string, errorCode?: string | null }} terminal
 */
function stoppedWithoutHandOver(terminal) {
  return terminal.status === "canceled" || (terminal.status === "failed" && terminal.errorCode === "runtime_stopped");
}

/**
 * The size and last write of each of a run's files, for choosing among them. A path that is missing, escapes the workspace
 * or is a link is left out, like every other artifact read here.
 * @param {any} project @param {readonly string[]} candidates
 * @returns {Promise<{ path: string, size: number, mtimeMs: number }[]>}
 */
async function fileSizes(project, candidates) {
  const found = [];
  for (const relative of [...new Set(candidates)].slice(0, maxArtifacts)) {
    let opened;
    try {
      opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative));
      if (opened.stat.isFile()) found.push({ path: relative, size: opened.stat.size, mtimeMs: opened.stat.mtimeMs });
    } catch { /* missing, escaped or linked: not a candidate */ }
    finally { await opened?.handle.close().catch(() => {}); }
  }
  return found;
}

/**
 * The one decision for a finished run's terminal status and research outcome, from facts only.
 *
 * Every terminal path (`reconcileSession`, `finishFromDurableRecord`, direct `finishInternal`, cancel, timeout)
 * funnels through this single pure decision before anything is announced to the browser, written to the ledger,
 * or turned into an inbox notice:
 * - An answered prose turn (`answered: true`) with no engine record is a succeeded conversation turn (`research: null`),
 *   never unfinished research.
 * - A turn where another capability delivered under its own contract (`otherCapabilityDelivered: true`) is not judged
 *   by the conversation's bound capability.
 * - An engine record that says nothing was analysed (`not_run`) or that the engine had not finished (`incomplete`)
 *   prevents a succeeded run from being called completed (`status: "failed"`, `ANALYSIS_NOT_RUN_CODE`). A prior failure
 *   or cancellation always wins.
 * - A capability without `requiredOutputsExist` that declares a run-record output (`hasRunRecordOutput`, e.g.
 *   `statistical-analysis` with `analysis-run.json`) reads its record on every terminal path and records partial/absent
 *   completion on abnormal exits, while still allowing a succeeded prose-only reply with no files and no record.
 *
 * @param {{
 *   status: 'succeeded' | 'failed' | 'canceled',
 *   errorCode?: string | null,
 *   errorSubCode?: string | null,
 *   verification?: string | null,
 *   answered?: boolean,
 *   otherCapabilityDelivered?: boolean,
 *   requiresOutputs?: boolean,
 *   hasRunRecordOutput?: boolean,
 *   requiresRunRecord?: boolean,
 *   usefulFiles?: number,
 *   engine?: { path?: string, state: string, code: string | null } | null,
 * }} facts
 * @returns {{
 *   status: 'succeeded' | 'failed' | 'canceled',
 *   errorCode: string | null,
 *   errorSubCode: string | null,
 *   research: import('./runResearchOutcome.mjs').ResearchOutcome | null,
 * }}
 */
export function decideRunResearchOutcome(facts) {
  let status = facts.status;
  let errorCode = facts.errorCode ?? null;
  let errorSubCode = facts.errorSubCode ?? null;
  const verification = facts.verification ?? null;
  const answered = facts.answered === true;
  const otherCapabilityDelivered = facts.otherCapabilityDelivered === true;
  const requiresOutputs = facts.requiresOutputs === true;
  const hasRunRecordOutput = facts.hasRunRecordOutput === true;
  const requiresRunRecord = facts.requiresRunRecord === true;
  const usefulFiles = Number.isSafeInteger(facts.usefulFiles) && /** @type {number} */ (facts.usefulFiles) > 0
    ? /** @type {number} */ (facts.usefulFiles) : 0;
  let engine = facts.engine && typeof facts.engine === "object" ? facts.engine : null;

  if (answered && !engine) {
    return { status, errorCode, errorSubCode, research: null };
  }

  if (otherCapabilityDelivered && !engine) {
    return {
      status,
      errorCode,
      errorSubCode,
      research: usefulFiles > 0 ? researchOutcome({ status, verification, engine: null, usefulFiles }) : null,
    };
  }

  if (!engine && status === "succeeded" && requiresRunRecord && !answered && !otherCapabilityDelivered) {
    engine = { path: "", state: "unknown", code: "missing_execution_record" };
  }

  if (status === "succeeded" && (engine?.state === "incomplete" || engine?.state === "not_run") && engine.code) {
    status = "failed";
    errorCode = ANALYSIS_NOT_RUN_CODE;
    errorSubCode = engine.code;
  }

  const tracksResearch = Boolean(engine) || requiresOutputs || (hasRunRecordOutput && (status !== "succeeded" || usefulFiles > 0));
  if (!tracksResearch) {
    return { status, errorCode, errorSubCode, research: null };
  }

  return {
    status,
    errorCode,
    errorSubCode,
    research: researchOutcome({
      status,
      verification,
      engine: engine ? { path: typeof engine.path === "string" ? engine.path : "", state: engine.state, code: engine.code ?? null } : null,
      usefulFiles,
    }),
  };
}


export async function readRunStateProjection(project, workspaceRoot, run = null) {
  let text;
  try {
    const relative = run ? ((run.nativeTurn || run.nativeWorkflow) ? runStateFileForSession(run.sessionId) : runStateFileFor(run.id)) : workspaceLayout.runStateFile;
    text = await readTextFileNoFollow(workspaceRoot, path.join(workspaceRoot, relative), "");
    // Compatibility with a runtime image from before per-run projections. The
    // run-id check below still rejects another run's shared file.
    if (!text && run) {
      text = await readTextFileNoFollow(workspaceRoot, path.join(workspaceRoot, workspaceLayout.runStateFile), "");
    }
  } catch {
    // Unreadable for any reason the filesystem gives — including absent, which
    // `readTextFileNoFollow` reports as an empty string rather than a throw.
    return { state: "unreadable" };
  }
  if (!text) return { state: "missing" };
  try {
    const projection = JSON.parse(text);
    if (!projection || typeof projection !== "object" || Array.isArray(projection)) return { state: "unreadable" };
    if (!run?.nativeTurn) {
      if (run?.id && projection.runId !== run.id) return { state: "unattributed" };
      return { state: "read", projection };
    }
    // Only read when the plan index claims an acceptance the parent cannot
    // have witnessed: the receipt check hashes every accepted file, and this
    // function runs on every monitor poll.
    // Once the run has ended, also for a delegated item: only the receipt can
    // say its child's submission was accepted.
    const claimsAcceptance = Array.isArray(projection.plan?.items)
      && (run.status === "running"
        ? projection.plan.items.some((/** @type {any} */ item) => item?.status === "accepted")
        : (run.nativeWorkflow?.delegates ?? []).length > 0);
    const receiptAccepted = claimsAcceptance ? await receiptAcceptedDeliverables(project, String(projection.runId ?? "")) : null;
    const scoped = scopeNativeProjection(projection, run, { receiptAccepted });
    return scoped ? { state: "read", projection: scoped } : { state: "unattributed" };
  } catch {
    return { state: "unreadable" };
  }
}

/**
 * The deliverables a delivery receipt accepts for one kernel run, counting
 * only entries whose every file still matches the digest it was accepted at.
 *
 * The receipt is written by the run-side gate alone and only on acceptance,
 * under a path the sandbox refuses the model's writes to, and each file it
 * names is re-hashed here — which is what lets a live native run show a
 * child's acceptance its parent never witnessed without taking the plan
 * index's word for it.
 * @param {Record<string, any>} project @param {string} kernelRunId
 * @returns {Promise<Set<string>>}
 */
async function receiptAcceptedDeliverables(project, kernelRunId) {
  /** @type {Set<string>} */
  const accepted = new Set();
  if (!kernelRunId) return accepted;
  const receipt = await readValidatedReceipt(project, [kernelRunId]);
  if (!receipt || receipt.runId !== kernelRunId) return accepted;
  for (const entry of receipt.entries ?? []) {
    const verified = await verifiedReceiptArtifacts(project, { ...receipt, entries: [entry] });
    if (verified.artifacts.length > 0 && verified.mismatched.length === 0) accepted.add(String(entry.deliverableId));
  }
  return accepted;
}

/**
 * Deliverables the run wrote and never submitted.
 *
 * Both halves must hold, because either alone is a different story: a plan
 * item that was never attempted might simply never have been started, and
 * files on disk might belong to an item that was submitted and rejected. Only
 * "planned, never attempted, and its directory has files in it" means the run
 * did the work and stopped without asking for a verdict.
 *
 * @param {any} project @param {{ state: string, projection?: Record<string, any> }} projection
 * @returns {Promise<{ id: string, files: number }[]>}
 */
async function unsubmittedDeliverables(project, projection) {
  if (projection.state !== "read") return [];
  const items = projection.projection?.plan?.items;
  if (!Array.isArray(items)) return [];
  /** @type {{ id: string, files: number }[]} */
  const found = [];
  for (const item of items) {
    if (item?.status !== "planned" || Number(item?.attempts ?? 0) !== 0) continue;
    // The id comes out of a file the container wrote, so it is input, not a
    // name we chose. One path segment only — the same rule
    // `deliverableCandidatePaths` applies, and for the same reason: joined
    // unchecked, `../..` here reads a directory outside the workspace.
    const id = String(item?.id ?? "");
    if (!id || id.includes("/") || id.includes("\\") || id === "." || id === "..") continue;
    let files = 0;
    try {
      const entries = await readdir(path.join(project.workspaceDir, workspaceLayout.deliverablesDir, id), { withFileTypes: true });
      files = entries.filter((entry) => entry.isFile()).length;
    } catch {
      // No directory means nothing was written for it: an item that was never
      // started, not one that was written and abandoned.
      continue;
    }
    if (files > 0) found.push({ id, files });
  }
  return found;
}

/**
 * Planned deliverables the receipt does not account for.
 *
 * A combined run plans two capabilities, one is accepted and one is not, and
 * the receipt carries an entry only for the accepted one. The success branch
 * built its notices from `receipt.entries`, so the dropped deliverable left no
 * trace anywhere on the run row: succeeded, one artifact, no error code, no
 * notice. A single-capability run cannot reach that state — with its one item
 * rejected there is no receipt at all — so this is exactly the shape a reader
 * is least equipped to notice, and the run says nothing is wrong.
 *
 * A notice, never a refusal: the accepted package really was accepted, and the
 * reader is owed the fact that something else they asked for is not here.
 * @param {any} projection a `readRunStateProjection` result
 * @param {any} receipt
 * @returns {StoredNotice[]}
 */
function droppedDeliverableNotices(projection, receipt) {
  if (projection?.state !== "read") return [];
  const items = projection.projection?.plan?.items;
  if (!Array.isArray(items)) return [];
  const accounted = new Set(
    (receipt?.entries ?? [])
      .map((/** @type {any} */ entry) => String(entry?.deliverableId ?? entry?.id ?? ""))
      .filter(Boolean),
  );
  const notices = [];
  for (const item of items) {
    const id = String(item?.id ?? "");
    if (!id || accounted.has(id)) continue;
    // `accepted` without a receipt entry would be a bookkeeping contradiction
    // rather than a dropped deliverable, and saying "not delivered" about it
    // would be the false claim this exists to prevent. Report what the plan
    // itself calls unfinished.
    const state = String(item?.status ?? item?.state ?? "");
    if (state === "accepted") continue;
    const label = String(item?.title ?? item?.capability ?? "").trim();
    const sentence = label
      ? `计划中的交付物「${label}」（${id}）没有通过验收，本次运行没有交付它；其余通过验收的内容不受影响。`
      : `计划中的交付物 ${id} 没有通过验收，本次运行没有交付它；其余通过验收的内容不受影响。`;
    notices.push(runNotice("run_deliverable_dropped", sentence, { detail: sentence }));
  }
  return notices.slice(0, 10);
}

/**
 * The browser's `deliverable/update` frames, built from the run's own record.
 *
 * Hidden knowledge: why this exists at all, and where every field comes from.
 * The stream has declared `deliverable/update` since it was written and the
 * browser has had the listener, the fold branch and the `deliverables` array
 * since then too — but nothing ever sent one, so the panel that shows a
 * package's verdict and the issues it was sent back with was empty on every
 * run in production. `streamTypesReachTheBrowser` pinned that as a promise the
 * stream made and did not keep.
 *
 * Nothing here is invented at the call site. Every field is a field of the
 * run's own plan index (`packages/socket/src/runMirror.mjs` `plan_index`,
 * itself an index over `@evimed/domain`'s `PlanDeliverable`) or of the delivery
 * receipt `validateDeliveryReceipt` accepts:
 *
 * - `id`, `contractKind`, `capability`, `title` — the plan's own copy of the
 *   deliverable, checked against `isContractKind` so an unknown kind travels as
 *   an empty string rather than as a label the browser cannot render;
 * - `status` — a `PLAN_ITEM_STATES` value, and only those. A status the
 *   vocabulary does not have is dropped to `planned`, because a run-written
 *   file is input, not a name we chose;
 * - `childSessionId` — which subagent the item was delegated to, so the run
 *   tree can hang the deliverable under the child that produced it instead of
 *   guessing from the capability name;
 * - `issues` — the gate's own verdict on the last attempt (`GateIssue`:
 *   `{code, message, severity, path?, line?}`), which is what the repair loop
 *   sends back to the run and therefore what a person watching a second attempt
 *   needs to see;
 * - `receipt` — present only once `delivery-receipt.json` exists, and then it is
 *   that receipt's own entry for this deliverable, digests included.
 *
 * @param {Record<string, any>} projection the parsed `.evimed-run/state.json`
 * @param {import('@evimed/domain').DeliveryReceipt|null} [receipt]
 * @returns {Record<string, any>[]} one frame payload per planned deliverable
 */
function deliverableFrames(projection, receipt = null) {
  const items = Array.isArray(projection?.plan?.items) ? projection.plan.items : [];
  const entries = new Map((receipt?.entries ?? []).map((entry) => [String(entry.deliverableId), entry]));
  const children = Array.isArray(projection?.subagents) ? projection.subagents : [];
  /** @type {Record<string, any>[]} */
  const frames = [];
  const seen = new Set();
  for (const item of items) {
    const id = String(item?.id ?? "").trim();
    if (!id) continue;
    seen.add(id);
    const contractKind = String(item?.contractKind ?? "").trim();
    const status = String(item?.status ?? "planned");
    const entry = entries.get(id);
    // The plan index writes the last verdict as `issues` and names no child
    // (the socket's `publicItem`); this read `lastIssues` and
    // `item.childSessionId`, so every frame went out with no issues and no
    // child — the panel a second attempt is watched on was empty by
    // construction. The child is the plan index's delegation row.
    const issues = normalizeGateIssues(Array.isArray(item?.issues) ? item.issues : item?.lastIssues);
    const child = [...children].reverse().find((row) => String(row?.deliverableId ?? "") === id);
    const childSessionId = child?.childSessionId ?? item?.childSessionId;
    const attempts = Number.isSafeInteger(item?.attempts) && item.attempts > 0 ? item.attempts : 0;
    frames.push({
      id,
      contractKind: isContractKind(contractKind) ? contractKind : "",
      capability: String(item?.capability ?? "").trim(),
      title: String(item?.title ?? "").trim() || id,
      status: PLAN_ITEM_STATES.includes(status) ? status : "planned",
      attempts,
      childSessionId: childSessionId ? String(childSessionId) : null,
      issues,
      mustFixCount: issues.filter((issue) => issue.severity === "required").length,
      ...(entry ? { receipt: receiptEntryView(entry) } : {}),
    });
  }
  // A receipt entry with no plan item behind it is not an anomaly to drop. The
  // projection is optional — an answer-mode run writes none, and a run whose
  // container died before the projection landed still leaves the receipt — so
  // publishing only what the plan index knows about meant a delivered package
  // reached the browser with an empty deliverables panel, which is the exact
  // emptiness this whole change exists to remove. `evimed_submit_deliverable`
  // is the only writer of a receipt entry and only writes one on acceptance, so
  // the status is `accepted` by construction, not by assumption.
  for (const entry of entries.values()) {
    const id = String(entry.deliverableId ?? "").trim();
    if (!id || seen.has(id)) continue;
    const contractKind = String(entry.contractKind ?? "").trim();
    frames.push({
      id,
      contractKind: isContractKind(contractKind) ? contractKind : "",
      capability: String(entry.capability ?? "").trim(),
      title: id,
      status: "accepted",
      attempts: Number.isSafeInteger(entry.attempt) && entry.attempt > 0 ? entry.attempt : 0,
      childSessionId: null,
      issues: [],
      mustFixCount: 0,
      receipt: receiptEntryView(entry),
    });
  }
  return frames;
}

/**
 * One receipt entry, as the browser reads it.
 *
 * Copied field by field rather than forwarded: the receipt is a validated
 * durable record and the frame is a view of it, and passing the object through
 * would put whatever else the file happened to contain on the wire.
 *
 * @param {import('@evimed/domain').DeliveryReceiptEntry} entry
 * @returns {Record<string, any>}
 */
function receiptEntryView(entry) {
  return {
    deliverableId: entry.deliverableId,
    contractKind: entry.contractKind,
    capability: entry.capability,
    attempt: entry.attempt,
    acceptedAt: entry.acceptedAt,
    files: entry.files.map((file) => ({ path: file.path, sha256: file.sha256, bytes: file.bytes })),
    notices: [...entry.notices],
  };
}

/** Severities a `GateIssue` may carry. Anything else is advisory, never dropped. */
const gateIssueSeverities = new Set(["required", "advisory", "optional"]);

/**
 * The gate's issues, read defensively.
 *
 * They come out of a file the container wrote, so they are input. An issue
 * whose severity is not one the browser knows is shown as advisory rather than
 * discarded: losing the sentence is worse than mislabelling its urgency.
 *
 * @param {unknown} value @returns {{ code: string, message: string, severity: string, path?: string, line?: number }[]}
 */
function normalizeGateIssues(value) {
  if (!Array.isArray(value)) return [];
  /** @type {{ code: string, message: string, severity: string, path?: string, line?: number }[]} */
  const issues = [];
  for (const raw of value.slice(0, maxDeliverableIssues)) {
    if (!raw || typeof raw !== "object") continue;
    const message = String(/** @type {any} */ (raw).message ?? "").trim();
    if (!message) continue;
    const severity = String(/** @type {any} */ (raw).severity ?? "");
    const line = Number(/** @type {any} */ (raw).line);
    const issuePath = String(/** @type {any} */ (raw).path ?? "").trim();
    issues.push({
      code: String(/** @type {any} */ (raw).code ?? "").trim() || "unnamed_issue",
      message,
      severity: gateIssueSeverities.has(severity) ? severity : "advisory",
      ...(issuePath ? { path: issuePath } : {}),
      ...(Number.isSafeInteger(line) && line > 0 ? { line } : {}),
    });
  }
  return issues;
}

/**
 * What in the run's own projection counts as the run having done something.
 *
 * The root session's message and tool-call counts are the other half of the
 * progress signal, and they are exactly what goes still during a delegated
 * stretch: the orchestrator hands work to children and waits. Everything named
 * here keeps moving while it waits.
 *
 * Measured against what the projection actually carries, which is less than it
 * looks: `subagents` is initialised and never written to by any plugin, and
 * `budget.steps` counts the *root* session only — a subagent's session never
 * gets a `runId` (its brief injection returns before that line), so the run
 * mirror and the gate-run table are never written on its behalf. Evidence is
 * the one table a child does reach, because the evidence plugin's tool-observed
 * hook is not gated on a run id.
 *
 * @param {Record<string, any>} projection
 * @returns {string} a signature that changes exactly when the run has moved
 */
function runSideActivitySignature(projection) {
  const evidence = projection?.evidence ?? {};
  const budget = projection?.budget ?? {};
  const plan = projection?.plan ?? {};
  return [
    Number(evidence.total ?? 0) || 0,
    Number(budget.children ?? 0) || 0,
    Number(budget.steps ?? 0) || 0,
    Number(plan.revision ?? 0) || 0,
    Array.isArray(projection?.gateRuns) ? projection.gateRuns.length : 0,
  ].join(":");
}

/**
 * Whether a run is a researcher's own turn rather than work a machine started
 * — an evaluation, a lesson or a source being read.
 * What "last open" reopens (`lastSessionId`) and what 与我相关 reads a
 * researcher's questions from (`frontierProfiles.mjs`) are both this.
 * @param {Record<string, any> | null | undefined} run @returns {boolean}
 */
export function isResearcherRun(run) {
  // A run the retired scheduler wrote before 2026-11 is told by its route reason alone.
  if (!run || run.automated === true || String(run.effectiveRouteReason ?? "").startsWith("autopilot:")) return false;
  // The independent re-check of a scheduled execution's claim carries no `automated`, so it used to
  // be the researcher's "last open" conversation and a question of theirs.
  if (isVerificationRun(run)) return false;
  return usagePurposeOfRun(run) === "kernel";
}

export class AgentRunStore {
  constructor(researchSessions, options = {}) {
    this.researchSessions = researchSessions;
    /** @type {any} */ this.sourceDeletion = null;
    this.nativeInputs = options.nativeInputs ?? null;
    this.authorizeReservation = options.authorizeReservation ?? (async () => {});
    this.agentRegistry = Promise.resolve(options.agentRegistry);
    // The same registry, once it has loaded, for the one synchronous reader:
    // a pushed `run/state` describes its artifacts like the list does.
    /** @type {any} */
    this.loadedAgentRegistry = null;
    this.agentRegistry.then((registry) => { this.loadedAgentRegistry = registry ?? null; }, () => {});
    this.model = String(options.model ?? "").trim();
    this.maxRuns = options.maxRuns ?? defaultMaxRuns;
    this.maxBytes = options.maxBytes ?? defaultMaxBytes;
    this.recallCutoff = options.recallCutoff ?? null;
    this.ledgerRotationEnabled = options.ledgerRotationEnabled === true;
    this.onLedgerRotation = options.onLedgerRotation ?? null;
    this.ledgerPrefixes = new Map();
    this.ledgerPrefixFlights = new Map();
    this.ledgerPrefixBytes = 0;
    this.promptStops=options.promptStops ?? new RuntimePromptStops({maxBytes:this.maxBytes});
    this.withPromptAdmission=options.withPromptAdmission ?? ((_project,_session,operation)=>operation());
    this.now = options.now ?? (() => new Date());
    // Long-lived monitors must not inherit a dispatch's checked-out database
    // transaction. Their reads retain the normal project/run authorization.
    this.independentWork = options.independentWork ?? (work => work());
    // The register judge's two facts about a run's home that only the caller holds: whether its project is the
    // platform's own, and how many report lines one run may have judged (`reportRegisterJudge.mjs`).
    /** @type {(project: any) => boolean} */
    this.internalProject = typeof options.internalProject === "function" ? options.internalProject : () => false;
    this.registerJudgeMaxLines = options.registerJudgeMaxLines;
    this.id = options.id ?? (() => randomId("run_"));
    this.readSessionHistory = options.readSessionHistory ?? (async () => []);
    this.hasLiveSessionStatus = typeof options.readSessionStatus === "function";
    this.readSessionStatus = options.readSessionStatus ?? (async () => "idle");
    this.readChildSessionActivity = options.readChildSessionActivity ?? (async () => []);
    this.runtimeWorkspaceRoot = options.runtimeWorkspaceRoot ?? (async (project) => project.workspaceDir);
    this.runtimeGeneration = options.runtimeGeneration ?? (async () => null);
    this.runtimeMethodReceipt = options.runtimeMethodReceipt ?? null;
    this.runtimePersonalSkills = options.runtimePersonalSkills ?? (() => null);
    this.runtimeStartupId = options.runtimeStartupId ?? (() => null);
    // The evidence card a research session was started from (flywheel F06, `evidenceOrigins.mjs`): asked when a run is
    // reserved, so both roads that start one — the dispatch route and an adopted native turn — record it the same way,
    // and told once the run exists so the card's citations can be counted. Absent, no run carries one.
    /** @type {((project: any, session: any) => Promise<string | null>) | null} */
    this.originCardOf = typeof options.originCardOf === "function" ? options.originCardOf : null;
    /** @type {((project: any, run: any) => Promise<unknown>) | null} */
    this.onOriginCardRun = typeof options.onOriginCardRun === "function" ? options.onOriginCardRun : null;
    // What the independent reviewer found on this run's deliverables, as
    // notices (reviewService.mjs). Placed first in the finished run's list:
    // behind forty gate notices, the 2026-09-22 review's seven contradictions
    // reached no reader. Absent, a run carries none.
    /** @type {((project: any, runId: string) => Promise<any[]>) | null} */
    this.reviewNotices = typeof options.reviewNotices === "function" ? options.reviewNotices : null;
    /**
     * The optional parts the project's runtime started without (`[{ feature, code }]`), said on a finished run as one notice each: a
     * conversation that ran without its personal skills must not read as one that had them. Absent, a run carries none.
     * @type {((project: any) => { feature: string, code: string | null }[]) | null}
     */
    this.runtimeStartDegraded = typeof options.runtimeStartDegraded === "function" ? options.runtimeStartDegraded : null;
    this.judgeService = options.judgeService ?? null;
    // Workflow-owned runs may retain a different workspace after a user changes
    // the active workspace. Null means its durable owner cannot authorize recovery.
    this.resolveRunProject = options.resolveRunProject ?? (async (project) => project);
    /** Whoever forwards a run's own projection to the browser. @type {(project: any, run: any, type: string, data: any) => void} */
    this.onRunProjection = options.onRunProjection ?? (() => {});
    // The progress aggregate (`run/progress`): the minimum gap between two
    // frames for one run, how often a child's own history is re-read to
    // reconcile its tool calls, and how often the kernel is asked for children
    // nothing named yet. Each is a bound on work the monitor does per poll.
    this.progressPublishIntervalMs = options.progressPublishIntervalMs ?? 2_000;
    this.childHistoryIntervalMs = options.childHistoryIntervalMs ?? 20_000;
    this.childDiscoveryIntervalMs = options.childDiscoveryIntervalMs ?? 5_000;
    /** What one run cost so far, for the aggregate; null when unattributed. @type {(project: any, run: any) => Promise<any>} */
    this.readRunUsage = options.readRunUsage ?? (async () => null);
    /** runId -> the live progress state the monitor and the event pump feed. */
    this.progressTrackers = new Map();
    /** runId -> when its question was last looked for (epoch ms). @type {Map<string, number>} */
    this.questionBackfills = new Map();
    /** Label writes still in flight, awaited on close. @type {Set<Promise<void>>} */
    this.backgroundLabels = new Set();
    /** Per-run memory, so a fixed-interval poll does not repeat itself. */
    this.projectionDigests = new Map();
    /** runId -> deliverableId -> the frame last sent for it. Same reason. */
    this.deliverableDigests = new Map();
    this.projectionAdmissions = new Map();
    this.projectionNoticed = new Set();
    /** Trusted DSH event-pump activity, scoped by project and run. */
    this.kernelActivities = new Map();
    /** Kernel-confirmed child sequence baselines/high-water marks per run. */
    this.childKernelHeads = new Map();
    /** Changes only when a bound child's sequence exceeds its own high-water. */
    this.childKernelActivities = new Map();
    this.monitorIntervalMs = options.monitorIntervalMs ?? 500;
    this.monitorMaxPolls = options.monitorMaxPolls ?? 3600;
    // The wall-clock bound of one run, from its start (config `agentRunMonitorTimeoutMs`, 24 h by default). Written into the run as
    // `deadlineAt` when it is reserved and compared with the clock by the monitor and by `sweepLifecycle`, which a restart does not
    // reset (E2-liveness-1, C-05): the poll count above restarts with every monitor, the deadline does not.
    // Unset (a test's store), never tighter than a day: a poll budget of milliseconds measures polls, not the wall clock.
    this.runDeadlineMs = Number.isSafeInteger(options.runDeadlineMs) && options.runDeadlineMs > 0
      ? options.runDeadlineMs : Math.max(24 * 3_600_000, this.monitorIntervalMs * this.monitorMaxPolls);
    // How long a stop of a kernel turn the platform ended is waited for before it is counted unacknowledged.
    this.kernelStopWaitMs = Number.isSafeInteger(options.kernelStopWaitMs) && options.kernelStopWaitMs > 0 ? options.kernelStopWaitMs : 30_000;
    /**
     * A run waiting on the person's answer to a question the model asked (`ask_user_question`, attended mode), and the end of that
     * wait (an answer, or the run ending): told once each, so one inbox item says a question is waiting and is settled after.
     * @type {((project: any, run: any, question: { callId: string, waiting: boolean }) => Promise<unknown>) | null}
     */
    this.onQuestionPending = typeof options.onQuestionPending === "function" ? options.onQuestionPending : null;
    /** What the run lifecycle did since this process started, for `/metrics`. */
    this.lifecycle = {
      deadlineEnded: 0,
      monitorTimeouts: 0,
      kernelStops: { acknowledged: 0, unacknowledged: 0, skipped: 0 },
      superseded: 0,
      adoptionLedgerUnreadable: 0,
      adoptionProjectUnresolved: 0,
      adoptedBySweep: 0,
      sweeps: 0,
      sweepFailures: 0,
      /** Age of the oldest running run at the last sweep, in ms; null before the first sweep. @type {number | null} */
      oldestRunningAgeMs: null,
    };
    /** Projects whose ledger could not be read when their running runs were last adopted, retried by every sweep (C-24). @type {Map<string, any>} */
    this.adoptionPending = new Map();
    // A dispatch that answered before its runtime was up goes on in a task of its own (`dispatch`, `background`). Each of its two
    // steps - admission through baseline capture, then sending the prompt - has this deadline, so a start that hangs
    // settles the run as failed instead of leaving it starting for ever (config `agentRunDispatchStepTimeoutMs`).
    this.dispatchStepTimeoutMs = options.dispatchStepTimeoutMs ?? 10 * 60_000;
    // A dispatch whose prompt may have gone out (`dispatchStatus: "unknown"`) and that the kernel's own log never shows - no input with the
    // run's request id - this long after the run began is over: the prompt did not arrive, and nothing else will settle the run before
    // the monitor's own ceiling (config `agentRunUnseenDispatchGraceMs`).
    this.unseenDispatchGraceMs = options.unseenDispatchGraceMs ?? 15 * 60_000;
    /** Stops the kernel's turn of a session, for a run cancelled while its prompt was in flight. @type {((project: any, sessionId: string) => Promise<unknown>) | null} */
    this.stopKernelTurn = typeof options.stopKernelTurn === "function" ? options.stopKernelTurn : null;
    /** runId -> the task still carrying a background dispatch, and what stops it. @type {Map<string, { promise: Promise<void>, abort: () => void, expire: () => void, pendingFor: (project: any) => boolean }>} */
    this.dispatchTails = new Map();
    /**
     * How the monitor waits between polls: `(ms, onWake) => Promise`, where
     * `onWake` is handed the function that ends the wait early (a cancel).
     * Unset, the real timer. A test that asserts what the monitor does *between*
     * polls drives the polls itself instead of racing a one-millisecond timer
     * against the event loop, which fails under IO pressure in both directions —
     * a poll that has not happened yet, and a monitor that ran out of polls
     * before the test wrote what it was waiting for.
     * @type {((ms: number, onWake: (wake: () => void) => void) => Promise<void>) | null}
     */
    this.monitorWait = options.monitorWait ?? null;
    // Consecutive polls with no new message and no new tool call before a run
    // is called stalled. Zero disables the check and waits out the timeout.
    this.monitorStallPolls = options.monitorStallPolls ?? 0;
    // Called once, when this process has created a dispatched run and its brief is kept, immediately before its
    // prompt goes out — the moment a run exists and has not begun to spend. Billing's hold on the run's
    // budget is placed here. It can never refuse or fail a run: an error is swallowed (principle 14).
    /** @type {(project: any, run: any) => Promise<any>} */
    this.onRunReserved = options.onRunReserved ?? (async () => {});
    // Who asked for a run to stop, recorded before the stop reaches the kernel (`noteStopRequest`), so the
    // monitor — which may see the aborted turn and write the terminal first — cannot leave a user's own
    // stop unattributed. Held in memory and for a few minutes only: a stop that did not end the run must
    // never turn a platform cancel, a long time after, into the user's. runId -> when it was asked.
    /** @type {Map<string, number>} */
    this.stopRequests = new Map();
    /** Runs whose runtime the user stopped (`noteRuntimeStop`): run id -> when. */
    this.runtimeStopRequests = new Map();
    this.stopRequestWindowMs = options.stopRequestWindowMs ?? 5 * 60_000;
    this.onRunFinished = options.onRunFinished ?? (async () => {});
    this.onRunFinishedError = options.onRunFinishedError ?? (async () => {});
    // Every state change the ledger commits is announced. The browser's live
    // view used to be built by re-reading the ledger on a timer, which meant a
    // run could sit in a state for seconds after reaching it; announcing at the
    // commit makes "what the ledger says" and "what the page shows" the same
    // thing without a second polling loop.
    this.onRunStateChanged = options.onRunStateChanged ?? (() => {});
    // Server-side repair rounds. Off unless asked for (2026-09-17): twelve live
    // runs spent 24 of them, 10 to 35 minutes each, and none produced a package
    // that passed clean. The run still repairs inside its own turn, against the
    // same rules, through `evimed_submit_deliverable`; what the server finds
    // afterwards is attached to the delivery instead of sent back.
    // `OPEN_SCIENCE_GATE_REPAIR_ROUNDS` turns them on again.
    this.maxClinicalRepairAttempts = options.maxClinicalRepairAttempts ?? 0;
    // Waits before sending a refused repair again; see `sendRepair`.
    this.repairRetryDelaysMs = Array.isArray(options.repairRetryDelaysMs) ? options.repairRetryDelaysMs : [1_500, 4_000];
    if (!Number.isSafeInteger(this.maxClinicalRepairAttempts) || this.maxClinicalRepairAttempts < 0) {
      throw new TypeError("AgentRunStore maxClinicalRepairAttempts must be a non-negative integer.");
    }
    // Rounds charged apart from the repair budget because the whole rejection
    // was one structural fact (see SpecialistCompletionVerdict.qualityStructural).
    // Defaults to the repair budget itself, so the worst case a deployment can
    // reach is twice the rounds it already allows — never an unbounded loop.
    this.maxClinicalStructuralRepairAttempts =
      options.maxClinicalStructuralRepairAttempts ?? this.maxClinicalRepairAttempts;
    if (
      !Number.isSafeInteger(this.maxClinicalStructuralRepairAttempts)
      || this.maxClinicalStructuralRepairAttempts < 0
    ) {
      throw new TypeError("AgentRunStore maxClinicalStructuralRepairAttempts must be a non-negative integer.");
    }
    this.monitors = new Map();
    this.closing = false;
    /** One reconciliation per project session; monitor and explicit callers join it. */
    this.reconciles = new Map();
    this.projects = new Map();
    this.dispatchOwners = new Set();
    this.clinicalRepairAttempts = new Map();
    /** Structural repair rounds spent per run; finite and never refilled. */
    this.clinicalStructuralRepairAttempts = new Map();
    this.clinicalRepairBaselineCursors = new Map();
    this.clinicalRepairSenders = new Map();
    // Report size when repair first began, so a shrinking revision is measured
    // against where it started rather than against the previous attempt only.
    this.clinicalRepairReportSizes = new Map();
    // The brief each in-flight run was dispatched with, by run id. In memory
    // only: the question-scoped safety rule reads it, and it is far too large
    // for the run ledger (see normalizeDispatchInput). A restart therefore
    // loses it, and the gate says so rather than reading a brief the run itself
    // could have written.
    this.dispatchedBriefs = new Map();
    if (!this.model) throw new Error("AgentRunStore requires a configured model.");
  }

  invalidateLedgerPrefix(project, rewrittenFile = null, invalidateFlight = true) {
    const key = `${project.rootDir}\0${project.metaDir}`;
    if (invalidateFlight) this.ledgerPrefixFlights.delete(key);
    const previous = this.ledgerPrefixes.get(key);
    // An ordinary writable-tail rewrite does not touch the cached prefix.
    if (rewrittenFile && !previous?.files.includes(rewrittenFile)) return;
    if (previous) this.ledgerPrefixBytes -= previous.bytes;
    this.ledgerPrefixes.delete(key);
  }

  async writeLedger(project, event, pending = []) {
    try {
      const rotation = await writeNextLedger(project, event, this.maxBytes, this.ledgerRotationEnabled, pending,
        (file = null) => this.invalidateLedgerPrefix(project, file));
      if (rotation && this.onLedgerRotation) {
        // A receipt failure cannot turn a committed ledger mutation into a retry.
        await Promise.resolve().then(() => this.onLedgerRotation(project, rotation)).catch(() => {});
      }
    } finally {
      // A post-write reader must not join a snapshot begun before this commit.
      this.ledgerPrefixFlights.delete(`${project.rootDir}\0${project.metaDir}`);
    }
  }

  /** Only a stable sealed prefix is cached. Revalidate around the body read so
   * a concurrent rollover/erasure cannot pair old prefix state with a newer tail.
   * Any uncertain metadata/order falls back to the original full reader, whose
   * missing-segment and corruption errors remain authoritative. */
  async readLedger(project) {
    const snapshot = await this.sharedLedgerSnapshot(project);
    if (!this.recallCutoff || !snapshot.events.some(event => event.memoryRecall)
      && ![...(snapshot.prefix?.runs.values() ?? [])].some(run => run.memoryRecall)) return snapshot;
    const cutoff = await this.recallCutoff(project.userId).catch(() => Infinity);
    if (cutoff === -Infinity) return snapshot;
    const starts = new Map();
    /** @type {Map<string, any>} */
    const runs = new Map(snapshot.prefix?.runs);
    for (const [id, run] of runs) {
      starts.set(id, run.startedAt);
      if (run.memoryRecall && !(Date.parse(run.startedAt) > cutoff)) {
        const { memoryRecall: _receipt, ...visible } = run;
        runs.set(id, visible);
      }
    }
    const events = snapshot.events.map(event => {
      if (event.event === 'started') starts.set(event.id, event.startedAt);
      if (!event.memoryRecall || Date.parse(starts.get(event.id)) > cutoff) return event;
      const { memoryRecall: _receipt, ...visible } = event;
      return visible;
    });
    return { events, prefix: snapshot.prefix ? { ...snapshot.prefix, runs } : undefined };
  }

  async sharedLedgerSnapshot(project) {
    if (!this.ledgerRotationEnabled) return this.readLedgerSnapshot(project);
    const key = `${project.rootDir}\0${project.metaDir}`;
    let flight = this.ledgerPrefixFlights.get(key);
    if (!flight) {
      flight = this.readLedgerSnapshot(project);
      this.ledgerPrefixFlights.set(key, flight);
    }
    try {
      const snapshot = await flight;
      // A reservation may append a pending cancellation to its own event array.
      // Share the read/fold, never that caller-local mutation with another reader.
      return { ...snapshot, events: [...snapshot.events] };
    } finally {
      if (this.ledgerPrefixFlights.get(key) === flight) this.ledgerPrefixFlights.delete(key);
    }
  }

  async readLedgerSnapshot(project) {
    const full = async (files = null) => ({ events: parseEvents(await readLedgerText(project, this.maxBytes, files)), prefix: undefined });
    if (!this.ledgerRotationEnabled) {
      this.invalidateLedgerPrefix(project, null, false);
      return full();
    }
    const key = `${project.rootDir}\0${project.metaDir}`;
    let files, signature, sourceBytes;
    let prefix = this.ledgerPrefixes.get(key);
    try {
      files = await ledgerSegments(project);
      if (files.length === 1) {
        this.invalidateLedgerPrefix(project, null, false);
        return full(files);
      }
      if (prefix) ({ signature, bytes: sourceBytes } = await ledgerPrefixSignature(project, files, this.maxBytes));
    } catch {
      this.invalidateLedgerPrefix(project, null, false);
      return full();
    }
    const hit = prefix && prefix.signature === signature && prefix.maxBytes === this.maxBytes;
    if (!hit) {
      this.invalidateLedgerPrefix(project, null, false);
      const events = [], metadata = [];
      // A cold/evicted project uses the ordinary single body pass. Collect the
      // signature and byte estimate through those same open file handles.
      for (const file of files.slice(0, -1)) events.push(...parseEvents(await readLedgerSegment(project, file, this.maxBytes, false, metadata)));
      ({ signature, bytes: sourceBytes } = prefixSignature(files, metadata));
      prefix = { ...ledgerPrefixState(events, foldEvents(events, undefined, false), sourceBytes), signature, maxBytes: this.maxBytes, files: files.slice(0, -1) };
      prefix.bytes += 2 * (Buffer.byteLength(signature) + Buffer.byteLength(key) + Buffer.byteLength(prefix.files.join("|")));
    }
    let events;
    try {
      events = parseEvents(await readLedgerSegment(project, files.at(-1), this.maxBytes));
      // Only a hit joins an older snapshot to today's tail. A miss just read
      // the same ordered bytes as the cold path and needs no second traversal.
      if (hit) {
        const currentFiles = await ledgerSegments(project);
        if ((await ledgerPrefixSignature(project, currentFiles, this.maxBytes)).signature !== signature) {
          this.invalidateLedgerPrefix(project, null, false);
          return full();
        }
      }
    } catch {
      this.invalidateLedgerPrefix(project, null, false);
      return full();
    }
    // Touch LRU only after validation. Always retain one entry, even over budget.
    this.invalidateLedgerPrefix(project, null, false);
    while (this.ledgerPrefixes.size && (this.ledgerPrefixes.size >= maxLedgerPrefixProjects || this.ledgerPrefixBytes + prefix.bytes > maxLedgerPrefixBytes)) {
      const oldest = this.ledgerPrefixes.keys().next().value;
      this.ledgerPrefixBytes -= this.ledgerPrefixes.get(oldest).bytes;
      this.ledgerPrefixes.delete(oldest);
    }
    this.ledgerPrefixes.set(key, prefix);
    this.ledgerPrefixBytes += prefix.bytes;
    return { events, prefix };
  }

  async readRuns(project) {
    const { events, prefix } = await this.readLedger(project);
    return foldEvents(events, prefix?.runs);
  }

  /** Announce a committed state change. Isolated: a listener must never be able
   *  to fail the write it is observing.
   *  Counted: evimed_run_state_listener_failures_total.
   *  @param {Record<string, any>} project @param {Record<string, any> | null | undefined} run */
  /**
   * A run with the kind of every file it left (`artifactKinds`) and their
   * counts (`artifactCounts`) — `runArtifacts.mjs`. Computed on read from the
   * plan on the record and the registry's declared outputs, so every run ever
   * recorded is described and `artifacts` keeps its shape for older readers.
   * @param {Record<string, any>} run @param {any} [registry]
   * @returns {Record<string, any>}
   */
  withArtifactKinds(run, registry = this.loadedAgentRegistry) {
    run = structuredClone(run);
    let described = null;
    try {
      described = describeRunArtifacts(run, (capabilityId) => {
        const outputs = registry?.get?.(capabilityId)?.outputs;
        return Array.isArray(outputs) ? outputs.map((/** @type {any} */ output) => String(output?.path ?? "")).filter(Boolean) : null;
      });
    } catch { /* isolated: a record that cannot be described is still a record */ }
    return { ...run, ...(described ?? {}), artifactRoles: describeRunArtifactRoles(run, id => registry?.get?.(id)?.outputs, described?.outputFiles), stepActions: availableRunStepActions(run.deliverables ?? []), availableActions: availableRunActions(/** @type {any} */ (run),
      Boolean(registry?.get?.(run.effectiveAgentId ?? run.agentId))), stalled: runIsStalled(run) };
  }

  notifyState(project, folded) {
    if (!folded) return;
    const run = this.withArtifactKinds(folded);
    // The one choke point every push notification passes through, so `phase`
    // (§7.1.1) reaches `run/state` the same way it reaches `list()` — a fresh
    // record straight from `foldEvents` has the ledger's own four-value
    // `status` but nothing computed from it yet. Computed outside the isolating
    // try below: a phase that fails to compute must not silently cancel the
    // state-change notification itself, only the one field derived from it.
    let phase = null;
    try {
      // `run` is `Record<string, any>` here (every notifyState caller folds a
      // record from a different branch of `foldEvents`), so the same cast as
      // `runPhaseHistory` applies for the same reason: the fields `runPhase`
      // reads are exactly the ones every folded run record carries.
      phase = runPhase(/** @type {Parameters<typeof runPhase>[0]} */ ({ ...run, hasProgressEvent: Boolean(run.lastProgressAt) }));
    } catch (error) { noteIsolatedFailure("evimed_run_phase_projection_failures_total", error); }
    try {
      this.onRunStateChanged(project, { ...run, phase });
    } catch (error) { noteIsolatedFailure("evimed_run_state_listener_failures_total", error); }
  }

  /**
   * The accepted revisions of this run's package, preserved before repair.
   *
   * `snapshotAcceptedPackageForRepair` has written these since the repair loop
   * was built — the whole text of every file, under the receipt digest they
   * were accepted at — and nothing could read them back. That is the second
   * half of the aripiprazole failure: the run kept editing after its package
   * was accepted, the receipt stopped matching, and the version that *had*
   * passed the gate was sitting in `.openscience/repair-revisions/` with no
   * route to it. A snapshot nobody can open is a backup that does not exist.
   *
   * Read-only and metadata-first: the digests and byte counts, not the text.
   * A package is a dozen files of report prose, and a list endpoint that
   * inlined all of them would be the reason nobody calls it. `readRepairRevisionFile`
   * fetches one file when a person asks for it.
   *
   * @param {Record<string, any>} project @param {string} rawRunId
   * @returns {Promise<{acceptedDigest: string, preservedAt: string, files: {path: string, sha256: string, bytes: number}[]}[]>}
   */
  async listRepairRevisions(project, rawRunId) {
    const runId = safeId(rawRunId, "agent run id");
    const directory = path.join(project.metaDir, "repair-revisions");
    /** @type {string[]} */
    let names;
    try {
      names = (await readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.startsWith(`${runId}-`) && entry.name.endsWith(".json"))
        .map((entry) => entry.name);
    } catch {
      // No directory is "this run was never repaired", which is the ordinary
      // case and not an error.
      return [];
    }
    const revisions = [];
    for (const name of names.sort()) {
      const text = await readTextFileNoFollow(project.rootDir, path.join(directory, name), "").catch(() => "");
      if (!text) continue;
      let parsed;
      try { parsed = JSON.parse(text); } catch { continue; }
      // A snapshot this build cannot read is skipped rather than throwing: one
      // unreadable file must not make the other revisions unreachable too.
      if (parsed?.formatVersion !== 1 || parsed?.controlPlaneRunId !== runId) continue;
      revisions.push({
        acceptedDigest: String(parsed.acceptedDigest ?? ""),
        preservedAt: String(parsed.preservedAt ?? ""),
        files: (Array.isArray(parsed.files) ? parsed.files : []).map((file) => ({
          path: String(file?.path ?? ""), sha256: String(file?.sha256 ?? ""), bytes: Number(file?.bytes ?? 0),
        })).filter((file) => file.path),
      });
    }
    return revisions;
  }

  /**
   * One file out of one preserved revision, as it was when the gate accepted it.
   *
   * The digest is re-checked against the text rather than trusted from the
   * snapshot's own field: the point of handing this back is that it is the
   * version that passed, so "this is what passed" has to be provable here and
   * not merely recorded.
   *
   * @param {Record<string, any>} project @param {string} rawRunId
   * @param {string} acceptedDigest @param {string} relative
   * @returns {Promise<{path: string, sha256: string, bytes: number, text: string, preservedAt: string}>}
   */
  async readRepairRevisionFile(project, rawRunId, acceptedDigest, relative) {
    const runId = safeId(rawRunId, "agent run id");
    const digest = safeId(String(acceptedDigest ?? ""), "accepted digest");
    const wanted = normalizeWorkspaceRelativePath(relative, "artifact path");
    const file = path.join(project.metaDir, "repair-revisions", `${runId}-${digest}.json`);
    const text = await readTextFileNoFollow(project.rootDir, file, "").catch(() => "");
    if (!text) throw new HttpError(404, "repair_revision_not_found", "No preserved revision for that run and digest.");
    let parsed;
    try { parsed = JSON.parse(text); } catch {
      throw new HttpError(409, "repair_revision_unreadable", "The preserved revision could not be read.");
    }
    if (parsed?.formatVersion !== 1 || parsed?.controlPlaneRunId !== runId) {
      throw new HttpError(404, "repair_revision_not_found", "No preserved revision for that run and digest.");
    }
    const entry = (Array.isArray(parsed.files) ? parsed.files : []).find((candidate) => candidate?.path === wanted);
    if (!entry || typeof entry.text !== "string") {
      throw new HttpError(404, "repair_revision_file_not_found", "That file is not part of the preserved revision.");
    }
    const actual = createHash("sha256").update(entry.text, "utf8").digest("hex");
    if (actual !== String(entry.sha256)) {
      throw new HttpError(409, "repair_revision_digest_mismatch", "The preserved revision no longer matches its recorded digest.");
    }
    return {
      path: wanted, sha256: actual, bytes: Buffer.byteLength(entry.text), text: entry.text,
      preservedAt: String(parsed.preservedAt ?? ""),
    };
  }

  /**
   * The conversation a researcher last worked in, in this project (C4 "me"
   * `lastSessionId`): the session of the run that moved most recently, so the
   * shell can reopen it instead of a blank page. Work a machine started —
   * an evaluation, a lesson or a source being read — is
   * not "last open": on 2026-09-21 the chat page opened a method distillation
   * that had run in the researcher's own project that morning, titled
   * 「<evimed-budget-scope>e…」 and full of the loop's English working.
   * @param {any} project @returns {Promise<string | null>}
   */
  async lastSessionId(project) {
    const deletedSources = new Set(this.sourceDeletion ? await this.sourceDeletion.ledger.deletedIds(project) : []);
    let latest = null;
    let at = "";
    for (const run of (await this.readRuns(project)).values()) {
      if (!isResearcherRun(run) || deletedSources.has(run.sessionId)) continue;
      const moved = [run.lastProgressAt, run.finishedAt, run.startedAt].filter((value) => typeof value === "string").sort().at(-1) ?? "";
      if (moved > at) {
        at = moved;
        latest = run.sessionId;
      }
    }
    return latest;
  }

  /**
   * The researcher's own runs in this project (`isResearcherRun`), deleted
   * ones included and marked, folded without the phase walk `list` adds —
   * what 与我相关 reads a researcher's recent questions from, in the
   * background, for every project of an account at once.
   * @param {any} project
   * @param {{ includeManaged?: boolean }} [options]
   * @returns {Promise<Record<string, any>[]>}
   */
  async researcherRuns(project, { includeManaged = false } = {}) {
    const deletedSources = new Set(this.sourceDeletion ? await this.sourceDeletion.ledger.deletedIds(project) : []);
    return [...(await this.readRuns(project)).values()]
      .filter(includeManaged ? isResearcherOwnedWork : isResearcherRun).filter(run => !deletedSources.has(run.sessionId)).map(run => structuredClone(run));
  }

  /** Storage-only occupancy check for the final idle-stop decision under the reservation lock.
   * It exposes no run data and needs no source-deletion or recall database connection. @param {any} project */
  async hasRunningRuns(project) {
    const { events, prefix } = await this.sharedLedgerSnapshot(project);
    for (const run of foldEvents(events, prefix?.runs).values()) if (run.status === "running") return true;
    return false;
  }

  /**
   * The runs of a project that are still going, with the conversation each is
   * in — what the capsule gateway asks to know whose recall it is answering
   * (a conversation trying someone else's capsule, and which run to record the
   * recall on), and what the model gateway attributes a request against. A
   * fold with no phase walk, because it is asked per request.
   * @param {any} project @returns {Promise<{ id: string, sessionId: string, nativeTurn?: { startSeq: number, userSeq: number } }[]>}
   */
  async activeRuns(project) {
    const runs = await this.readRuns(project);
    return [...runs.values()].filter((run) => run.status === "running").map((run) => ({
      id: run.id, sessionId: run.sessionId, ...(run.nativeTurn ? { nativeTurn: structuredClone(run.nativeTurn) } : {}),
    }));
  }

  /**
   * The runs of one conversation, newest first, as the ledger folds them (status, `automated`, the route's reason, the
   * agent) — what the memory gateway asks to know whose turn a captured message belongs to: the person's, or one the
   * platform started. A fold with no phase walk, because it is asked per request.
   * @param {any} project @param {string} sessionId @returns {Promise<Record<string, any>[]>}
   */
  async conversationRuns(project, sessionId) {
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!id) return [];
    return [...(await this.readRuns(project)).values()]
      .filter((run) => run.sessionId === id)
      .sort((left, right) => String(right.startedAt ?? "").localeCompare(String(left.startedAt ?? ""))).map(run => structuredClone(run));
  }

  /**
   * Every conversation of a project with its runs, newest first: one read of the ledger for what `conversationRuns` answers one
   * conversation at a time. What naming the conversations a native memory file came from asks of the ledger (`nativeConversationTitles` in `server.mjs`).
   * @param {any} project @returns {Promise<Map<string, Record<string, any>[]>>}
   */
  async conversationIndex(project) {
    /** @type {Map<string, Record<string, any>[]>} */
    const index = new Map();
    for (const run of (await this.readRuns(project)).values()) {
      if (typeof run.sessionId !== "string" || !run.sessionId) continue;
      const runs = index.get(run.sessionId);
      if (runs) runs.push(structuredClone(run)); else index.set(run.sessionId, [structuredClone(run)]);
    }
    for (const runs of index.values()) runs.sort((left, right) => String(right.startedAt ?? "").localeCompare(String(left.startedAt ?? "")));
    return index;
  }

  /**
   * Which of these runs a kernel session belongs to.
   *
   * A run's own conversation is on its record; a subagent's session is not,
   * and the only thing that knows about one is the live progress tracker the
   * event pump feeds. Both are asked, in that order, and a session that
   * matches neither is nobody's — never the first run in the list, because a
   * wrong attribution is a charge against somebody else's conversation.
   *
   * @param {string | null | undefined} sessionId
   * @param {readonly { id: string, sessionId: string }[]} candidates runs of one project
   * @returns {string | null}
   */
  runIdForSession(sessionId, candidates) {
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!id) return null;
    const own = candidates.find((run) => run.sessionId === id);
    if (own) return own.id;
    const parent = candidates.find((run) => this.progressTrackers.get(run.id)?.children?.has(id));
    return parent ? parent.id : null;
  }

  /**
   * How much a project has been used, for its list row (C4): how many runs it
   * holds and when anything last happened in one. Cheaper than `list` — no
   * phase walk — because the project list reads it for every project.
   * @param {any} project @returns {Promise<{ runCount: number, lastActivityAt: string | null }>}
   */
  async activitySummary(project) {
    const runs = [...(await this.readRuns(project)).values()];
    let last = null;
    for (const run of runs) {
      for (const at of [run.finishedAt, run.lastProgressAt, run.startedAt]) {
        if (typeof at === "string" && (!last || at > last)) last = at;
      }
    }
    return { runCount: runs.length, lastActivityAt: last };
  }

  /** Erase source-only ledger words and transcript snapshots while retaining file inventory and operational receipts.
   * @param {any} project @param {string[]} sessionIds */
  async removeConversationSource(project, sessionIds) {
    const deleted = new Set(sessionIds);
    return withProjectStorageMutation(project, async () => {
      const events = parseEvents(await readLedgerText(project, this.maxBytes));
      const targets = [...foldEvents(events).values()].filter(run => deleted.has(run.sessionId));
      if (targets.some(run => run.status === 'running')) throw new HttpError(409, 'runtime_busy', 'The source still has active work.');
      const ids = new Set(targets.map(run => run.id));
      const keep = new Set(['event','id','at','createdAt','startedAt','finishedAt','durationMs','status','dispatchId','dispatchStatus',
        'sessionId','mode','agentId','agentVersion','runtimeAgent','effectiveAgentId','effectiveAgentVersion','effectiveRuntimeAgent','effectiveRouteReason',
        'model','accountCreatedAt','automated','kernelRequestIds','requestIds','nativeTurn','kind','messages','toolCalls','lastProgressAt',
        'artifacts','unverifiedArtifacts','outputFiles','presentedFiles','errorCode','errorSubCode','canceledBy','verification','usage',
        'research','firstUsefulFileAt','firstUsefulFile',
        'transcriptSha256','inventorySha256','deleted']);
      // A prior deletion is an irreversible fence, including between segment rewrites.
      // Keep its flag and timestamp while stripping all source-only notice text.
      const clean = rows => rows.filter(event => !ids.has(event.id) || !['native-workflow','notice'].includes(event.event)
        || (event.event === 'notice' && event.deleted === true)).map(event => !ids.has(event.id) ? event
        // A kept deletion notice is rebuilt in the order it is first written (below), so a repeated cleanup leaves its bytes unchanged.
        : event.event === 'notice' && event.deleted === true
          ? { event: 'notice', id: event.id, at: event.at, qualityNotices: [], deleted: true }
          : Object.fromEntries(Object.entries(event).filter(([key]) => keep.has(key))));
      const cleaned = clean(events);
      const notices = [];
      for (const run of targets) {
        const file = transcriptPath(project, run.id);
        await assertNoSymlinkPath(project.rootDir, file, { allowMissingTail: true });
        await rm(file, { force: true });
        this.dispatchedBriefs.delete(run.id); this.progressTrackers.delete(run.id);
        const previous = events.find(event => event.id === run.id && event.event === 'notice' && event.deleted === true);
        if (!previous) notices.push({ event: 'notice', id: run.id, at: this.now().toISOString(), qualityNotices: [], deleted: true });
      }
      foldEvents([...cleaned, ...notices]); // Validate before replacing any segment's bytes.
      // Preserve segment boundaries and event order. Source deletion's durable
      // fence already hides the source while its files and receipts are scrubbed.
      this.invalidateLedgerPrefix(project);
      const files = await ledgerSegments(project);
      for (const file of files) {
        const previous = await readLedgerSegment(project, file, this.maxBytes, files.length === 1);
        const rows = clean(parseEvents(previous));
        const text = rows.map(event => JSON.stringify(event)).join('\n') + (rows.length ? '\n' : '');
        if (text === previous) continue;
        this.invalidateLedgerPrefix(project); // Also drop state before a partial erasure fails.
        await writeFileAtomicNoFollow(project.rootDir, file, text, { encoding: 'utf8', mode: 0o600 });
      }
      for (const notice of notices) await this.writeLedger(project, notice);
      return [...ids];
    });
  }

  /** Archive exports take ledger segments verbatim. Remove withdrawn receipts from every segment first. */
  async scrubWithdrawnRecall(project, knownCutoff = undefined) {
    if (!this.recallCutoff) return;
    const cutoff = knownCutoff ?? await this.recallCutoff(project.userId);
    if (cutoff === -Infinity) return;
    return withProjectStorageMutation(project, async () => {
      const starts = new Map();
      const files = await ledgerSegments(project, { includeArchived: true });
      for (const file of files) {
        const previous = await readLedgerSegment(project, file, this.maxBytes, file === ledgerFile(project));
        const events = parseEvents(previous);
        let changed = false;
        for (const event of events) {
          if (event.event === 'started') starts.set(event.id, event.startedAt);
          if (event.memoryRecall && !(Date.parse(starts.get(event.id)) > cutoff)) {
            delete event.memoryRecall;
            changed = true;
          }
        }
        if (changed) {
          this.invalidateLedgerPrefix(project);
          await writeFileAtomicNoFollow(project.rootDir, file, events.map(event => JSON.stringify(event)).join('\n') + '\n',
            { encoding: 'utf8', mode: 0o600 });
        }
      }
    });
  }

  /** Project a single folded run into the public list/getRun shape.
   * @param {any} folded @param {readonly Record<string, any>[]} ownEvents
   * @param {any} prefix @param {ReadonlySet<string>} deletedSources
   * @returns {any} */
  projectRun(folded, ownEvents, prefix, deletedSources) {
    const run = structuredClone(folded);
    const history = runPhaseHistory(ownEvents, run.id, prefix?.phases.get(run.id));
    if (run.deleted === true || deletedSources.has(run.sessionId)) {
      delete run.terminalOutcomes;
      delete run.memoryRecall;
      return {
        ...run,
        deleted: true,
        question: null,
        title: "Conversation removed",
        steers: [],
        goal: null,
        nativeWorkflow: null,
        deliverables: [],
        progress: undefined,
        qualityNotices: [],
        transcript: undefined,
      };
    }
    return {
      ...run,
      phase: history.phase,
      stepActions: availableRunStepActions(run.deliverables ?? []),
      availableActions: availableRunActions(run, Boolean(this.loadedAgentRegistry?.get?.(run.effectiveAgentId ?? run.agentId))),
      stalled: runIsStalled(run),
      phaseIllegalTransitions: history.illegalTransitions,
      ...(history.notices.length ? { phaseNotices: history.notices } : {}),
    };
  }

  /** Fast single-run lookup that projects only the requested run without cloning or scanning the rest of the ledger.
   * @param {any} project @param {string} rawRunId @returns {Promise<Record<string, any> | null>} */
  async getRun(project, rawRunId) {
    if (typeof rawRunId !== "string" || !rawRunId) return null;
    const { events, prefix } = await this.readLedger(project);
    const folded = foldEvents(events, prefix?.runs).get(rawRunId);
    if (!folded) return null;
    const deletedSources = new Set(this.sourceDeletion ? await this.sourceDeletion.ledger.deletedIds(project) : []);
    const ownEvents = events.filter((event) => event?.id === rawRunId);
    return this.projectRun(folded, ownEvents, prefix, deletedSources);
  }

  async list(project) {
    const { events, prefix } = await this.readLedger(project);
    const runs = [...foldEvents(events, prefix?.runs).values()];
    const deletedSources = new Set(this.sourceDeletion ? await this.sourceDeletion.ledger.deletedIds(project) : []);
    const grouped = groupEventsByRun(events);
    // `phase` is a projection, never a stored field (§7.1.1): computed fresh on
    // every read from the same four ledger values every other reader already
    // sees, plus a single-pass O(R+E) diagnostic walk of each run's own events
    // that counts an illegal phase sequence rather than ever refusing to return the run.
    return runs
      .map((folded) => this.projectRun(folded, grouped.get(folded.id) ?? [], prefix, deletedSources))
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  }

  /** Refresh an owned finished run's inventory from its frozen transcript and bounded deliverable directory.
   * No completion hook is invoked: status, verification, notices, usage and completion time are historical facts.
   * @param {any} project @param {string} rawRunId
   * @param {{expectedTranscriptSha256:string,dryRun?:boolean,expectedInventorySha256?:string}} options */
  async refreshArtifacts(project, rawRunId, options) {
    const runId = safeId(rawRunId, "agent run id");
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const run = foldEvents(events, prefix?.runs).get(runId);
      if (!run) throw new HttpError(404, "agent_run_not_found", "Agent run not found.");
      if (run.status === "running") throw new HttpError(409, "agent_run_not_finished", "The run is still working.");
      const stored = await readVerifiedRunTranscript(project, run, options.expectedTranscriptSha256);
      const end = Date.parse(run.finishedAt);
      const start = Date.parse(run.startedAt);
      if (!Number.isFinite(start) || !Number.isFinite(end)) throw new HttpError(409, "run_transcript_scope_invalid", "The run has no complete time boundary.");
      // Root messages are scoped by kernel turn identity; child messages are admitted only through that root's delegation.
      const asLedger = (sessionId) => transcriptToLedgerMessages({ sessionId, turnEnd: null, subagents: [], lastSeq: 0,
        messages: stored.messages.filter(message => message.sessionId === sessionId) });
      const rootMessages = runHistory(run, asLedger(run.sessionId));
      const bounded = rootMessages.filter(message => {
        const at = message.info?.time?.created;
        return Number.isFinite(at) && at >= start && at <= end;
      });
      const ownSessions = new Set([run.sessionId]);
      for (const message of bounded) for (const part of message.parts ?? []) {
        if (part.type === "tool" && part.state?.status === "completed") {
          for (const child of delegatedChildrenOf(part.tool, part.state.output)) ownSessions.add(child.childSessionId);
        }
      }
      for (const session of stored.header.sessions) {
        if (session.sessionId === run.sessionId || !ownSessions.has(session.sessionId)) continue;
        bounded.push(...asLedger(session.sessionId)
          .filter(message => message.info?.time?.created >= start && message.info.time.created <= end));
      }
      const runtimeRoot = await this.runtimeWorkspaceRoot(project).catch(() => project.workspaceDir);
      const written = bounded.flatMap(message => artifactCandidates(message, runtimeRoot));
      const handedOver = bounded.flatMap(message => presentedCandidates(message, runtimeRoot));
      const excluded = foreignDeliverableIds(run, await this.list(project));
      const disk = await writtenDeliverableFiles(project, start, end, excluded);
      const previousFiles = [...run.artifacts, ...run.unverifiedArtifacts];
      const candidates = [...new Set([...previousFiles, ...written, ...disk, ...handedOver])].slice(0, maxArtifacts).sort();
      const evidence = [];
      let totalBytes = 0;
      for (const relative of candidates) {
        let opened;
        try {
          opened = await openScopedFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, relative));
          if (!opened.stat.isFile() || opened.stat.mtimeMs > end + 1 || opened.stat.size > 64 * 1024 * 1024 || totalBytes + opened.stat.size > 256 * 1024 * 1024) continue;
          if (!handedOver.includes(relative) && !previousFiles.includes(relative) && opened.stat.mtimeMs < start) continue;
          const bytes = await readStableFileHandle(opened.handle, opened.stat);
          totalBytes += bytes.length;
          evidence.push({ path: relative, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length,
            witness: handedOver.includes(relative) ? "present" : written.includes(relative) ? "write" : disk.includes(relative) ? "deliverable-directory" : "existing-inventory" });
        } finally { await opened?.handle.close(); }
      }
      // A refresh can discover new files but cannot reintroduce copies
      // deliberately omitted from the original handover.
      const registry = await Promise.resolve(this.agentRegistry).catch(() => null);
      const agent = run.effectiveAgentId ? registry?.get?.(run.effectiveAgentId, { products: deliveryProducts(run) }) : null;
      const aliases = new Set((await outputCopies(project, run, agent, evidence.map(file => file.path))).map(copy => copy.file));
      const discovered = evidence.map(file => file.path).filter(file => !aliases.has(file));
      // History keeps its places; only additions compete for the remaining capacity.
      const append = (previous, additions) => {
        const held = new Set(previous);
        return [...held, ...[...new Set(additions)].filter(file => !held.has(file)).slice(0, Math.max(0, maxArtifacts - held.size))].sort();
      };
      const artifacts = append(run.artifacts, run.status === "succeeded" ? discovered : []);
      const unverifiedArtifacts = append(run.unverifiedArtifacts, run.status !== "succeeded" ? discovered : []);
      const outputFiles = run.outputFiles ? append(run.outputFiles, discovered) : null;
      const presentedFiles = append(run.presentedFiles ?? [], discovered.filter(file => handedOver.includes(file)));
      const inventorySha256 = createHash("sha256").update(JSON.stringify({ runId, transcriptSha256: options.expectedTranscriptSha256, artifacts, unverifiedArtifacts, outputFiles, presentedFiles, evidence })).digest("hex");
      const plan = { runId, transcriptSha256: options.expectedTranscriptSha256, inventorySha256, artifacts, unverifiedArtifacts, ...(outputFiles ? { outputFiles } : {}), presentedFiles, evidence };
      if (options.expectedInventorySha256 && options.expectedInventorySha256 !== inventorySha256) throw new HttpError(409, "run_artifact_inventory_changed", "The artifact inventory changed after planning.");
      if (options.dryRun) return plan;
      if (run.artifactRefresh?.inventorySha256 === inventorySha256) return structuredClone(run);
      const event = { event: "artifacts-refreshed", id: runId, at: this.now().toISOString(), ...plan };
      const refreshed = foldEvents([...events, event], prefix?.runs).get(runId);
      await this.writeLedger(project, event);
      this.notifyState(project, refreshed);
      return structuredClone(refreshed);
    });
  }

  /**
   * The deliverables each running run is working through, for the runs page's
   * step list (2026-09-16 review, P2 #14): a thirteen-minute run showed a phase
   * chip and a tool-call count, and nothing about which of its deliverables
   * were done. Read from the run's own projection file and only for runs still
   * running — a finished run's outcome is its artifacts — and for at most three
   * of them per request. Best effort: an unreadable projection adds nothing.
   * @param {Record<string, any>} project @param {Record<string, any>[]} runs
   */
  async withPlanProgress(project, runs) {
    // Bounded, because each running run is a projection read on a list
    // request; eight covers any account's concurrent runs today (the project
    // cap is one or two), where the old three silently dropped the fourth.
    let budget = 8;
    const registry = await this.agentRegistry.catch(() => null);
    return Promise.all(runs.map(async (run) => {
      if (run.status !== "running" || budget <= 0) return this.withArtifactKinds(run, registry);
      budget -= 1;
      // `readRunStateProjection` answers every failure with a state, never a throw.
      const read = /** @type {{ state: string, projection?: any }} */ (await readRunStateProjection(project, project.workspaceDir, run));
      const projection = read.state === "read" ? read.projection ?? null : null;
      const items = Array.isArray(projection?.plan?.items) ? projection.plan.items : null;
      const deliverables = items?.length ? runDeliverables(projection, null, null) : run.deliverables;
      const live = this.progressTrackers.get(run.id)?.last;
      return {
        ...run,
        ...(items?.length ? {
          // The pre-C3 view the shell has read since the step list shipped;
          // `deliverables` below is the same plan with verdicts and children.
          planItems: items.slice(0, 12).map((/** @type {any} */ item) => ({
            id: String(item?.id ?? "").slice(0, 120),
            title: String(item?.title ?? item?.id ?? "").slice(0, 160),
            status: PLAN_ITEM_STATES.includes(item?.status) ? item.status : "planned",
            attempts: Number.isSafeInteger(item?.attempts) ? item.attempts : 0,
          })),
        } : {}),
        ...(deliverables?.length ? { deliverables } : {}),
        ...(live ? { progress: { ...live, deliverables: deliverables ?? live.deliverables } } : {}),
      };
    }));
  }

  async recover(project) {
    const runs = await this.list(project);
    let mutated = false;
    for (const run of runs.filter((item) => item.status === "running")) {
      const runProject = await this.resolveRunProject(project, run);
      if (!runProject) continue;
      if (run.dispatchStatus === "dispatching" && !this.dispatchOwners.has(run.id)) {
        await this.markDispatch(runProject, run.id, "unknown");
        mutated = true;
      }
      this.scheduleMonitor(runProject, run.id);
    }
    this.projects.set(`${project.userId}:${project.id}`, project);
    return mutated ? this.list(project) : runs;
  }

  /** @param {Record<string, any>} project @param {Record<string, any>} input */
  async start(project, input) {
    const { sessionId } = normalizeStartInput(input);
    const session = await this.researchSessions.get(project, sessionId);
    if (!session) throw new HttpError(404, "research_session_not_found", "Research session not found.");
    await this.reconcileSession(project, sessionId);
    const baselineCursor = await this.captureBaseline(project, sessionId);
    const record = await this.createRun(project, session, { baselineCursor });
    this.projects.set(`${project.userId}:${project.id}`, project);
    this.scheduleMonitor(project, record.id);
    return record;
  }

  /**
   * @param {Record<string, any>} project @param {string} sessionId
   * @param {{ waitForRoom?: boolean }} [options] `waitForRoom`: a person is waiting on this
   *   dispatch, so waking the runtime stands in line for a free slot instead of refusing
   *   (`RuntimeManager.startWhenRoom`). A worker's dispatch leaves it off and defers.
   */
  async captureBaseline(project, sessionId, { waitForRoom = false } = {}) {
    let history;
    try {
      history = await this.readSessionHistory(project, sessionId, { wake: true, ...(waitForRoom ? { waitForRoom: true } : {}) });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "runtime_history_unavailable", "Runtime session history is unavailable.");
    }
    return historyCursor(history);
  }

  /** @param {Record<string, any>} project @param {Record<string, any>} session
   *  @param {Record<string, any>} options */
  async createRun(project, session, { baselineCursor, dispatchId = null } = {}) {
    return (await this.reserveRun(project, session, { baselineCursor, dispatchId })).run;
  }

  /** @param {Record<string, any>} project @param {Record<string, any>} session
   *  @param {Record<string, any>} options */
  async reserveRun(project, session, {
    baselineCursor,
    baselinePending = false,
    dispatchId = null,
    dispatchFingerprint = null,
    automated = false,
    estimatedMinutes = null,
    forkedFrom = null,
    question = null,
    effectiveAgentId = session.mode === "specialist" ? session.agentId : null,
    effectiveAgentVersion = session.mode === "specialist" ? session.agentVersion : null,
    effectiveRuntimeAgent = session.mode === "specialist" ? session.runtimeAgent : null,
    effectiveRouteReason = session.mode === "specialist" ? "session-binding" : null,
    effectiveProducts = null,
    nativeTurn = null,
    memoryInput = null,
    kernelRequestIds = null,
    legacyRunId = null,
    startedAt = null,
    goal = null,
    beforeReserve = null,
  } = {}) {
    await this.authorizeReservation(project, { sessionId: session.sessionId, dispatchId, dispatchFingerprint });
    // A dispatch on a session an adopted placeholder holds takes it over (below). The placeholder is ended through the one
    // finishing function (C-03) - its hooks, its settlement and the stop of its kernel turn - outside the storage lock that
    // function takes itself, and the reservation is tried again. Bounded: a session that keeps growing placeholders is refused.
    /** @type {string | null} */
    let superseded = null;
    for (let attempt = 0; ; attempt += 1) {
      const outcome = await this.#reserveOnce(project, session, {
        baselineCursor, baselinePending, dispatchId, dispatchFingerprint, automated, estimatedMinutes, forkedFrom, question,
        effectiveAgentId, effectiveAgentVersion, effectiveRuntimeAgent, effectiveRouteReason, effectiveProducts, nativeTurn, memoryInput,
        kernelRequestIds, legacyRunId, startedAt, goal, beforeReserve, superseded,
      });
      if (!outcome.supersede) return outcome;
      if (attempt >= 2) throw new HttpError(409, "agent_run_active", "This research session already has an active run.");
      superseded = outcome.supersede.id;
      await this.supersedeRun(project, outcome.supersede);
    }
  }

  /**
   * Ends an adopted placeholder a dispatch is taking its session from (C-03): through `finishInternal`, like every other end, with
   * its hooks run behind the dispatch rather than in front of it, and its kernel turn stopped when the kernel still has it busy -
   * the dispatch's own prompt follows into the same session.
   * @param {any} project @param {Record<string, any>} active
   */
  async supersedeRun(project, active) {
    // How long it ran, not how long the record sat there: a superseded run is usually one the control plane lost track of, and the
    // wall-clock difference to now describes the ledger, not the work (`durationMs` feeds every duration statistic). Two honest
    // bounds, whichever is tighter: the last moment anything was observed, and the run's own deadline.
    const supersededStartedAt = Date.parse(active.startedAt);
    const observedUntil = active.lastProgressAt ? Date.parse(active.lastProgressAt) : supersededStartedAt;
    const ceiling = this.runDeadlineOf(active) - supersededStartedAt;
    const worked = Math.max(0, observedUntil - supersededStartedAt);
    const { run, transitioned } = await this.finishWithOutcome(project, active.id, {
      status: "canceled", errorCode: "superseded_by_dispatch", artifacts: [],
      durationCapMs: Number.isFinite(ceiling) && ceiling > 0 ? Math.min(worked, ceiling) : worked,
      hooksBehind: true,
    });
    if (!transitioned) return;
    this.lifecycle.superseded += 1;
    let busy = false;
    try { busy = (await this.readSessionStatus(project, run.sessionId, { wake: false })) === "busy"; } catch { busy = false; }
    if (busy) await this.stopRunTurn(project, run, { force: true });
  }

  /** @param {any} project @param {any} session @param {Record<string, any>} options */
  async #reserveOnce(project, session, {
    baselineCursor, baselinePending, dispatchId, dispatchFingerprint, automated, estimatedMinutes, forkedFrom, question,
    effectiveAgentId, effectiveAgentVersion, effectiveRuntimeAgent, effectiveRouteReason, effectiveProducts, nativeTurn, memoryInput,
    kernelRequestIds, legacyRunId, startedAt, goal, beforeReserve, superseded,
  }) {
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const persistedEventCount = events.length;
      const runs = foldEvents(events, prefix?.runs);
      if (nativeTurn) {
        kernelRequestIds = (kernelRequestIds ?? []).map(storedKernelRequestId);
        nativeTurn = validateNativeTurn(nativeTurn);
        const owned = [...runs.values()].find((run) => run.sessionId === session.sessionId && (
          kernelRequestIds.length
            ? kernelRequestIds.some((id) => (run.kernelRequestIds ?? []).includes(id))
            : !run.kernelRequestIds?.length && run.nativeTurn?.startSeq === nativeTurn.startSeq
        ));
        if (owned) return { run: structuredClone(owned), owner: false };
        const legacy = runs.get(legacyRunId);
        if (legacy && !legacy.nativeTurn && legacy.sessionId === session.sessionId
          && String(legacy.effectiveRouteReason ?? "").startsWith(adoptedRouteReason)) {
          const event = { event: "runtime-turn", id: legacy.id, nativeTurn, requestIds: kernelRequestIds ?? [] };
          await this.writeLedger(project, event);
          return { run: structuredClone(foldEvents([...events, event], prefix?.runs).get(legacy.id)), owner: false };
        }
      }
      const duplicate = dispatchId == null
        ? null
        : [...runs.values()].find((run) => run.dispatchId === dispatchId);
      if (duplicate) {
        assertDispatchIdentity(duplicate, session.sessionId, dispatchFingerprint);
        return { run: structuredClone(duplicate), owner: false };
      }
      const retained = [...runs.values()].filter(run => run.deleted !== true);
      const active = retained.find((run) => run.sessionId === session.sessionId && run.status === "running");
      // An adopted run is a placeholder for a session nobody had claimed. A
      // dispatch is somebody claiming it, so it takes the session over instead
      // of being refused by the placeholder -- otherwise the first real request
      // on a session the browser application had already opened is answered
      // `agent_run_active` by a run that exists only because nothing else did.
      const adopted = !nativeTurn && !active?.nativeTurn && active?.effectiveRouteReason === adoptedRouteReason;
      if (active && !adopted && !nativeTurn) {
        throw new HttpError(409, "agent_run_active", "This research session already has an active run.");
      }
      // Taken over through `supersedeRun`, outside this lock; the caller reserves again once it has ended.
      if (adopted) return { supersede: structuredClone(active), run: null, owner: false };
      // The run a dispatch just took this session over from does not count against the limit, as it did not before it was ended.
      if (retained.length - Number(Boolean(superseded) && retained.some((run) => run.id === superseded)) >= this.maxRuns) {
        throw new HttpError(409, "agent_run_limit_reached", "This project has reached its agent run limit.");
      }
      const now = this.now().toISOString();
      const id = safeId(this.id(), "agent run id");
      if (runs.has(id)) throw new HttpError(409, "agent_run_id_conflict", "Agent run id already exists.");
      const personalSkillGeneration = normalizePersonalSkillGeneration(await this.runtimePersonalSkills(project, { nativeTurn, startedAt }));
      const runtimeStartupId = this.runtimeStartupId(project, { nativeTurn, startedAt });
      const methodsLoaded = nativeTurn && this.runtimeMethodReceipt
        ? normalizeMethodDigests(await this.runtimeMethodReceipt(project, session.sessionId, startedAt ?? now)) : null;
      // A label that cannot be read leaves the run as it would have been (`evidenceOrigins.mjs`).
      const originCardId = this.originCardOf ? await Promise.resolve().then(() => this.originCardOf?.(project, session)).catch(() => null) : null;
      const event = {
        event: "started",
        id,
        dispatchId,
        ...(dispatchFingerprint != null ? { dispatchFingerprint } : {}),
        ...(memoryInput ? { memoryInput } : {}),
        dispatchStatus: dispatchId ? "dispatching" : "accepted",
        ...(nativeTurn ? { nativeTurn } : {}),
        kernelRequestIds: kernelRequestIds ?? (dispatchId ? [randomId("req_")] : []),
        sessionId: session.sessionId,
        mode: session.mode,
        agentId: session.agentId,
        agentVersion: session.agentVersion,
        runtimeAgent: session.runtimeAgent,
        effectiveAgentId,
        effectiveAgentVersion,
        effectiveRuntimeAgent,
        effectiveRouteReason,
        ...(normalizeEffectiveProducts(effectiveProducts) ? { effectiveProducts: normalizeEffectiveProducts(effectiveProducts) } : {}),
        model: this.model,
        question,
        ...(automated === true ? { automated: true } : {}),
        ...(normalizeRunGoal(goal) ? { goal: normalizeRunGoal(goal) } : {}),
        ...(normalizeRunEstimate(estimatedMinutes) ? { estimatedMinutes: normalizeRunEstimate(estimatedMinutes) } : {}),
        ...(typeof forkedFrom === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(forkedFrom) ? { forkedFrom } : {}),
        ...(typeof originCardId === "string" && originCardIdPattern.test(originCardId) ? { originCardId } : {}),
        createdAt: now,
        // Exact financial ownership comes from the trusted project, never prompt input.
        accountCreatedAt: project.accountCreatedAt == null ? null : storedTimestamp(project.accountCreatedAt, "accountCreatedAt"),
        startedAt: startedAt == null ? now : storedTimestamp(startedAt, "startedAt"),
        deadlineAt: new Date(Date.parse(startedAt == null ? now : storedTimestamp(startedAt, "startedAt")) + this.runDeadlineMs).toISOString(),
        ...(baselinePending ? { baselinePending: true } : { baselineCursor }),
        ...(personalSkillGeneration ? { personalSkillGeneration } : {}),
        ...(runtimeStartupId ? { runtimeStartupId } : {}),
        ...(methodsLoaded?.length ? { methodsLoaded } : {}),
      };
      // The caller's final admission check sees the same immutable ledger
      // snapshot that this reservation owns under the project storage lock.
      if (beforeReserve) await beforeReserve({runs:[...runs.values()].map(row => structuredClone(row))});
      if (dispatchId) this.dispatchOwners.add(id);
      try {
        await this.writeLedger(project, event, events.slice(persistedEventCount));
      } catch (error) {
        this.dispatchOwners.delete(id);
        throw error;
      }
      const run = foldEvents([...events, event], prefix?.runs).get(id);
      this.notifyState(project, run);
      if (run.originCardId && this.onOriginCardRun) {
        // Counted behind the run, never in front of it, and tracked like the label writes so a close waits for it.
        const pending = Promise.resolve().then(() => this.onOriginCardRun?.(project, run)).then(() => {}, () => {});
        this.backgroundLabels.add(pending);
        void pending.finally(() => this.backgroundLabels.delete(pending));
      }
      return { run: structuredClone(run), owner: true };
    });
  }

  /**
   * The run an earlier request with this dispatch id started, or null (UX-19). Read first by the dispatch route, before routing and the
   * spend and credit checks: a repeated request is the run that exists, and re-deciding where it goes (a 20 s classifier that may
   * answer differently) or whether it may start (the allowance its own start used up) is how a retry after a lost answer failed.
   * The identity check stays: the id belongs to the conversation it started in.
   * @param {any} project @param {{ sessionId: unknown, dispatchId: unknown }} input
   */
  async replayDispatch(project, { sessionId, dispatchId }) {
    if (typeof dispatchId !== "string" || typeof sessionId !== "string") return null;
    let ids;
    try { ids = { sessionId: safeId(sessionId, "research session id"), dispatchId: safeId(dispatchId, "agent run dispatch id") }; } catch { return null; }
    const existing = (await this.list(project)).find((run) => run.dispatchId === ids.dispatchId);
    if (!existing) return null;
    assertDispatchIdentity(existing, ids.sessionId, null);
    if (existing.sessionId !== ids.sessionId) throw new HttpError(409, "agent_run_dispatch_conflict", "This request id already belongs to another research request.");
    return this.existingDispatch(project, existing);
  }

  async existingDispatch(project, run) {
    if (run.status !== "running" || run.dispatchStatus !== "dispatching") return run;
    if (this.dispatchOwners.has(run.id)) return run;
    const runProject = await this.resolveRunProject(project, run);
    if (!runProject) return run;
    const unknown = await this.markDispatch(runProject, run.id, "unknown");
    this.projects.set(`${project.userId}:${project.id}`, runProject);
    this.scheduleMonitor(runProject, run.id);
    return unknown;
  }

  /** A cold dispatch starts its runtime after reservation; attach that exact
   * immutable generation once, and preserve it through later revisions.
   * @param {any} project @param {string} runId */
  async recordRuntimePersonalSkills(project, runId) {
    const snapshot = normalizePersonalSkillGeneration(await this.runtimePersonalSkills(project));
    if (snapshot) await this.recordLearning(project, runId, { personalSkillGeneration: snapshot });
  }

  /**
   * Starts a run from a question and sends it to the kernel.
   *
   * Synchronous by default: the call returns once the prompt is accepted (or throws), as the workers that dispatch need.
   *
   * `background` (the dispatch route's, R-PERF A1): the call returns the run as soon as it is recorded - `running`, `dispatchStatus:
   * "dispatching"` - and the rest goes on in the run's own task: the baseline read (which wakes the runtime and may stand in line for
   * a slot), then `sendPrompt` (resident profile, research context, the prompt itself), with `admit` wrapping that task the way
   * the route wrapped the whole call. What the person asked is already theirs by then (session, spend, credits, routing were
   * decided); what remains is reported through the run: a failure there settles the run `failed` with its named code, a prompt that
   * may have gone out is left to the monitor (`dispatchStatus: "unknown"`), and a cancel stops the task before it sends. Every
   * await in the task has a deadline (`dispatchStepTimeoutMs`).
   * @param {any} project @param {any} input @param {(session: any, run: any, repairText?: string | null) => Promise<any>} sendPrompt
   * @param {{ beforeReserve?: any, memoryInput?: any, background?: boolean, admit?: ((work: () => Promise<void>) => Promise<void>) | null }} [options]
   */
  async dispatch(project, input, sendPrompt, {beforeReserve=null, memoryInput=null, background=false, admit=null} = {}) {
    const {
      sessionId,
      dispatchId,
      dispatchFingerprint,
      automated,
      estimatedMinutes,
      question,
      briefText,
      effectiveAgentId,
      effectiveAgentVersion,
      effectiveRuntimeAgent,
      effectiveRouteReason,
      effectiveProducts,
      routedOverBinding,
    } = normalizeDispatchInput(input);
    if (typeof sendPrompt !== "function") throw new TypeError("Agent run dispatch requires a prompt sender.");
    const existing = (await this.list(project)).find((run) => run.dispatchId === dispatchId);
    if (existing) {
      assertDispatchIdentity(existing, sessionId, dispatchFingerprint);
      return this.existingDispatch(project, existing);
    }
    const session = await this.researchSessions.get(project, sessionId);
    if (!session) throw new HttpError(404, "research_session_not_found", "Research session not found.");
    await this.reconcileSession(project, sessionId);
    const baselineCursor = background ? null : await this.captureBaseline(project, sessionId, { waitForRoom: input.waitForRoom === true });
    // A conversation bound to a capability keeps it: the binding owns the identity of every turn typed or dispatched into it. The
    // one exception is a turn the control plane says is another capability's (`routedOverBinding`): a module's step run in the
    // study's own conversation, which is a turn of the step's capability and not of the analyst the conversation is bound to.
    const selected = session.mode === "specialist" && !routedOverBinding
      ? {
          effectiveAgentId: session.agentId,
          effectiveAgentVersion: session.agentVersion,
          effectiveRuntimeAgent: session.runtimeAgent,
          // Binding owns the capability identity; the dispatcher still knows
          // whether this is researcher-owned managed work or a platform probe.
          effectiveRouteReason: effectiveRouteReason ?? "session-binding",
        }
      : { effectiveAgentId, effectiveAgentVersion, effectiveRuntimeAgent, effectiveRouteReason };
    // The run is recorded under the identity it ran as. A ledger row whose specialist pin differs from its effective identity is
    // refused by the fold (and the whole project's ledger with it), so a turn of another capability than the conversation's
    // binding carries its own capability's pin: the binding stays what it is in the research-session record, which no run reads back.
    const pinned = routedOverBinding && session.mode === "specialist"
      ? { ...session, agentId: selected.effectiveAgentId, agentVersion: selected.effectiveAgentVersion, runtimeAgent: selected.effectiveRuntimeAgent }
      : session;
    const reservation = await this.reserveRun(project, pinned, { baselineCursor, baselinePending: background, dispatchId, dispatchFingerprint, automated, estimatedMinutes, question, ...selected, effectiveProducts,beforeReserve, memoryInput });
    const record = reservation.run;
    if (!reservation.owner) return this.existingDispatch(project, record);
    this.projects.set(`${project.userId}:${project.id}`, project);
    // The brief, before the prompt goes out, so it is held whatever happens
    // next. This is the authoritative copy and the only one the gate reads.
    if (briefText) {
      try {
        await this.keepBrief(project, record.id, briefText);
        await this.writeWorkspaceBrief(project, briefText, sessionId);
      } catch (error) {
        // Reserved and never to be sent: the run must not be left looking as if it were starting (the synchronous path's
        // `finally` released its owner mark; a failed run is the same fact, said).
        this.dispatchOwners.delete(record.id);
        await this.finishInternal(project, record.id, { status: "failed", errorCode: typeof error?.code === "string" ? error.code : "dispatch_brief_unavailable", artifacts: [] }).catch(() => null);
        throw error;
      }
    }
    if (background) {
      // Admission detaches its own callback. Its caller (including failure settlement) must also leave the request's
      // transaction: once the response returns, even list() can reject on a closed source-deletion ledger scope.
      this.independentWork(() => this.startDispatchTail(project, record, session, sendPrompt, { sessionId, waitForRoom: input.waitForRoom === true, admit }));
      return record;
    }
    try {
      return await this.sendDispatch(project, record, session, sendPrompt, { sessionId });
    } finally {
      this.dispatchOwners.delete(record.id);
    }
  }

  /**
   * The prompt of a reserved dispatch and what follows it: the hold on the run's budget, the send, the receipts, the monitor. Shared by
   * the synchronous dispatch and the background task, so both settle a failure the same way. It throws what went wrong after the run
   * has been settled or handed to the monitor; the caller decides whether anyone is waiting to hear it.
   * @param {any} project @param {any} record @param {any} session @param {(session: any, run: any, repairText?: string | null) => Promise<any>} sendPrompt
   * @param {{ sessionId: string, deadlineMs?: number | null, signal?: AbortSignal | null }} options
   */
  async sendDispatch(project, record, session, sendPrompt, { sessionId, deadlineMs = null, signal = null }) {
    try {
      // The hold on the run's budget is placed here, after the brief is kept and immediately before the prompt goes
      // out (review F7): a start that fails before this point never froze anything, and one that fails after it ends
      // `failed` through the catch below, which is what releases the hold. A hold that could not be placed never
      // stops research.
      try { await this.bounded(() => this.onRunReserved(project, record), deadlineMs); } catch { /* billing failing never stops a run */ }
      if (signal?.aborted) return record;
      const result = await this.bounded(() => sendPrompt(session, record), deadlineMs);
      if (result?.accepted === false) {
        throw new HttpError(502, "runtime_prompt_rejected", "Runtime rejected the prompt before accepting it.");
      }
      if (signal?.aborted) {
        // Cancelled while the prompt was in flight: the run is over, and the turn the prompt began is stopped.
        await this.stopKernelTurn?.(project, record.sessionId).catch(() => {});
        return record;
      }
      await this.bounded(() => this.recordRuntimePersonalSkills(project, record.id), deadlineMs);
      if (this.runtimeMethodReceipt) {
        const methodsLoaded = normalizeMethodDigests(await this.bounded(() => this.runtimeMethodReceipt(project, sessionId), deadlineMs));
        if (methodsLoaded?.length) await this.recordLearning(project, record.id, { methodsLoaded }).catch(() => null);
      }
      const accepted = await this.markDispatch(project, record.id, "accepted");
      this.clinicalRepairSenders.set(record.id, async (repairText) => {
        const updated = await this.recordKernelRequest(project, record.id, randomId("req_"));
        return sendPrompt(session, updated, repairText);
      });
      this.scheduleMonitor(project, record.id);
      return accepted;
    } catch (error) {
      // Refused before the prompt was sent: nothing is running, so nothing may
      // be left looking as if it were. A capacity or lock refusal (429 / 423)
      // is raised before any kernel call; treating it as "unknown" left a run
      // `running` behind the 429 the person was shown, and `agent_run_active`
      // then refused their retry on the same session (E §9.3).
      if (error instanceof DeadlineError) {
        // A start that did not answer in its deadline: the run is settled failed, so it can never stay `starting` for ever, and
        // the turn the prompt may have begun is stopped.
        await this.markDispatch(project, record.id, "rejected");
        await this.finishInternal(project, record.id, { status: "failed", errorCode: error.code, artifacts: [] });
        await this.stopKernelTurn?.(project, record.sessionId).catch(() => {});
      } else if (error?.code === "runtime_prompt_rejected" || error?.definitivelyRejected === true
        || (error instanceof HttpError && (error.status === 429 || error.status === 423))) {
        await this.markDispatch(project, record.id, "rejected");
        await this.finishInternal(project, record.id, {
          status: "failed",
          errorCode: typeof error?.code === "string" ? error.code : "runtime_prompt_rejected",
          artifacts: [],
        });
      } else {
        await this.markDispatch(project, record.id, "unknown");
        this.scheduleMonitor(project, record.id);
      }
      throw error;
    }
  }

  /** One await of a dispatch's own task, held to its deadline; without one (the synchronous path) it is waited for as before.
   * @template T @param {() => Promise<T>} work @param {number | null} deadlineMs */
  bounded(work, deadlineMs) {
    return deadlineMs ? withDeadline(work, deadlineMs, "dispatch_timeout") : work();
  }

  /** The reservation time survives process restarts. @param {any} run */
  startupDeadlineOf(run) {
    return Date.parse(run.createdAt) + this.dispatchStepTimeoutMs;
  }

  /**
   * The rest of a background dispatch, in a task of its own (`dispatch`, `background`).
   * @param {any} project @param {any} record @param {any} session @param {(session: any, run: any, repairText?: string | null) => Promise<any>} sendPrompt
   * @param {{ sessionId: string, waitForRoom: boolean, admit: ((work: () => Promise<void>) => Promise<void>) | null }} options
   */
  startDispatchTail(project, record, session, sendPrompt, { sessionId, waitForRoom, admit }) {
    const controller = new AbortController();
    const deadlineMs = this.dispatchStepTimeoutMs;
    // Admission can wait before invoking work or drain a nested startup after work throws. The deadline must
    // wake both the admitted callback and its caller. Only the pre-prompt wait can be abandoned safely.
    let waiting = true;
    const interrupted = new Promise((resolve, reject) => {
      controller.signal.addEventListener("abort", () => {
        if (!waiting) return;
        if (controller.signal.reason instanceof DeadlineError) reject(controller.signal.reason);
        else resolve(null);
      }, { once: true });
    });
    const expire = () => {
      if (waiting) controller.abort(new DeadlineError(STARTUP_TIMEOUT.errorSubCode, deadlineMs));
    };
    const timer = setTimeout(expire, Math.max(0, this.startupDeadlineOf(record) - this.now().getTime()));
    timer.unref();
    const work = async () => {
      if (controller.signal.aborted) return;
      const baselineCursor = await Promise.race([this.captureBaseline(project, sessionId, { waitForRoom }), interrupted]);
      if (controller.signal.aborted) return;
      waiting = false;
      clearTimeout(timer);
      const noted = await this.recordBaseline(project, record.id, baselineCursor);
      if (noted.status !== "running" || controller.signal.aborted) return;
      await this.sendDispatch(project, record, session, sendPrompt, { sessionId, deadlineMs, signal: controller.signal });
    };
    const task = (async () => {
      try {
        await Promise.race([admit ? admit(work) : work(), interrupted]);
      } catch (error) {
        // An admission that calls back late must never send. A prompt that may have gone out belongs to
        // sendDispatch and its monitor. A controller timeout before the baseline is a startup failure too.
        controller.abort();
        const current = (await this.readRuns(project)).get(record.id);
        if (current?.status === "running" && (current.baselinePending === true || current.dispatchStatus === "dispatching")) {
          const code = typeof error?.code === "string" && error.code ? error.code : "internal_error";
          const timedOut = current.baselinePending && [STARTUP_TIMEOUT.errorSubCode, "runtime_controller_timeout", "runtime_start_timeout"].includes(code);
          await this.markDispatch(project, record.id, "rejected");
          await this.finishInternal(project, record.id, { status: "failed", artifacts: [],
            ...(timedOut ? STARTUP_TIMEOUT : { errorCode: code }) });
        }
      } finally {
        clearTimeout(timer);
        this.dispatchOwners.delete(record.id);
        this.dispatchTails.delete(record.id);
      }
    })().catch(error => {
      noteIsolatedFailure("evimed_agent_run_dispatch_settlement_failures_total", error);
      this.scheduleMonitor(project, record.id);
    });
    this.dispatchTails.set(record.id, { promise: task, abort: () => controller.abort(), expire,
      pendingFor: candidate => waiting && candidate.userId === project.userId && candidate.id === project.id });
  }

  /** An account being deleted may have a dispatch in admission and no runtime to stop yet.
   * Only a pending baseline proves that no prompt was sent. @param {any} project */
  async cancelPendingStarts(project) {
    const pending = [...this.dispatchTails].filter(([, tail]) => tail.pendingFor(project));
    for (const [, tail] of pending) tail.abort();
    for (const [id, tail] of pending) {
      await tail.promise;
      await this.cancelRun(project, id, { by: "user" });
    }
  }

  /** Stops the background task of a run (a cancel, a close): it sends nothing further. @param {string} runId */
  abortDispatchTail(runId) {
    this.dispatchTails.get(runId)?.abort();
  }

  /**
   * Records the baseline cursor a background dispatch read, once.
   * @param {any} project @param {string} rawRunId @param {string | null} baselineCursor
   */
  async recordBaseline(project, rawRunId, baselineCursor) {
    const runId = safeId(rawRunId, "agent run id");
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const current = foldEvents(events, prefix?.runs).get(runId);
      if (!current) throw new HttpError(404, "agent_run_not_found", "Agent run not found.");
      if (current.status !== "running" || current.baselinePending !== true) return structuredClone(current);
      const event = { event: "baseline", id: runId, baselineCursor };
      await this.writeLedger(project, event);
      const updated = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, updated);
      return structuredClone(updated);
    });
  }

  /** Append to what a run tells its reader, after the delivery decision.
   *
   *  A separate ledger event rather than a rewrite of the terminal one: the
   *  terminal event is the delivery decision and stays exactly as it was
   *  written. This can add notices and can admit that a layer went unchecked;
   *  it cannot move a run's status, error code or artifacts, and folding is
   *  order-independent, so a notice that lands before the run finishes reads
   *  the same as one that lands after.
   *  @param {any} project @param {string} rawRunId @param {any} notices
   *  @param {{ unchecked?: boolean }} options */
  async appendQualityNotices(project, rawRunId, notices, { unchecked = false } = {}) {
    const runId = safeId(rawRunId, "agent run id");
    const normalized = normalizeQualityNotices(notices);
    if (normalized.length === 0) return null;
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const current = foldEvents(events, prefix?.runs).get(runId);
      if (!current) return null;
      // Only what the run does not already carry (see the fold): an unchanged notice is not a new event. A stall is the
      // exception -- its event's time is what `lastStallAt` reads, so a run that stalls again must say so again.
      const fresh = normalized.filter(notice => notice.code === "run_stall_observed"
        || !current.qualityNotices.some(held => held.code === notice.code && held.text === notice.text));
      const marks = unchecked && current.verification === null;
      if (fresh.length === 0 && !marks) return structuredClone(current);
      const event = {
        event: "notice",
        id: runId,
        at: this.now().toISOString(),
        qualityNotices: fresh,
        ...(unchecked ? { verification: "unchecked" } : {}),
      };
      await this.writeLedger(project, event);
      const noticed = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, noticed);
      return structuredClone(noticed);
    });
  }

  /**
   * One label change for every run of a conversation (UX-14): the run-by-run `recordRunLabels`, in the order the ledger lists them,
   * in one call. A run that already carries the label is left as it is, so a call that failed in the middle is finished by repeating it.
   * @param {any} project @param {string} rawSessionId @param {Parameters<AgentRunStore["recordRunLabels"]>[2]} labels
   */
  async recordSessionLabels(project, rawSessionId, labels) {
    const sessionId = safeId(rawSessionId, "session id");
    const runs = (await this.list(project)).filter((run) => run.sessionId === sessionId);
    const updated = [];
    for (const run of runs) updated.push(await this.recordRunLabels(project, run.id, labels));
    return updated;
  }

  /**
   * What a run is called and what it asked, when either is learned after the
   * run started (C3).
   *
   * One `notice` event carries both, which an older control plane folds as a
   * notice with nothing in it. A title from anywhere but the researcher never
   * replaces theirs, and a question is filled once: this returns the run
   * unchanged, without writing, when there is nothing it may change.
   * @param {any} project @param {string} rawRunId
   * @param {{ title?: string, titleSource?: 'auto'|'user', question?: string, archived?: boolean, deleted?: boolean }} labels
   */
  async recordRunLabels(project, rawRunId, { title, titleSource, question, archived, deleted } = {}) {
    const runId = safeId(rawRunId, "agent run id");
    const named = title === undefined ? null : normalizeRunTitle(title);
    if (title !== undefined && !named) throw new HttpError(400, "invalid_payload", `A run title is one line of 1 to ${maxRunTitle} characters.`);
    if (named && titleSource !== "auto" && titleSource !== "user") throw invalid("A run title needs its source.");
    if (archived !== undefined && typeof archived !== "boolean") throw new HttpError(400, "invalid_payload", "archived must be a boolean.");
    if (deleted !== undefined && deleted !== true) throw new HttpError(400, "invalid_payload", "deleted can only be set.");
    const asked = question === undefined ? null : questionPreview(question);
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const current = foldEvents(events, prefix?.runs).get(runId);
      if (!current) throw new HttpError(404, "agent_run_not_found", "The run is unavailable.");
      const retitle = named && (current.titleSource !== "user" || titleSource === "user")
        && !(current.title === named && current.titleSource === titleSource);
      const fill = asked && current.question == null;
      const shelve = archived !== undefined && Boolean(current.archived) !== archived;
      const remove = deleted === true && !current.deleted;
      if (!retitle && !fill && !shelve && !remove) return structuredClone(current);
      const event = {
        event: "notice",
        id: runId,
        at: this.now().toISOString(),
        qualityNotices: [],
        ...(retitle ? { title: named, titleSource } : {}),
        ...(fill ? { question: asked } : {}),
        ...(shelve ? { archived } : {}),
        ...(remove ? { deleted: true } : {}),
      };
      await this.writeLedger(project, event);
      const labelled = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, labelled);
      return structuredClone(labelled);
    });
  }

  /**
   * Fills in, in the background, what a few runs with no question asked.
   *
   * A session typed into the kernel's own application is adopted before its
   * first message can be read, and a monitor that never runs (nothing to
   * grade) never reads it afterwards, so those runs were listed forever by a
   * placeholder. The list route calls this and does not wait: the answer goes
   * out as it stands, the ledger is filled from the session's own first user
   * message — read without waking a stopped runtime — and the next read shows
   * it. Bounded per call and per run, because a list is read often.
   * Counted: evimed_run_question_backfill_failures_total.
   * @param {any} project @param {readonly Record<string, any>[]} runs @param {{ limit?: number }} [options]
   */
  backfillQuestions(project, runs, { limit = 3 } = {}) {
    if (this.closing) return;
    const nowMs = this.now().getTime();
    const due = runs
      .filter((run) => run?.question == null && run?.sessionId
        && nowMs - (this.questionBackfills.get(run.id) ?? -Infinity) >= 10 * 60_000)
      .slice(0, limit);
    for (const run of due) {
      this.questionBackfills.set(run.id, nowMs);
      if (this.questionBackfills.size > 2_000) this.questionBackfills.delete(this.questionBackfills.keys().next().value);
      const pending = (async () => {
        const history = await this.readSessionHistory(project, run.sessionId, { wake: false });
        const asked = Array.isArray(history) ? firstUserText(run, history) : "";
        if (asked) await this.recordRunLabels(project, run.id, { question: asked });
      })().catch((error) => { noteIsolatedFailure("evimed_run_question_backfill_failures_total", error); });
      this.backgroundLabels.add(pending);
      void pending.finally(() => this.backgroundLabels.delete(pending));
    }
  }

  /**
   * The run's own account of what it did, scoped to this run.
   *
   * `readRunStateProjection` already refuses another run's file, an
   * unparseable one, and — for a native-workflow run — one whose plan revision
   * or item identities do not match the tool calls this run actually made. The
   * terminal hook needs exactly that guarantee: it attributes method outcomes
   * to deliverables, and a projection belonging to a different run would
   * attribute them confidently to the wrong ones.
   *
   * Null for every unreadable state rather than a throw, because the only
   * caller runs beside a finished run's real work.
   * @param {any} project @param {Record<string, any>} run
   * @returns {Promise<Record<string, any> | null>}
   */
  async runWorkflowProjection(project, run) {
    try {
      const read = await readRunStateProjection(project, project.workspaceDir, run);
      return read.state === "read" ? (read.projection ?? null) : null;
    } catch {
      return null;
    }
  }

  /**
   * Record what a run left for the learning loop.
   *
   * Merge semantics, not replace: the row is a gauge, so the last one written
   * is the only one kept, and a caller that sent only `compaction` must not
   * erase the transcript receipt a different caller wrote a second earlier.
   * Four independent writers reach this — the terminal hook (transcript,
   * mounted methods, invoked methods), the repair loop (rounds), the event pump
   * (compaction) and the reconciler — and none of them holds the others' facts.
   *
   * Returns null rather than throwing for an unknown run: every caller is on a
   * best-effort path beside the run's real work, and none of them may be the
   * reason a run fails.
   * @param {any} project
   * @param {string} rawRunId
   * @param {{recallOperations?: any[], recallTurn?: any, inputAttribution?: any, personalSkillGeneration?: any, transcript?: any, methodsLoaded?: any[], methodsInvoked?: any[], mountedSkills?: string[], originalSources?:any[], recalledMemories?: {id: string, kind?: string, scope?: string,originalSources?:any[]}[], appendRecalledMemories?: {id: string, kind?: string, scope?: string}[], repairRounds?: {content?: number, structural?: number}, compaction?: any[], appendCompaction?: any, pagesRead?: any[], pagesReadTotal?: number}} patch
   */
  async recordLearning(project, rawRunId, patch) {
    const runId = safeId(rawRunId, "agent run id");
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const current = foldEvents(events, prefix?.runs).get(runId);
      if (!current || current.deleted && (patch.recallOperations || patch.recallTurn)) return null;
      const hasRecall = patch.recallOperations || patch.recallTurn || current.memoryRecall;
      const keepRecall = hasRecall && (!this.recallCutoff || Date.parse(current.startedAt) > await this.recallCutoff(project.userId).catch(() => Infinity));
      const compaction = patch.appendCompaction
        ? [...(current.compaction ?? []), patch.appendCompaction]
        : patch.compaction;
      // What the run pulled in through the recall tool, added to what its
      // dispatch recalled: the 「本次用到的背景」 panel lists both, and a
      // conversation typed in the kernel's own window has only the first.
      // Merged inside the ledger's mutation, so two recalls at once both land.
      const recalled = patch.appendRecalledMemories
        ? [...(current.recalledMemories ?? []), ...patch.appendRecalledMemories]
          .filter((item, index, all) => all.findIndex((other) => other?.id === item?.id) === index)
        : patch.recalledMemories;
      const original=[...(current.originalSources??[]),...(patch.originalSources??[]),...(recalled??[]).flatMap(item=>item.originalSources??[])];
      const aggregates=[...(current.sourcePrivacy?[{sourcePrivacy:current.sourcePrivacy}]:[]),...(recalled??[]).filter(item=>item.sourcePrivacy).map(item=>({sourcePrivacy:item.sourcePrivacy}))];
      const event = {
        event: "learning",
        ...(original.length?sourceReceiptState(original,{trusted:true,inheritedPrivacy:aggregates.length?sourcePrivacyOf({originalSources:aggregates}):null}):{}),
        id: runId,
        at: this.now().toISOString(),
        ...(current.promptDispatchStartedAt ? { promptDispatchStartedAt: current.promptDispatchStartedAt } : {}),
        ...(patch.inputAttribution ? { inputAttribution: mergeInputAttribution(current.inputAttribution,patch.inputAttribution) } : current.inputAttribution ? { inputAttribution: current.inputAttribution } : {}),
        ...(keepRecall && (patch.recallOperations || patch.recallTurn)
          ? { memoryRecall: mergeRecallReceipt(current.memoryRecall, patch.recallOperations, patch.recallTurn) }
          : keepRecall && current.memoryRecall ? { memoryRecall: current.memoryRecall } : {}),
        ...(patch.transcript ? { transcript: patch.transcript } : current.transcript ? { transcript: current.transcript } : {}),
        ...(patch.methodsLoaded ? { methodsLoaded: patch.methodsLoaded } : current.methodsLoaded ? { methodsLoaded: current.methodsLoaded } : {}),
        ...(patch.methodsInvoked ? { methodsInvoked: patch.methodsInvoked } : current.methodsInvoked ? { methodsInvoked: current.methodsInvoked } : {}),
        ...(patch.mountedSkills ? { mountedSkills: patch.mountedSkills } : current.mountedSkills ? { mountedSkills: current.mountedSkills } : {}),
        ...(current.personalSkillGeneration ? { personalSkillGeneration: current.personalSkillGeneration }
          : patch.personalSkillGeneration ? { personalSkillGeneration: normalizePersonalSkillGeneration(patch.personalSkillGeneration) } : {}),
        // Which durable memories this dispatch actually recalled.
        //
        // The recall happened at dispatch and then existed only as a file in
        // the workspace (`memory.md`), so a researcher reading an answer had no
        // way to see what the platform had used about them, and a support
        // question about "why did it assume that" could only be answered by
        // reading a container's filesystem (2026-09-16 review, M4③). Recorded
        // like `mountedSkills` and for the same reason: something the ledger
        // has not recorded cannot be told apart from something that never
        // happened.
        //
        // Normalized on the way IN, not only on the way out. Folding drops the
        // extra keys when the ledger is read, but the event is what gets
        // written to `runs.jsonl` — so a caller handing over whole memory rows
        // would put their values in a file in the project workspace, where
        // deleting the memory would not delete them.
        ...(recalled
          ? { recalledMemories: normalizeRecalledMemories(recalled,true) ?? [] }
          : current.recalledMemories ? { recalledMemories: current.recalledMemories } : {}),
        ...(patch.repairRounds
          ? { repairRounds: { content: patch.repairRounds.content ?? 0, structural: patch.repairRounds.structural ?? 0 } }
          : current.repairRounds ? { repairRounds: current.repairRounds } : {}),
        // Normalized and capped on the way in, like the recalled memories: the
        // row is what reaches `runs.jsonl`, which has a ceiling (webReadPages.mjs).
        ...(patch.pagesRead
          ? { pagesRead: normalizePagesRead(patch.pagesRead) ?? [], ...(Number.isSafeInteger(patch.pagesReadTotal) ? { pagesReadTotal: patch.pagesReadTotal } : {}) }
          : current.pagesRead ? { pagesRead: current.pagesRead, ...(current.pagesReadTotal ? { pagesReadTotal: current.pagesReadTotal } : {}) } : {}),
        ...(compaction ? { compaction } : {}),
      };
      // Nothing but the timestamp to write means nothing to write.
      if (Object.keys(event).length <= 3) return structuredClone(current);
      await this.writeLedger(project, event);
      const updated = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, updated);
      return structuredClone(updated);
    });
  }

  /**
   * Persist the repair counts the loop has been keeping in memory.
   *
   * The five repair maps on this store are lost on a control-plane restart,
   * which is how an adopted run silently gets a fresh repair budget. Writing
   * the count each time it moves does not fix that — the budget still lives in
   * memory — but it does make the number durable for the distiller, which needs
   * "this package took two rounds to pass" as its strongest signal that
   * something is worth learning.
   * @param {any} project @param {string} runId
   */
  async recordRepairRounds(project, runId) {
    const content = this.clinicalRepairAttempts.get(runId) ?? 0;
    const structural = this.clinicalStructuralRepairAttempts?.get(runId) ?? 0;
    if (!content && !structural) return null;
    return this.recordLearning(project, runId, { repairRounds: { content, structural } })
      .catch((error) => { noteIsolatedFailure("evimed_agent_run_learning_write_failed_total", error); return null; });
  }

  /** Put a read-only copy of the brief in the workspace.
   *
   *  The brief used to exist only inside the prompt, which meant a run could
   *  only work from what was still in its context: after an hour of retrieval
   *  the fifth question is a recollection. A file on disk it can re-read is not.
   *
   *  It is a copy, not the source of truth. The delivery gate reads the
   *  server's in-memory copy and never this one, because a run that supplies
   *  its own brief is setting its own exam; this file exists so the run — and
   *  the run-side preflight — can see what was asked. The gate compares the two
   *  and says so if they differ.
   *
   *  Failure to write is not a reason to refuse a dispatch: the brief is still
   *  in the prompt and still on the run record.
   *  @param {any} project @param {string} briefText @param {string} sessionId */
  async writeWorkspaceBrief(project, briefText, sessionId) {
    try {
      await writeFileAtomicNoFollow(
        project.workspaceDir,
        path.join(project.workspaceDir, briefFileForSession(sessionId)),
        briefText,
        { encoding: "utf8", mode: 0o444 },
      );
    } catch { /* advisory copy only; the authoritative one is on the run record */ }
  }

  /**
   * Where a run's brief is kept: beside the ledger, outside the workspace the
   * run can write and outside the ledger's 1 MiB ceiling (briefs run to
   * several thousand characters), readable by this process alone.
   * @param {any} project @param {string} runId
   */
  briefFile(project, runId) {
    return path.join(project.metaDir, "briefs", `${safeId(runId, "agent run id")}.txt`);
  }

  /**
   * Holds the brief for the delivery gate, and keeps it durably (0600).
   *
   * It used to live only in this process's memory, so a control-plane restart
   * mid-run judged the package without it: the question-scoped clinical safety
   * rules — the pharmacist-authored layer — silently did not run for that run
   * (2026-09-18 review, E §9.1). A failed write is said and not fatal: the
   * in-memory copy still serves the gate while this process lives.
   * @param {any} project @param {string} runId @param {string} briefText
   */
  async keepBrief(project, runId, briefText) {
    this.dispatchedBriefs.set(runId, briefText);
    try {
      await writeFileAtomicNoFollow(project.rootDir, this.briefFile(project, runId), briefText, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      process.stderr.write(`run brief not kept for ${runId}: ${typeof error?.code === "string" ? error.code : "write_failed"}\n`);
    }
  }

  /**
   * The brief the gate reads: the one in memory, else the one kept beside the
   * ledger — which is how a restarted control plane gets it back.
   * @param {any} project @param {string} runId @returns {Promise<string | null>}
   */
  async dispatchedBrief(project, runId) {
    const held = this.dispatchedBriefs.get(runId);
    if (held != null) return held;
    try {
      const kept = await readTextFileNoFollow(project.rootDir, this.briefFile(project, runId), "");
      if (kept) {
        this.dispatchedBriefs.set(runId, kept);
        return kept;
      }
    } catch { /* unreadable is missing: the gate says it judged without it */ }
    return null;
  }

  /** The brief leaves with the run's delivery decision. @param {any} project @param {string} runId */
  async dropBrief(project, runId) {
    this.dispatchedBriefs.delete(runId);
    try {
      const file = this.briefFile(project, runId);
      await assertNoSymlinkPath(project.rootDir, file, { allowMissingTail: true });
      await rm(file, { force: true });
    } catch (error) { noteIsolatedFailure("evimed_run_brief_remove_failures_total", error); /* a stale brief is bytes, not a wrong verdict */ }
  }

  async markDispatch(project, rawRunId, status) {
    const runId = safeId(rawRunId, "agent run id");
    if (!["accepted", "unknown", "rejected"].includes(status)) throw new Error("Invalid dispatch status.");
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const runs = foldEvents(events, prefix?.runs);
      const current = runs.get(runId);
      if (!current) throw new HttpError(404, "agent_run_not_found", "Agent run not found.");
      if (current.status !== "running" || current.dispatchStatus !== "dispatching") return structuredClone(current);
      const event = { event: "dispatch", id: runId, status };
      await this.writeLedger(project, event);
      const dispatched = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, dispatched);
      return structuredClone(dispatched);
    });
  }

  /**
   * The verdict a run leaves behind, read from the workspace rather than from
   * the container.
   *
   * `delivery-receipt.json` is written by exactly one caller — the run-side
   * gate, and only when it accepts — and names every delivered file with its
   * sha256. That makes it the one thing a control plane can trust after the
   * runtime is gone: the files it names can be checked against the digests it
   * carries, so "these are the artifacts that were graded" is provable rather
   * than assumed.
   *
   * @param {Record<string, any>} project @param {Record<string, any>} run
   * @returns {Promise<Record<string, any>|null>}
   */

  async finishFromDurableRecord(project, run) {
    if (run.nativeTurn) run = (await this.list(project)).find((item) => item.id === run.id) ?? run;
    // Reads no tool result, and that is the rule rather than a gap: no tool
    // failure decides a run (`terminalFromMessages`), so what the transcript
    // would add here is the notices `uncorrectedToolFailures` writes, which a
    // runtime that is gone cannot be asked for. The verdict is the same one the
    // live path reaches from the same files, receipt and answer.
    const turn = this.progressTrackers.get(run.id)?.rootTurn;
    if (turn?.endKind === "completed" && turn.rawCall) {
      return this.finishInternal(project, run.id, { status: "failed", errorCode: "runtime_session_error", errorSubCode: "unexecuted_tool_call", artifacts: [] });
    }
    const receipt = await readDeliveryReceipt(project, run);
    // What exists decides, and what exists is read from the host copy of the
    // workspace — the one thing that outlives the container.
    //
    // The receipt is our own record of what was graded: it labels a delivery
    // and never decides whether there is one (the owner's ruling of 2026-10-04,
    // which restates 2026-09-17: a verdict never withholds a delivery). This
    // path used to end every run it reached without a matching receipt as
    // `failed` with `artifacts: []`, and an answer-line turn never has one, so
    // a conversation whose container stopped right after its answer was
    // recorded as a stopped runtime. It also used to fail a run for a
    // completion tool that answered `ok:false`; the live path stopped doing
    // that on 2026-09-20 and nothing writes that field any more.
    const started = Date.parse(String(run.startedAt ?? ""));
    const since = Number.isFinite(started) ? started : null;
    if (!receipt) {
      // Nothing graded: either the runtime really did stop before it delivered,
      // or it delivered and was never asked for a verdict. Whatever the
      // projection saw of the run travels with the outcome, because a run that
      // died mid-flight is exactly when its last recorded state is worth having.
      const projection = await readRunStateProjection(project, project.workspaceDir, run);
      // Deduplicated against what the run already admitted while it was alive.
      // `publishRunProjection` puts these same lines on the ledger as they
      // appear, so re-adding the whole set here reported every admission twice
      // for a run the monitor had been watching, and not at all for one that
      // died before its first poll. The set is the same one that path keeps.
      const admitted = this.projectionAdmissions.get(run.id) ?? new Set();
      const notices = projection.state === "read"
        ? runSideNotices(projection.projection ?? {}).filter((notice) => !admitted.has(notice.text))
        : [];
      // Two situations end here and they are not the same one. A run cut off
      // mid-flight lost its work; a run that wrote every file its contract asks
      // for and never submitted any of them for grading produced a complete
      // package and stopped short of asking for a verdict. Both leave a gone
      // container and no receipt, and reported under one code the second reads
      // as infrastructure trouble and its actual cause is invisible — which is
      // what run 7 looked like: seven deliverable files on disk, the plan item
      // still `planned`, `attempts: 0`, and a ledger entry saying the runtime
      // stopped. Both are said as labels now; neither decides the outcome.
      //
      // Decided from the record, never from a guess: the projection has to say
      // a deliverable was planned and never attempted, and the files it names
      // have to actually be there.
      const unsubmitted = await unsubmittedDeliverables(project, projection);
      // A third is a run that submitted its package again and again and was
      // rejected every time. Its items are `submitted` with a positive attempt
      // count, so `unsubmittedDeliverables` does not see them. The live path
      // says this already; the durable path has to say the same thing about the
      // same fact.
      const rejected = projection.state === "read" && Array.isArray(projection.projection?.plan?.items)
        ? projection.projection.plan.items.filter((item) => item?.status !== "accepted" && Number(item?.attempts ?? 0) > 0)
        : [];
      // Before the terminal state, not after: a settled run closes its own
      // stream (`runIsSettled` in the browser's `useRunStream`), so a frame
      // published after `finishInternal` reaches nobody who was watching.
      if (projection.state === "read") this.publishDeliverables(project, run, projection.projection ?? {}, null);
      const labels = [
        ...(projection.state === "unattributed" ? [unattributedNotice()] : []),
        ...unsubmitted.map((entry) => {
          const sentence = `交付物「${entry.id}」的文件已经写好（${entry.files} 个），但从未提交校验，因此没有通过质量门。`;
          return runNotice("run_deliverable_never_submitted", sentence, { detail: sentence });
        }),
        ...(unsubmitted.length ? [] : rejected.map((entry) => {
          const sentence = `交付物「${entry.id}」提交了 ${Number(entry.attempts ?? 0)} 次，每次都被契约校验拒绝，因此产物未经质量门。`;
          return runNotice("run_deliverable_rejected_every_time", sentence, { detail: sentence });
        })),
        ...notices,
      ];
      // Files on disk are a delivery, marked: the runtime stopping is why they
      // were not graded, not a reason to say the run produced nothing.
      //
      // Unless the run's turn was still going when the runtime went. Then the
      // files are what a run that never finished had written so far, and
      // calling that a success is the defect (BixBench bix-6, 2026-10-29: a
      // tool process took the container's memory cgroup and the kernel with
      // it at minute 12, 68 calls in; the run read `succeeded/degraded` and its
      // last text was a minute-2 progress sentence). Such a run falls through to
      // the stop verdicts below and keeps its files the way every run that does
      // not succeed does (`finishInternal`: the written deliverables as
      // unverified, an ordinary conversation's changed files as its outputs).
      const excluded = foreignDeliverableIds(run, await this.list(project));
      const written = this.turnOpenAtStop(run) ? [] : await writtenDeliverableFiles(project, since, null, excluded).catch(() => []);
      if (written.length > 0) {
        return this.finishInternal(project, run.id, {
          status: "succeeded",
          errorCode: null,
          artifacts: written,
          verification: "unverified",
          qualityNotices: [runtimeStoppedUnverifiedNotice(), ...labels].slice(0, 20),
        });
      }
      // No files. If the turn's own end and answer are already in the control
      // plane's hands, the runtime stopping is not what happened to it: with no
      // deliverable owed it is an answered turn whose checks did not run, and
      // with one owed it is a turn that finished without writing it.
      if (this.turnFinishedBeforeStop(run)) {
        if (!(await this.deliverableOwed(run, projection))) {
          return this.finishInternal(project, run.id, {
            status: "succeeded",
            errorCode: null,
            artifacts: [],
            verification: "unchecked",
            answered: true,
            qualityNotices: [stoppedAfterAnswerNotice(), ...labels].slice(0, 20),
          });
        }
        return this.finishInternal(project, run.id, {
          status: "failed",
          errorCode: "specialist_required_output_missing",
          artifacts: [],
          qualityNotices: labels.slice(0, 20),
        });
      }
      // No finished answer on record, and either nothing on disk or a turn the
      // runtime cut off: the turn had not finished. When the user stopped the
      // runtime it ran in, that stop is what ended it (`noteRuntimeStop`);
      // otherwise the runtime stopping is the truthful reason.
      const stoppedAt = this.runtimeStopRequests.get(run.id);
      if (stoppedAt !== undefined && this.now().getTime() - stoppedAt <= this.stopRequestWindowMs) {
        return this.finishInternal(project, run.id, {
          status: "canceled",
          errorCode: "runtime_canceled",
          artifacts: [],
          canceledBy: "user",
          qualityNotices: labels.slice(0, 20),
        });
      }
      return this.finishInternal(project, run.id, {
        status: "failed",
        errorCode: "runtime_stopped",
        artifacts: [],
        qualityNotices: labels.slice(0, 20),
      });
    }
    const verifiedReceipt = await verifiedReceiptArtifacts(project, receipt);
    const { artifacts, mismatched } = verifiedReceipt;
    if (mismatched.length) {
      // A file that does not match the digest it was graded under is not the
      // file that was graded — and it is still the file the run produced.
      // Changed bytes and a broken delivery are not the same thing; refusing
      // was this path's answer, `artifacts: []` on a package the gate had
      // accepted, and the receipt's whole value is the label it puts on what
      // ships. So the files as they are on disk now are what ships, marked
      // unverified, with the receipt's account of which ones moved.
      //
      // No amendment on this path, unlike the live one. This runs when the
      // container is gone, so the gate cannot be re-run over the bytes on disk
      // and nothing has judged them — which is precisely the case the label
      // exists for.
      //
      // Files that moved under a revision the server authorized say so: the
      // run ended with its revision not accepted, and the accepted version
      // stays preserved in the control plane.
      const drift = await revisionDrift(project, verifiedReceipt);
      const labels = drift.explained
        ? [revisionNotAcceptedNotice(verifiedReceipt, drift.revising)]
        : receiptMismatchNotices(verifiedReceipt, {
          text: "and the runtime is gone so no gate can judge the current bytes; the file is delivered as it is now",
          detail: "运行已经结束，改动后的内容无法再核验，交付的是改动后的版本。",
        });
      const current = receiptFilesNow(verifiedReceipt);
      const unfinished = await readRunStateProjection(project, project.workspaceDir, run);
      if (unfinished.state === "read") this.publishDeliverables(project, run, unfinished.projection ?? {}, null);
      if (current.length > 0) {
        return this.finishInternal(project, run.id, {
          status: "succeeded",
          errorCode: null,
          artifacts: current,
          verification: "unverified",
          qualityNotices: [...labels, runtimeStoppedUnverifiedNotice()].slice(0, 20),
        });
      }
      // Every file the receipt names is gone: nothing on disk.
      return this.finishInternal(project, run.id, {
        status: "failed",
        errorCode: "specialist_required_output_missing",
        artifacts: [],
        qualityNotices: labels,
      });
    }
    const delivered = await readRunStateProjection(project, project.workspaceDir, run);
    this.publishDeliverables(project, run, delivered.state === "read" ? delivered.projection ?? {} : {}, receipt);

    return this.finishInternal(project, run.id, {
      status: "succeeded",
      errorCode: null,
      artifacts,
      qualityNotices: [
        ...receiptNotices(receipt.entries, delivered.state === "read" ? delivered.projection ?? null : null),
        // The plan, not just the receipt. A receipt can only speak for what it
        // holds an entry for, so on its own it cannot report an absence.
        ...droppedDeliverableNotices(delivered, receipt),
      ].slice(0, 20),
    });
  }

  /**
   * Whether a run's own turn is known to have ended with its answer, from what
   * the control plane held when the runtime went away.
   *
   * The conversation lives only inside the container, so a run whose container
   * stopped after its turn finished could not be read and was called stopped —
   * for an answer-line turn, which never has a receipt, always. The event pump
   * had already carried the answer past the control plane, though, and what it
   * keeps is the two facts that decide this: the root session's last assistant
   * message had text, and its turn ended `completed`.
   * @param {Record<string, any>} run @returns {boolean}
   */
  turnFinishedBeforeStop(run) {
    const turn = this.progressTrackers.get(run.id)?.rootTurn;
    return Boolean(turn) && turn.endKind === "completed" && turn.replied === true;
  }

  /**
   * Whether the run's own latest turn was still going when its runtime went
   * away: the kernel's event stream carried the turn's activity (a step, a
   * message, a tool call) and nothing after it said the turn ended.
   *
   * The signal is the kernel's `turn/end` event, the same record the session
   * page shows as `turnEnd` / `turns[].end` (bix-6's capture reads `end: null`
   * for its one turn). It is the stream's last word on the root session, kept by
   * `noteRunEvent`, and it is read here by three states that do not overlap:
   * `endKind === null` is a turn open, a string is a turn that ended (in
   * whatever way), and no record at all is not known. Only the first is a runtime
   * that died inside a turn; a turn that ended is left to its own verdict
   * (`turnFinishedBeforeStop`, or the files it wrote) and a run the stream never
   * spoke of — a control plane restarted since, whose replayed events say nothing
   * about how a turn ended — is not called anything the record cannot show.
   *
   * It cannot read a finished turn as open unless the end event never reached
   * this process: a turn's end is its last event, a later `turn/start` or tool
   * call is what reopens the record, and the monitor (which reads the same
   * `turn/end` from the session history every poll and finishes the run on it)
   * has normally closed the run before a runtime can die after a turn. The one
   * window is a runtime that dies in the instants between emitting its end and the
   * pump delivering it, and its cost is bounded: the run reads `failed` with
   * its files kept, not lost.
   * @param {Record<string, any>} run @returns {boolean}
   */
  turnOpenAtStop(run) {
    const turn = this.progressTrackers.get(run.id)?.rootTurn;
    return Boolean(turn) && turn.endKind === null;
  }

  /**
   * Whether the run owed files rather than an answer: a turn that planned,
   * delegated or submitted a deliverable, and a run bound to a capability whose
   * contract is files. A reply is not what either was to deliver.
   * @param {Record<string, any>} run @param {{ state: string, projection?: Record<string, any> }} projection
   * @returns {Promise<boolean>}
   */
  async deliverableOwed(run, projection) {
    if (nativeTurnStartedDelivery(run)) return true;
    if (projection.state === "read" && Array.isArray(projection.projection?.plan?.items) && projection.projection.plan.items.length > 0) return true;
    if (!run.effectiveAgentId) return false;
    const agent = (await this.agentRegistry.catch(() => null))?.get?.(run.effectiveAgentId);
    return !agent || agent.completionChecks?.includes("requiredOutputsExist") === true;
  }

  /**
   * What the record keeps about a run's plan once it ends.
   *
   * The plan is read the way a live run's is — the plan index's own states,
   * `accepted` gated on a witnessed acceptance or a verified receipt — because
   * the stricter terminal reading rebuilds every item from the parent's own
   * tool calls, and a delegated item's submissions are never among them: it
   * would record 0 attempts for an item a child submitted twice. The outcome
   * then decides what each item became (`runDeliverables`).
   *
   * @param {any} project @param {string} runId
   * @param {{ status: string, artifacts: string[], unverifiedArtifacts: string[] }} normalized
   */
  async finalRunFacts(project, runId, normalized) {
    const run = (await this.list(project)).find((item) => item.id === runId);
    if (!run || run.status !== "running") return null;
    const read = await readRunStateProjection(project, project.workspaceDir, run);
    const projection = read.state === "read" ? read.projection ?? null : null;
    const receipt = await readDeliveryReceipt(project, run).catch(() => null);
    const deliverables = runDeliverables(projection, receipt, {
      status: normalized.status,
      artifacts: normalized.artifacts,
      unverifiedArtifacts: normalized.unverifiedArtifacts,
    });
    const matrices = [...normalized.artifacts, ...normalized.unverifiedArtifacts]
      .filter((file) => file.endsWith("clinical-evidence-matrix.json"));
    const claims = matrices.length ? await matrixClaimSummary(project, matrices, null) : null;
    const tracker = this.progressTracker(runId);
    tracker.project ??= project;
    tracker.startedAt ??= run.startedAt;
    if (projection) tracker.projection = projection;
    if (claims?.total) tracker.matrix = { ...claims, at: this.now().getTime() };
    const composed = this.composeProgress(tracker, run, deliverables);
    // A run that has ended has no child still working: the last observation
    // before a cancel said `running`, and the finished record kept saying it.
    const closed = normalized.status === "succeeded" ? "done" : "failed";
    const progress = composed && Array.isArray(composed.children)
      ? { ...composed, children: composed.children.map((/** @type {any} */ child) => (child?.state === "running" || child?.state === "idle" ? { ...child, state: closed } : child)) }
      : composed;
    return {
      deliverables,
      claimSummary: claims?.total ? { total: claims.total, verified: claims.verified, unverified: claims.unverified } : null,
      // A snapshot only of what was observed: a run this process never
      // watched (finished from the durable record after a restart) keeps the
      // last one its ledger holds rather than a picture of zero calls.
      snapshot: tracker.sessions.size > 0 ? withoutDeliverables(progress) : null,
      progress,
      tracker,
    };
  }

  /**
   * The reviewer's notices for a run that is finishing, bounded in time: the
   * funnel every terminal path goes through must not wait on a slow query, and
   * a review ledger that cannot be read costs the notices, never the verdict.
   * @param {Record<string, any>} project @param {string} runId @returns {Promise<any[]>}
   */
  async #reviewNoticesFor(project, runId) {
    if (!this.reviewNotices) return [];
    try {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      const notices = await Promise.race([
        this.reviewNotices(project, runId),
        new Promise((resolve) => { timer = setTimeout(() => resolve([]), 2_000); }),
      ]).finally(() => clearTimeout(timer));
      return Array.isArray(notices) ? notices : [];
    } catch {
      return [];
    }
  }

  /** One notice per optional part this project's runtime started without. @param {Record<string, any>} project @returns {any[]} */
  #degradedStartNotices(project) {
    /** @type {Record<string, string>} */
    const words = { "personal-skills": "你的个人技能这次没能挂进运行环境，这次对话在没有它们的情况下运行。" };
    try {
      return (this.runtimeStartDegraded?.(project) ?? []).map((item) => {
        const detail = words[item.feature] ?? "运行环境缺少一项可选功能，这次对话在没有它的情况下运行。";
        return runNotice("runtime_start_degraded", `Runtime started without ${item.feature}${item.code ? ` (${item.code})` : ""}.`, { detail });
      });
    } catch {
      return [];
    }
  }

  async finishInternal(project, rawRunId, terminal) {
    return (await this.finishWithOutcome(project, rawRunId, terminal)).run;
  }

  /**
   * The one finishing function (C-03): `finishInternal`, also saying whether this call wrote the terminal event (`transitioned`) or
   * found the run already over. `terminal.durationCapMs` bounds the recorded duration (a superseded placeholder's); `hooksBehind`
   * runs the finished hooks behind the caller instead of awaiting them (a dispatch taking a session over must not wait for them).
   * @param {any} project @param {string} rawRunId @param {Record<string, any>} terminal
   * @returns {Promise<{ run: Record<string, any>, transitioned: boolean }>}
   */
  async finishWithOutcome(project, rawRunId, terminal) {
    const runId = safeId(rawRunId, "agent run id");
    if (!terminalStatuses.has(terminal.status)) throw new Error("Invalid internal terminal status.");
    const normalized = {
      status: terminal.status,
      errorCode: sanitizeErrorCode(terminal.errorCode),
      // The kernel's own finer reason, when it gave one. Kept beside the code
      // rather than folded into it: `runtime_session_error` is a stable string
      // other things key on, and a context overflow is a different remedy from
      // a session fault -- which the ledger could not distinguish at all.
      ...(sanitizeErrorCode(terminal.errorSubCode) ? { errorSubCode: sanitizeErrorCode(terminal.errorSubCode) } : {}),
      // Recorded for a run that ended on its own, finished or not: a capability
      // whose only path needed the source (MR with OpenGWAS-only inputs) ends
      // with nothing to hand over, and the source it left out is exactly what the
      // researcher can fix. Not for one that was stopped — a cancel says nothing
      // about the sources it never got to.
      ...((terminal.status === "succeeded" || terminal.status === "failed") && normalizeConnectorNeeds(terminal.connectorNeeds).length
        ? { connectorNeeds: normalizeConnectorNeeds(terminal.connectorNeeds) } : {}),
      artifacts: normalizeArtifacts(terminal.artifacts),
      /** Files the run wrote that no gate accepted. Empty is "none"; the field
       *  is always present so a reader never has to treat absent as unknown. */
      unverifiedArtifacts: normalizeArtifacts(terminal.unverifiedArtifacts),
      ...(terminal.presentedFiles?.length ? { presentedFiles: normalizeArtifacts(terminal.presentedFiles) } : {}),
      ...(terminal.outputFiles?.length ? { outputFiles: normalizeArtifacts(terminal.outputFiles) } : {}),
      verification: normalizeVerification(terminal.verification),
      qualityNotices: normalizeQualityNotices([...(await this.#reviewNoticesFor(project, runId)), ...this.#degradedStartNotices(project), ...(terminal.qualityNotices ?? [])]),
      ...(terminal.status === "canceled" && (terminal.canceledBy === "user" || terminal.canceledBy === "platform")
        ? { canceledBy: terminal.canceledBy } : {}),
    };
    // A cancel that names nobody — the monitor reading a turn the kernel aborted — is the user's if the user's stop
    // was recorded for this run a moment ago. What names itself (the platform shutting a runtime) stays as named.
    const askedAt = this.stopRequests.get(runId);
    this.stopRequests.delete(runId);
    this.runtimeStopRequests.delete(runId);
    if (normalized.status === "canceled" && !("canceledBy" in normalized) && askedAt !== undefined
      && this.now().getTime() - askedAt <= this.stopRequestWindowMs) {
      /** @type {any} */ (normalized).canceledBy = "user";
    }

    // Delivery is a label, not a switch.
    //
    // This is the one funnel every terminal path in this file goes through, and
    // it is deliberately here rather than at the fifteen call sites that build
    // a `terminal`: a refusal branch added next month gets this for free, and
    // the alternative — remembering, at each of fifteen sites, that a verdict is
    // not a reason to hide the work — is the arrangement that produced the
    // number below.
    //
    // In production over 179 finished runs, 28 ended gate-refused with
    // `artifacts: []` at p90 58 minutes. The most recent was a complete
    // nine-file clinical package. Every one of those files was on disk, in the
    // workspace, at the moment the ledger recorded that the run had produced
    // nothing — and the browser rendered 「暂无交付物。」 over the top of them.
    // From the researcher's side that is indistinguishable from an hour of work
    // being deleted, which is exactly what they reported it as.
    //
    // A separate field, not `artifacts`.
    //
    // `artifacts` means "the gate accepted these", and two modules rely on
    // exactly that: `learningRuntime` and `sourceUnderstandingRuntime` read a bounded run's
    // output out of it. Widening it would have made an ungraded file readable
    // as a verified result, so the fix would have bought the researcher their
    // files at the price of the guarantee that makes those files worth having.
    //
    // So the verdict is untouched, `artifacts` keeps its meaning, and what the
    // run wrote is stated as its own fact for the surfaces that show a person
    // their work. A run that genuinely wrote nothing still reports nothing,
    // because this reads the workspace instead of asserting.
    if (normalized.status !== "succeeded" && normalized.artifacts.length === 0) {
      // Only what this run wrote. Unfiltered, the metformin run cancelled on
      // 2026-09-19 two minutes in "recovered" 34 files an aspirin run had
      // written two days earlier in the same workspace, and its claim summary
      // counted their 284 claims.
      const runs = await this.list(project).catch(() => []);
      const current = runs.find((item) => item.id === runId);
      const started = Date.parse(current?.startedAt ?? "");
      const excluded = current ? foreignDeliverableIds(current, runs) : new Set();
      const recovered = await writtenDeliverableFiles(project, Number.isFinite(started) ? started : null, null, excluded).catch(() => []);
      // A capability's declared outputs at the workspace root, the layout its required-file check also accepts: a run stopped with its
      // report written there kept nothing on the record before (2026-12-12 review). Only what this run wrote, by the same second of
      // slack the freshness rule allows.
      if (current?.effectiveAgentId && Number.isFinite(started)) {
        try {
          const declared = (await this.agentRegistry)?.get?.(current.effectiveAgentId)?.outputs;
          const names = Array.isArray(declared) ? declared.map((/** @type {any} */ output) => String(output?.path ?? "")).filter(Boolean) : [];
          for (const file of await fileSizes(project, names)) {
            if (file.mtimeMs + 1_000 >= started && !recovered.includes(file.path)) recovered.push(file.path);
          }
        } catch { /* isolated: the deliverable directories above are still recovered */ }
      }
      if (recovered.length > 0) {
        normalized.unverifiedArtifacts = normalizeArtifacts(recovered);
        const notice = (normalized.status === "canceled" ? "运行已取消。" : "") + UNVERIFIED_DELIVERY_NOTICE;
        normalized.qualityNotices = normalizeQualityNotices([
          ...normalized.qualityNotices,
          runNotice("run_unverified_delivery", notice, { detail: notice }),
        ]);
      }
    }
    // An ordinary conversation's files on every path that did not read them off the transcript and the workspace itself: the
    // runtime gone and the record read from the host copy, a stop, a failure. It is one fact — what changed in the workspace
    // while the run was going (`runWorkspaceChanges.mjs`) — and a run that is stopped halfway keeps what it had written, as a
    // run that failed does (principle 19). On a run that did not succeed they are the unchecked files, not the accepted ones;
    // nothing is said to the reader about it beyond the run's own reason.
    if (terminal.ordinaryChecked !== true && normalized.artifacts.length === 0) {
      try {
        const current = (await this.list(project).catch(() => [])).find((item) => item.id === runId);
        if (current) {
          const endTime = terminal.finishedAt ? Date.parse(String(terminal.finishedAt)) : this.now().getTime();
          const found = await ordinaryConversationOutputs({
            project, run: current, registry: await this.agentRegistry.catch(() => null), assistants: [],
            runtimeWorkspaceRoot: project.workspaceDir, endTime: Number.isFinite(endTime) ? endTime : this.now().getTime(),
            answered: terminal.answered === true,
            excludedDeliverableIds: foreignDeliverableIds(current, await this.list(project)),
          });
          if (found.files.length > 0) {
            const key = normalized.status === "succeeded" ? "artifacts" : "unverifiedArtifacts";
            normalized[key] = normalizeArtifacts([...new Set([...normalized[key], ...found.files])].slice(0, maxArtifacts));
            /** @type {any} */ (normalized).outputFiles = normalizeArtifacts(found.files);
            if (found.notices.length) normalized.qualityNotices = normalizeQualityNotices([...normalized.qualityNotices, ...found.notices]);
          }
        }
      } catch { /* isolated: the files stay in the workspace; the record just does not list the ones only the workspace saw */ }
    }
    if (normalized.artifacts.length || normalized.unverifiedArtifacts.length) {
      const runs = await this.list(project);
      const current = runs.find((item) => item.id === runId);
      if (current?.effectiveAgentId && !terminal.answered && !terminal.otherCapabilityDelivered) {
        const registry = await Promise.resolve(this.agentRegistry).catch(() => null);
        const agent = registry?.get?.(current.effectiveAgentId, { products: deliveryProducts(current) });
        const copies = await outputCopies(project, current, agent, [...normalized.artifacts, ...normalized.unverifiedArtifacts]);
        if (copies.length) {
          const aliases = new Set(copies.map(copy => copy.file));
          normalized.artifacts = normalized.artifacts.filter(file => !aliases.has(file));
          normalized.unverifiedArtifacts = normalized.unverifiedArtifacts.filter(file => !aliases.has(file));
          for (const key of ["outputFiles", "presentedFiles"]) {
            if (normalized[key]) normalized[key] = normalized[key].filter(file => !aliases.has(file));
          }
          const text = `已按交付记录列出文件，同名副本仍保留在项目中（${copies.length} 个）。`;
          normalized.qualityNotices = normalizeQualityNotices([...normalized.qualityNotices, runNotice("run_output_copies", text)]);
        }
      }
      // Recheck the delivered bytes after all repairs. On recovery notes still work.
      if (current && normalized.status === "succeeded" && !terminal.answered && !isOrdinaryRun(current, this.loadedAgentRegistry)) {
        const audit = await deliveryRevisionNotices(project, [...normalized.artifacts, ...normalized.unverifiedArtifacts], terminal.revisionEdits ?? [])
          .catch(() => ({ notices: [], unchecked: true }));
        if (audit.notices.length) normalized.verification = "unverified";
        if (audit.unchecked) {
          normalized.verification ??= "unchecked";
          audit.notices.push(runNotice("run_revision_unchecked", "部分文件未完成修订核对"));
        }
        if (audit.notices.length) {
          const held = normalized.qualityNotices;
          normalized.qualityNotices = normalizeQualityNotices([...held.filter(n => n.severity !== "advice"), ...audit.notices,
            ...held.filter(n => n.severity === "advice")]);
        }
      }
      const end = terminal.finishedAt ?? this.now().toISOString();
      if (current && overlappingRuns({ ...current, finishedAt: end }, runs).length) {
        const text = "同一项目中有其他任务与本次运行同时进行。未明确记录归属的文件可能混入或遗漏，请核对项目文件及来源。";
        normalized.qualityNotices = normalizeQualityNotices([runNotice("run_concurrent_attribution_uncertain", text, { detail: text }),
          ...normalized.qualityNotices]);
      }
    }
    // A run that was stopped hands over its main document. It kept its files above; this says which of them is the
    // document, so a reader of the record is not left to tell a report from the scripts and the pieces it was built from
    // (`terminalPresentation.mjs`). The status stays what it is — a cancel stays a cancel, a runtime that died stays
    // `runtime_stopped` — and a caller that already named what was presented is not second-guessed.
    if (stoppedWithoutHandOver(normalized) && !normalized.presentedFiles?.length) {
      try {
        const picked = pickMainDocuments(await fileSizes(project, [...normalized.artifacts, ...normalized.unverifiedArtifacts, ...(normalized.outputFiles ?? [])]));
        if (picked.length > 0) normalized.presentedFiles = normalizeArtifacts(picked);
      } catch { /* isolated: the files stay in the record's lists; only the choice among them is not recorded */ }
    }
    // Decide the run's research outcome and final terminal status ONCE before
    // anything is announced to the browser (`finalRunFacts` / `publishProgress`),
    // written to the ledger, or turned into an inbox notice. Isolated: a run
    // whose files cannot be read is still a finished run.
    const research = await this.#researchFacts(project, runId, normalized, terminal).catch((error) => {
      noteIsolatedFailure("evimed_run_research_outcome_failures_total", error);
      return null;
    });
    if (research) {
      normalized.status = research.status;
      normalized.errorCode = sanitizeErrorCode(research.errorCode);
      const subCode = sanitizeErrorCode(research.errorSubCode);
      if (subCode) /** @type {any} */ (normalized).errorSubCode = subCode;
    }
    // The plan as the run ends it, what its claims came to, and its last
    // progress picture — computed from the one decided terminal status and
    // published ahead of the terminal ledger write, because a watching tab
    // closes its stream on the terminal `run/state` and a frame sent after that
    // reaches nobody. Best effort: a record the run cannot be described in is
    // still a finished run.
    const facts = await this.finalRunFacts(project, runId, normalized).catch(() => null);
    if (facts?.tracker && facts.progress) this.publishProgress(project, runId, facts.tracker, facts.progress, { force: true });
    const outcome = await withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const runs = foldEvents(events, prefix?.runs);
      const current = runs.get(runId);
      if (!current) throw new HttpError(404, "agent_run_not_found", "Agent run not found.");
      if (current.status !== "running") return { run: current, transitioned: false };
      const finishedAt = current.nativeTurn && terminal.finishedAt
        ? storedTimestamp(terminal.finishedAt, "finishedAt") : this.now().toISOString();
      const elapsedMs = Math.max(0, Date.parse(finishedAt) - Date.parse(current.startedAt));
      const durationMs = Number.isSafeInteger(terminal.durationCapMs) && terminal.durationCapMs >= 0 ? Math.min(elapsedMs, terminal.durationCapMs) : elapsedMs;
      const event = {
        event: "finished",
        id: runId,
        ...normalized,
        finishedAt,
        durationMs,
        ...(facts?.deliverables?.length ? { deliverables: facts.deliverables } : {}),
        ...(facts?.claimSummary ? { claimSummary: facts.claimSummary } : {}),
        ...(facts?.snapshot ? { snapshot: facts.snapshot } : {}),
        ...(research?.research ? { research: research.research } : {}),
        ...(research?.first ? { firstUsefulFileAt: research.first.at, firstUsefulFile: research.first.path } : {}),
      };
      await this.writeLedger(project, event);
      countTerminalNotices(event.qualityNotices);
      const finished = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, finished);
      return { run: finished, transitioned: true };
    });
    const result = structuredClone(outcome.run);
    if (result.status !== "running") {
      this.dispatchOwners.delete(runId);
      this.clinicalRepairAttempts.delete(runId);
      this.clinicalStructuralRepairAttempts.delete(runId);
      this.clinicalRepairBaselineCursors.delete(runId);
      this.clinicalRepairSenders.delete(runId);
      this.clinicalRepairReportSizes.delete(runId);
      // The projection memories are per-run gauges, not a record: a finished
      // run's digests and admissions would otherwise be held for the life of
      // the process.
      this.projectionDigests.delete(runId);
      this.deliverableDigests.delete(runId);
      this.projectionAdmissions.delete(runId);
      this.projectionNoticed.delete(runId);
      const kernelKey = `${project.userId}\0${project.id}\0${runId}`;
      this.kernelActivities.delete(kernelKey);
      this.childKernelHeads.delete(kernelKey);
      this.childKernelActivities.delete(kernelKey);
      // The gate has already run by the time a run reaches a terminal state,
      // so the brief has done its work; keeping it would grow with every run.
      await this.dropBrief(project, runId);
      const tracker = this.progressTrackers.get(runId);
      if (tracker?.timer) clearTimeout(tracker.timer);
      this.progressTrackers.delete(runId);
      // A question the run was waiting on is over with it: its inbox item is settled (the run's end is the answer it will get).
      if (tracker?.question) await this.#noteQuestion(project, result, tracker.question.callId, false);
    }
    if (outcome.transitioned) {
      if (this.judgeService) {
        const agent = (await this.agentRegistry.catch(() => null))?.get?.(result.effectiveAgentId);
        const pending = this.independentWork(() => reviewDeliveredRegister({
          project, run: this.withArtifactKinds(result), judgeService: this.judgeService,
          maxLines: this.registerJudgeMaxLines,
          internalProject: this.internalProject(project), internalCapability: agent?.visibility === "internal",
          onNotices: notices => this.appendQualityNotices(project, runId, notices),
        })).catch(() => {});
        this.backgroundLabels.add(pending);
        void pending.finally(() => this.backgroundLabels.delete(pending));
      }
      // A caller that must act between the terminal write and the finished hooks: `endOverdue` stops the kernel turn there (R5), so
      // the turn is not left calling the model while the hooks run, and no turn a hook starts in the session can be the one stopped.
      if (typeof terminal.beforeHooks === "function") {
        try { await terminal.beforeHooks(result); } catch { /* the terminal row stands, and the hooks still run */ }
      }
      const hooks = async () => {
        try {
          // The terminal row is already written: a hook that does not answer delays this caller, never the run's end. Bounded, so the
          // monitor or the cancel that is waiting on it is not held for ever (liveness).
          await withDeadline(() => this.onRunFinished(project, this.withArtifactKinds(result)), RUN_FINISHED_HOOK_DEADLINE_MS, "run_finished_hook_deadline");
        } catch (error) {
          try {
            await this.onRunFinishedError(error, project, result);
          } catch { /* terminal ledger state must remain authoritative */ }
        }
      };
      if (terminal.hooksBehind === true) {
        const pending = hooks();
        this.backgroundLabels.add(pending);
        void pending.finally(() => this.backgroundLabels.delete(pending));
      } else {
        await hooks();
      }
    }
    return { run: result, transitioned: outcome.transitioned };
  }

  /**
   * The research outcome of a run about to be finished, its one decided terminal status, and its first useful file (`runResearchOutcome.mjs`).
   *
   * Read from what is on disk at the end, in the same funnel every terminal path passes: a stop, a failure and a success alike, so
   * a run that timed out with half its package written says so as `partial`, and one that wrote nothing says `none`. The engine
   * state comes from the caller when it already read the records (`requiredSpecialistArtifacts`), and otherwise from the
   * capability's declared `work` records among the run's own files (or fresh on disk for this run).
   * @param {any} project @param {string} runId @param {Record<string, any>} normalized @param {Record<string, any>} terminal
   * @returns {Promise<{
   *   status: 'succeeded' | 'failed' | 'canceled',
   *   errorCode: string | null,
   *   errorSubCode: string | null,
   *   research: import('./runResearchOutcome.mjs').ResearchOutcome | null,
   *   first: { path: string, at: string } | null,
   * } | null>}
   */
  async #researchFacts(project, runId, normalized, terminal) {
    const runs = await this.list(project);
    const current = runs.find((item) => item.id === runId);
    if (!current || current.status !== "running") return null;
    const registry = await Promise.resolve(this.agentRegistry).catch(() => null);
    const plannedDeliverables = Array.isArray(current.deliverables) && current.deliverables.length > 0
      ? current.deliverables
      : (Array.isArray(current.nativeWorkflow?.plan?.items) ? current.nativeWorkflow.plan.items : []);
    const described = this.withArtifactKinds(
      { ...current, ...normalized, ...(plannedDeliverables.length ? { deliverables: plannedDeliverables } : {}) },
      registry,
    );
    const kinds = /** @type {Record<string, string>} */ (described.artifactKinds ?? {});
    const roles = /** @type {Record<string, string>} */ (described.artifactRoles ?? {});
    const handed = new Set([...(normalized.presentedFiles ?? []), ...(normalized.outputFiles ?? [])]);
    // Useful: a file the run handed over or named as its output, or a deliverable of its contract that is not its own work record.
    const useful = (/** @type {string} */ file) => handed.has(file) || (kinds[file] === "deliverable" && roles[file] !== "work");
    const paths = [...new Set([...normalized.artifacts, ...normalized.unverifiedArtifacts, ...(normalized.outputFiles ?? []), ...(normalized.presentedFiles ?? [])])];
    const files = await fileSizes(project, paths);
    const startedMs = Date.parse(current.startedAt);
    const endMs = current.nativeTurn && terminal.finishedAt ? Date.parse(String(terminal.finishedAt)) : this.now().getTime();
    const presentedAt = new Map(Object.entries(terminal.presentedAt && typeof terminal.presentedAt === "object" ? terminal.presentedAt : {})
      .filter(([, ms]) => Number.isFinite(ms)).map(([file, ms]) => [file, Number(ms)]));
    const first = firstUsefulFile({ files, useful, presentedAt, startedMs, endMs });
    const usefulFiles = files.filter((file) => file.size > 0 && useful(file.path)).length;
    const answered = terminal.answered === true;
    const otherCapabilityDelivered = terminal.otherCapabilityDelivered === true
      || (Array.isArray(normalized.qualityNotices) && normalized.qualityNotices.some((/** @type {any} */ notice) => notice?.code === "run_other_capability_delivered"));
    let engine = terminal.engineState && typeof terminal.engineState === "object" ? terminal.engineState : null;
    const capability = current.effectiveAgentId ?? null;
    let requiresOutputs = false;
    let hasRunRecordOutput = false;
    let requiresRunRecord = false;
    /**
     * Read declared `role: work` JSON records from the run's files, plus any fresh declared run-record
     * file (`isRunRecordPath`) on disk for this run (e.g. `statistical-analysis`'s `analysis-run.json`).
     * @param {ReadonlyArray<any>} declaredOutputs
     * @returns {Promise<Map<string, string>>}
     */
    const readWorkRecordTexts = async (declaredOutputs) => {
      /** @type {Map<string, string>} */
      const texts = new Map();
      const records = declaredOutputs.filter((/** @type {any} */ output) => output?.role === "work" && String(output?.path ?? "").endsWith(".json"));
      if (records.length === 0) return texts;
      for (const file of files) {
        if (file.size > ENGINE_RECORD_MAX_BYTES || !records.some((/** @type {any} */ output) => file.path === output.path || file.path.endsWith(`/${output.path}`))) continue;
        const text = await readTextFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, file.path), "").catch(() => "");
        if (text) texts.set(file.path, text);
      }
      if (Number.isFinite(startedMs)) {
        const excluded = foreignDeliverableIds(current, runs);
        for (const row of records) {
          const relative = String(row?.path ?? "");
          if (!relative || !isRunRecordPath(relative)) continue;
          if ([...texts.keys()].some((key) => key === relative || key.endsWith(`/${relative}`))) continue;
          const candidates = [relative, ...(await deliverableCandidatePaths(project, relative, excluded).catch(() => []))];
          for (const candidate of candidates) {
            const sized = (await fileSizes(project, [candidate]).catch(() => []))[0];
            if (!sized || sized.size <= 0 || sized.size > ENGINE_RECORD_MAX_BYTES) continue;
            const fresh = current.nativeTurn
              ? sized.mtimeMs >= startedMs && (!Number.isFinite(endMs) || sized.mtimeMs <= endMs + 1)
              : sized.mtimeMs + 1_000 >= startedMs;
            if (!fresh) continue;
            const text = await readTextFileNoFollow(project.workspaceDir, path.join(project.workspaceDir, candidate), "").catch(() => "");
            if (text) {
              texts.set(candidate, text);
              break;
            }
          }
        }
      }
      return texts;
    };

    if (!answered) {
      if (otherCapabilityDelivered) {
        if (!engine) {
          const plannedCaps = [...new Set(plannedDeliverables
            .map((/** @type {any} */ item) => (typeof item?.capability === "string" ? item.capability.trim() : ""))
            .filter(Boolean))];
          const plannedOutputs = plannedCaps.flatMap((cap) => {
            const declared = registry?.get?.(cap)?.outputs;
            return Array.isArray(declared) ? declared : [];
          });
          if (plannedOutputs.length > 0) {
            const texts = await readWorkRecordTexts(plannedOutputs);
            engine = worstEngineRecord(engineRunRecords(plannedOutputs, texts));
          }
        }
      } else {
        const agent = capability ? registry?.get?.(capability, { products: deliveryProducts(current) }) : null;
        requiresOutputs = agent?.completionChecks?.includes("requiredOutputsExist") === true;
        const outputs = Array.isArray(agent?.outputs) ? agent.outputs : [];
        const records = outputs.filter((/** @type {any} */ output) => output?.role === "work" && String(output?.path ?? "").endsWith(".json"));
        hasRunRecordOutput = records.some((/** @type {any} */ row) => isRunRecordPath(row.path));
        /** @type {Map<string, string>} */
        let texts = new Map();
        if (!engine && records.length > 0) {
          texts = await readWorkRecordTexts(outputs);
          engine = worstEngineRecord(engineRunRecords(outputs, texts));
        }
        requiresRunRecord = requiresOutputs && records.some((/** @type {any} */ row) => row.required && isRunRecordPath(row.path)
          && !topicJobOmitted(capability, row.path, texts));
      }
    }

    const decision = decideRunResearchOutcome({
      status: normalized.status,
      errorCode: normalized.errorCode,
      errorSubCode: normalized.errorSubCode ?? null,
      verification: normalized.verification,
      answered,
      otherCapabilityDelivered,
      requiresOutputs,
      hasRunRecordOutput,
      requiresRunRecord,
      usefulFiles,
      engine,
    });
    return { ...decision, first };
  }

  /**
   * The wall-clock instant a run is ended at (E2-liveness-1): its stored `deadlineAt`, or for a run recorded before that field
   * existed its start plus the configured bound. Epoch milliseconds; `Infinity` for a run with no readable start.
   * @param {Record<string, any>} run
   */
  runDeadlineOf(run) {
    const stored = Date.parse(String(run?.deadlineAt ?? ""));
    if (Number.isFinite(stored)) return stored;
    const started = Date.parse(String(run?.startedAt ?? ""));
    return Number.isFinite(started) ? started + this.runDeadlineMs : Infinity;
  }

  /**
   * Ends a running run past its deadline (E2-liveness-1) once the kernel's own record had its say, for the monitor and the lifecycle
   * sweep alike: a turn that ended while nobody was looking, or a prompt that never landed (`runtime_prompt_not_seen`), is settled by
   * what the reconciliation read, with its real outcome and name, and no stop is sent for a turn that is not there. Only a run still
   * running after that is ended by the clock; a record that cannot be read is no verdict either way, and the clock decides.
   * @param {any} project @param {Record<string, any>} run
   * @returns {Promise<Record<string, any> | null>} the run as it now stands; null when it is no longer running here (finished meanwhile,
   *   or this process is closing and leaves it to the next one)
   */
  async endPastDeadline(project, run) {
    const reconciled = await this.reconcileSession(project, run.sessionId, run.id).catch(() => run);
    if (!reconciled || reconciled.status !== "running") return reconciled ?? null;
    return this.endOverdue(project, run.id, "deadline");
  }

  /**
   * Ends a running run the platform has stopped waiting for - its deadline passed, or its monitor ran out (`runtime_monitor_timeout`)
   * - and stops the kernel turn it held, so the ledger and the kernel agree that no work is going on (C-04, E2 consistency-2).
   * @param {any} project @param {string} runId @param {'deadline' | 'monitor'} cause
   */
  async endOverdue(project, runId, cause) {
    // The terminal row first (the end is named here, and no other path can name it after), then the kernel turn stopped, then the
    // finished hooks (settlement, transcript, memory: up to RUN_FINISHED_HOOK_DEADLINE_MS) behind it (R5). The stop used to wait for
    // the hooks: the turn went on calling the model for as long as they took, and a turn started in the session meanwhile - by the
    // person, or by a hook dispatching the next step into it - could be the one stopped. `stopRunTurn` reads the ledger as it is
    // right after the write, so it still stops nothing another running run of the session holds.
    const { run, transitioned } = await this.finishWithOutcome(project, runId, {
      status: "failed", errorCode: "runtime_monitor_timeout", artifacts: [],
      beforeHooks: (/** @type {Record<string, any>} */ ended) => this.stopRunTurn(project, ended), hooksBehind: true,
    });
    if (!transitioned) return run;
    if (cause === "deadline") this.lifecycle.deadlineEnded += 1;
    else this.lifecycle.monitorTimeouts += 1;
    return run;
  }

  /**
   * Stops the kernel turn of a run the platform ended, unless another run of the same session is now the one running (its turn is
   * that run's). Bounded; whether the kernel acknowledged it is counted, never awaited past the bound.
   * @param {any} project @param {Record<string, any>} run @param {{ force?: boolean }} [options] `force`: the caller knows the turn
   *   is the ended run's (a superseded placeholder, before the dispatch that took it over sends anything)
   */
  async stopRunTurn(project, run, { force = false } = {}) {
    if (!this.stopKernelTurn || !run?.sessionId) { this.lifecycle.kernelStops.skipped += 1; return; }
    if (!force) {
      const others = await this.list(project).catch(() => null);
      if (!others || others.some((item) => item.id !== run.id && item.sessionId === run.sessionId && item.status === "running")) {
        this.lifecycle.kernelStops.skipped += 1;
        return;
      }
    }
    try {
      await withDeadline(() => Promise.resolve(this.stopKernelTurn?.(project, run.sessionId)), this.kernelStopWaitMs, "kernel_stop_timeout");
      this.lifecycle.kernelStops.acknowledged += 1;
    } catch {
      this.lifecycle.kernelStops.unacknowledged += 1;
    }
  }

  /**
   * One edge of a question's wait, told once: `waiting` true when the run is first seen waiting on the person, false when the wait
   * is over (answered, or the run ended). Never throws: an inbox that cannot be written changes nothing about the run.
   * @param {any} project @param {Record<string, any>} run @param {string} callId @param {boolean} waiting
   */
  async #noteQuestion(project, run, callId, waiting) {
    if (!this.onQuestionPending) return;
    try { await this.onQuestionPending(project, run, { callId, waiting }); } catch { /* isolated: the inbox item is the only thing lost */ }
  }

  /**
   * The run an earlier dispatch with this id started, read in three states (C-06): `found`, `absent` - the ledger was read and holds
   * none - or `unknown` - it could not be read. A destructive step is taken only on `absent`.
   * @param {any} project @param {string} dispatchId
   * @returns {Promise<{ state: 'found', run: Record<string, any> } | { state: 'absent' } | { state: 'unknown', error: unknown }>}
   */
  async findByDispatchId(project, dispatchId) {
    let ledger;
    try { ledger = await this.readLedger(project); } catch (error) { return { state: "unknown", error }; }
    const runsMap = foldEvents(ledger.events, ledger.prefix?.runs);
    let matched = null;
    for (const item of runsMap.values()) {
      if (item.dispatchId === dispatchId) {
        matched = item;
        break;
      }
    }
    if (!matched) return { state: "absent" };
    let deletedSources;
    try {
      deletedSources = new Set(this.sourceDeletion ? await this.sourceDeletion.ledger.deletedIds(project) : []);
    } catch (error) {
      return { state: "unknown", error };
    }
    const ownEvents = ledger.events.filter((event) => event?.id === matched.id);
    return { state: "found", run: this.projectRun(matched, ownEvents, ledger.prefix, deletedSources) };
  }

  /**
   * Record that the user asked for a run to stop, before the stop reaches the kernel (review F4). The run is named
   * by its id (the runs page's stop) or by the session the kernel's own `session/cancel` names. Nothing that is not
   * owned by this project can be targeted. Durable intent suppresses later automatic admissions for existing
   * runs; future human requests remain independent. Kernel outcome and transient cancellation attribution are
   * separate facts, so this never declares a turn canceled before the kernel reports it.
   * @param {any} project @param {{ runId?: string | null, sessionId?: string | null }} target
   * @returns {Promise<string | null>} the run it was noted for
   */
  async noteStopRequest(project,{runId=null,sessionId=null}={}) {
    const wanted=typeof runId==='string'&&runId?runId:null;
    const session=typeof sessionId==='string'&&sessionId?sessionId:null;
    if(!wanted&&!session)return null;
    const target = wanted ? await this.getRun(project, wanted) : null;
    const scope = session ?? target?.sessionId;if(!scope)return null;
    const record = async()=>{
      const runs=await this.list(project),selected=runs.filter(run=>wanted?run.id===wanted:run.sessionId===scope);
      // Exact existing IDs make stop intent monotonic without suppressing a
      // later explicit human request or depending on wall-clock comparisons.
      await this.promptStops.record(project,scope,selected.map(run=>run.id));
      const active=selected.find(run=>run.status==='running');
      if(active)this.stopRequests.set(active.id,this.now().getTime());
      return active?.id ?? null;
    };
    let entered = false;
    try { return await this.withPromptAdmission(project,scope,()=>{entered=true;return record();}); }
    catch(error) {
      // Admission sequences an already authenticated stop; it is not its
      // authority. Preserve the monotonic local intent even if that lane fails.
      // Once recording began, never replay its database/observer failure.
      if(entered)throw error;
      return record();
    }
  }
  async promptStopRequested(project,sessionId,runId){return this.promptStops.has(project,sessionId,runId);}

  /**
   * A runtime stop the user asked for (stop or restart of their own runtime, deleting the project or the
   * account), noted on every run it holds before the container goes. The container's exit is read by
   * whichever path sees it first, and the monitor's — no transcript, no package, `runtime_stopped` — used
   * to win over the stop's own cancel, so a run the user stopped this way read as a failure the platform
   * absorbs (live check of 2026-10-05: `stop_runtime` with three calls settled, recorded `failed`,
   * waived). A stop the platform asked for is not noted: its own cancel names it, and a container that
   * dies by itself is still a failure.
   * @param {any} project @param {{ by?: 'user' | 'platform' | null }} [options]
   */
  async noteRuntimeStop(project, { by = null } = {}) {
    if (by !== "user") return;
    try {
      const at = this.now().getTime();
      for (const run of (await this.list(project)).filter((item) => item.status === "running")) this.runtimeStopRequests.set(run.id, at);
    } catch {
      // A note that cannot be written leaves the verdict the gone container gives.
    }
  }

  /** @param {any} project @param {string} rawSessionId @param {{ by?: 'user' | 'platform' | null }} [options] */
  async cancelSession(project, rawSessionId, { by = null } = {}) {
    const sessionId = safeId(rawSessionId, "research session id");
    const run = (await this.list(project)).find(
      (item) => item.sessionId === sessionId && item.status === "running",
    );
    if (!run) return null;
    return this.cancelRunRecord(project, run, { by });
  }

  /**
   * Stops one run's observation and records it cancelled (C3). Idempotent: a
   * run already over is returned as it is. The kernel side — its sessions —
   * is the caller's, because only the caller knows which it may reach.
   * @param {any} project @param {string} rawRunId @param {{ by?: 'user' | 'platform' | null }} [options]
   */
  async cancelRun(project, rawRunId, { by = null } = {}) {
    const runId = safeId(rawRunId, "agent run id");
    const run = (await this.list(project)).find((item) => item.id === runId);
    if (!run) throw new HttpError(404, "agent_run_not_found", "The run is unavailable.");
    if (run.status !== "running") return run;
    return this.cancelRunRecord(project, run, { by });
  }

  /**
   * Every child session this control plane knows a run to have: its plan's
   * deliverables, its last progress aggregate, and what the live tracker
   * observed. Candidates for the caller to act on, bounded.
   * @param {Record<string, any>} run @returns {string[]}
   */
  knownChildSessions(run) {
    const tracker = this.progressTrackers.get(run.id);
    const ids = [
      ...(Array.isArray(run.deliverables) ? run.deliverables : []).map((item) => item?.childSessionId),
      ...(Array.isArray(run.progress?.children) ? run.progress.children : []).map((child) => child?.childSessionId),
      ...(tracker ? [...tracker.children, ...tracker.kernelChildren.map((child) => child.sessionId)] : []),
    ];
    return [...new Set(ids.filter((id) => typeof id === "string" && id && id !== run.sessionId))].slice(0, 64);
  }

  /** @param {any} project @param {Record<string, any>} run @param {{ by?: 'user' | 'platform' | null }} options */
  async cancelRunRecord(project, run, { by = null }) {
    // A run still starting has no runtime to stop: its task is told to send nothing, and the record below ends it.
    this.abortDispatchTail(run.id);
    const monitor = this.monitors.get(run.id);
    monitor?.cancel();
    let finished;
    try {
      finished = await this.finishInternal(project, run.id, {
        status: "canceled",
        errorCode: "runtime_canceled",
        artifacts: [],
        ...(by ? { canceledBy: by } : {}),
      });
    } finally {
      // Cancellation is complete only after the observer has left every read
      // and storage mutation. Keep this in finally: even a failed terminal
      // ledger write must not return control while the observer can still
      // recreate paths in a project the caller is about to remove.
      await monitor?.promise?.catch(() => {});
    }
    return finished;
  }

  async reconcileSession(project, sessionId, runId = null) {
    if (this.closing) return null;
    let targetRunId = runId;
    if (!targetRunId) {
      const { events, prefix } = await this.readLedger(project);
      targetRunId = [...foldEvents(events, prefix?.runs).values()].find((candidate) => (
        candidate.sessionId === sessionId && candidate.status === "running"
      ))?.id ?? null;
    }
    if (!targetRunId) return null;
    const key = JSON.stringify([project.userId, project.id, sessionId, targetRunId]);
    const existing = this.reconciles.get(key);
    if (existing) return existing;
    if (this.closing) return null;
    const active = this.reconcileSessionOnce(project, sessionId, targetRunId).finally(() => {
      if (this.reconciles.get(key) === active) this.reconciles.delete(key);
    });
    this.reconciles.set(key, active);
    return active;
  }

  async reconcileSessionOnce(project, sessionId, runId = null) {
    const { events, prefix } = await this.readLedger(project);
    const runs = foldEvents(events, prefix?.runs);
    let run = [...runs.values()].find((item) => item.sessionId === sessionId && item.status === "running" && (!runId || item.id === runId));
    if (!run) return null;
    if (run.baselinePending === true) {
      // Started and answered before its runtime was up, and its baseline was never read: while its own task is on it, there is
      // nothing of the run's to observe; with no task left (the process restarted) nothing was ever sent - the baseline comes
      // before the prompt - and the run is over.
      const expired = this.now().getTime() >= this.startupDeadlineOf(run);
      const tail = this.dispatchTails.get(run.id);
      if (tail || this.dispatchOwners.has(run.id)) {
        if (expired) tail?.expire();
        return run;
      }
      return this.finishInternal(project, run.id, { status: "failed",
        ...(expired ? STARTUP_TIMEOUT : { errorCode: "dispatch_interrupted" }), artifacts: [] });
    }
    const baselineCursor = run.baselineCursor ?? null;
    let history;
    try {
      history = await this.readSessionHistory(project, sessionId, { wake: false });
    } catch (error) {
      if (error?.code === "runtime_not_running") {
        // A gone container is not a verdict.
        //
        // Everything this function derives came from a transcript that exists
        // only while the runtime is alive, so the end of a run — the moment
        // the kernel goes idle and the container exits — was read as the run
        // having failed. The first real end-to-end run was recorded
        // `failed / artifacts 0` with a complete, valid deliverable set on
        // disk beside the ledger entry that said there was none.
        //
        // The durable record is what decides now: the receipt the run-side
        // gate writes when it accepts a package, and the run-state projection
        // beside it. Only when neither exists is a vanished runtime still a
        // failure, and it is reported as one that says so.
        return this.finishFromDurableRecord(project, run);
      }
      return run;
    }
    if (!Array.isArray(history)) return run;
    history = runHistory(run, history);
    if (run.nativeTurn) {
      run = await this.recordNativeWorkflow(project, run, history);
      if (run.status !== "running") return run;
    }
    const ownsTurns = Boolean(run.nativeTurn) || history.some((message) => workloadInput(message) && (run.kernelRequestIds ?? []).includes(message.info?.sourceRequestId));
    if (run.dispatchId && ownsTurns && !history.some((message) => workloadInput(message) && message.info?.sourceRequestId === run.kernelRequestIds?.at(-1))) return run;
    if (run.dispatchId && run.dispatchStatus === "unknown" && !run.nativeTurn && !ownsTurns
      && this.now().getTime() - Date.parse(run.createdAt) >= this.unseenDispatchGraceMs) {
      return this.finishInternal(project, run.id, { status: "failed", errorCode: "runtime_prompt_not_seen", artifacts: [] });
    }
    const ownEnd = history.at(-1)?.info?.turnEnd;
    if (ownsTurns && !ownEnd) {
      // A native turn whose container died or restarted before writing
      // `turn/end` can never emit one. Once the live kernel reports the
      // session idle and the turn has been silent past the grace window,
      // settle it at its last observed timestamp so a dead historical turn
      // does not pin the user's runtime slot as a phantom running task.
      if (run.nativeTurn && this.hasLiveSessionStatus) {
        const lastActivityMs = lastHistoryActivityMs(run, history);
        const nowMs = this.now().getTime();
        if (lastActivityMs != null && orphanedNativeTurn({
          bornIn: run.runtimeStartupId ?? null, now: this.runtimeStartupId(project, {}), silentMs: nowMs - lastActivityMs,
        })) {
          const status = await this.readSessionStatus(project, sessionId, { wake: false }).catch(() => null);
          if (status === "idle") {
            return this.finishInternal(project, run.id, {
              status: "failed",
              errorCode: "runtime_stopped",
              artifacts: [],
              finishedAt: new Date(lastActivityMs).toISOString(),
            });
          }
        }
      }
      return run;
    }
    const excludedDeliverableIds = foreignDeliverableIds(ownEnd?.time ? { ...run, finishedAt: new Date(ownEnd.time).toISOString() } : run, await this.list(project));
    const baselineIndex = ownsTurns && !run.nativeTurn ? -1 : baselineCursor == null
      ? -1
      : history.findIndex((message) => messageId(message) === baselineCursor);
    if (baselineCursor != null && baselineIndex < 0 && !ownsTurns) return run;
    const allAssistants = history
      .slice(baselineIndex + 1)
      .filter((message) => messageId(message) && messageRole(message) === "assistant" && assistantFinished(message));
    const delegated = await readDelegatedAssistantMessages(project, allAssistants, this.readSessionHistory, sessionId);
    const delegatedAssistants = delegated.assistants;
    const allRunAssistants = [...allAssistants, ...delegatedAssistants];
    const repairBaselineCursor = this.clinicalRepairBaselineCursors.get(run.id) ?? null;
    const repairBaselineIndex = repairBaselineCursor == null
      ? baselineIndex
      : history.findIndex((message) => messageId(message) === repairBaselineCursor);
    if (repairBaselineCursor != null && repairBaselineIndex < 0) return run;
    const assistants = history
      .slice(repairBaselineIndex + 1)
      .filter((message) => messageId(message) && messageRole(message) === "assistant" && assistantFinished(message));
    if (assistants.length === 0) {
      if (ownEnd?.code) return this.finishInternal(project, run.id, {
        ...terminalFromMessages([{ info: { error: { name: ownEnd.kind, code: ownEnd.code, subCode: ownEnd.subCode } } }]),
        artifacts: [],
        ...(run.nativeTurn && ownEnd.time ? { finishedAt: new Date(ownEnd.time).toISOString() } : {}),
      });
      return run;
    }
    if (!ownEnd) {
      try {
        if (await this.readSessionStatus(project, sessionId, { wake: false }) !== "idle") return run;
      } catch { return run; }
    }
    // A steering input can be the final message in a turn. The end belongs to
    // the turn, irrespective of the role of the message carrying it.
    const terminal = terminalFromMessages(ownEnd?.code
      ? [{ info: { error: { name: ownEnd.kind, code: ownEnd.code, subCode: ownEnd.subCode } } }, ...assistants]
      : assistants);
    if (terminal.status === "succeeded" && endsWithRawToolCall(assistants.at(-1))) {
      terminal.status = "failed";
      terminal.errorCode = "runtime_session_error";
      terminal.errorSubCode = "unexecuted_tool_call";
    }
    // The sources this run went without — including those a delegated child
    // met — kept on the record so the conversation can offer the researcher a
    // form for them.
    const connectorNeeds = connectorNeedsFromMessages(allRunAssistants);
    if (connectorNeeds.length > 0) terminal.connectorNeeds = connectorNeeds;
    // A turn that ended on its own is decided by what it produced, never by a
    // tool failure it got past. What its tools could not give it is said, once
    // the delivery decision below is known (`toolFailureNotices`): a delivered
    // run names what it went without, and a run that wrote none of the files
    // it planned names the tools as the likely cause. A turn that was stopped
    // or failed on its own is not asked about them.
    /** @type {ToolFailure[]} */
    let toolFailures = [];
    if (terminal.status === "succeeded") {
      try {
        toolFailures = uncorrectedToolFailures([allAssistants, ...delegated.sessions]);
      } catch (error) { noteIsolatedFailure("evimed_run_tool_failure_read_failures_total", error); /* a notice about the tools must never keep a run from finishing */ }
    }
    let runtimeWorkspaceRoot;
    try {
      runtimeWorkspaceRoot = await this.runtimeWorkspaceRoot(project);
    } catch {
      runtimeWorkspaceRoot = project.workspaceDir;
    }
    const candidates = [...new Set(
      allRunAssistants.flatMap((message) => artifactCandidates(message, runtimeWorkspaceRoot)),
    )].slice(0, maxArtifacts).sort();
    let artifacts = await existingArtifacts(project, candidates, run, ownEnd?.time);
    // Use the same attribution for repair and delivery, including companions
    // written by shell. Take a fresh inventory after receipt reconciliation.
    const deliveryFiles = async (receiptFiles = []) => {
      const presented = await existingArtifacts(project, allRunAssistants.flatMap(message => presentedCandidates(message, runtimeWorkspaceRoot)));
      const outputStartedAt = Date.parse(run.startedAt);
      const written = await writtenDeliverableFiles(project, Number.isFinite(outputStartedAt) ? outputStartedAt : null, ownEnd?.time ?? null, excludedDeliverableIds).catch(() => []);
      // Another conversation of this project was at work in the same workspace: what only the workspace saw is this run's when the run
      // itself names it (`withoutOtherSessionsFiles`). A receipt and a `present` call are witnesses of their own and are not asked.
      const others = overlappingRuns({ ...run, finishedAt: ownEnd?.time ? new Date(ownEnd.time).toISOString() : this.now().toISOString() }, await this.list(project))
        .filter((/** @type {any} */ other) => other.sessionId !== run.sessionId);
      const ownFiles = (/** @type {string[]} */ files) => withoutOtherSessionsFiles(files, others, allRunAssistants);
      const files = [...new Set([...artifacts, ...receiptFiles, ...await existingArtifacts(project, ownFiles(written), run, ownEnd?.time, true), ...presented])].slice(0, maxArtifacts).sort();
      return { files, presented, ownFiles };
    };
    // Whether the control plane itself ran the full evidence gate over the
    // bytes on disk and found nothing. Only then may a package the run never
    // got a receipt for go out without a mark.
    let serverGateClean = false;
    // The turn was an answer, whatever capability the conversation is bound to (`requiredSpecialistArtifacts`).
    let answeredTurn = false;
    // Another capability delivered under its own contract (`run_other_capability_delivered`).
    let otherCapabilityDelivered = false;
    /** The worst state the capability's engine records state (`worstEngineRecord`), for the run's research outcome. @type {{ path: string, state: string, code: string | null } | null} */
    let engineState = null;
    if (terminal.status === "succeeded" && run.effectiveAgentId) {
      let completion;
      try {
        const sourceArtifactProvenance = successfulEvidenceSourceArtifacts(allRunAssistants, runtimeWorkspaceRoot);
        completion = await requiredSpecialistArtifacts(
          project,
          run.nativeTurn ? { ...run, nativeTurn: { ...run.nativeTurn, endTime: ownEnd?.time } } : run,
          this.agentRegistry,
          sourceArtifactProvenance,
          allRunAssistants,
          // Only what this control plane dispatched: held in memory, and kept
          // beside the ledger so a restart does not lose it. Never the copy in
          // the workspace, which the run can write.
          await this.dispatchedBrief(project, run.id),
          excludedDeliverableIds,
          // A turn after this conversation's earlier ones ended: its question may have been a plain one (W4-19).
          (await this.list(project)).some((other) => other.sessionId === run.sessionId && other.id !== run.id
            && other.status !== "running" && other.deleted !== true && Date.parse(other.createdAt) < Date.parse(run.createdAt)),
        );
      } catch {
        completion = { artifacts: [], errorCode: "specialist_contract_unavailable" };
      }
      // A provenance verdict reached without some of the run is said to be one.
      //
      // The check refuses a source path that no preserving tool reported in
      // this run, and "this run" is only what could be read of it. When a
      // delegated session could not be read, the file the refusal names may be
      // exactly one that session preserved — so the issue carries which
      // sessions were missing, and the run is not accused of typing a path it
      // may well have copied. The verdict itself is unchanged: this states what
      // the verdict rests on, it does not soften it.
      if (completion.errorCode === "specialist_evidence_provenance_failed" && delegated.unreadable.length > 0) {
        const partial = `This check could read only part of the run: ${delegated.unreadable.length} delegated session(s) `
          + `(${delegated.unreadable.slice(0, 4).join(", ")}) could not be read, so a source one of them preserved `
          + "is not visible here. Re-list the paths from the preserving tools' own output.";
        completion = {
          ...completion,
          qualityIssues: [...(completion.qualityIssues ?? []), partial],
          qualityFindings: [
            ...(completion.qualityFindings ?? []),
            runNotice("run_partial_read", partial, { detail: `有 ${delegated.unreadable.length} 个子任务的记录无法读取，这一项结论只基于能读到的部分。` }),
          ],
        };
      }
      artifacts = [...new Set([...artifacts, ...completion.artifacts])].sort();
      answeredTurn = completion.answered === true;
      otherCapabilityDelivered = completion.otherCapabilityDelivered === true;
      engineState = completion.engineState ?? null;
      serverGateClean = !completion.errorCode && !completion.qualityUnchecked
        && (await this.agentRegistry)?.get?.(run.effectiveAgentId)?.completionChecks?.includes("evidenceClaimsTraceable") === true;
      const repairSender = this.clinicalRepairSenders.get(run.id);
      // reconcileSession is single-flight per run across the awaits below.
      const repairAttempts = this.clinicalRepairAttempts.get(run.id) ?? 0;
      const contentRoundAvailable = repairAttempts < this.maxClinicalRepairAttempts && typeof repairSender === "function";
      let repairNotRun = "";
      let repairNotRunCode = "";
      const canCheckCopies = contentRoundAvailable && !answeredTurn && !otherCapabilityDelivered;
      const currentDelivery = completion.errorCode ? null : await readVerifiedDelivery(project, run);
      if (completion.errorCode || canCheckCopies) {
        // A rejection whose every issue is one structural fact — the deliverable
        // did not parse, or a required file is not there — teaches the run one
        // thing, not N. On 2026-08-26 a single JSON syntax error came back as 24
        // content findings and the package died with its repair budget spent on
        // one typo. Such a round is charged against a separate allowance.
        //
        // How it still terminates, since a structural cause can repeat unchanged:
        // the allowance is finite, fixed at construction and never refilled, so
        // once it is used up every further structural rejection is charged to the
        // ordinary repair budget exactly as before. The hard ceiling is
        // maxClinicalStructuralRepairAttempts + maxClinicalRepairAttempts rounds.
        // Same rule and same reason as the run-side `structuralAttemptAllowance`
        // in packages/socket/plugins/run-policy.mjs.
        const structuralAttempts = this.clinicalStructuralRepairAttempts.get(run.id) ?? 0;
        const structuralRound = completion.qualityStructural === true
          && structuralAttempts < this.maxClinicalStructuralRepairAttempts;
        // Every capability, not one.
        //
        // This required `effectiveAgentId === "clinical-evidence-synthesis"`,
        // so the other fifteen went straight to `failed` on a rejection the
        // clinical line repairs from — and the issues were never clinical:
        // `requiredSpecialistArtifacts` raises `specialist_required_output_missing`
        // and `_stale` for every capability that declares required outputs,
        // which is all of them. Nothing else here was capability-specific
        // either: the repair sender is registered for every dispatched run, and
        // `snapshotAcceptedPackageForRepair` already answers
        // `{revisionRequired: false}` when there is no accepted receipt to
        // preserve, which is the ordinary shape of a package that never got
        // past its required files.
        //
        // The prompt is chosen below, and that is the part that could not be
        // shared: the clinical one names its own deliverables by hand.
        //
        // Bounded by `qualityFileDeliverable`, which is the answer line's
        // absence rather than a capability name. An open-domain answer's
        // deliverable *is* the reply, so there is no package to revise and no
        // `evimed_submit_deliverable` to call — a repair prompt there would
        // order a run to patch files it was never asked to write. That line
        // already has the right behaviour for a citation it cannot vouch for:
        // deliver the answer and mark it unverified.
        const registry = await this.agentRegistry;
        const repairAgent = registry?.get?.(run.effectiveAgentId, { products: deliveryProducts(run) });
        const fileDeliverable = repairAgent?.completionChecks?.includes("requiredOutputsExist") === true;
        const gateRepair = fileDeliverable
          && repairableEvidencePackageErrorCodes.has(completion.errorCode)
          && Array.isArray(completion.qualityIssues)
          && completion.qualityIssues.length > 0
          && (structuralRound || repairAttempts < this.maxClinicalRepairAttempts)
          && typeof repairSender === "function";
        // A stale copy can use an available content round or accompany a
        // gate repair. It cannot open a structural round or override a refusal.
        /** @type {string[]} */
        let revisionIssues = [];
        if (canCheckCopies && fileDeliverable && (!completion.errorCode || gateRepair) && !isOrdinaryRun(run, registry)) {
          try {
            const verified = gateRepair ? await readVerifiedDelivery(project, run) : currentDelivery;
            const { files } = await deliveryFiles(verified && !verified.mismatched.length ? verified.artifacts : []);
            const audit = await deliveryRevisionNotices(project, files, revisionEdits(allRunAssistants, runtimeWorkspaceRoot));
            revisionIssues = audit.notices.map(notice =>
              `Reconcile retained values with the revised report, preserving supported evidence: ${JSON.stringify(notice.text)}`);
            for (const copy of await outputCopies(project, run, repairAgent, files)) {
              if (!deliverableIdOfPath(copy.canonical)) continue; // Exact root mirrors need no model turn.
              revisionIssues.push(`Keep the declared output at ${JSON.stringify(copy.canonical)}. Reconcile and rename this run's duplicate ${JSON.stringify(copy.file)}, preserving distinct work.`);
            }
          } catch { /* Finalization independently checks what actually ships. */ }
        }
        if (gateRepair || revisionIssues.length) {
          let revision;
          let repairRefusal = "";
          try {
            revision = await snapshotAcceptedPackageForRepair(project, run, await this.runtimeGeneration(project));
          } catch (error) {
            revision = null;
            repairNotRunCode = "specialist_evidence_repair_snapshot_failed";
            // With its reason. It said only the first half of this sentence,
            // and replaced the issues with it; finding the cause in a v8
            // ablation cell took a host inspection.
            repairNotRun = `The accepted package could not be preserved outside the runtime workspace before repair (${String(error?.message ?? error).slice(0, 300)}), so no revision was authorized.`;
          }
          if (revision) {
            // As with advisories, a mixed round is no longer purely structural.
            if (structuralRound && !revisionIssues.length) this.clinicalStructuralRepairAttempts.set(run.id, structuralAttempts + 1);
            else this.clinicalRepairAttempts.set(run.id, repairAttempts + 1);
            // The count has to reach the ledger here rather than at the end: the
            // maps are deleted in `finishInternal`, so a run that finishes takes
            // the only record of how hard it was with it. It is also the signal
            // the distiller cares about most — a package that passed on the
            // second attempt is a lesson, one that passed first time is not.
            void this.recordRepairRounds(project, run.id);
            this.clinicalRepairBaselineCursors.set(run.id, messageId(assistants.at(-1)));
          // Record the report's size on the way into each repair. A repair that
          // answers with a whole-file write regenerates the report from what is
          // still in context — a compressed recollection after a long run — and
          // it comes back shorter without the run noticing. Two production
          // repairs cost 1,863 and 4,125 characters that way, while a run that
          // patched with edit ended slightly longer than it started.
          //
          // The notice has to survive the repair being accepted: this branch
          // returns early on success, so anything written to `terminal` here is
          // discarded. Keep it on the run and attach it when the run finishes.
            const beforeRepair = (await readRequiredFile(project, "clinical-evidence-report.md"))?.text?.length ?? 0;
            const sizes = this.clinicalRepairReportSizes.get(run.id) ?? [];
            if (beforeRepair > 0) this.clinicalRepairReportSizes.set(run.id, [...sizes, beforeRepair]);
            try {
              const previous = sizes.length > 0 && beforeRepair > 0 && beforeRepair < sizes[0]
                ? { startSize: sizes[0], currentSize: beforeRepair, lost: sizes[0] - beforeRepair }
                : null;
              const issues = gateRepair ? [...completion.qualityIssues, ...revisionIssues] : revisionIssues;
              const repair = await sendRepair(repairSender, gateRepair && contractUsesClaimMatrix(repairAgent)
                ? clinicalEvidenceRepairPrompt(issues, previous, revision.revisionRequired, revisionIssues.length > 0)
                : specialistRepairPrompt(repairAgent, issues, revision.revisionRequired, !gateRepair), this.repairRetryDelaysMs);
              if (repair.accepted) return run;
              // Not silent: see `sendRepair`.
              repairRefusal = repairDispatchFailure(repair.failures);
            } catch (error) {
              repairRefusal = repairDispatchFailure([error]);
            }
            repairNotRunCode = "specialist_evidence_repair_failed";
            repairNotRun = repairRefusal;
          }
        }
      }
      if (completion.errorCode) {
        // The findings with their identity (C2), and why a repair that was due
        // did not happen, when it did not.
        const notices = [
          ...qualityFindingsOf(completion),
          ...(repairNotRun ? [runNotice("run_repair_not_dispatched", repairNotRun)] : []),
        ];
        // A required file of the bound capability missing is not "nothing to
        // hand over" when the run wrote other deliverables this turn — a
        // second planned item accepted under its own contract, say. What is on
        // disk goes out marked, with the missing file named (2026-09-17).
        const wroteDeliverables = artifacts.some((file) => file.startsWith(`${workspaceLayout.deliverablesDir}/`));
        const missingBesideDeliverables = !completion.qualityDegradable
          && completion.errorCode === "specialist_required_output_missing" && wroteDeliverables;
        if (completion.qualityDegradable || missingBesideDeliverables) {
          // What the run wrote is delivered with what was found said about it,
          // never withheld for it (2026-09-17). Withholding is for a package
          // that cannot be handed over at all — see the branch below.
          terminal.status = "succeeded";
          terminal.errorCode = null;
          // A finding outranks an admission: "we checked and it did not hold
          // up" is the more serious of the two and is what the reader is shown.
          terminal.verification = completion.qualityUnverified || missingBesideDeliverables
            ? "unverified"
            : completion.qualityUnchecked ? "unchecked" : null;
          terminal.qualityNotices = notices;
        } else {
          // Nothing to hand over (the capability's own output is absent or is a
          // previous run's), a contract this deployment no longer has, or a
          // preserved source whose bytes were changed after a tool wrote them.
          terminal.status = "failed";
          terminal.errorCode = repairNotRunCode || completion.errorCode;
          if (notices.length > 0) terminal.qualityNotices = notices;
        }
      } else {
        // Nothing withheld the package. A check may still have had something to
        // say — and a check may not have run at all, which is the one thing a
        // clean-looking delivery must not be allowed to hide.
        if (completion.qualityUnchecked) terminal.verification = "unchecked";
        if (Array.isArray(completion.qualityNotices) && completion.qualityNotices.length > 0) {
          terminal.qualityNotices = [...(terminal.qualityNotices ?? []), ...completion.qualityNotices];
        }
        if (repairNotRun) {
          terminal.qualityNotices = [...(terminal.qualityNotices ?? []), runNotice("run_repair_not_dispatched", repairNotRun)];
        }
        // The model can spend its last local attempt, repair the returned issue
        // in place, and then discover that the ceiling prevents the corrected
        // bytes from writing a receipt. The server has just run the same domain
        // gate over those current bytes and accepted them; failing the run now
        // would discard a valid package over missing bookkeeping. Send one
        // bounded, same-run request whose only job is to submit unchanged bytes.
        const projection = await readRunStateProjection(project, project.workspaceDir, run);
        const unaccepted = projection.state === "read" && Array.isArray(projection.projection?.plan?.items)
          ? projection.projection.plan.items.filter((item) => item?.status !== "accepted" && Number(item?.attempts ?? 0) > 0)
          : [];
        const resubmitAgent = (await this.agentRegistry)?.get?.(run.effectiveAgentId, { products: deliveryProducts(run) });
        const canResubmit = !repairNotRun && contractUsesClaimMatrix(resubmitAgent)
          && completion.artifacts.length > 0
          && !currentDelivery
          && unaccepted.length > 0 && contentRoundAvailable;
        if (canResubmit) {
          this.clinicalRepairAttempts.set(run.id, repairAttempts + 1);
          this.clinicalRepairBaselineCursors.set(run.id, messageId(assistants.at(-1)));
          const repair = await sendRepair(repairSender, clinicalEvidenceResubmitPrompt(unaccepted.map((item) => String(item.id))), this.repairRetryDelaysMs);
          if (repair.accepted) return run;
          const refusal = repairDispatchFailure(repair.failures);
          // Said, and nothing more. The server has accepted these bytes; what
          // could not be sent is a request to write down our own record of it,
          // and a missing receipt labels a delivery — it does not end one
          // (2026-10-04). This used to fail a package the gate had just
          // accepted; the delivery decision below marks it unverified when no
          // receipt follows.
          terminal.qualityNotices = [
            ...(terminal.qualityNotices ?? []),
            runNotice("run_resubmit_not_dispatched", "The server accepted the current package, but the run-side receipt resubmission could not be dispatched."),
            runNotice("run_resubmit_not_dispatched", refusal),
          ];
        }
      }
    }
    // Whatever the verdict, say if repair cost the report its substance. The
    // sizes were captured on the way into each repair round, so this compares
    // where the report started against where it ended rather than comparing two
    // different runs to each other.
    // The full history: `assistants` is filtered to assistant messages, so the
    // repair prompt that marks the start of a repair round is not in it.
    const rewrites = wholeFileRewritesDuringRepair(history);
    if (rewrites.length > 0) {
      terminal.qualityNotices = [
        ...(terminal.qualityNotices ?? []),
        runNotice("run_report_rewritten", `The report was replaced with the write tool ${rewrites.length} time(s) while repairing, instead of being patched with edit; a rewrite regenerates the report from context rather than from the evidence on disk.`, {
          detail: `修订时有 ${rewrites.length} 次整篇重写了报告，而不是按问题逐处修改；整篇重写凭记忆重生成内容，可能遗漏原有证据。`,
        }),
      ];
    }
    const repairSizes = this.clinicalRepairReportSizes.get(run.id) ?? [];
    if (repairSizes.length > 0) {
      const finalSize = (await readRequiredFile(project, "clinical-evidence-report.md"))?.text?.length ?? 0;
      const startSize = repairSizes[0];
      if (finalSize > 0 && startSize > 0 && finalSize < startSize * 0.8) {
        const lost = Math.round(((startSize - finalSize) / startSize) * 100);
        terminal.qualityNotices = [
          ...(terminal.qualityNotices ?? []),
          runNotice("run_report_shrunk", `Repair reduced the report from ${startSize} to ${finalSize} characters (${lost}% smaller) over ${repairSizes.length} round(s); traceability was restored by removing analysis rather than by grounding it.`, {
            detail: `经过 ${repairSizes.length} 轮修订，报告从 ${startSize} 字缩短到 ${finalSize} 字（少了 ${lost}%）：问题是靠删内容而不是补依据解决的。`,
          }),
        ];
      }
    }
    // What we ship has to be what was graded, on this path too — or say that it
    // was not.
    //
    // The receipt names each accepted file by sha256, and `finishFromDurableRecord`
    // compares them — but that function is only reached when the container
    // is already gone. With the container still alive this path finished from
    // the transcript and never opened the receipt, so a run that kept editing
    // after acceptance shipped as `succeeded`: six of eight files differing from
    // the digests they were accepted under, none of them seen by any gate. The
    // verification was written for the rare case and skipped on the ordinary
    // one.
    // And a deliverable no gate ever accepted must not be recorded as a clean
    // success.
    //
    // The check below only fires when a receipt exists. RQ-03 ran out its seven
    // attempts with the last submission still two required issues short, wrote
    // 「部分交付」 in its own summary, produced no receipt at all — and the
    // ledger recorded `succeeded` with 16 artifacts. Absence of the durable
    // record read as nothing to check rather than as nothing accepted, which is
    // the empty-is-not-error shape one more time.
    //
    // What that defect was is a success nobody could tell from a verified one —
    // not that the files reached the reader. So the files are delivered and the
    // run is marked unverified, and it is a failure only when there is nothing
    // to deliver (2026-09-17: this rule alone turned seven of twelve finished
    // v9 packages, judged 3.1/5 useful, into 失败).
    //
    // Read from the run's own projection, so this only speaks about runs that
    // planned a contract deliverable: an answer-line turn plans none and is
    // unaffected.
    if (terminal.status === "succeeded") {
      const projection = await readRunStateProjection(project, project.workspaceDir, run);
      /**
       * The transcript is one witness of what the run wrote, not the only one:
       * files a child wrote by shell, or that its tool results never named, are
       * on disk all the same. The host copy of the workspace is what decides
       * (2026-10-04) — a receipt that is missing says nothing about files that
       * exist.
       */
      const filesOnDisk = async () => {
        const startedAt = Date.parse(String(run.startedAt ?? ""));
        const written = await writtenDeliverableFiles(project, Number.isFinite(startedAt) ? startedAt : null,
          typeof ownEnd?.time === "number" ? ownEnd.time : null, excludedDeliverableIds).catch(() => []);
        const presented = allRunAssistants.flatMap(message => presentedCandidates(message, runtimeWorkspaceRoot));
        const present = await existingArtifacts(project, presented);
        artifacts = [...new Set([...artifacts, ...await existingArtifacts(project, written, run, ownEnd?.time, true), ...present])].slice(0, maxArtifacts).sort();
      };
      /** @param {(string | StoredNotice)[]} notices */
      const unaccepted = async (notices) => {
        await filesOnDisk();
        if (artifacts.length === 0) {
          // The plan named files and none was written: that is what failed, and
          // the code says so rather than blaming a receipt.
          terminal.status = "failed";
          terminal.errorCode = "specialist_required_output_missing";
        } else if (!serverGateClean) {
          terminal.verification = "unverified";
        }
        terminal.qualityNotices = [...(terminal.qualityNotices ?? []), ...notices];
      };
      if (run.nativeTurn) {
        const proof = run.nativeWorkflow;
        const requiresAcceptance = proof?.plan?.items?.length || proof?.submissions?.length;
        const currentReceipt = await readDeliveryReceipt(project, run);
        // The receipt, and nothing else. A run used to also be failed for a
        // completion tool that answered `ok:false` — a tool the model had to
        // remember to call and that a rule could refuse, leaving three tool
        // rows after the answer the researcher was meant to read (2026-09-20).
        // A conversation turn ending is the run ending; what a run delivered is
        // what its receipt names.
        const incomplete = Boolean(requiresAcceptance && !currentReceipt);
        // A projection the kernel cannot attribute to this turn (the session's earlier turn wrote it) hides nothing when this
        // turn planned nothing: an ordinary conversation's files are not an unaccepted package, and the person who asked for
        // a script is not told that its acceptance cannot be confirmed.
        const unattributedPackage = projection.state === "unattributed" && artifacts.length > 0 && !currentReceipt
          && (requiresAcceptance || !isOrdinaryRun(run, await this.agentRegistry));
        if (incomplete || unattributedPackage) {
          await unaccepted([...nativeWorkflowNotices(proof),
            ...(projection.state === "unattributed" ? [unattributedNotice()] : []),
          ]);
        }
      }
      const planned = projection.state === "read" && Array.isArray(projection.projection?.plan?.items)
        ? projection.projection.plan.items
        : [];
      const accepted = planned.filter((item) => item?.status === "accepted");
      if (terminal.status === "succeeded" && planned.length > 0 && accepted.length === 0 && !(await readDeliveryReceipt(project, run))) {
        // Before the sentence, which says whether any file was left.
        await filesOnDisk();
        const sentence = artifacts.length === 0
          ? `本次运行计划了 ${planned.length} 件交付物，没有一件通过契约校验，也没有留下文件。`
          : serverGateClean
            ? `本次运行计划的 ${planned.length} 件交付物没有拿到运行内的回执；服务端已用同一套规则核验了盘上的文件并通过。`
            : `本次运行计划的 ${planned.length} 件交付物没有通过运行内的契约校验，文件按「未核验」交付，未通过的项列在下面。`;
        await unaccepted([runNotice("run_planned_none_accepted", sentence, { detail: sentence })]);
      }
    }
    const finalReceipt = await readDeliveryReceipt(project, run);
    // The receipt's own entries reach the browser here, on the path that runs
    // every time, and ahead of the terminal `run/state` that makes a watching
    // tab close its stream.
    const finalProjection = await readRunStateProjection(project, project.workspaceDir, run);
    // Guarded on having something to say, not on the projection being readable:
    // an answer-mode run writes no projection and a receipt alone is still a
    // delivered package, and requiring both is how the durable path came to
    // publish nothing for exactly the run that had delivered.
    if (finalProjection.state === "read" || finalReceipt) {
      this.publishDeliverables(project, run, finalProjection.state === "read" ? finalProjection.projection ?? {} : {}, finalReceipt);
    }
    if (finalReceipt) {
      // The advisory findings the gate recorded when it accepted the package
      // travel with the verdict, on this path too.
      //
      // `finishFromDurableRecord` has carried them since it was written; this
      // path never opened the receipt, so a run whose container outlived it
      // reported none of them. Same fact, two paths, and the one that runs
      // every time was the one that dropped it — a package accepted with
      // twenty-five advisory notes reached the ledger with zero. Deduplicated,
      // because a notice already admitted while the run was alive is the same
      // notice.
      const seen = new Set((terminal.qualityNotices ?? []).map(noticeText));
      const accepted = receiptNotices(finalReceipt.entries, finalProjection.state === "read" ? finalProjection.projection ?? null : null)
        .filter((notice) => !seen.has(notice.text));
      if (accepted.length) {
        terminal.qualityNotices = [...(terminal.qualityNotices ?? []), ...accepted].slice(0, 20);
      }
      const verified = await verifiedReceiptArtifacts(project, finalReceipt);
      if (!verified.mismatched.length && terminal.status === "succeeded") {
        // A receipt that matches is the delivery's own list of files.
        //
        // The transcript is one witness of what a run wrote and the receipt is
        // the other, and for a deliverable a child submitted it is the only one:
        // the child's writes and its `evimed_submit_deliverable` never reach the
        // parent's transcript. This path read the receipt only to look for
        // drift, so a package whose every digest matched came back `succeeded`
        // with `artifacts: []` and the page said there was nothing to open.
        // `readDeliveryReceipt` has already scoped the receipt to this run (and,
        // for a conversation turn, to the deliverables this turn planned), and
        // `verifiedReceiptArtifacts` has just re-hashed each file, so what is
        // added is exactly the graded bytes now on disk. The drift branches below
        // are untouched: they ship the files as they are, marked.
        artifacts = [...new Set([...artifacts, ...verified.artifacts])].slice(0, maxArtifacts).sort();
      }
      if (verified.mismatched.length) {
        // Changed bytes and a broken delivery are not the same thing.
        //
        // Every industry that ships artifacts says the same: a verified thing
        // that is modified becomes a new thing to verify, never a thing to
        // destroy. This branch destroyed it — `artifacts: []` on a package the
        // gate had accepted — and on 2026-08-31 that discarded 38 minutes of
        // work whose files were, at that moment, gate-clean.
        //
        // We are in the one position where re-verification is free: on this
        // path `specialistCompletionOutcome` has already run the same domain
        // gate over the bytes now on disk (`readRequiredFile` reads current
        // content, not the receipt's copy), and `terminal.status` carries its
        // verdict. So a mismatch here means the run changed accepted files and
        // the changed files still pass — amend, and say which moved.
        //
        // The receipt file itself is not rewritten: workspaceLayout records
        // that it is written only by evimed_submit_deliverable, and the ledger
        // entry this returns is the control plane's own durable record of what
        // it verified and shipped.
        const amendable = terminal.status === "succeeded" && artifacts.length > 0;
        // A failed repair whose files moved under a revision the server
        // authorized is that failed repair, and it is already the verdict in
        // `terminal`. Calling it a digest mismatch told the reader the files
        // were tampered with and dropped them from the ledger (v8 ablation,
        // 2026-09-16).
        const drift = amendable || terminal.status !== "failed" ? null : await revisionDrift(project, verified);
        if (drift?.explained) {
          terminal.qualityNotices = [revisionNotAcceptedNotice(verified, drift.revising), ...(terminal.qualityNotices ?? [])];
        } else if (!amendable && terminal.status === "canceled") {
          // A stopped run is a stopped run. The receipt is refreshed over the
          // final bytes only when a turn completes (run-policy's `sealTurn`),
          // so a turn stopped after an accepted deliverable was touched always
          // leaves a receipt behind its files, and that says nothing about
          // tampering. Reported as a digest mismatch, the cancel vanished from
          // the ledger and the accepted package went with it: the first
          // 信尔美 geo-insight run (2026-09-25) was stopped from the kernel
          // frame twelve minutes after its package was accepted, one optional
          // notes file had been appended to since, and the ledger said
          // `failed / specialist_receipt_digest_mismatch` with no artifacts.
          // The files that still match their receipt are the accepted bytes;
          // the ones that moved are said to have moved, and were never judged.
          return this.finishInternal(project, run.id, {
            ...terminal,
            artifacts: verified.artifacts,
            unverifiedArtifacts: verified.mismatched,
            qualityNotices: [
              ...verified.mismatched.slice(0, 10).map((entry) => runNotice("run_receipt_mismatch",
                `delivery-receipt.json names ${entry} with a digest the file no longer matches, and the run was stopped before its turn ended, so no gate judged the bytes now on disk`,
                { file: entry, detail: "回执记下的文件在通过之后被改动；运行在本轮结束前被停止，改动后的内容没有经过核验。" })),
              ...(terminal.qualityNotices ?? []),
            ].slice(0, 20),
            ...(run.nativeTurn && ownEnd?.time ? { finishedAt: new Date(ownEnd.time).toISOString() } : {}),
          });
        } else if (!amendable) {
          // The receipt labels what ships; it does not decide whether anything
          // does (2026-10-04). Here no gate has judged the bytes now on disk —
          // the run either failed for a reason of its own, which stands, or it
          // finished with no file its transcript names — so the files the
          // receipt names are delivered as they are now, marked unverified. This
          // branch answered `failed / specialist_receipt_digest_mismatch` with
          // `artifacts: []`, over the reason the run really had when it had one.
          // Only a package that is gone altogether is a failure, and it is
          // called that.
          if (terminal.status === "succeeded") {
            const current = receiptFilesNow(verified);
            if (current.length > 0) {
              artifacts = current;
              terminal.verification = "unverified";
            } else {
              terminal.status = "failed";
              terminal.errorCode = "specialist_required_output_missing";
            }
          }
          // First: behind twenty gate issues they were cut off, and the
          // ledger never said which files had moved.
          terminal.qualityNotices = [
            ...receiptMismatchNotices(verified, {
              text: "so no gate has judged the bytes now on disk; the file is delivered as it is now",
              detail: "改动后的内容没有经过核验，交付的是改动后的版本。",
            }),
            ...(terminal.qualityNotices ?? []),
          ].slice(0, 20);
        } else {
          const changed = `交付物在写下回执之后被改动了 ${verified.mismatched.length} 个文件：${verified.mismatched.slice(0, 6).join("、")}。`
            + (terminal.verification
              ? "服务端已用同一套规则对盘上的实际字节重新核验，结论就是这次交付的核验标签；发出去的是盘上的这一版，不是回执记下的那一版。"
              : "服务端已用同一套门禁对盘上的实际字节重判并通过，按实际交付重出回执；发出去的就是被验过的那一版。")
            + "若这不是有意的收尾修改，请让运行在最后一次修改之后再提交一次。";
          terminal.qualityNotices = [
            ...(terminal.qualityNotices ?? []),
            runNotice("run_files_changed_after_receipt", changed, { detail: changed }),
          ].slice(0, 20);
        }
      }
    }
    if (toolFailures.length > 0) {
      const outcome = terminal.status === "succeeded" ? "delivered"
        : terminal.errorCode === "specialist_required_output_missing" ? "nothing-written" : "other";
      const said = toolFailureNotices(toolFailures, outcome);
      terminal.qualityNotices = outcome === "nothing-written"
        ? [...said, ...(terminal.qualityNotices ?? [])]
        : [...(terminal.qualityNotices ?? []), ...said];
    }
    // An ordinary conversation's files (course correction 2026-10-12, GA16). Its own witness is the workspace and the
    // transcript's `present` calls, joined to what its `write` calls named; a run that owes a capability's files is
    // untouched. Held back until here so no verdict above reads a file this only adds.
    let outputs = { files: /** @type {string[]} */ ([]), presented: /** @type {string[]} */ ([]), notices: /** @type {any[]} */ ([]) };
    if (terminal.status === "succeeded") {
      const { files, presented, ownFiles } = await deliveryFiles();
      artifacts = files;
      if (presented.length) terminal.presentedFiles = presented;
      try {
        outputs = await ordinaryConversationOutputs({ project, run, registry: await this.agentRegistry, assistants: allRunAssistants, runtimeWorkspaceRoot, endTime: ownEnd?.time, answered: answeredTurn, excludedDeliverableIds });
        outputs = { ...outputs, files: ownFiles(outputs.files) };
      } catch { /* isolated: the files stay in the workspace; the record just does not list the ones only the workspace saw */ }
    }
    // A turn that ended on its own and left nothing to read: no reply and no file. The kernel took a reply of a single reasoning token for
    // a finished turn while the provider was answering 503 (2026-11-03, 15 minutes, a research goal that never began), and the page said it
    // was done. It is a failure, and the provider's rather than the question's. Not held to this: a round of LoopX's own, which has nothing
    // to say to anyone; a turn that called a tool, which did something; and a bare command (`/compact`), which no model answers.
    if (terminal.status === "succeeded" && !isGoalContinuation(run) && artifacts.length === 0 && outputs.files.length === 0
      && outputs.presented.length === 0 && !assistantProse(allRunAssistants).trim()
      && !allRunAssistants.some((message) => message?.parts?.some((/** @type {any} */ part) => part?.type === "tool"))
      && !/^\/\S+$/.test(String(run.question ?? "").trim())) {
      terminal.status = "failed";
      terminal.errorCode = "model_empty_reply";
    }
    let handedOverAt = {};
    try { handedOverAt = presentedTimes(allRunAssistants, runtimeWorkspaceRoot); } catch { /* isolated: the first useful file is then read from the files alone */ }
    return this.finishInternal(project, run.id, { ...terminal,
      // Said to the funnel so it does not look twice: it reads the workspace itself for the paths that did not.
      ordinaryChecked: terminal.status === "succeeded",
      ...(terminal.status === "succeeded" && !answeredTurn && artifacts.length
        ? { revisionEdits: revisionEdits(allRunAssistants, runtimeWorkspaceRoot) } : {}),
      // For the run's research outcome (`decideRunResearchOutcome` / `#researchFacts`): whether the turn answered in prose
      // or delivered another capability, when each file was handed over, and what the engine records said.
      ...(answeredTurn ? { answered: true } : {}),
      ...(otherCapabilityDelivered ? { otherCapabilityDelivered: true } : {}),
      presentedAt: handedOverAt,
      ...(engineState ? { engineState } : {}),
      artifacts: outputs.files.length ? [...new Set([...artifacts, ...outputs.files])].sort().slice(0, maxArtifacts) : artifacts,
      ...(outputs.notices.length ? { qualityNotices: [...(terminal.qualityNotices ?? []), ...outputs.notices] } : {}),
      ...(outputs.presented.length ? { presentedFiles: outputs.presented } : {}),
      // Recorded, so what a reader is shown does not depend on what the registry says on the day it is read.
      ...(outputs.files.length ? { outputFiles: outputs.files } : {}),
      ...(run.nativeTurn && ownEnd?.time ? { finishedAt: new Date(ownEnd.time).toISOString() } : {}),
    });
  }

  /** Append what is observably happening, when it changes.
   *
   * Returns whether the run moved since the last observation, which is what
   * separates a long run from a dead one. Only a change is written, so the
   * ledger does not grow with every poll of a quiet run. */
  /**
   * Reads the run's own projection and turns it into the three things the
   * control plane needs from it.
   *
   * One read, three consumers, on the monitor's existing cycle: the stall
   * change record, the browser's evidence and budget frames, and the run's
   * own quality notices. The change record is diagnostic only: this file lives
   * in the model's workspace, so authenticated kernel events own the stall
   * signal. They stay together because they come from one file and splitting
   * them would mean reading it three times on three schedules.
   *
   * @param {any} project @param {Record<string, any>} run
   * @returns {Promise<{ signature: string | null, unreadable: boolean, childSessionIds: string[], projection: Record<string, any> | null }>}
   */
  async readRunSideActivity(project, run) {
    // Read from the host, because that is where this process opens files.
    //
    // `runtimeWorkspaceRoot()` answers a different question: what root the
    // model's own absolute paths are relative to. Under docker that is
    // `/workspace` — the path INSIDE the container — so using it here asked
    // the host for `/workspace/.evimed-run/state.json`, which does not exist
    // on the host, and the projection read `missing` for the entire life of
    // every containerised run. Two production runs recorded
    // `observedRunSideActivity: null` from start to finish while the file sat
    // on disk the whole time; the browser got no evidence or budget frames,
    // the stall signal had nothing to read, and the run's own degraded lines
    // never reached the ledger.
    //
    // One accessor was being used for two questions. `artifactCandidates` and
    // `successfulEvidenceSourceArtifacts` still take the container root, and
    // correctly: they relativise paths the model wrote.
    const read = await readRunStateProjection(project, project.workspaceDir, run);
    if (read.state === "unattributed") return { signature: null, unreadable: true, childSessionIds: [], projection: null };
    if (read.state === "missing") return { signature: null, unreadable: false, childSessionIds: [], projection: null };
    if (read.state === "unreadable") {
      // Said once per run, not once per poll: the monitor wakes on a fixed
      // interval and a notice per wake would bury the ledger in one repeated
      // sentence. Counted once per run as well.
      if (!this.projectionNoticed.has(run.id)) {
        this.projectionNoticed.add(run.id);
        noteIsolatedFailure("evimed_run_projection_unreadable_total");
        const sentence = "运行自述文件 .evimed-run/state.json 无法解析，本次运行的证据与预算明细不可见；运行本身不受影响。";
        await this.appendQualityNotices(project, run.id, [
          runNotice("run_projection_unreadable", sentence, { detail: sentence }),
        ]).catch(() => {});
      }
      return { signature: null, unreadable: true, childSessionIds: [], projection: null };
    }
    const projection = read.projection ?? {};
    this.publishRunProjection(project, run, projection);
    // Two rows name a working child: the delegation's own `subagents` row and,
    // since 2026-09-18, the plan item it works on (`childSessionId` from the
    // moment the child exists). Either alone has gone missing before, and
    // both are only candidates — the kernel's session list confirms the
    // parent before a head counts.
    const settledItem = new Set(["accepted", "delivered", "failed"]);
    const childSessionIds = [...new Set([
      ...(Array.isArray(projection.subagents) ? projection.subagents : [])
        .filter((child) => child?.status === "running" && typeof child?.childSessionId === "string")
        .map((child) => child.childSessionId.trim()),
      ...(Array.isArray(projection.plan?.items) ? projection.plan.items : [])
        .filter((item) => typeof item?.childSessionId === "string" && !settledItem.has(String(item?.status ?? "")))
        .map((item) => item.childSessionId.trim()),
    ].filter(Boolean))].slice(0, 64);
    return { signature: runSideActivitySignature(projection), unreadable: false, childSessionIds, projection };
  }

  /**
   * Forwards the projection's own facts to whoever is watching the run.
   *
   * Debounced on content rather than on time: the monitor polls on a fixed
   * interval and most polls change nothing, so an undebounced publish would
   * send the same two frames every tick forever and a reader could not tell a
   * change from a heartbeat.
   *
   * @param {any} project @param {Record<string, any>} run @param {Record<string, any>} projection
   */
  publishRunProjection(project, run, projection) {
    const evidence = {
      total: Number(projection?.evidence?.total ?? 0) || 0,
      byStatus: projection?.evidence?.byStatus && typeof projection.evidence.byStatus === "object" ? projection.evidence.byStatus : {},
    };
    const budget = {
      steps: Number(projection?.budget?.steps ?? 0) || 0,
      tokens: Number(projection?.budget?.tokens ?? 0) || 0,
      children: Number(projection?.budget?.children ?? 0) || 0,
      limits: projection?.budget?.limits && typeof projection.budget.limits === "object" ? projection.budget.limits : {},
    };
    const sent = this.projectionDigests.get(run.id) ?? {};
    const next = { evidence: JSON.stringify(evidence), budget: JSON.stringify(budget) };
    // A listener that throws must not end the run whose progress it was told about.
    try {
      if (next.evidence !== sent.evidence) this.onRunProjection(project, run, "evidence/update", evidence);
      if (next.budget !== sent.budget) this.onRunProjection(project, run, "budget/update", budget);
    } catch (error) { noteIsolatedFailure("evimed_run_projection_publish_failures_total", error); }
    this.projectionDigests.set(run.id, next);
    // The plan's own verdicts, on the same cycle and the same channel. A
    // deliverable is rejected and repaired *while the run is going*, which is
    // exactly when the panel showing why is worth having — waiting for the
    // terminal state would show a person the last verdict and none of the ones
    // that cost the run its forty minutes.
    this.publishDeliverables(project, run, projection, null);

    // The run's own admissions ride the ledger, not the stream: they outlive
    // the socket a browser is holding, and a reader who opens the run tomorrow
    // must still see that a layer went unchecked.
    const admissions = runSideNotices(projection);
    const already = this.projectionAdmissions.get(run.id) ?? new Set();
    const fresh = admissions.filter((notice) => !already.has(notice.text));
    if (!fresh.length) return;
    for (const notice of fresh) already.add(notice.text);
    this.projectionAdmissions.set(run.id, already);
    this.appendQualityNotices(project, run.id, fresh).catch(() => {});
  }

  /**
   * Publishes one `deliverable/update` per planned deliverable that changed.
   *
   * Debounced per deliverable rather than per projection: the plan index is
   * rewritten whenever any item moves, so digesting the whole list would resend
   * every deliverable every time one of them was graded.
   *
   * @param {any} project @param {Record<string, any>} run
   * @param {Record<string, any>} projection
   * @param {import('@evimed/domain').DeliveryReceipt|null} receipt
   */
  publishDeliverables(project, run, projection, receipt) {
    const sent = this.deliverableDigests.get(run.id) ?? new Map();
    // A listener that throws must not end the run whose verdict it was told about.
    try {
      for (const frame of deliverableFrames(projection, receipt)) {
        const digest = JSON.stringify(frame);
        if (sent.get(frame.id) === digest) continue;
        sent.set(frame.id, digest);
        this.onRunProjection(project, run, "deliverable/update", frame);
      }
    } catch (error) { noteIsolatedFailure("evimed_run_deliverable_publish_failures_total", error); }
    this.deliverableDigests.set(run.id, sent);
  }

  /**
   * The live progress state of one run, created on first use and dropped when
   * the run finishes.
   * @param {string} runId
   */
  progressTracker(runId) {
    let tracker = this.progressTrackers.get(runId);
    if (!tracker) {
      tracker = {
        /** sessionId -> call key -> the observed call. Root and children alike. @type {Map<string, Map<string, import('./runProgress.mjs').ObservedCall>>} */
        sessions: new Map(),
        /** Sessions the kernel attributed to this run as children. @type {Set<string>} */
        children: new Set(),
        /** childSessionId -> the head sequence its history was last read at. @type {Map<string, { at: number, seq: number }>} */
        childReads: new Map(),
        /** childSessionId -> how its last turn ended, from its own stream. @type {Map<string, string>} */
        childEnds: new Map(),
        /** sessionId -> when it was last seen doing something (epoch ms). @type {Map<string, number>} */
        activity: new Map(),
        /** The kernel's last word on this run's direct children. @type {{ sessionId: string, running: boolean }[]} */
        kernelChildren: [],
        /** How the run's own (root) turn stood the last time the stream spoke of it. @type {{ endKind: string | null, replied: boolean, rawCall: boolean } | null} */
        rootTurn: null,
        discoveredAt: 0,
        /** The question the run is waiting on the person for (`pendingQuestionCall`). @type {{ callId: string } | null} */
        question: null,
        /** @type {{ key: string, at: number, total: number, verified: number, unverified: number } | null} */
        matrix: null,
        /** @type {Record<string, any> | null} */
        projection: null,
        /** @type {any} */
        usage: null,
        usageAt: 0,
        /** @type {string | null} */
        startedAt: null,
        /** First live root text delta seen by this control plane; independent of browser rendering. @type {string | null} */
        firstServerTextAt: null,
        /** @type {import('./runProgress.mjs').RunProgress | null} */
        last: null,
        publishedDigest: "",
        publishedAt: 0,
        /** @type {ReturnType<typeof setTimeout> | null} */
        timer: null,
        /** @type {any} */
        project: null,
      };
      this.progressTrackers.set(runId, tracker);
    }
    return tracker;
  }

  /**
   * One event the kernel's stream carried for a run, the parent's or a
   * child's, handed over by the event pump.
   *
   * The monitor reads the parent's whole history every poll and is exact
   * about it; a child's work reached nothing at all before this, so a
   * delegated run's progress stopped at the parent's blocked tool call. The
   * stream is what makes a child's search count within a second, and the
   * monitor's occasional re-read of the child's own history (see
   * `reconcileChildCalls`) is what makes the count right if the stream missed
   * something. A call is keyed by its id, so a replay counts once.
   *
   * @param {any} project @param {string} runId
   * @param {{ sessionId: string, child?: boolean, replay?: boolean, event: import('@evimed/domain').RunEvent }} observed
   */
  noteRunEvent(project, runId, observed) {
    if (!runId || !observed?.sessionId || !observed.event) return;
    const tracker = this.progressTracker(runId);
    tracker.project ??= project;
    const nowMs = this.now().getTime();
    if (!observed.replay) tracker.activity.set(observed.sessionId, nowMs);
    if (observed.child) tracker.children.add(observed.sessionId);
    // A delegation's receipt names its child before the child's own stream
    // has said anything (see `delegatedChildrenOf`); the monitor's next read
    // asks the kernel about it like any other candidate.
    if (observed.event.type === "tool/result") {
      for (const found of delegatedChildrenOf(observed.event.tool, observed.event.output)) {
        if (found.childSessionId !== observed.sessionId) tracker.children.add(found.childSessionId);
      }
    }
    let calls = tracker.sessions.get(observed.sessionId);
    if (!calls) {
      calls = new Map();
      tracker.sessions.set(observed.sessionId, calls);
    }
    let changed = foldToolEvent(calls, observed.event, nowMs);
    if (tracker.firstServerTextAt === null && observed.child === false && observed.replay === false
      && observed.event.type === "assistant/delta" && observed.event.kind === "text"
      && typeof observed.event.text === "string" && /\S/u.test(observed.event.text)) {
      tracker.firstServerTextAt = new Date(nowMs).toISOString();
      changed = true;
    }
    if (observed.child && observed.event.type === "turn/end") {
      tracker.childEnds.set(observed.sessionId, String(observed.event.endKind ?? ""));
      changed = true;
    }
    // What the control plane holds of the run's own answer once its runtime is
    // gone: the last assistant message the root session spoke and how its turn
    // ended. A run whose container stops right after a finished turn can no
    // longer be read, and without this it could only be called stopped. Only
    // the two facts are kept — never the reply — and a replay of an earlier
    // snapshot says nothing about how this turn ended.
    //
    // A turn's end is its last event, so any activity after one is a later
    // turn's and says nothing yet about how that one ends. A dispatched run's
    // `turn/start` is not forwarded here (the pump holds it until the run's own
    // input arrives), which is why the reset cannot wait for one.
    if (!observed.child && !observed.replay) {
      const event = observed.event;
      if (event.type === "turn/end") {
        tracker.rootTurn = { endKind: String(event.endKind ?? ""), replied: tracker.rootTurn?.replied ?? false, rawCall: tracker.rootTurn?.rawCall ?? false };
      } else if (ROOT_TURN_ACTIVITY.has(event.type)) {
        const open = tracker.rootTurn && tracker.rootTurn.endKind === null ? tracker.rootTurn : { endKind: null, replied: false, rawCall: false };
        const assistant = event.type === "message/assistant" && !event.interrupted;
        const rawCall = assistant && isRawToolCallText(event.text);
        tracker.rootTurn = {
          endKind: null,
          replied: assistant ? Boolean(event.text?.trim()) && !rawCall : open.replied,
          rawCall: assistant ? rawCall : event.type === "tool/call" || event.type === "tool/result" ? false : open.rawCall,
        };
      }
    }
    // A child that starts a new turn is running again, whatever its last one did.
    if (observed.child && observed.event.type === "turn/start" && tracker.childEnds.delete(observed.sessionId)) changed = true;
    if (changed && tracker.startedAt && tracker.last) {
      this.publishProgress(tracker.project ?? project, runId, tracker, this.composeProgress(tracker, { startedAt: tracker.startedAt }));
    }
  }

  /**
   * The aggregate from what the tracker holds.
   * @param {ReturnType<AgentRunStore['progressTracker']>} tracker @param {{ startedAt?: string | null, progress?: import('./runProgress.mjs').RunProgress }} run
   * @param {import('./runProgress.mjs').RunDeliverable[] | null} [deliverables]
   */
  composeProgress(tracker, run, deliverables = null) {
    const projection = tracker.projection;
    // A restored monitor can see a later delta before its first ledger read.
    const recorded = run.progress?.firstServerTextAt;
    if (recorded && (!tracker.firstServerTextAt || recorded < tracker.firstServerTextAt)) tracker.firstServerTextAt = recorded;
    return assembleRunProgress({
      deliverables: deliverables ?? runDeliverables(projection, null, null),
      calls: [...tracker.sessions.values()].flatMap((calls) => [...calls.values()]),
      projection,
      matrixClaims: tracker.matrix,
      children: progressChildren({ projection, kernelChildren: tracker.kernelChildren, ended: tracker.childEnds, lastActivity: tracker.activity }),
      usage: tracker.usage,
      startedAt: run.startedAt ?? tracker.startedAt ?? null,
      firstServerTextAt: tracker.firstServerTextAt,
      now: this.now().toISOString(),
    });
  }

  /**
   * Publishes one run's aggregate when it changed, at most once per
   * `progressPublishIntervalMs`, with the last change sent when the interval
   * ends — so a burst of child tool calls is one frame, and the frame after a
   * burst is never the one that was dropped.
   * Counted: evimed_run_progress_publish_failures_total.
   * @param {any} project @param {string} runId @param {ReturnType<AgentRunStore['progressTracker']>} tracker
   * @param {import('./runProgress.mjs').RunProgress} progress @param {{ force?: boolean }} [options]
   */
  publishProgress(project, runId, tracker, progress, { force = false } = {}) {
    tracker.last = progress;
    const send = () => {
      if (tracker.timer) clearTimeout(tracker.timer);
      tracker.timer = null;
      const latest = tracker.last;
      if (!latest) return;
      const digest = progressDigest(latest);
      if (digest === tracker.publishedDigest) return;
      tracker.publishedDigest = digest;
      tracker.publishedAt = Date.now();
      try {
        this.onRunProjection(project, { id: runId }, "run/progress", latest);
      } catch (error) { noteIsolatedFailure("evimed_run_progress_publish_failures_total", error); }
    };
    if (progressDigest(progress) === tracker.publishedDigest) return;
    const wait = tracker.publishedAt + this.progressPublishIntervalMs - Date.now();
    if (force || wait <= 0) {
      send();
      return;
    }
    if (!tracker.timer) {
      tracker.timer = setTimeout(send, wait);
      tracker.timer.unref?.();
    }
  }

  /**
   * Re-reads a child's own history when its head has moved, to reconcile the
   * tool calls the stream reported for it.
   *
   * Bounded twice: only a child whose kernel head advanced since its last
   * read, and at most once per `childHistoryIntervalMs` each. Read under the
   * parent's address — the only one the kernel accepts for a child.
   * @param {any} project @param {Record<string, any>} run
   * @param {ReturnType<AgentRunStore['progressTracker']>} tracker
   * @param {{ sessionId: string, asOfSeq: number }[]} childActivity
   */
  async reconcileChildCalls(project, run, tracker, childActivity) {
    const nowMs = this.now().getTime();
    for (const child of childActivity.slice(0, 16)) {
      const last = tracker.childReads.get(child.sessionId);
      if (last && (child.asOfSeq <= last.seq || nowMs - last.at < this.childHistoryIntervalMs)) continue;
      tracker.childReads.set(child.sessionId, { at: nowMs, seq: child.asOfSeq });
      if (last) tracker.activity.set(child.sessionId, nowMs);
      tracker.children.add(child.sessionId);
      let history;
      try {
        history = await this.readSessionHistory(project, child.sessionId, { wake: false, parentSessionId: run.sessionId });
      } catch {
        continue; // an unread child still counts through its live events
      }
      tracker.sessions.set(child.sessionId, mergeObservedCalls(tracker.sessions.get(child.sessionId), observedCallsFromHistory(Array.isArray(history) ? history : [])));
    }
  }

  /**
   * What the run has cost so far, for the aggregate: at most every ten
   * seconds, because it is a query against the usage ledger per poll otherwise.
   * An unattributed run reads null and the aggregate carries no usage rather
   * than a zero it did not measure.
   * @param {any} project @param {Record<string, any>} run
   * @param {ReturnType<AgentRunStore['progressTracker']>} tracker
   */
  async refreshRunUsage(project, run, tracker) {
    const nowMs = this.now().getTime();
    if (tracker.usageAt && nowMs - tracker.usageAt < 10_000) return;
    tracker.usageAt = nowMs;
    const usage = await this.readRunUsage(project, run);
    tracker.usage = usage && typeof usage === "object" && Number(usage.requests) > 0 ? normalizeRunUsage(usage) : null;
  }

  /**
   * The claim counts of the run's evidence matrices, when no claim tool has
   * reported them: re-read only when a matrix file changed, and at most every
   * fifteen seconds, because it re-reads every preserved source it quotes.
   * @param {any} project @param {ReturnType<AgentRunStore['progressTracker']>} tracker
   */
  async refreshMatrixClaims(project, tracker) {
    const nowMs = this.now().getTime();
    if (tracker.matrix && nowMs - tracker.matrix.at < 15_000) return;
    const ids = (Array.isArray(tracker.projection?.plan?.items) ? tracker.projection.plan.items : [])
      .map((/** @type {any} */ item) => String(item?.id ?? ""))
      .filter((id) => id && !id.includes("/") && !id.includes("\\") && id !== "." && id !== "..")
      .slice(0, 12);
    const paths = ids.map((id) => `${workspaceLayout.deliverablesDir}/${id}/clinical-evidence-matrix.json`);
    const summary = await matrixClaimSummary(project, paths, tracker.matrix?.key ?? null);
    tracker.matrix = summary
      ? { ...summary, at: nowMs }
      : (tracker.matrix ? { ...tracker.matrix, at: nowMs } : null);
  }

  /**
   * Records one event already attributed by RuntimeEventPump's project-scoped
   * root/child session maps. The digest, rather than a model-writable
   * workspace counter, is what the stall monitor compares on its next poll.
   * Replayed opening snapshots carry the same session/sequence pair and
   * therefore do not manufacture movement.
   * @param {{ userId: string, id: string }} project
   * @param {string} runId
   * @param {{ sessionId: string, seq: number, stream?: {attemptId: string, index: number} }} activity
   */
  noteKernelActivity(project, runId, activity) {
    if (!project?.userId || !project?.id || !runId || !activity?.sessionId || !Number.isSafeInteger(activity.seq) || activity.seq < 0) return;
    if (activity.stream && (!activity.stream.attemptId || !Number.isSafeInteger(activity.stream.index) || activity.stream.index < 0)) return;
    const key = `${project.userId}\0${project.id}\0${runId}`;
    this.kernelActivities.set(
      key,
      createHash("sha256").update(JSON.stringify([activity.sessionId, activity.seq, ...(activity.stream ? [activity.stream.attemptId, activity.stream.index] : [])])).digest("hex"),
    );
  }

  async recordProgress(project, run) {
    let history;
    try {
      history = await this.readSessionHistory(project, run.sessionId, { wake: false });
    } catch (error) {
      // "Could not read" is not "did not move". Returning false for both fed the
      // stall counter on every failed read, so a run that was working normally
      // through a spell of 502s from its runtime was closed as
      // runtime_monitor_stalled — indistinguishable from one that had actually
      // died, with nothing anywhere recording that a read had failed. Unknown is
      // its own answer: the counter is left alone and the failure is said out
      // loud.
      process.stderr.write(
        `agent run progress unreadable for ${run.id}: ${error?.code ?? (error instanceof Error ? error.message : String(error))}\n`,
      );
      return null;
    }
    if (!Array.isArray(history)) return null;
    // A run adopted before its first message could be read learns what it
    // asked here, on the first poll that can read it (C3).
    if (run.question == null) {
      const asked = firstUserText(run, history);
      if (asked) await this.recordRunLabels(project, run.id, { question: asked }).catch(() => {});
    }
    history = runHistory(run, history);
    const messages = history.length;
    const toolCalls = history.reduce(
      (total, message) => total + (message?.parts ?? []).filter((part) => part?.type === "tool").length,
      0,
    );

    // The run's own projection is still read on the monitor's existing cycle
    // for UI frames and durable diagnostics. It cannot prove liveness: it is a
    // workspace document the model can influence. Child liveness comes from
    // RuntimeEventPump's authenticated, project/run-attributed sequence below.
    const runSide = await this.readRunSideActivity(project, run);
    const activity = runSide.signature;
    const eventActivity = this.kernelActivities.get(`${project.userId}\0${project.id}\0${run.id}`) ?? null;
    const tracker = this.progressTracker(run.id);
    tracker.project = project;
    tracker.startedAt = run.startedAt;
    // A question the model asked the person and is waiting on (attended mode): its two edges are told once each (E2 A2).
    const asked = pendingQuestionCall(history);
    const held = tracker.question?.callId ?? null;
    if (asked !== held) {
      tracker.question = asked ? { callId: asked } : null;
      if (held) await this.#noteQuestion(project, run, held, false);
      if (asked) await this.#noteQuestion(project, run, asked, true);
    }
    if (runSide.projection) tracker.projection = runSide.projection;
    const nowMs = this.now().getTime();
    // Which children to ask the kernel about. The projection names the ones a
    // delegation recorded; the event stream names the ones the kernel itself
    // announced on the parent's log. Both are only *candidates*: the kernel's
    // session list must confirm each one's parent before its head counts.
    const candidates = [...new Set([...runSide.childSessionIds, ...tracker.children])].slice(0, 64);
    // And every few seconds, children nothing named yet. A child the kernel
    // lists under this run's root session and created after this run began is
    // this run's work — the case F4 was: a delegated child writing every
    // minute that no projection row and no stream event had named.
    const discover = nowMs - tracker.discoveredAt >= this.childDiscoveryIntervalMs;
    if (discover) tracker.discoveredAt = nowMs;
    let childActivity = [];
    let childActivityUnreadable = false;
    if (candidates.length > 0 || discover) {
      try {
        const observed = await this.readChildSessionActivity(
          project,
          run.sessionId,
          candidates,
          discover ? { discoverSince: Date.parse(run.startedAt) - 5_000 } : {},
        );
        const allowed = new Set(candidates);
        childActivity = (Array.isArray(observed) ? observed : []).filter((child) =>
          (allowed.has(child?.sessionId) || child?.discovered === true)
          && typeof child?.sessionId === "string"
          && child.sessionId.length > 0
          && child.sessionId.length <= 512
          && Number.isSafeInteger(child?.asOfSeq)
          && child.asOfSeq >= 0,
        ).map((child) => ({
          sessionId: child.sessionId,
          asOfSeq: child.asOfSeq,
          running: child.running === true,
        })).slice(0, 256).sort((left, right) => left.sessionId.localeCompare(right.sessionId, "en"));
      } catch {
        // An unreadable catalogue is unknown activity, never proof of a stall
        // and never permission to trust the projection's own counters — when
        // there was a child to ask about. A discovery read that fails finds
        // nothing, which is what it found before it existed.
        if (candidates.length > 0) childActivityUnreadable = true;
      }
    }
    // The aggregate a reader sees, before any stall arithmetic: it is a
    // statement of what was observed, and a poll that cannot tell whether the
    // run moved can still say what it has done.
    tracker.sessions.set(run.sessionId, mergeObservedCalls(tracker.sessions.get(run.sessionId), observedCallsFromHistory(history)));
    if (!childActivityUnreadable) {
      tracker.kernelChildren = childActivity.map((child) => ({ sessionId: child.sessionId, running: child.running }));
      for (const child of childActivity) tracker.children.add(child.sessionId);
      await this.reconcileChildCalls(project, run, tracker, childActivity);
    }
    await this.refreshMatrixClaims(project, tracker).catch(() => {});
    await this.refreshRunUsage(project, run, tracker).catch(() => {});
    const progress = this.composeProgress(tracker, run);
    this.publishProgress(project, run.id, tracker, progress);
    if (childActivityUnreadable) return null;
    const kernelKey = `${project.userId}\0${project.id}\0${run.id}`;
    const heads = this.childKernelHeads.get(kernelKey) ?? new Map();
    let childAdvanced = false;
    let runningChildBaselined = false;
    for (const child of childActivity) {
      const previous = heads.get(child.sessionId);
      // First sight is the server-owned binding and baseline, not progress.
      // Re-adding a historical child or changing its running flag therefore
      // cannot reset the stall clock; only a later kernel sequence may.
      if (previous === undefined && heads.size < maxObservedChildSessions) {
        heads.set(child.sessionId, child.asOfSeq);
        if (child.running) runningChildBaselined = true;
      }
      else if (child.asOfSeq > previous) {
        heads.set(child.sessionId, child.asOfSeq);
        childAdvanced = true;
      }
    }
    this.childKernelHeads.set(kernelKey, heads);
    // A newly authenticated running child is neither movement nor stillness:
    // its current head is the baseline. Preserve the existing idle count for
    // this poll so a retry that appears at N-1 does not die before its next
    // kernel sequence, while the hard unique-child cap prevents churn from
    // buying unbounded grace.
    if (runningChildBaselined && !childAdvanced) return null;
    if (childAdvanced) {
      this.childKernelActivities.set(
        kernelKey,
        createHash("sha256").update(JSON.stringify([...heads].sort(([left], [right]) => left.localeCompare(right, "en")))).digest("hex"),
      );
    }
    const childActivityDigest = this.childKernelActivities.get(kernelKey) ?? null;
    const kernelActivity = eventActivity || childActivityDigest
      ? createHash("sha256").update(JSON.stringify({ eventActivity, childActivity: childActivityDigest })).digest("hex")
      : null;

    const stillByHistory = messages === (run.observedMessages ?? 0) && toolCalls === (run.observedToolCalls ?? 0);
    const stillByRunSide = activity === null || activity === (run.observedRunSideActivity ?? null);
    const stillByKernel = kernelActivity === null || kernelActivity === (run.observedKernelActivity ?? null);
    // Unreadable is neither moved nor still. Returning `false` here would make
    // a corrupt projection feed the stall counter, which is the same mistake
    // the history read already learned not to make one function up.
    if (runSide.unreadable && stillByHistory && stillByKernel) return null;
    if (stillByHistory && stillByRunSide && stillByKernel) return false;
    await withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const current = foldEvents(events, prefix?.runs).get(run.id);
      if (!current || current.status !== "running") return;
      const event = {
        event: "progress",
        id: run.id,
        at: this.now().toISOString(),
        messages,
        toolCalls,
        trustedProgressAt: !stillByHistory || !stillByKernel ? this.now().toISOString() : current.lastTrustedProgressAt ?? null,
        ...(activity === null ? {} : { runSideActivity: activity }),
        ...(kernelActivity === null ? {} : { kernelActivity }),
        // The aggregate, stored so a reader who opens the run later (or a
        // restarted control plane) sees the last observed picture. The plan
        // is stored once, beside the snapshot, never inside it twice.
        ...(progress.deliverables.length ? { deliverables: progress.deliverables } : {}),
        snapshot: withoutDeliverables(progress),
      };
      // Superseded gauges leave the writable segment on every append path.
      // Earlier segments remain intact; their later gauges still fold last.
      await this.writeLedger(project, event);
      if (runIsStalled(current) && (!stillByHistory || !stillByKernel)) {
        const resumed = foldEvents([...events, event], prefix?.runs).get(run.id);
        if (resumed) this.notifyState(project, resumed);
      }
    });
    // The projection is still recorded and published, but it is a workspace
    // document the model can influence. Only root history or an authenticated
    // DSH event may reset the stall counter.
    return !stillByHistory || !stillByKernel;
  }

  /**
   * Whether the kernel's own session log shows that none of a run's prompts
   * ever arrived. Only a history that was read counts: an unreadable one is
   * not evidence either way.
   * @param {any} project @param {any} run @returns {Promise<boolean>}
   */
  async promptNeverLanded(project, run) {
    let history;
    try {
      history = await this.readSessionHistory(project, run.sessionId, { wake: false });
    } catch {
      return false;
    }
    if (!Array.isArray(history)) return false;
    const requests = new Set(run.kernelRequestIds ?? []);
    if (!requests.size) return false;
    return !history.some((message) => workloadInput(message) && requests.has(message.info?.sourceRequestId));
  }

  scheduleMonitor(project, runId) {
    return this.independentWork(() => this.scheduleIndependentMonitor(project, runId));
  }

  scheduleIndependentMonitor(project, runId) {
    if (this.closing || this.monitors.has(runId)) return;
    let canceled = false;
    /**
     * Wakes the monitor out of its inter-poll sleep.
     *
     * Without it, cancelling a monitor only takes effect at the *next* poll,
     * a whole interval away — so shutdown either returned while
     * the monitor was still writing to the project's storage, or would have had
     * to wait out the interval. The first is what happened: a canceled monitor
     * mid-`finishInternal` kept running after its project directory was gone.
     * @type {(() => void) | null}
     */
    let wake = null;
    const promise = (async () => {
      let idlePolls = 0;
      // Once per run: a notice repeated every poll is a log, not a notice.
      let stallNoticed = false;
      // eslint-disable-next-line no-unmodified-loop-condition -- set by the cancel closure registered below
      for (let poll = 0; poll < this.monitorMaxPolls && !canceled; poll += 1) {
        const runs = await this.list(project);
        const run = runs.find((item) => item.id === runId);
        if (!run || run.status !== "running") return;
        // The wall clock, not the poll count, ends a run (E2-liveness-1): a monitor begun again after a restart starts its polls
        // from zero, its run's deadline does not move. The kernel's own record is read first (`endPastDeadline`).
        if (this.now().getTime() >= this.runDeadlineOf(run)) {
          await this.endPastDeadline(project, run);
          return;
        }
        const reconciled = await this.reconcileSession(project, run.sessionId, run.id);
        if (reconciled?.status !== "running") return;
        // A ledger of started/dispatch/finished cannot tell a run that is
        // working from one that died an hour ago, so both wait out the full
        // timeout. Record what is observably happening, and stop early once
        // nothing has happened for long enough that nothing will.
        // Three outcomes, not two: it moved, it did not move, or we could not
        // tell. Only the middle one is evidence of a stall.
        // Reconciliation may have appended progress. Compare against the
        // record it just returned, not the stale pre-reconciliation snapshot;
        // otherwise the same counters look new on every poll and a dead run
        // reaches the global timeout instead of the stall threshold.
        const moved = reconciled.baselinePending ? null : await this.recordProgress(project, reconciled).catch(() => null);
        if (moved === true) idlePolls = 0;
        else if (moved === false) idlePolls += 1;
        // A stall threshold is a guess about what "long enough that nothing
        // more will happen" means, and it was ending runs on that guess. A
        // clinical review spends whole stretches inside one tool call with no
        // counter moving, and the run this ended still had its files on disk —
        // the same shape as the delivery complaint, arriving through the
        // monitor instead of the gate. Principle #4 says a check ships as a
        // notice until an observed distribution earns it the right to block.
        //
        // So the threshold now says so, once, and the run carries on.
        // Termination belongs to the run's wall-clock deadline (`deadlineAt`,
        // 24 hours by default), which is a budget rather than an inference
        // about liveness, and whose terminal path already publishes whatever
        // the workspace holds.
        //
        // A run waiting on the person's answer to its question is not stalled: it is waiting for them, the inbox says a question
        // is waiting (`onQuestionPending`), and the notice below says that instead of "no observable progress" (E2 A2).
        const waitingOnPerson = Boolean(this.progressTrackers.get(runId)?.question);
        if (this.monitorStallPolls > 0 && idlePolls >= this.monitorStallPolls && !stallNoticed && waitingOnPerson) {
          stallNoticed = true;
          const minutes = Math.round((idlePolls * this.monitorIntervalMs) / 60_000);
          const sentence = `这次运行在等你回答它提出的问题，已经等了约 ${minutes} 分钟。回答后它会接着做；不需要的话也可以停止它，已经写出的文件不会丢失。`;
          await this.appendQualityNotices(project, runId, [
            runNotice("run_waiting_for_answer", sentence, { detail: sentence }),
          ]).catch(() => null);
        }
        if (this.monitorStallPolls > 0 && idlePolls >= this.monitorStallPolls && !stallNoticed) {
          stallNoticed = true;
          // A prompt the kernel never received is not a stalled run: there is
          // no run. When the acceptance answer never came (`unknown`) and the
          // kernel's own log of the session still holds no message carrying
          // any of this run's request ids a whole stall threshold later, that
          // is the kernel's record, not a guess about liveness. It held the
          // learning project for a day's monitor budget with nothing running
          // (2026-09-21: acceptance timed out on a host out of swap, no
          // message ever landed, every later lesson waited behind it).
          if (reconciled.dispatchStatus === "unknown" && await this.promptNeverLanded(project, reconciled)) {
            await this.finishInternal(project, runId, { status: "failed", errorCode: "runtime_prompt_lost", artifacts: [] });
            return;
          }
          const minutes = Math.round((idlePolls * this.monitorIntervalMs) / 60_000);
          // Says what was measured and nothing else. It used to add 「工作区
          // 也没有变化」, which nothing here ever checks — and in F4 it was shown
          // while a child wrote a file every minute. What the counter does
          // read is the parent's messages and tool calls, the kernel's events
          // for the parent and every child it attributed, and each child's
          // head in the kernel's own session list.
          const sentence = `这次运行已有约 ${minutes} 分钟没有可观测的进展：主会话和各子任务都没有新消息、也没有新工具调用。运行仍在继续，没有被终止；如果确认它确实卡住了，可以停止它，已经写出的文件不会丢失。`;
          await this.appendQualityNotices(project, runId, [
            runNotice("run_stall_observed", sentence, { detail: sentence }),
          ]).catch(() => null);
        }
        // Checked here as well as in the loop condition. A cancel that lands
        // while a poll is in flight would otherwise be followed by a sleep that
        // nothing wakes — the loop only re-reads `canceled` after it — so the
        // shutdown waiting on this monitor would wait out a full interval.
        if (canceled) return;
        await (this.monitorWait
          ? this.monitorWait(this.monitorIntervalMs, (end) => { wake = end; })
          : new Promise((resolve) => {
            const timer = setTimeout(resolve, this.monitorIntervalMs);
            timer.unref?.();
            wake = () => {
              clearTimeout(timer);
              resolve(undefined);
            };
          }));
        wake = null;
      }
      // The poll budget ran out: the run is ended as overdue, and its kernel turn stopped with it (E8-13).
      if (!canceled) await this.endOverdue(project, runId, "monitor");
    })().catch(async (error) => {
      // Nobody awaits this promise. It is stored in `this.monitors` so shutdown
      // can wait on it — and `closeProject` does `await monitor?.promise?.catch()`
      // — but on the detached path a rejection here is an unhandled rejection,
      // which Node turns into process exit.
      //
      // That is not theoretical. Production crash-looped 48 times on
      // 2026-08-30: startup adopted the previous life's running runs, a monitor
      // called through to the runtime controller, the controller answered 502
      // `runtime_cleanup_failed`, and the whole web boundary died two seconds
      // after it began listening. An orphaned container that will not go away
      // is a housekeeping problem; it took down the API for every user.
      //
      // A monitor observes one run. Its failures belong to that run.
      const code = error instanceof HttpError ? error.code : "runtime_monitor_failed";
      process.stderr.write(`${JSON.stringify({
        at: new Date().toISOString(), event: "agent_run.monitor_failed", runId, code,
      })}\n`);
      try {
        await this.finishInternal(project, runId, {
          status: "failed",
          errorCode: code,
          artifacts: [],
        });
      } catch {
        // The ledger write failing is the second failure of the same run, and
        // there is no third place to report it. It must not re-throw: that
        // would land back here as the very unhandled rejection this catch
        // exists to prevent.
      }
    }).finally(() => {
      if (this.monitors.get(runId)?.promise === promise) this.monitors.delete(runId);
    });
    this.monitors.set(runId, { promise, cancel: () => { canceled = true; wake?.(); } });
  }

  /**
   * Re-arms observation for every run a previous process left running.
   *
   * A restarted control plane used to forget its in-flight runs entirely: the
   * startup orphan sweep killed their containers, and nothing ever monitored
   * them again, so a run whose turn had already completed -- deliverables,
   * summary and all on disk -- sat "running" in the ledger forever. Observed
   * live on 2026-08-26: the sweep reaped the container at 14:18:40 and the
   * run's last ledger event stayed a progress row from 12:42.
   *
   * Adoption is just `scheduleMonitor`, which is idempotent per run id. A
   * monitor whose container is gone hits `runtime_not_running` on its first
   * read and finishes the run from the durable record -- the same bridge a
   * mid-run container death crosses; one that finds the container alive keeps
   * observing as if the restart never happened. Called after the orphan sweep,
   * not before, so the monitors read a world the sweep is done rearranging.
   *
   * @param {readonly any[]} projects
   * @returns {Promise<{ adopted: number }>}
   */
  /**
   * A kernel session this control plane did not start, recorded as a run.
   *
   * The browser application creates sessions directly on the kernel. Before
   * this they existed nowhere in the ledger: the event pump followed only what
   * a dispatch had registered, so such a session was never followed, its events
   * reached no `/api/runs/:id/events` subscriber, and any approval it asked for
   * was declined by a control plane that could not route it.
   *
   * Adopted as `open-domain` with no agent, because nobody chose one, and with
   * `verification: "unchecked"` from the first event rather than at the end.
   * That value already means "a layer did not run at all", and no layer can run
   * here: the delivery gate checks a deliverable contract, and a session typed
   * into a chat box declares none. Recording it as an ordinary run would make
   * ungated work indistinguishable from work that passed.
   *
   * @param {Record<string, any>} project @param {string} sessionId
   * @param {{ question?: string|null, effectiveAgentId?: string|null, effectiveAgentVersion?: string|null, effectiveRuntimeAgent?: string|null, effectiveRouteReason?: string|null, estimatedMinutes?: { min: number, max: number } | null, forkedFrom?: string | null, transcript?: import('@evimed/domain').RunTranscript, routeTurn?: (text: string, input?: {requestIds:string[]}) => Promise<any> }} [routed]
   */
  async adoptRuntimeSession(project, sessionId, routed = {}) {
    const id = safeId(sessionId, "runtime session id");
    await this.sourceDeletion?.assertAvailable(project, id);
    if (routed.transcript) return this.adoptRuntimeTurns(project, id, routed.transcript, routed.routeTurn, { forkedFrom: routed.forkedFrom ?? null });
    const existing = (await this.list(project)).find((run) => run.sessionId === id);
    if (existing) return existing;
    // A session this control plane is starting is announced by the kernel
    // before the dispatch has written its run, so "no run yet" does not mean
    // "nobody owns it". What does mean that is the research session: a
    // dispatch binds one first and refuses without it, and a session typed
    // into the browser application has none. Adopting on the ledger alone
    // raced every dispatch and took the session out from under it -- the run
    // that followed was refused with `agent_run_active`.
    if (await this.researchSessions.get(project, id)) return null;
    // `reserveRun` rather than `createRun`: the latter forwards only the cursor
    // and the dispatch id, so the route reason that marks this run adopted --
    // the field `reserveRun` itself reads to decide a later dispatch may take
    // the session over -- would have been dropped on the way in.
    const { run } = await this.reserveRun(project, {
      sessionId: id,
      mode: "open-domain",
      agentId: null,
      agentVersion: null,
      runtimeAgent: null,
    }, {
      baselineCursor: null,
      question: routed.question ?? null,
      estimatedMinutes: routed.estimatedMinutes ?? null,
      effectiveAgentId: routed.effectiveAgentId ?? null,
      effectiveAgentVersion: routed.effectiveAgentVersion ?? null,
      effectiveRuntimeAgent: routed.effectiveRuntimeAgent ?? null,
      // The route reason still says the session was adopted, and now also says
      // where it was routed, because both are true and a reader needs both:
      // `adopted:runtime-ui` alone could not tell a graded run from an ungraded
      // one.
      // Joined with `:` because the reason pattern allows it and `+` is not in
      // the character class -- a reason the ledger refuses is a run that cannot
      // be written at all.
      effectiveRouteReason: routed.effectiveRouteReason
        ? `${adoptedRouteReason}:${routed.effectiveRouteReason}`.slice(0, 64)
        : adoptedRouteReason,
    });
    // Every run left `running` has a monitor, whether or not a contract could
    // be selected: the poll ceiling is what ends a run, and a run with no
    // timer would stay "in progress" until something else listed the project.
    this.scheduleMonitor(project, run.id);
    if (!routed.effectiveRuntimeAgent) {
      // Nothing to grade against: no text to route, so no contract. Said in the
      // one machine-readable field rather than left to look like a pass.
      await this.appendQualityNotices(project, run.id, [
        runNotice("run_adopted_unchecked",
          "Adopted from the runtime's own browser application with no readable first message, so no deliverable contract could be selected and the delivery gate did not run on this session.",
          { detail: "这次对话没有可读的首条提问，无法匹配交付契约，所以没有做交付核验。" }),
      ], { unchecked: true });
    }
    return (await this.list(project)).find((item) => item.id === run.id) ?? run;
  }

  /**
   * Record a researcher's mid-run correction, before the kernel is told.
   *
   * Hidden knowledge: this is deliberately *not* a second dispatch. A dispatch
   * creates a run, a run binds a deliverable contract, and one research session
   * may have one active run — which is why `agent_run_active` refuses a second
   * one and why that refusal stays exactly as it is. A correction is input to
   * the run that is already going, attributed to it, graded by the contract it
   * already has. The published implementations of this feature agree on the
   * same shape: a steered message belongs to the response it steers, not to a
   * turn of its own, because splitting it off is what makes a later compaction
   * summarise away one half of a modified instruction.
   *
   * Bounded per run. A client that could correct without limit could keep a
   * run alive indefinitely, and every correction is another thing the run must
   * hold in a context it is already spending.
   *
   * Written before the prompt is sent, like the repair path: a request id the
   * ledger has not seen cannot be matched to the run it belongs to.
   *
   * `text` is what the researcher typed, kept on the run with the request it went by (`steers`): the loop learns from their words, and
   * a count says only that there were some.
   *
   * @param {any} project @param {string} runId @param {string} requestId @param {string} [text]
   */
  async recordCorrection(project, runId, requestId, text = "") {
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const run = foldEvents(events, prefix?.runs).get(runId);
      if (!run || run.status !== "running") {
        throw new HttpError(409, "agent_run_not_running", "The run is no longer accepting corrections.");
      }
      if ((run.corrections ?? 0) >= MAX_RUN_CORRECTIONS) {
        throw new HttpError(409, "agent_run_correction_limit", `A run accepts at most ${MAX_RUN_CORRECTIONS} corrections.`);
      }
      const event = { event: "kernel-request", id: runId, kind: "steer", requestIds: [storedKernelRequestId(requestId)],
        ...(steerTextOf(text) ? { steerText: steerTextOf(text), steerAt: new Date().toISOString() } : {}) };
      await this.writeLedger(project, event);
      const updated = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, updated);
      return structuredClone(updated);
    });
  }

  /**
   * Count a message the researcher steered into a running turn from the
   * kernel's own window (`session/prompt` with `mode: "steer"`, seen by the
   * frame proxy). Returns the run it was counted on, or null when the session
   * has no running run.
   *
   * Hidden knowledge: until 2026-09-28 nothing counted these. `corrections`
   * moved only through `recordCorrection`, which only `POST
   * /api/agent-runs/:id/steer` and the messaging channel call — and the page has
   * no caller of that route (`steerWebAgentRun` is defined and never used). The
   * hosted conversation is the kernel frame, whose composer sends a steer as a
   * plain `session/prompt` over the mux, so the learning loop's correction
   * trigger (`learningTriggers.mjs`) had no in-run source at all.
   *
   * An observation, not a gate, and deliberately unlike `recordCorrection`:
   *
   *  - Nothing is refused. The kernel accepts the message whatever this says;
   *    the count only records that it arrived while the ledger held a running
   *    run for the session. Whether it was a correction is the distillation's
   *    judgement, read from the transcript.
   *  - The request id is not bound to the run (`kernelRequestIds`). The
   *    kernel's steer is best-effort — a turn whose window has closed turns it
   *    into the next queued turn — and a bound id would pull that next turn's
   *    history into this run (`runHistory`). The transcript, not this count,
   *    decides which turn a message belongs to. The id is kept on the event
   *    only so the same submission is not counted twice.
   *  - Saturates at `MAX_RUN_CORRECTIONS`. The trigger needs one; the ledger has
   *    a hard ceiling, and a keyboard must not be able to fill it.
   *
   *  - Keeps the words (`text`, as typed, cut at `STEER_TEXT_CHARS`) beside the count: a steer is the researcher's own correction of
   *    the run, and the loop needs what it said, not how often (`learningEvidence.mjs`, 2026-10-23).
   *
   * @param {any} project @param {string} sessionId @param {string} requestId @param {string} [text]
   * @returns {Promise<any | null>}
   */
  async recordSteeredInput(project, sessionId, requestId, text = "") {
    if (typeof sessionId !== "string" || !sessionId || typeof requestId !== "string" || !requestId) return null;
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const running = [...foldEvents(events, prefix?.runs).values()]
        .filter((run) => run.sessionId === sessionId && run.status === "running")
        .sort((left, right) => String(right.startedAt).localeCompare(String(left.startedAt)));
      const run = running[0];
      if (!run) return null;
      const counted = prefix?.correctionKeys.has(ledgerInputKey(run.id, requestId)) || events.some((event) => event.event === "kernel-request" && event.id === run.id && event.kind === "steer"
        && (event.steerRequestId === requestId || (Array.isArray(event.requestIds) && event.requestIds.includes(requestId))));
      if (counted || (run.corrections ?? 0) >= MAX_RUN_CORRECTIONS) return structuredClone(run);
      const event = { event: "kernel-request", id: run.id, kind: "steer", source: "runtime-ui", steerRequestId: storedKernelRequestId(requestId),
        ...(steerTextOf(text) ? { steerText: steerTextOf(text), steerAt: new Date().toISOString() } : {}) };
      await this.writeLedger(project, event);
      const updated = foldEvents([...events, event], prefix?.runs).get(run.id);
      this.notifyState(project, updated);
      return structuredClone(updated);
    });
  }

  async recordConsumedInput(project, runId, input, parts) {
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const run = foldEvents(events, prefix?.runs).get(runId);
      if (!run || run.automated || !run.inputAttribution?.inputs?.some(item => item.referenceId === input.referenceId && item.inputSeq === input.inputSeq)
        || prefix?.inputKeys.has(ledgerInputKey(runId, input.sourceRequestId))
        || events.some(event => event.event === "kernel-request" && event.id === runId && event.steerRequestId === input.sourceRequestId)
        || (run.corrections ?? 0) >= MAX_RUN_CORRECTIONS) return structuredClone(run);
      const text = parts.slice(0, input.originalParts).filter(part => part.type === "text").map(part => part.text).join("\n");
      if (!text || createHash("sha256").update(JSON.stringify(text)).digest("hex") !== input.originalTextDigest) return structuredClone(run);
      const event = { event: "kernel-request", id: runId, kind: "steer", source: "native-consumed", steerRequestId: storedKernelRequestId(input.sourceRequestId),
        inputReceipt: {referenceId:input.referenceId,actor:input.actor,inputSeq:input.inputSeq,turnStartSeq:run.nativeTurn.startSeq,originalTextDigest:input.originalTextDigest},
        ...(steerTextOf(text) ? { steerText: steerTextOf(text), steerAt: new Date().toISOString() } : {}) };
      await this.writeLedger(project, event);
      return structuredClone(foldEvents([...events, event], prefix?.runs).get(runId));
    });
  }
  /** Persist a repair's native request identity before sending it. */
  async recordKernelRequest(project, runId, requestId) {
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const run = foldEvents(events, prefix?.runs).get(runId);
      if (!run || run.status !== "running") throw new HttpError(409, "agent_run_active", "The run is no longer accepting repair prompts.");
      const event = { event: "kernel-request", id: runId, requestIds: [storedKernelRequestId(requestId)] };
      await this.writeLedger(project, event);
      const updated = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, updated);
      return structuredClone(updated);
    });
  }

  /** A captured legacy baseline identifies its first consumed user input. */
  async bindLegacyKernelRequests(project, runId, requestIds) {
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const run = foldEvents(events, prefix?.runs).get(runId);
      if (!run || run.kernelRequestIds?.length) return structuredClone(run);
      const event = { event: "kernel-request", id: runId, requestIds: requestIds.map(storedKernelRequestId) };
      await this.writeLedger(project, event);
      const updated = foldEvents([...events, event], prefix?.runs).get(runId);
      this.notifyState(project, updated);
      return structuredClone(updated);
    });
  }

  /** Persist observed tool provenance before the kernel can disappear. */
  async recordNativeWorkflow(project, run, history) {
    const evidence = nativeWorkflowEvidence(run, history);
    if (!evidence) return structuredClone(run);
    const candidate = { ...run, nativeWorkflow: evidence };
    const projection = await readRunStateProjection(project, project.workspaceDir, candidate);
    const scoped = projection.state === "read" ? projection.projection : null;
    if (scoped) evidence.kernelRunId = scoped.runId;
    else {
      // The projection could not be scoped to this input, so the workflow's id
      // is looked for in a receipt. Receipts are filed by run: the run the
      // session's projection names is where this session's would be (read
      // as the file says, not as this input's proof scopes it), and a run that
      // predates per-run receipts left the project-wide one.
      const named = await readRunStateProjection(project, project.workspaceDir, { ...candidate, nativeTurn: null, id: "" });
      const hint = named.state === "read" && named.projection?.sessionId === run.sessionId ? named.projection.runId : null;
      const receipt = await readValidatedReceipt(project, typeof hint === "string" && hint ? [hint] : []);
      const current = receipt ? scopeNativeReceipt(receipt, candidate) : null;
      if (current && !(await verifiedReceiptArtifacts(project, current)).mismatched.length) evidence.kernelRunId = current.runId;
    }
    return withProjectStorageMutation(project, async () => {
      const { events, prefix } = await this.readLedger(project);
      const current = foldEvents(events, prefix?.runs).get(run.id);
      if (!current || current.status !== "running") return structuredClone(current ?? run);
      const previousSeq = current.nativeWorkflow?.throughSeq
        ?? Number(current.nativeWorkflow?.throughMessage?.replace(/^seq_/, ""));
      if (Number.isFinite(previousSeq) && evidence.throughSeq <= previousSeq) return structuredClone(current);
      if (JSON.stringify(current.nativeWorkflow) === JSON.stringify(evidence)) return structuredClone(current);
      const event = { event: "native-workflow", id: run.id, evidence };
      await this.writeLedger(project, event);
      return structuredClone(foldEvents([...events, event], prefix?.runs).get(run.id));
    });
  }

  /**
   * Observe committed user inputs. Queueing, steering and sending remain the
   * kernel's job; request identities already in our ledger belong to dispatch
   * or repair, and multiple user inputs in one kernel turn are steering.
   * @param {any} project @param {string} sessionId
   * @param {import('@evimed/domain').RunTranscript} transcript
   * @param {(text: string, input?: {requestIds:string[]}) => Promise<any>} [routeTurn]
   * @param {{ forkedFrom?: string | null }} [options] the session this one was forked from
   */
  async adoptRuntimeTurns(project, sessionId, transcript, routeTurn = async () => ({}), { forkedFrom = null } = {}) {
    if (transcript.sessionId !== sessionId) throw new HttpError(400, "invalid_agent_run", "Runtime transcript identity does not match.");
    const binding = await this.researchSessions.get(project, sessionId);
    // A fork begins with a copy of the session it branched from. Those turns
    // are that session's runs already; only what came after the cut is work
    // done here.
    const seedEnd = Number.isSafeInteger(transcript.seedEndSeq) ? Number(transcript.seedEndSeq) : -1;
    const turns = (transcript.turns ?? []).map((turn) => ({
      ...turn,
      inputs: transcript.messages.filter((message) => message.turnStartSeq === turn.startSeq && workloadInput({ role: message.role, info: message })),
    })).filter((turn) => turn.inputs.length > 0 && turn.startSeq > seedEnd);
    const knownRuns = await this.list(project);
    const source = forkedFrom && /^[A-Za-z0-9_-]{1,128}$/.test(forkedFrom) ? forkedFrom : null;
    const notifiedLegacy = new Set();
    for (const [index, turn] of turns.entries()) {
      const first = turn.inputs[0];
      const requestIds = turn.inputs.map((message) => message.sourceRequestId).filter((id) => typeof id === "string" && id);
      let run = knownRuns.find((item) => item.sessionId === sessionId && (
        requestIds.length
          ? requestIds.some((id) => (item.kernelRequestIds ?? []).includes(id))
          : !item.kernelRequestIds?.length && item.nativeTurn?.startSeq === turn.startSeq
      ));
      if (run?.nativeTurn && requestIds.length
        && (run.nativeTurn.startSeq !== turn.startSeq || run.nativeTurn.userSeq !== first.seq)) {
        const ownedId = run.id;
        run = await withProjectStorageMutation(project, async () => {
          const { events, prefix } = await this.readLedger(project);
          const current = foldEvents(events, prefix?.runs).get(ownedId);
          if (!current || !requestIds.some((id) => current.kernelRequestIds?.includes(id))) {
            throw new HttpError(409, "runtime_input_changed", "The migrated turn no longer has its recorded request identity.");
          }
          const event = { event: "runtime-turn", id: ownedId, nativeTurn: { startSeq: turn.startSeq, userSeq: first.seq }, requestIds, rebased: true };
          await this.writeLedger(project, event);
          return structuredClone(foldEvents([...events, event], prefix?.runs).get(ownedId));
        });
        knownRuns[knownRuns.findIndex((item) => item.id === ownedId)] = run;
      }
      if (!run) {
        const legacyOrdinary = knownRuns.filter((item) => item.sessionId === sessionId && item.dispatchId && !item.kernelRequestIds?.length);
        const legacyBaseline = (item) => {
          if (item.baselineCursor === null) return turns.some((candidate) => candidate.turn === 1) ? -1 : null;
          const cursor = /^seq_(\d+)$/.test(item.baselineCursor ?? "") ? Number(item.baselineCursor.slice(4)) : null;
          return cursor != null && transcript.messages.some((message) => message.seq === cursor) ? cursor : null;
        };
        const unknownLegacy = legacyOrdinary.some((item) => legacyBaseline(item) == null);
        const matches = legacyOrdinary.filter((item) => {
          const cursor = legacyBaseline(item);
          return cursor != null && turns.find((candidate) => candidate.startSeq > cursor)?.startSeq === turn.startSeq;
        });
        if (matches.length === 1 && requestIds.length && !unknownLegacy) {
          const legacyProject = await this.resolveRunProject(project, matches[0]);
          if (!legacyProject) continue;
          run = await this.bindLegacyKernelRequests(legacyProject, matches[0].id, requestIds);
          knownRuns[knownRuns.findIndex((item) => item.id === run.id)] = run;
        } else if (matches.length > 1 || unknownLegacy) {
          const notice = runNotice("run_legacy_unattributed",
            "Native replay could not be attributed because a legacy ordinary run has no unique verifiable input boundary.");
          for (const item of legacyOrdinary) if (!item.qualityNotices?.some((existing) => noticeText(existing) === notice.text) && !notifiedLegacy.has(item.id)) {
            const legacyProject = await this.resolveRunProject(project, item);
            if (!legacyProject) continue;
            await this.appendQualityNotices(legacyProject, item.id, [notice], { unchecked: true });
            notifiedLegacy.add(item.id);
          }
          continue;
        }
      }
      if (!run) {
        // The pre-turn ledger adopted exactly the first input of a session.
        // Bind that historical row once instead of replaying it as new work.
        const legacy = index === 0 ? knownRuns.find((item) => item.sessionId === sessionId && !item.nativeTurn
          && String(item.effectiveRouteReason ?? "").startsWith(adoptedRouteReason)) : null;
        const question = first.parts.map((part) => part.type === "text" ? part.text : "").join(" ").trim();
        const continuation = first.source === "loopx-continuation";
        // A scheduled task's delivery (`@deepseek-ai/dsh-schedule`): nobody dispatched it and nobody is at it. The person asked for it when
        // they made the task, so it is told in the inbox; it is not their words, so it teaches nothing and goes to no classifier.
        const scheduled = first.source === "schedule";
        // A late answer to a question the model left pending: the person answered in the page, and the work goes on under the
        // turn that asked (its question, its contract), attended and charged like any turn of theirs.
        const reply = first.source === "user-question-reply";
        const goalId = continuation && typeof first.loopxGoalId === "string" && loopxGoalIdPattern.test(first.loopxGoalId) ? first.loopxGoalId : null;
        const previous = continuation ? goalAnchorRun(knownRuns, transcript, sessionId, turn, goalId)
          : reply ? replyAnchorRun(knownRuns, transcript, sessionId, turn, typeof first.answeredCallId === "string" ? first.answeredCallId : null) : null;
        // Keep the initiating research contract; heartbeat text is not a new specialty request.
        const routed = legacy ? {} : continuation ? { ...previous, effectiveRouteReason: "loopx-continuation" }
          : reply ? { ...previous, effectiveRouteReason: "ask-user-reply" }
          : scheduled ? { effectiveRouteReason: SCHEDULE_ROUTE }
          : await routeTurn(question, { requestIds });
        // Like a module step dispatched over a conversation's binding, an authenticated request-local
        // route pins this run to its actual capability. The persistent research-session record is unchanged.
        // The server sets routedOverBinding only after reading the immutable selected-input route.
        const requestLocal = routed.routedOverBinding === true || Boolean((continuation || reply) && previous);
        const selected = binding?.mode === "specialist" && !requestLocal ? {
          ...routed,
          effectiveAgentId: binding.agentId, effectiveAgentVersion: binding.agentVersion,
          effectiveRuntimeAgent: binding.runtimeAgent, effectiveRouteReason: continuation || reply || scheduled ? routed.effectiveRouteReason : "session-binding",
        } : routed;
        const pinned = requestLocal && binding?.mode === "specialist" ? { ...binding,
          agentId: selected.effectiveAgentId, agentVersion: selected.effectiveAgentVersion, runtimeAgent: selected.effectiveRuntimeAgent,
        } : binding;
        const reservation = await this.reserveRun(project, pinned ?? {
          sessionId, mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null,
        }, {
          ...(routed.memoryInput && !continuation && !scheduled && !reply ? { memoryInput: routed.memoryInput } : {}),
          baselineCursor: `seq_${first.seq}`,
          nativeTurn: { startSeq: turn.startSeq, userSeq: first.seq },
          startedAt: turn.time > 0 ? new Date(turn.time).toISOString() : null,
          kernelRequestIds: requestIds,
          legacyRunId: legacy?.id,
          question: (continuation || reply) && previous?.question ? previous.question
            : questionPreview(reply ? replyAnswerText(question) : scheduled ? scheduledInstruction(question) : question),
          automated: continuation || scheduled,
          ...(goalId ? { goal: { id: goalId, runId: previous?.id ?? null } } : {}),
          estimatedMinutes: selected.estimatedMinutes ?? null,
          forkedFrom: source,
          effectiveAgentId: selected.effectiveAgentId ?? binding?.agentId ?? null,
          effectiveAgentVersion: selected.effectiveAgentVersion ?? binding?.agentVersion ?? null,
          effectiveRuntimeAgent: selected.effectiveRuntimeAgent ?? binding?.runtimeAgent ?? null,
          effectiveRouteReason: `${adoptedRouteReason}${selected.effectiveRouteReason ? `:${selected.effectiveRouteReason}` : ""}`.slice(0, 64),
        });
        run = reservation.run;
        // The first run of a fork is named after the line it branched from,
        // 「分支：<that run's title>」; the researcher can rename it like any.
        if (reservation.owner && source && !knownRuns.some((item) => item.sessionId === sessionId && item.id !== run.id)) {
          const origin = knownRuns.filter((item) => item.sessionId === source)
            .sort((left, right) => String(right.startedAt).localeCompare(String(left.startedAt)))[0];
          const named = [...String(origin?.title ?? "一次对话")];
          run = await this.recordRunLabels(project, run.id, {
            title: `分支：${named.length > 40 ? `${named.slice(0, 39).join("")}…` : named.join("")}`,
            titleSource: "auto",
          }).catch(() => run);
        }
        const knownIndex = knownRuns.findIndex((item) => item.id === run.id);
        if (knownIndex >= 0) knownRuns[knownIndex] = run;
        else knownRuns.push(run);
        if (reservation.owner && !run.effectiveRuntimeAgent) {
          await this.appendQualityNotices(project, run.id, [runNotice("run_adopted_unchecked",
            "The native input could not be assigned a deliverable contract; its delivery checks are unchecked.",
            { detail: "这次提问没有匹配到交付契约，所以没有做交付核验。" })], { unchecked: true });
        }
      }
      // A steer may be committed after the turn was first adopted. Only the
      // kernel's actual user inputs extend ownership; queue admission alone
      // never binds a future message to this run.
      if (requestIds.some(requestId => !run.kernelRequestIds?.includes(requestId))) {
        run = await withProjectStorageMutation(project, async () => {
          const { events, prefix } = await this.readLedger(project);
          const current = foldEvents(events, prefix?.runs).get(run.id);
          const missing = requestIds.filter(requestId => !current?.kernelRequestIds?.includes(requestId));
          if (!current || !missing.length) return structuredClone(current ?? run);
          const event = { event: "kernel-request", id: current.id, requestIds: missing };
          await this.writeLedger(project, event);
          return structuredClone(foldEvents([...events, event], prefix?.runs).get(current.id));
        });
      }
      if (this.nativeInputs) {
        try {
          const attribution = await this.nativeInputs.reconcileTurn(project, transcript, turn, run);
          if (attribution) {
            run = await this.recordLearning(project, run.id, { inputAttribution: attribution }) ?? run;
            // Only consumed, proved human inputs after the initiator contribute correction words.
            for (const input of attribution.inputs.filter(item => item.actor.kind === "human" && item.inputSeq !== first.seq)) {
              const message = turn.inputs.find(item => item.seq === input.inputSeq && item.sourceRequestId === input.sourceRequestId);
              if (message) await this.recordConsumedInput(project, run.id, input, message.parts);
            }
          }
        } catch {
          // Attribution is optional evidence. Ordinary finished work remains deliverable.
          await this.appendQualityNotices(project, run.id, [runNotice("run_input_attribution_incomplete", "Some native inputs could not be attributed.")], { unchecked: true });
        }
      }
      if (run.status === "running" && !(run.dispatchStatus === "dispatching" && this.dispatchOwners.has(run.id))) {
        const runProject = await this.resolveRunProject(project, run);
        if (!runProject) continue;
        await this.reconcileSession(runProject, sessionId, run.id);
        this.scheduleMonitor(runProject, run.id);
      }
    }
    const active = (await this.list(project)).filter((run) => run.sessionId === sessionId && run.status === "running");
    return active.sort((a, b) => (b.nativeTurn?.startSeq ?? -1) - (a.nativeTurn?.startSeq ?? -1))[0] ?? null;
  }

  async adoptRunningRuns(projects) {
    let adopted = 0;
    for (const project of projects) {
      const outcome = await this.#adoptProject(project);
      adopted += outcome.adopted;
    }
    return { adopted, unreadable: this.adoptionPending.size };
  }

  /**
   * Re-arms the monitor of every running run of one project that has none, and ends the ones past their deadline. A ledger that
   * cannot be read is not skipped for good (C-24): it is counted and kept for the next sweep, which tries it again.
   * @param {any} project @returns {Promise<{ adopted: number, ended: number, oldestRunningAgeMs: number | null }>}
   */
  async #adoptProject(project) {
    const key = `${project.userId}:${project.id}`;
    /** @type {any[]} */
    let runs;
    try {
      runs = await this.list(project);
    } catch {
      // Its own reads surface the problem to its own user; the rest of the projects go on, and this one is tried again.
      this.lifecycle.adoptionLedgerUnreadable += 1;
      this.adoptionPending.set(key, project);
      return { adopted: 0, ended: 0, oldestRunningAgeMs: null };
    }
    this.adoptionPending.delete(key);
    let adopted = 0;
    let ended = 0;
    /** @type {number | null} */
    let oldest = null;
    const nowMs = this.now().getTime();
    for (const run of runs) {
      if (run.status !== "running" || this.closing) continue;
      const startedMs = Date.parse(String(run.startedAt ?? ""));
      if (Number.isFinite(startedMs)) oldest = Math.max(oldest ?? 0, nowMs - startedMs);
      const runProject = await this.resolveRunProject(project, run).catch(() => null);
      if (!runProject) { this.lifecycle.adoptionProjectUnresolved += 1; continue; }
      // Check startup even with an owner. A stale sweep cannot abort a prompt: expire only acts before the baseline.
      if (run.baselinePending && nowMs >= this.startupDeadlineOf(run)) {
        this.dispatchTails.get(run.id)?.expire();
      }
      // A dispatch still starting is its own task's; a run already observed has its monitor.
      if (this.dispatchOwners.has(run.id) || this.dispatchTails.has(run.id)) continue;
      if (nowMs >= this.runDeadlineOf(run)) {
        // Past its deadline, whatever any monitor's poll count says: ended here, by the clock (E2-liveness-1), once the kernel's
        // own record had its say (`endPastDeadline`).
        this.monitors.get(run.id)?.cancel();
        const settled = await this.endPastDeadline(runProject, run).catch(() => null);
        if (settled?.status !== "running") ended += 1;
        continue;
      }
      if (this.monitors.has(run.id)) continue;
      if (run.dispatchStatus === "dispatching") await this.markDispatch(runProject, run.id, "unknown");
      this.scheduleMonitor(runProject, run.id);
      adopted += 1;
    }
    return { adopted, ended, oldestRunningAgeMs: oldest };
  }

  /**
   * The lifecycle sweep, independent of any in-process monitor (E2-liveness-1, C-05, C-24): every running run of every project is
   * ended once past its deadline, a running run with no monitor is given one, a project whose ledger was unreadable is tried again,
   * and the age of the oldest running run is kept for the gauge. Run at start and on a timer; a restart cannot reset it because the
   * deadline is stored in the run.
   * @param {readonly any[]} projects
   * @returns {Promise<{ projects: number, adopted: number, ended: number, unreadable: number, oldestRunningAgeMs: number | null }>}
   */
  async sweepLifecycle(projects) {
    let adopted = 0;
    let ended = 0;
    /** @type {number | null} */
    let oldest = null;
    const seen = new Set();
    const all = [...projects, ...this.adoptionPending.values()];
    for (const project of all) {
      const key = `${project?.userId}:${project?.id}`;
      if (seen.has(key) || this.closing) continue;
      seen.add(key);
      try {
        const outcome = await this.#adoptProject(project);
        adopted += outcome.adopted;
        ended += outcome.ended;
        if (outcome.oldestRunningAgeMs != null) oldest = Math.max(oldest ?? 0, outcome.oldestRunningAgeMs);
      } catch {
        this.lifecycle.sweepFailures += 1;
      }
    }
    this.lifecycle.sweeps += 1;
    this.lifecycle.adoptedBySweep += adopted;
    this.lifecycle.oldestRunningAgeMs = oldest ?? 0;
    return { projects: seen.size, adopted, ended, unreadable: this.adoptionPending.size, oldestRunningAgeMs: oldest };
  }

  /**
   * Every child session this run started, for the transcript capture.
   *
   * The run-side projection is the only place that knows them: the kernel does
   * not emit `subagent/descriptor` into the parent's log at this pin, so the
   * transcript walk finds no children on its own and records the orchestrator
   * alone. `runSideActivity` reads the same file but filters to `running`
   * children, which at finish time is none of them — this wants all of them,
   * settled included, because a settled child is exactly the one whose work
   * needs keeping.
   *
   * Returns `[]` for a run that never delegated and for a projection that
   * cannot be read; the caller's own delegation count is what turns the second
   * case into a recorded gap rather than a silent one.
   *
   * @param {Record<string, any>} project @param {Record<string, any>} run
   * @returns {Promise<{ sessionId: string, label: string, capability: string|null }[]>}
   */
  async childSessionsOf(project, run) {
    const read = await readRunStateProjection(project, project.workspaceDir, run);
    if (read.state !== "read") return [];
    const seen = new Set();
    /** @type {{ sessionId: string, label: string, capability: string|null }[]} */
    const children = [];
    for (const child of read.projection?.subagents ?? []) {
      const sessionId = typeof child?.childSessionId === "string" ? child.childSessionId.trim() : "";
      if (!sessionId || seen.has(sessionId)) continue;
      seen.add(sessionId);
      children.push({
        sessionId,
        label: typeof child?.deliverableId === "string" && child.deliverableId ? child.deliverableId : "subagent",
        capability: typeof child?.capability === "string" && child.capability ? child.capability : null,
      });
      if (children.length >= 64) break;
    }
    return children;
  }

  /**
   * Close every run the ledger still calls running, because the runtime under
   * them is gone.
   * @param {Record<string, any>} project @param {string} [status]
   * @param {string} [errorCode] why, for a cancel: `runtime_canceled` unless the
   *   platform stopped the runtime for someone else's start
   *   (`RUNTIME_YIELDED_CODE`), which the owner of the work reads as "ask again"
   * @param {{ by?: 'user' | 'platform' | null }} [options] who asked for the stop
   */
  async closeProject(project, status = "canceled", errorCode = "runtime_canceled", { by = null } = {}) {
    const runs = await this.list(project);
    for (const run of runs.filter((item) => item.status === "running")) {
      // A dispatch still starting is stopped and waited for, like the monitor below: it must not write into a project being closed.
      this.abortDispatchTail(run.id);
      await this.dispatchTails.get(run.id)?.promise.catch(() => {});
      const monitor = this.monitors.get(run.id);
      monitor?.cancel();
      // Awaited, not merely cancelled. `cancel()` sets a flag the loop reads
      // between polls; returning before the loop has actually stopped leaves a
      // monitor writing to storage the caller believes it has finished with,
      // and the failure surfaces somewhere else entirely — a run that cannot
      // be found, in a project directory that has already been removed.
      await monitor?.promise?.catch(() => {});
      if (status === "failed") {
        // The container exiting is what makes the transcript unreadable, so
        // this path and `reconcileSession`'s `runtime_not_running` branch are
        // two routes out of one event — and this one wins the race, because it
        // is driven by the exit itself rather than by the next read that
        // notices it. `finishInternal` no-ops on an already-terminal run, so
        // whichever arrives first decides. Writing `runtime_stopped` here
        // therefore made the durable bridge unreachable in exactly the case it
        // was built for: a finished package on disk, graded and receipted,
        // reported as a run that stopped before delivering.
        //
        // A cancel keeps its own verdict below: the operator asked for the run
        // to stop, and answering "succeeded" would contradict them.
        await this.finishFromDurableRecord(project, run);
        continue;
      }
      await this.finishInternal(project, run.id, {
        status,
        errorCode,
        artifacts: [],
        // Who asked: the researcher, when they stopped or restarted their own runtime or deleted the
        // project (`runtimeManager.stop`'s `by`), and otherwise the platform shutting down, yielding
        // its slot or reaping an idle runtime. Said, because the inbox and the charge tell the one
        // from the other; and when nobody says, the platform — which cannot overcharge.
        ...(status === "canceled" ? { canceledBy: by === "user" ? "user" : "platform" } : {}),
      });
    }
  }

  async consumeRepairAuthorization(project, input, { revalidateRuntimeGeneration = async () => null } = {}) {
    return consumeRepairAuthorization(project, input, {
      runtimeGeneration: input?.runtimeGeneration,
      revalidateRuntimeGeneration,
      controlRunRepairing: async (controlPlaneRunId) => {
        const current = (await this.list(project)).find((candidate) => candidate.id === controlPlaneRunId);
        return current?.status === "running"
          && this.clinicalRepairBaselineCursors.has(controlPlaneRunId)
          && this.clinicalRepairSenders.has(controlPlaneRunId);
      },
    });
  }

  async closeAll() {
    this.closing = true;
    const monitors = [...this.monitors.values()];
    for (const monitor of monitors) monitor.cancel();
    for (const project of this.projects.values()) {
      try {
        await this.closeProject(project, "canceled");
      } catch (error) {
        // One project's ledger being unreadable (oversized, corrupted) must not stop every other project's runs from being
        // marked canceled on shutdown.
        noteIsolatedFailure("evimed_agent_run_close_all_failures_total", error);
      }
    }
    // The terminal row can precede callback writes. Drain the initial monitors,
    // finishing monitors and direct reconciliations only at global shutdown:
    // a completion hook may stop its runtime and re-enter closeProject.
    const finishing = [...this.monitors.values()];
    for (const monitor of finishing) monitor.cancel();
    await Promise.allSettled([...new Set([
      ...monitors.map(monitor => monitor.promise),
      ...finishing.map(monitor => monitor.promise),
      ...this.reconciles.values(),
    ])]);
    await Promise.allSettled([...this.backgroundLabels]);
    this.projects.clear();
    this.dispatchOwners.clear();
    this.clinicalRepairAttempts.clear();
    this.clinicalStructuralRepairAttempts.clear();
    this.clinicalRepairBaselineCursors.clear();
    this.clinicalRepairSenders.clear();
  }
}

/** Test seam: the skill check's two routes, without a whole run around them.
 *  @param {any} project @param {any} assistantMessages @returns {Promise<Set<string>>} */
export function loadedOrInjectedSkillsForTest(project, assistantMessages, run = null) {
  return loadedOrInjectedSkills(project, assistantMessages, run);
}

/** Test seam: which receipt entries belong to one native run.
 * @param {Record<string, any>} receipt @param {Record<string, any>} run */
export function scopeNativeReceiptForTest(receipt, run) {
  return scopeNativeReceipt(receipt, run);
}

/** Test seam: the authenticated tool transcript binds one projection to one native run.
 * @param {Record<string, any>} projection @param {Record<string, any>} run
 * @param {{ receiptAccepted?: ReadonlySet<string> | null }} [options] */
export function scopeNativeProjectionForTest(projection, run, options) {
  return scopeNativeProjection(projection, run, options);
}

/** Test seam: child histories are the source-provenance boundary, not workspace projection JSON.
 * @param {Record<string, any>} project @param {Record<string, any>[]} messages @param {any} reader @param {string | null} [rootSessionId] */
export function readDelegatedAssistantMessagesForTest(project, messages, reader, rootSessionId = null) {
  return readDelegatedAssistantMessages(project, messages, reader, rootSessionId);
}

/** Test seam: repair snapshots live in control-plane-private project metadata. */
export function snapshotAcceptedPackageForRepairForTest(project, run, runtimeGeneration) {
  return snapshotAcceptedPackageForRepair(project, run, runtimeGeneration);
}

/** Test seam: one accepted digest authorizes exactly one revision transition. */
export function consumeRepairAuthorizationForTest(project, input, options) {
  return consumeRepairAuthorization(project, input, options);
}

/** Test seam: the delivery gate of a specialist run — which files and checks a run is held to.
 *  @param {Parameters<typeof requiredSpecialistArtifacts>} args */
export function requiredSpecialistArtifactsForTest(...args) {
  return requiredSpecialistArtifacts(...args);
}

/** Test seam: which files a message claims to have written, without a run
 *  around it. The spelling of one argument decided whether any DSH run was
 *  ever seen to produce an artifact.
 *  @param {any} message @param {string} runtimeWorkspaceRoot @returns {string[]} */
export function artifactCandidatesForTest(message, runtimeWorkspaceRoot) {
  return artifactCandidates(message, runtimeWorkspaceRoot);
}

/** Test seam: which delegations read evidence the caller will go on to quote.
 *  Both the tool name and the argument key had to widen together; widening one
 *  leaves the same silence with a shorter list of causes.
 *  @param {any[]} messages @returns {any[]} */
export function delegatedDocumentReadsForTest(messages) {
  return delegatedDocumentReads(messages);
}

/** Test seam: the instruction a rejected clinical package is sent back with.
 *  It used to open by ordering the run to execute a script this repository no
 *  longer contains, spending one bounded attempt on finding that out.
 *  @param {any[]} issues @param {any} [shrinkage] @param {boolean} [revisionRequired] @returns {string} */
export function clinicalEvidenceRepairPromptForTest(issues, shrinkage = null, revisionRequired = true) {
  return clinicalEvidenceRepairPrompt(issues, shrinkage, revisionRequired);
}

/** @param {any} run @param {any[]} history */
export function nativeWorkflowEvidenceForTest(run, history) {
  return nativeWorkflowEvidence(run, history);
}
