import { workspaceLayout, DOCUMENT_EXPORT_FORMATS, priceListFor, projectAffected, projectCorrectionOutcome, projectResultInput, projectResultVersion } from "@evimed/domain";
import { PLUGIN_REGISTRY, exportPluginPayload, projectPluginId } from "./pluginService.mjs";
import { HttpError } from "./security.mjs";
import { assertNotPlatformAccount } from "./platformAccount.mjs";
import { migrateProductStore } from "./productPersistence.mjs";
import { migrateNotifications } from "./notificationPersistence.mjs";
import { migrateUsageLedger } from "./usagePersistence.mjs";
import { projectSourceDerivedRecord, projectSourceManifestRecord } from "./sourceService.mjs";
import { EXTENSION_CUSTOMER_KINDS, exportExtensionAccountRow, exportPersonalSkillResources } from "./extensionAccountExport.mjs";
import { migrateEvidenceZones } from "./evidenceZonePersistence.mjs";
import { migrateFrontierEventReading } from "./frontierEventReading.mjs";
import { migrateCapsuleShare } from "./capsuleShareLinks.mjs";
import { migrateScriptUses } from "./scriptLessons.mjs";
import { senderDisplayName } from "./capsuleShareLabel.mjs";
import { receivedPackForExport, sentSnapshotForExport } from "./capsuleSharerAccount.mjs";
import { migrateMemorySettings } from "./memorySettingsPersistence.mjs";
import { migrateNativeMemory } from "./nativeMemoryPersistence.mjs";
import { userRootUri } from "./openVikingLayout.mjs";
import { projectNativeMemoryAccountData } from "./nativeMemoryAccountExport.mjs";

/** Generated workspace mirrors have no portable authorship; current memory is exported through its readers.
 * Raw conversation transcripts remain the person's own record. @param {string} relative */
export function accountMemoryProjection(relative) {
  return [workspaceLayout.briefDir, workspaceLayout.capsuleDir, workspaceLayout.runStateDir]
    .some(directory => relative === `workspace/${directory}` || relative.startsWith(`workspace/${directory}/`));
}

const MAX_ROWS = 50000;
const MAX_BYTES = 64 * 1024 * 1024;
// The document kinds that are the customer's own data, carried as rows of
// `documents` and `revisions`. A kind whose stored payload holds more than
// that — a storage location, a queue id, another user's id — leaves through a
// projection; see `exportDocumentRow`.
const customerKinds = ["capsule", "fact", "method", "source", "source-unit", "knowledge", "profile", "notification", "preferences", "plugin",
  "document-export", "result-version", "result-impact", "result-revision", "result-replay",
  // What a project's datasets were understood to mean: the researcher's own corrections and the model's readings with
  // their basis, the file hashes they were read from, no patient row (dataSemanticsService.mjs).
  "dataset-semantics",
  // The person's own analyses through the data-analysis API: the analysis, its inputs and the turns they asked, with what each returned (dataAnalysisService.mjs).
  "data-analysis",
  // The person's explicit selection of readable zone material, preserved as bounded metadata and summaries.
  "evidence-zone-package", ...EXTENSION_CUSTOMER_KINDS];

/** The document kinds the archive deliberately leaves out, and why.
 *
 * Every kind `PRODUCT_KINDS` declares is either carried (`customerKinds`) or
 * named here with a reason, and `accountExportKinds.test.mjs` fails by name on
 * a kind that is neither. That test is the guard. Until 2026-10-03 the guard
 * was a refusal at run time: the export answered 503 for an account holding a
 * kind this file did not name. It did exactly what the paragraph on tables
 * below says such a refusal does. The four result kinds entered
 * `PRODUCT_KINDS` on 2026-10-02, result capture is on by default, and the
 * export was down for every account with one captured result. `method-trial`
 * (2026-09-10) and `document-export` (2026-10-01) were never named here
 * either, so an account holding one of those was refused the same way.
 *
 * So a kind added to `PRODUCT_KINDS` needs a decision here before it merges,
 * and a kind nothing here decided is no longer an outage: the export carries
 * what it has a contract for and states the rest in its own `omissions`. */
export const UNEXPORTED_DOCUMENT_KINDS = Object.freeze({
  "method-consolidation": "derived pair fingerprints, scheduling order, leases and retry checkpoints for method consolidation; deployment-local queue state rebuilt from the methods that the archive exports",
  "patient-matching-task": "source- and conversation-bound matching coordination references; clinical results leave through authenticated saved-result reports, not reusable task authority",
  "patient-matching-continuation": "deployment-local native continuation dispatch references and retry epochs; these cannot authorize work after an account archive is imported",
  "patient-matching-lifecycle": "deployment-owned package admission, prepared generation manifests and runtime authority; independent release artifacts are distributed separately",

  "geo-plan-context": "deployment-bound GEO conversation records: project context policies, native session identities, accepted-request bindings and staging receipts are runtime authority, not portable content; selected analysis pages and source-input snapshots share this kind and require their parent context to interpret, so they leave through the existing selected-analysis export rather than this account archive",
  "geo-signal": "GEO observation and handling records tied to this deployment's question selections, source versions, run requests and paged event materials; this account archive does not export the related GEO schema, so these records would be incomplete outside it; the existing selected-history analysis exports their preserved observations and handling state, without transferring request authority",
  "research-goal": "the control plane's own note of where a long research goal stands between its rounds; the rounds and their files are the run ledger's and the workspace's, which the export carries",
  "research-team": "the control plane's own note of a research team's state between its rounds (running, paused, tracked); the research itself is its notebook and files in the project's workspace, which the export carries",
  "price-list": "declared in PRODUCT_KINDS but read and written by no product code, so nothing user-scoped is known to live under it; prices are platform data in the price-list registry, and the archive carries the lists its own usage rows name as priceLists",
  "method-trial": "an evaluation identity's time-limited instruction to mount named methods in one project's next launches, expired on read; it steers this deployment's runtime and means nothing outside it, and the methods it names are exported under method",
  "extension-generation": "which prepared package and skill generation a project's runtime was built from and which one is live; the platform derives it from the installations, defaults and skills that are themselves exported, and it is runtime authority an archive must never carry",
  "extension-proof": "qualification the platform measures for itself; an archive carrying one would offer a compatibility claim no import may accept, and no product code writes this kind today",
  "source-change": "what was published about a work after it was published (a retraction, a correction, a new version), one record per source identifier, owned by the platform publisher account and never by a customer; it holds only public bibliographic facts and which tenant asked is never written to it, so there is nothing of the account's in it to carry",
  "extension-resource": "the platform's own operation records: public-document grants and accepted-actor bindings signed with a deployment secret, and the journals of skill copies and adoptions; the documents and skills they refer to are workspace files and skill records, which are exported",
});

/** Every document kind the archive carries.
 * @returns {string[]} */
export function accountExportDocumentKinds() { return [...customerKinds]; }

// These stores contain personal input alongside runtime authority. Select only the fields the projections need.
const nativeQueries = [
  // The native projection serializes versioned execution receipts and aggregate scope, never the plan's matching authority.
  ["nativeCommits", `SELECT created_at AS "createdAt",updated_at AS "updatedAt",extraction->'forgetRequests' AS "forgetRequests",
    extraction->'sourceVerification' AS "sourceVerification"
    FROM evimed_memory.native_commits WHERE user_id=$1 AND (extraction ? 'forgetRequests' OR extraction ? 'sourceVerification')
      AND EXISTS(SELECT 1 FROM unnest($2::text[]) AS roots(root) WHERE starts_with(archive_uri,root||'/sessions/')) ORDER BY created_at,archive_uri`],
  // forgotten_origins contains internal archive locators and statement fingerprints for source deletion.
  ["nativeRevisions", `SELECT id::text,uri,memory_type AS "memoryType",change,actor,reason,before,after,
    archive_uri AS "archiveUri",engine_session AS "engineSession",project_id AS "projectId",
    source_project_id AS "sourceProjectId",source_project_created_at AS "sourceProjectCreatedAt",undone_at AS "undoneAt",changed_at AS "changedAt"
    FROM evimed_memory.native_revisions WHERE user_id=$1
      AND EXISTS(SELECT 1 FROM unnest($2::text[]) AS roots(root) WHERE starts_with(uri,root||'/memories/')) ORDER BY native_revisions.id`],
  ["nativeAdmissions", `SELECT candidate_id AS "candidateId",candidate_revision AS revision,project_id AS "projectId",state,
    pending_text AS "pendingText",external_source AS "externalSource",billing->>'keyId' AS "agentKeyId",error,created_at AS "createdAt",updated_at AS "updatedAt"
    FROM evimed_memory.native_admissions WHERE user_id=$1
      AND account_created_at=(SELECT created_at FROM evimed_control.users WHERE id=$1) ORDER BY created_at,candidate_id,candidate_revision`],
  ["nativeImports", `SELECT id,state,statements,saved,left_out AS "leftOut",created_at AS "createdAt",expires_at AS "expiresAt"
    FROM evimed_memory.native_imports WHERE user_id=$1 ORDER BY created_at,id`],
];

const queries = [
  ...nativeQueries,
  ["frontierEventReads", "SELECT * FROM evimed_frontier.event_reads WHERE user_id=$1 ORDER BY event_id"],
  ["evidenceZones", "SELECT * FROM evimed_frontier.evidence_zones WHERE user_id=$1 ORDER BY id"],
  ["evidenceCards", "SELECT * FROM evimed_frontier.evidence_cards WHERE user_id=$1 ORDER BY id"],
  ["evidenceCardRevisions", "SELECT r.* FROM evimed_frontier.evidence_card_revisions r JOIN evimed_frontier.evidence_cards c ON c.id=r.card_id WHERE c.user_id=$1 ORDER BY r.card_id,r.revision"],
  ["evidenceZoneFollows", "SELECT * FROM evimed_frontier.evidence_zone_follows WHERE user_id=$1 ORDER BY zone_id"],
  ["evidenceComments", "SELECT * FROM evimed_frontier.evidence_comments WHERE user_id=$1 ORDER BY id"],
  ["evidenceReviews", "SELECT * FROM evimed_frontier.evidence_reviews WHERE user_id=$1 ORDER BY card_id"],
  ["evidenceZoneFeedback", "SELECT * FROM evimed_frontier.evidence_zone_feedback WHERE user_id=$1 ORDER BY id"],
  ["evidenceChallenges", "SELECT * FROM evimed_frontier.evidence_challenges WHERE user_id=$1 ORDER BY id"],
  // What the account shared and was shared with (`evimed_share`, flywheel F17): the links it made, the links it opened, the deliveries it sent and
  // the ones it received. Never the credential of a link (`token_hash`, `archive_secret`), never another account's id, and never a pack: a received
  // delivery carries who sent it by display name, the pack's title and its hash, and what became of it. The sender's capsule and snapshot ids are the
  // sender's own and are not here; neither are the accounts that opened a link, only how many imported it.
  ["shareLinks", `SELECT l.id,l.capsule_id AS "capsuleId",l.snapshot_id AS "snapshotId",l.manifest_sha256 AS "manifestSha256",l.archive_sha256 AS "archiveSha256",
    l.max_uses AS "maxUses",l.uses,(SELECT count(*)::integer FROM evimed_share.link_uses u WHERE u.link_id=l.id AND u.imported_at IS NOT NULL) AS "importedCount",
    l.expires_at AS "expiresAt",l.revoked_at AS "revokedAt",l.created_at AS "createdAt"
    FROM evimed_share.links l WHERE l.owner_id=$1 ORDER BY l.created_at,l.id`],
  ["shareLinkUses", `SELECT link_id AS "linkId",first_used_at AS "firstUsedAt",imported_at AS "importedAt"
    FROM evimed_share.link_uses WHERE user_id=$1 ORDER BY first_used_at,link_id`],
  ["shareDeliveriesSent", `SELECT d.id,d.capsule_id AS "capsuleId",d.snapshot_id AS "snapshotId",d.archive_sha256 AS "archiveSha256",d.state,u.name AS "recipientName",
    d.created_at AS "createdAt",d.opened_at AS "openedAt",d.imported_at AS "importedAt",d.closed_at AS "closedAt"
    FROM evimed_share.deliveries d JOIN evimed_control.users u ON u.id=d.recipient_id WHERE d.owner_id=$1 ORDER BY d.created_at,d.id`],
  // `ownerId` is read to decide the sender's label (their display name defaults to their login name) and is dropped before the archive is written.
  ["shareDeliveriesReceived", `SELECT d.id,d.state,u.name AS "senderName",d.owner_id AS "ownerId",
    (SELECT s.payload->'card'->>'title' FROM evimed_product.documents s WHERE s.user_id=d.owner_id AND s.kind='preferences' AND s.id=d.snapshot_id) AS "packTitle",
    d.archive_sha256 AS "packSha256",d.created_at AS "createdAt",d.opened_at AS "openedAt",d.imported_at AS "importedAt",d.closed_at AS "closedAt"
    FROM evimed_share.deliveries d JOIN evimed_control.users u ON u.id=d.owner_id WHERE d.recipient_id=$1 ORDER BY d.created_at,d.id`],
  ["projects", `SELECT id,name,created_at AS "createdAt",updated_at AS "updatedAt"
    FROM evimed_control.projects WHERE user_id=$1 ORDER BY id`],
  ["researchSessions", `SELECT project_id AS "projectId",session_id AS "sessionId",mode,agent_id AS "agentId",
    agent_version AS "agentVersion",runtime_agent AS "runtimeAgent",source_scope AS "sourceScope",origin_reference AS "originReference",created_at AS "createdAt",updated_at AS "updatedAt"
    FROM evimed_control.research_sessions WHERE user_id=$1 ORDER BY project_id,session_id`],
  ["documents", `SELECT id,kind,project_id AS "projectId",payload,revision,created_at AS "createdAt",updated_at AS "updatedAt",deleted_at AS "deletedAt"
    FROM evimed_product.documents WHERE user_id=$1 AND kind=ANY($2::text[]) ORDER BY kind,id`],
  ["revisions", `SELECT r.id,r.kind,d.project_id AS "projectId",r.payload,r.revision,r.deleted_at AS "deletedAt",r.recorded_at AS "recordedAt"
    FROM evimed_product.revisions r JOIN evimed_product.documents d ON (d.user_id,d.kind,d.id)=(r.user_id,r.kind,r.id)
    WHERE r.user_id=$1 AND r.kind=ANY($2::text[]) ORDER BY r.kind,r.id,r.revision`],
  ["notifications", `SELECT id,project_id AS "projectId",notice_type AS "noticeType",priority,title,body,actions,source,
    group_key AS "groupKey",event_count AS count,due_at AS "dueAt",default_action AS "defaultAction",read_at AS "readAt",
    resolved_at AS "resolvedAt",resolution,revision,created_at AS "createdAt",updated_at AS "updatedAt"
    FROM evimed_inbox.notifications WHERE user_id=$1 ORDER BY created_at,id`],
  ["notificationPreferences", `SELECT quiet_start AS "quietStart",quiet_end AS "quietEnd",digest_time AS "digestTime",switches,channels,revision,updated_at AS "updatedAt"
    FROM evimed_inbox.preferences WHERE user_id=$1`],
  // `purpose` says what each call was for; an `engine` row is a specialist
  // job's own model spend, which no cap counts and the job's price covers.
  ["usage", `SELECT id,project_id AS "projectId",run_id AS "runId",purpose,CASE WHEN module='agent-memory' THEN task_id END AS "agentKeyId",model,price_version AS "priceVersion",currency,status,
    reserved_cost::text AS "reservedCost",actual_cost::text AS "actualCost",priced,cache_hit_tokens::text AS "cacheHitTokens",
    cache_miss_tokens::text AS "cacheMissTokens",output_tokens::text AS "outputTokens",error_code AS "errorCode",created_at AS "createdAt",settled_at AS "settledAt"
    FROM evimed_usage.model_requests WHERE user_id=$1 ORDER BY created_at,id`],
  // What the researcher decided about their own memories and deliverables. The
  // ledger is append-only and has no delete path, so the customer's copy of it
  // is the only place they can read back what the platform kept about them.
  ["feedbackEvents", `SELECT id,project_id AS "projectId",run_id AS "runId",trigger_kind AS "trigger",
    subject_type AS "subjectType",subject_id AS "subjectId",detail,occurred_at AS "occurredAt",recorded_at AS "recordedAt"
    FROM evimed_product.feedback_events WHERE user_id=$1 ORDER BY occurred_at,id`],
  // The programs the account's own runs carried that the learning loop counted toward a script lesson (`scriptLessons.mjs`): the program's text, the run and
  // conversation it was in and when, for the last ninety days.
  ["scriptUses", `SELECT script_hash AS "scriptHash",scope_proof AS "scopeProof",run_id AS "runId",session_id AS "sessionId",project_id AS "projectId",scope,occurred_at AS "occurredAt",source
    FROM evimed_learning.script_uses WHERE user_id=$1 ORDER BY occurred_at,run_id,script_hash`],
];

/** Every table the exported state is read from, as `schema.table`.
 *
 * Derived from the queries themselves rather than written down beside them: a
 * second list would be one more thing to forget, and forgetting is exactly the
 * failure this exists to catch. The account row uses its own locking SELECT;
 * `evimed_control.users` also appears here as the admissions query's account-generation dependency.
 *
 * @param {readonly (readonly string[])[]} source
 * @returns {string[]} */
export function accountExportTables(source = queries) {
  const names = new Set();
  for (const [, query] of source) {
    for (const [, name] of query.matchAll(/\b(?:FROM|JOIN)\s+(evimed_\w+\.\w+)/g)) names.add(name);
  }
  return [...names].sort();
}

/** The user-scoped tables the archive deliberately leaves out, and why.
 *
 * `documents` kinds have had a guard since the first export. Nothing did the
 * same for tables, so a new user-scoped table —
 * `evimed_product.feedback_events` was one — could be added and simply not
 * exported, with no test and no runtime check noticing. This list is the
 * counterpart: `accountExport.test.mjs` walks the migration SQL and requires
 * every table with a `user_id` column to be either exported or named here with
 * a reason. It is a test-time guard on purpose. A production refusal would turn
 * the next migration into an outage for every export until someone edited this
 * file, and the export is not where that should be discovered. */
export const UNEXPORTED_ACCOUNT_TABLES = Object.freeze({
  "evimed_memory.map_edge_dismissals": "opaque account-scoped map corrections and confirmed distinct-person pairs; hashes name deployment-local file paths and are not portable identity facts",
  "evimed_memory.native_person_merges": "deployment-local exact-path redirects and two-file undo before-images; current merged content leaves through native-memory.zip and the operation through native revisions; snapshots can contain withdrawn facts and are not exported",
  "evimed_memory.native_accounts": "engine registration, safety migration rate limits, scan and consolidation scheduling state; the account's memory files leave through memory/native-memory.zip, not the engine's maintenance authority",
  "evimed_agent.api_keys": "credential hashes, revocation state and transient per-minute security counters; credentials cannot be restored from an account export",
  "evimed_agent.subjects": "institution-scoped pseudonymous identity routing; exporting this mapping would disclose other principals and cannot restore their credentials",
  "evimed_memory.native_summary_invalidations": "generation tickets for rebuilding engine directory summaries after writes; an operational outbox, not authored memory content",
  "evimed_memory.native_source_copies": "derived archive-to-copy bindings used to prevent a synthetic memory write from manufacturing new source authority; not portable customer content",
  "evimed_memory.native_sessions": "deployment-local engine session and project-incarnation bindings; the owned native conversation journals leave through the project archive",
  "evimed_memory.native_files": "the overlay's cached memory bodies, internal safety migration source bindings, source labels and derived recall/use counters; the current memory files themselves leave through memory/native-memory.zip",
  "evimed_memory.native_sources": "derived knowledge-source and DOI status links used to label native memory files; the labelled memory content itself leaves through memory/native-memory.zip",
  "evimed_memory.native_rejections": "private removal fingerprints and matching text retained only to prevent forgotten information from returning; exporting that text would disclose the information the person removed",
  "evimed_memory.native_line_origins": "derived line fingerprints, statement attribution and engine archive/revision bindings used for provenance checks; deployment-specific authority rather than portable memory content",
  "evimed_memory.native_reset_tombstones": "outstanding cleanup authority for engine extractions accepted before a memory reset; importing it would not identify work in another deployment",
  "evimed_memory.native_instruction_checks": "content-hash attribution verdicts, source identities and pending line fingerprints; derived retry receipts without conversation or memory text",
  "evimed_memory.native_writer_leases": "short-lived ownership leases preventing concurrent engine writes and erasure; operational locking state that cannot transfer to another deployment",
  "evimed_memory.history_forget_scans": "undo-bound history/memory paraphrase scans, frozen file hashes and archive cursors; operational privacy state without raw message bodies, erased with the rejection or account",
  "evimed_memory.api_statement_forgets": "private pending withdrawal text and retry/frozen sweep authority; completed requests keep only their operational status, and account deletion cascades",
  "evimed_memory.history_message_rejections": "message hashes linked to removal fingerprints so rejected source text stays unavailable; derived privacy enforcement state, not raw conversation content",
  "evimed_memory.history_write_messages": "whole-message hashes used to recognize synthetic copies of original conversations; derived attribution evidence without message text",
  "evimed_memory.history_write_session_deletes": "durable exact-address engine session cleanup obligations, retained after account deletion until the worker acknowledges removal; operational outbox state",
  "evimed_memory.history_chunks": "derived raw-history resource addresses, hashes and cleanup obligations; the person's original runtime conversations are exported through their project journals",
  "evimed_memory.history_fences": "incarnation-bound privacy fences that keep deleted or reset history unavailable, including while asynchronous engine removal remains owed; not portable content",
  "evimed_memory.history_archives": "history indexing discovery, coverage and retry checkpoints over original conversation archives; derived queue state without message text",
  "evimed_memory.history_secret_salts": "private per-account salts used only to recognize secret fingerprints during history redaction; security material must not leave in an account archive",
  "evimed_memory.history_secrets": "salted fingerprints and lengths of detected secrets used to redact history; derived security state, never the original secret or portable memory",
  "evimed_source_deletion.conversations": "incarnation-bound source deletion receipts and cleanup obligations that survive account erasure; session identities, hashes and frozen runtime authority are not portable conversation content",

  "evimed_control.auth_sessions": "browser sessions: an exported session hash and CSRF token are credentials, not content, and the rows expire on their own",
  "evimed_product.jobs": "queue bookkeeping for work whose result is the exported documents; a queued or failed job is the platform's state, not the researcher's",
  "evimed_product.prompt_stop_intents": "operational run/session cancellation receipts; opaque internal identifiers suppress unsent automation and are not portable customer content or permission",
  "evimed_product.plugin_prompt_admissions": "one row recording that a project was offered a plugin prompt; it holds nothing the customer wrote",
  "evimed_product.plugin_application_state": "the runtime's view of a plugin document that is itself exported, and stale the moment it leaves this deployment",
  "evimed_product.upload_ownership": "which project an upload id belongs to (file id, session, path, digest): an authorization index over files the project archive already carries by path; the ids mean nothing in another deployment",
  "evimed_product.user_feedback": "what the person sent to the platform operator, with the operator's triage status, internal note and handler: the operator's inbox and not the person's work product; the rows leave with the account when it is deleted",
  "evimed_product.source_uses": "a pointer from a document to the conversations that consulted it (a search hit or a read of its parsed text), derived from run transcripts the archive does not carry and rebuilt by use; the documents and the conversations themselves are what the archive holds",
  "evimed_product.memory_index_state": "publication bookkeeping for the ranking index over capsules that are themselves exported; derived from them and from nothing else",
  "evimed_memory.settings": "carried by the archive as memory/memory.json, beside the memories: the researcher's own pause switches, read through the same store (`MemorySettingsStore.exportUserMemory`)",
  "evimed_memory.sessions": "the capsule a conversation is trying, for conversations that live in this deployment's runtime; it means nothing outside it, and the capsule itself is exported",
  "evimed_frontier.zone_notice_claims": "which key updates of the zones a reader owns or follows their daily notice already named (frontierZoneUpdates.mjs), kept a fortnight so none is named twice: delivery bookkeeping over feed items and zones, not anything the researcher wrote, and meaningless outside this deployment's feed",
  "evimed_memory.topic_sets": "how the exported memories were last grouped into topics for the memory map, with the names the researcher gave those groups: derived from the memories, regrouped on demand, and keyed by group ids that mean nothing in another deployment",
});

/** The account-scoped tables no migration creates any more, and what the archive does about them.
 *
 * The structured-record tables of the legacy memory engine were deleted with it (2026-10-25). `legacyMemoryRetirement.mjs` drops them
 * at start when they hold nothing and no account says it is on that engine, and keeps them when they do, so a database that started
 * life under an earlier release can still hold rows the person has never seen as a file. No DDL creates them, so
 * `accountExport.test.mjs` cannot find them in the migration scan; this is the counterpart of `UNEXPORTED_ACCOUNT_TABLES` for tables
 * that only an old database has, and the test holds it both ways: an entry here that a migration creates again must be declared (or
 * exported) like any other table, and every entry says what the archive carries of it.
 *
 * Build to delete: when `legacyMemoryRetirement.mjs` is, with `MemorySettingsStore.exportUserMemory`'s `legacyRecords`. */
export const RETIRED_ACCOUNT_TABLES = Object.freeze({
  "evimed_memory.records": "carried by the archive as memory/memory.json under `legacyRecords` (the person's own rows, text and status), by `MemorySettingsStore.exportUserMemory`, for a database that kept them",
  "evimed_memory.record_conflicts": "not carried: which two of the legacy records disagreed and whether it was settled; relation bookkeeping between records that are themselves in the archive",
  "evimed_memory.record_sources": "not carried: the recorded identifiers of the sources each legacy record rested on and what a later check found; the documents themselves are in the archive",
  "evimed_memory.record_usage": "not carried: how often each legacy record was recalled; derived by use and meaningless in another deployment",
  "evimed_memory.record_reviews": "not carried: which version of the retired memory rules each legacy record was last read again under; derived, holds no text, and meaningless in another deployment",
});

function tooLarge() { return new HttpError(413, "archive_too_large", "Account export exceeds its complete customer-state row or byte limit."); }

/** Every plugin-document id this control plane can name for one project.
 *
 * The archive used to compare a stored plugin document against
 * `projectPluginId(projectId)` -- dsh-cite's id and nothing else -- so a second
 * registered bundle's configuration would have been read as an unsupported
 * identity and taken the whole export down with it, 503 for a document the
 * product itself wrote. The customer's own copy of their data has to carry
 * every plugin they can configure, so this asks the same registry the routes
 * and the apply path address.
 *
 * @param {string} projectId @param {Map<string,any>} registry
 * @returns {string[]} */
export function projectPluginDocumentIds(projectId, registry = PLUGIN_REGISTRY) {
  return [...registry.keys()].map((pluginId) => projectPluginId(projectId, pluginId, registry));
}

/** One stored plugin document, as the customer's own archive carries it.
 *
 * Takes the registry so the rule can be exercised against a deployment with
 * more than one approved bundle without a database: with one registered
 * plugin the identity check below is exactly the id comparison this function
 * replaced, and with two it is the only thing keeping a document stored under
 * one bundle's id from being exported as another's.
 *
 * @param {any} row @param {Map<string,any>} registry */
export function exportPluginDocumentRow(row, registry = PLUGIN_REGISTRY) {
  const unsupported = () => new HttpError(503, "account_export_unsupported_state", "Stored plugin identity is unsupported.");
  if (typeof row.projectId !== "string" || !projectPluginDocumentIds(row.projectId, registry).includes(row.id)) throw unsupported();
  const plugin = exportPluginPayload(row.payload, registry);
  // The id and the payload have to name the same bundle. With one registered
  // plugin the check above already implied it; with two it does not, and a
  // document stored under one bundle's id whose payload claims another would
  // hand the customer a configuration the platform never applied to the plugin
  // the file says it belongs to.
  if (row.id !== projectPluginId(row.projectId, plugin.pluginId, registry)) throw unsupported();
  return { ...row, payload: plugin };
}

/** The named keys a stored object holds, and nothing else it holds.
 * @param {any} value @param {readonly string[]} keys @returns {Record<string, any>} */
function pick(value, keys) {
  /** @type {Record<string, any>} */
  const picked = {};
  if (value && typeof value === "object") for (const key of keys) if (Object.hasOwn(value, key)) picked[key] = value[key];
  return picked;
}

/** @param {any} payload @param {string} recordType */
function recorded(payload, recordType) {
  if (payload?.recordType !== recordType) throw new Error(`Not a ${recordType} record.`);
}

/** Which conversation, run and call produced a result: the customer's own
 * identifiers, the same ones `researchSessions` and `usage` carry. */
const producerKeys = ["kind", "sessionId", "runId", "callId", "eventId", "parentSessionId", "branchId"];

/** Scalars only: a future nested operational record cannot pass through a formerly textual field.
 * @param {any} value @param {string[]} keys */
function packageScalars(value, keys) {
  return Object.fromEntries(Object.entries(pick(value, keys)).filter(([, entry]) => entry === null
    || ["string", "boolean"].includes(typeof entry) || (typeof entry === "number" && Number.isFinite(entry))));
}

/** A package is the selected snapshot, not its persistence wrapper. Source identities and reader links remain useful
 * provenance; account bindings, integrity bookkeeping and any future private fields do not leave the deployment.
 * @param {any} payload */
function projectEvidenceZonePackage(payload) {
  const snapshot = payload?.snapshot;
  // Version 1 is the first snapshot; version 2 adds the selection method and the registrations several selected reports mention.
  if (![1, 2].includes(snapshot?.schemaVersion) || typeof snapshot.id !== "string" || typeof snapshot.zone?.id !== "string"
    || snapshot.zone.id !== payload.zoneId || typeof snapshot.purpose !== "string" || typeof snapshot.scope !== "string"
    || !Array.isArray(snapshot.items) || !Array.isArray(snapshot.cards) || !snapshot.coverage || !snapshot.selection) {
    throw new Error("Not an evidence-zone-package snapshot.");
  }
  return {
    ...packageScalars(snapshot, ["schemaVersion", "id", "version", "generatedAt", "dataCutoff", "purpose", "scope"]),
    ...(snapshot.method ? { method: packageScalars(snapshot.method, ["id", "version"]) } : {}),
    zone: packageScalars(snapshot.zone, ["id", "title", "slug", "readerHref"]),
    coverage: {
      ...packageScalars(snapshot.coverage, ["basis", "window", "truncated"]),
      items: packageScalars(snapshot.coverage.items, ["available", "selected", "limit", "total", "hasMore"]),
      cards: packageScalars(snapshot.coverage.cards, ["available", "selected", "limit", "hasMore"]),
    },
    selection: Object.fromEntries(["itemIds", "cardIds", "excludedItemIds", "excludedCardIds"].map(key => [key,
      Array.isArray(snapshot.selection[key]) ? snapshot.selection[key].filter((/** @type {unknown} */ id) => typeof id === "string") : []])),
    items: snapshot.items.map((/** @type {any} */ item) => ({
      ...packageScalars(item, ["id", "title", "summary", "summaryTruncated", "readerHref", "doi", "pmid", "publishedAt"]),
      source: packageScalars(item?.source, ["id", "name", "homepage", "url"]),
      registryIds: Array.isArray(item?.registryIds) ? item.registryIds.filter((/** @type {unknown} */ id) => typeof id === "string") : [],
    })),
    cards: snapshot.cards.map((/** @type {any} */ card) => ({
      ...packageScalars(card, ["key", "provider", "id", "title", "summary", "summaryTruncated", "version", "updatedAt", "status", "sourceCount", "readerHref", "url"]),
      producer: packageScalars(card?.producer, ["name", "kind"]),
      certainty: card?.certainty ? packageScalars(card.certainty, ["scheme", "level", "labelZh"]) : null,
    })),
    ...(Array.isArray(snapshot.registrationSources) ? { registrationSources: snapshot.registrationSources.map((/** @type {any} */ row) => ({
      ...packageScalars(row, ["registryId"]),
      itemIds: Array.isArray(row?.itemIds) ? row.itemIds.filter((/** @type {unknown} */ id) => typeof id === "string") : [],
    })) } : {}),
  };
}

/** What the archive carries of a result and of a document conversion.
 *
 * Where the bytes are. A result version records a file the way a source record
 * does: by its path in the project's workspace and its SHA-256 (`path`,
 * `digest`, `size`, beside a source's `paths` and `fingerprint`), and this
 * archive's copy of the project's workspace is where bytes travel. The record
 * therefore says what the file was and lets a reader check the file at that
 * path against it. It does not name `storagePath`, the platform's own
 * content-addressed copy under `.openscience/result-snapshots/`: the archive
 * does not carry that directory, so a version the workspace has since
 * overwritten leaves as a record whose bytes this archive does not hold. A
 * conversion's rendered files are in the same position — each format leaves
 * with its SHA-256 and size and without the store path the archive does not
 * carry — as are a calculation's outputs, which are workspace files named by
 * `path` and `sha256`. The export embeds no file of its own accord: the base64
 * route `personalSkillResources` takes exists for bytes outside the account's
 * data root and is bounded at 32 MiB, and one result snapshot may be 64 MiB.
 * A delivered report's compact review is hydrated through the result reader before projection, so its matrix text and
 * frozen verdict leave in the same portable inline shape as historical records. An unreadable or restricted review is
 * stated as unavailable and counted in omissions; its result record and the account's other usable records still leave.
 *
 * What stays behind. Another user's id (`requestedBy`, on a shared project a
 * collaborator's), queue and process bookkeeping (`jobId`, `execution`,
 * `attempt`, the retry and quota counters), and the digests that exist to make
 * a write idempotent (`fingerprint`, `changeKey`, `instructionDigest`,
 * `inputDigest`). Each projection names what it carries rather than what it
 * drops, so a field a result module adds later stays behind until someone
 * decides it is the customer's. One id is not hidden by this and is not meant
 * to be: a calculation's job id is the `result-replays/<job>/` directory its
 * files are written to in the workspace and the call its output version names
 * as producer, so it leaves in those two places and not as a queue pointer.
 *
 * What is as recorded rather than as served. Apart from the hydrated review, a reference's `availability` is
 * the one captured with the result, not re-derived against today's sources:
 * the archive is the owner's across all their projects, and the per-project
 * re-authorization the result routes do answers a question it does not ask. A
 * calculation's or a conversion's `state` is the record's own: a failure the
 * worker recorded only on its queue job is not on the record, and the queue is
 * not exported.
 *
 * @type {Record<string, (payload: any) => any>} */
const payloadProjections = {
  "evidence-zone-package": projectEvidenceZonePackage,
  // The shape the result routes serve, from the same domain projection.
  "result-version": payload => {
    recorded(payload, "result-version");
    const version = projectResultVersion(payload);
    return { recordType: "result-version", ...version, findings: version.findings.map((/** @type {any} */ finding) => ({ ...finding,
      sourceRefs: (Array.isArray(finding.sourceRefs) ? finding.sourceRefs : []).map((/** @type {any} */ reference) => projectResultInput({ kind: "source", ...reference })) })) };
  },
  // What was selected on which version, and what the researcher asked for.
  // `draft` stays behind: it is the composer text the platform built around
  // the selection, and `anchor` already carries the selection itself.
  "result-revision": payload => {
    recorded(payload, "result-revision");
    return { ...pick(payload, ["recordType", "id", "projectId", "versionId", "digest", "sessionId", "state", "stagedAt", "boundAt", "instruction", "inputPath"]),
      anchor: pick(payload.anchor, ["kind", "elementId", "elementKind", "selectedText", "matchMode", "page", "row", "column"]),
      // What the run left, from the domain's own closed projection; absent until the run ends.
      ...(payload.outcome ? { outcome: projectCorrectionOutcome(payload.outcome) } : {}) };
  },
  // Which source changed under which result.
  "result-impact": payload => {
    recorded(payload, "result-impact");
    return { ...pick(payload, ["schemaVersion", "recordType", "versionId", "effect", "claimIds", "coverage", "historicalResultPreserved", "recomputed", "observedAt"]),
      source: pick(payload.source, ["id", "digest", "versionId", "doi", "contentDigest", "replacedBy"]),
      // What was found to rest on the source (N15): the calculations, memories and learned methods, as the closed record.
      ...(projectAffected(payload.affected) ? { affected: projectAffected(payload.affected) } : {}),
      sourceStatus: pick(payload.sourceStatus, ["state", "checkedAt", "reason", "updates"]) };
  },
  // Two record types share this kind: the frozen recipe of an engine result,
  // and one request to calculate or recalculate.
  "result-replay": payload => {
    if (payload?.recordType === "result-replay-recipe") {
      return pick(payload, ["recordType", "projectId", "versionId", "inputVersionId", "recipe", "recipeDigest", "machineValues", "receipt", "capturedAt"]);
    }
    recorded(payload, "result-replay");
    return { ...pick(payload, ["recordType", "id", "projectId", "versionId", "state", "cleanup", "createdAt", "outputVersionId", "partial", "comparison"]),
      ...(payload.stopError ? { error: { code: String(payload.stopError) } } : {}),
      ...(Array.isArray(payload.artifacts) ? { artifacts: payload.artifacts.map((/** @type {any} */ file) => pick(file, ["path", "sha256", "bytes"])) } : {}),
      ...(payload.initial ? { initial: { ...pick(payload.initial, ["recipe", "inputVersionId"]), producer: pick(payload.initial.producer, producerKeys) } } : {}) };
  },
  // The analyses a person ran through the data-analysis API (dataAnalysisService.mjs). Two shapes share the kind: the analysis (its name, the inputs
  // it was given and the turns it took) and one turn (the question and what came back). Bytes are named as a result version's are, by workspace
  // path and SHA-256: the analysis's project is an ordinary project whose workspace is in this archive, and the controller's own frozen copy under
  // `.openscience/data-analysis/` is not (it duplicates files the archive already holds, and a file the workspace has overwritten since leaves as a
  // record whose bytes this archive does not hold). Behind: the reservation a turn is dispatched under (`active`, `dispatchId`, `fingerprint`), the
  // caller's idempotency key (`requestId`), the runtime's conversation id (`sessionId`) and `downloadUrl`, a route of this deployment.
  "data-analysis": payload => {
    if (Array.isArray(payload?.turnIds)) {
      return { ...pick(payload, ["id", "projectId", "name", "phase", "turnIds"]),
        inputs: (Array.isArray(payload.inputs) ? payload.inputs : []).map((/** @type {any} */ input) => ({ ...pick(input, ["id", "filename", "sha256", "bytes", "path"]),
          provenance: pick(input?.provenance, ["kind", "origin", "pathname", "sourceId", "acquiredAt"]) })) };
    }
    if (typeof payload?.analysisId !== "string") throw new Error("Not a data-analysis record.");
    const result = payload.result;
    return { ...pick(payload, ["id", "analysisId", "projectId", "question", "status", "runId", "errorCode"]),
      ...(result && typeof result === "object" ? { result: { ...pick(result, ["summary", "structuredResults", "frozenAt"]),
        primaryOutput: pick(result.primaryOutput, ["directory", "manifestPath", "resultsPath", "reportPath"]),
        artifacts: (Array.isArray(result.artifacts) ? result.artifacts : []).map((/** @type {any} */ artifact) =>
          pick(artifact, ["id", "filename", "path", "sha256", "bytes", "role", "mediaType", "verification"])),
        notices: (Array.isArray(result.notices) ? result.notices : []).map((/** @type {any} */ notice) => pick(notice, ["code", "path", "reason"])) } } : {}) };
  },
  // What was converted, from which revision of it, and what came out.
  "document-export": payload => ({
    ...pick(payload, ["projectId", "title", "sourceRevision", "rendererVersion", "state"]),
    source: pick(payload?.source, ["artifactId", "root", "workspace", "studyId", "exportId", "versionId", "digest"]),
    formats: Object.fromEntries(DOCUMENT_EXPORT_FORMATS.filter(format => Object.hasOwn(payload?.formats ?? {}, format))
      .map(format => [format, pick(payload.formats[format], ["state", "mime", "sha256", "bytes", "code"])])),
    findings: Array.isArray(payload?.findings) ? payload.findings.filter((/** @type {unknown} */ finding) => typeof finding === "string") : [],
  }),
};

/** One stored document or revision row, as the customer's own archive carries it.
 *
 * Null for a row of a projected kind that does not read as one: a result
 * record the product's own routes would not serve either. The caller leaves
 * it out and says so in `omissions`, because one unreadable record is not a
 * reason to withhold everything else the account holds.
 *
 * The refusals that remain are the ones made on purpose and held by tests: a
 * plugin document the registry cannot name, an extension row that fails its
 * own contract. Those are stored states nothing in the product wrote, where
 * carrying on would hand the customer a configuration the platform never
 * applied.
 *
 * @param {any} row @returns {any} */
export function exportDocumentRow(row) {
  if (Object.hasOwn(payloadProjections, row.kind)) {
    try { return { ...row, payload: payloadProjections[row.kind](row.payload) }; }
    catch { return null; }
  }
  if (EXTENSION_CUSTOMER_KINDS.includes(row.kind)) return exportExtensionAccountRow(row);
  if (row.kind === "source") return { ...row, payload: projectSourceManifestRecord(row).payload };
  const sourceDerived = projectSourceDerivedRecord(row);
  if (sourceDerived) return { ...row, payload: sourceDerived };
  // A received pack and its entries carry their sharer's account id, and a snapshot the account sent carries the ids of the accounts it
  // was sealed for: what belongs to the account leaves, and what came from another account leaves under its display label (review C-9).
  if (row.kind === "capsule" || row.kind === "fact") return { ...row, payload: receivedPackForExport(row.payload) };
  if (row.kind === "preferences") return { ...row, payload: sentSnapshotForExport(row.payload) };
  if (row.kind !== "plugin") return row;
  return exportPluginDocumentRow(row);
}

/** The price lists the exported usage rows name — every one this deployment
 * can still resolve, and a null for every one it cannot.
 * A usage row records a version, not a rate; an export that carried only the
 * version would leave the customer's own copy of their spending resolvable
 * nowhere but in this repository. So the archive is self-contained exactly as
 * far as the registry reaches: a version `priceListFor` no longer knows is
 * exported as null rather than dropped, because an absent key reads as "no
 * price list" while null states the true thing — the row names one this
 * platform no longer holds, and its rate is not recoverable from this file.
 * Nothing user-scoped is invented here; the lists come from `@evimed/domain`,
 * which is where platform prices live.
 * The map has a null prototype and is probed with `Object.hasOwn`, because
 * `priceVersion` arrives from a database column: on a plain object literal a
 * row naming "toString" would test as already collected and be dropped, and one
 * naming "__proto__" would not become a key at all.
 * @param {{priceVersion?:unknown}[]} usageRows
 * @returns {Record<string, any>} */
export function exportedPriceLists(usageRows) {
  /** @type {Record<string, any>} */
  const lists = Object.create(null);
  for (const row of usageRows) {
    const version = typeof row.priceVersion === "string" ? row.priceVersion : "";
    if (!version || Object.hasOwn(lists, version)) continue;
    lists[version] = priceListFor(version);
  }
  return lists;
}

/** Keep the authenticated account generation and every PG table in one snapshot.
 * The callback collects and sends the existing filesystem archive while the
 * user row stays shared-locked: account deletion locks it before removing files.
 * @param {any} database @param {any} user @param {Record<string,any>} config
 * @param {(snapshot:any) => Promise<any>} operation
 * @param {{maxRows?:number,maxBytes?:number,skillArtifacts?:any,report?:(line:string)=>void,
 * readResultReview?:(user:any,row:any)=>Promise<any>,
 * memoryForgetReader?: ((userId:string,value:unknown,projectId?:string|null)=>Promise<boolean>) | null,
 * nativeMemory?: {contexts?: import("./geoNativeMemoryContext.mjs").GeoNativeMemoryContext | null,
 * sourceDeletion?: import("./conversationSourceDeletionService.mjs").ConversationSourceDeletionService | null}}} limits */
export async function withAccountExportSnapshot(database, user, config, operation, limits = {}) {
  // The platform's publishing account is nobody's to take a copy of (evidence-flywheel B2).
  assertNotPlatformAccount(user);
  if (!database) return operation(null);
  const report = limits.report ?? ((/** @type {string} */ line) => { process.stderr.write(line); });
  if (typeof user.accountCreatedAt !== "string" || !user.accountCreatedAt) {
    throw new HttpError(409, "account_export_account_changed", "The authenticated account generation is no longer available.");
  }
  const maxRows = Math.min(MAX_ROWS, limits.maxRows ?? MAX_ROWS);
  const maxBytes = Math.min(MAX_BYTES, limits.maxBytes ?? MAX_BYTES,
    Number.isFinite(config.maxArchiveBytes) && config.maxArchiveBytes > 0 ? config.maxArchiveBytes : MAX_BYTES);
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw tooLarge();
  await migrateProductStore(database);
  await migrateNotifications(database);
  await migrateUsageLedger(database);
  await migrateEvidenceZones(database);
  await migrateFrontierEventReading(database);
  await migrateCapsuleShare(database);
  await migrateScriptUses(database);
  await migrateMemorySettings(database);
  await migrateNativeMemory(database);
  return database.transaction(async client => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const account = await client.query(`SELECT id,name,created_at::text AS "accountCreatedAt",created_at=$2::timestamptz AS "sameGeneration",
      transaction_timestamp() AS "snapshotAt" FROM evimed_control.users WHERE id=$1 FOR SHARE`, [user.id, user.accountCreatedAt]);
    const owner = account.rows[0];
    if (!owner?.sameGeneration) throw new HttpError(409, "account_export_account_changed", "The authenticated account generation changed before export.");
    // Resolve the exact registry used by NativeMemoryStore.exportPack, inside this PG snapshot.
    // A project id on a row is a display label, never namespace authority.
    const nativeRoots = [userRootUri(user.id)];
    const nativeSourceDeletion = limits.nativeMemory?.sourceDeletion;
    /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
    const inSnapshot = work => typeof database.withTransactionClient === "function" ? database.withTransactionClient(client, work) : work();
    await inSnapshot(async () => {
      await nativeSourceDeletion?.assertAccountExportSafe(user.id);
      if (limits.nativeMemory?.contexts) {
        for (const context of await limits.nativeMemory.contexts.all(user.id)) {
          await limits.nativeMemory.contexts.assertKnown(context);
          if (!nativeRoots.includes(context.userRoot)) nativeRoots.push(context.userRoot);
        }
      }
    });
    // A persisted kind still needs an explicit export contract, and a kind
    // without one still never leaves as stored. What changed is what happens
    // to everything else the account holds: it is exported, and the kind that
    // was left out is named in the archive's own `omissions` with how many
    // documents it has. Which kinds exist is settled at test time
    // (`UNEXPORTED_DOCUMENT_KINDS`); what can still reach this query is a
    // database written by a release newer than the code reading it, and the
    // answer to that is the customer's data with the gap stated, not a 503
    // for all of it.
    const undecided = await client.query(`SELECT kind,count(*)::int AS documents FROM evimed_product.documents
      WHERE user_id=$1 AND NOT(kind=ANY($2::text[])) GROUP BY kind ORDER BY kind`, [user.id, [...customerKinds, ...Object.keys(UNEXPORTED_DOCUMENT_KINDS)]]);
    /** @type {{kind:string,reason:string,documents:number,revisions?:number}[]} */
    const omissions = undecided.rows.map((/** @type {any} */ row) => ({ kind: String(row.kind), reason: "no_export_contract", documents: Number(row.documents) }));
    /** @type {Map<string, {kind:string,reason:string,documents:number,revisions:number}>} */
    const unreadable = new Map();
    const unavailableReviews = { kind: "result-version", reason: "review_unavailable", documents: 0, revisions: 0 };
    const tables = {};
    let rows = 0;
    let bytes = 0;
    // Privacy enforcement data is read only to redact projections; it never becomes an archive section.
    const privacyQuery = `SELECT memory_type AS "memoryType",fingerprint,text,origin FROM evimed_memory.native_rejections WHERE user_id=$1`;
    const privacySize = await client.query(`SELECT count(*)::text AS rows,coalesce(sum(octet_length(row_to_json(customer_row)::text)),0)::text AS bytes FROM (${privacyQuery}) customer_row`, [user.id]);
    rows += Number(privacySize.rows[0].rows);
    bytes += Number(privacySize.rows[0].bytes);
    if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(bytes) || rows > maxRows || bytes > maxBytes) throw tooLarge();
    const rejections = (await client.query(privacyQuery, [user.id])).rows;
    for (const [key, query] of queries) {
      const values = query.includes("$2") ? [user.id, key.startsWith("native") ? nativeRoots : customerKinds] : [user.id];
      // Preflight in the same snapshot before transferring potentially large
      // JSONB payloads. No LIMIT or list-API page can silently truncate content.
      const size = await client.query(`SELECT count(*)::text AS rows,coalesce(sum(octet_length(row_to_json(customer_row)::text)),0)::text AS bytes FROM (${query}) customer_row`, values);
      rows += Number(size.rows[0].rows);
      bytes += Number(size.rows[0].bytes);
      if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(bytes) || rows > maxRows || bytes > maxBytes) throw tooLarge();
      tables[key] = (await client.query(query, values)).rows;
      const memoryForgetReader = limits.memoryForgetReader;
      if (memoryForgetReader && ['documents', 'revisions', 'feedbackEvents', 'scriptUses', 'researchSessions', 'notifications'].includes(key)) {
        const visible = [];
        for (const row of tables[key]) if (await inSnapshot(() => memoryForgetReader(user.id, row))) visible.push(row);
        const omitted = tables[key].length - visible.length;
        if (omitted) omissions.push({ kind: key, reason: 'withdrawn_memory', documents: omitted });
        tables[key] = visible;
      }
      if (key === "shareDeliveriesReceived") {
        tables[key] = tables[key].map((/** @type {any} */ { ownerId, ...delivery }) => ({ ...delivery, senderName: senderDisplayName(delivery.senderName, ownerId) }));
      }
      if (key === "documents" || key === "revisions") {
        const projected = [];
        for (const row of tables[key]) {
          const exported = exportDocumentRow(row);
          if (!exported) {
            const entry = unreadable.get(row.kind) ?? { kind: String(row.kind), reason: "unreadable_record", documents: 0, revisions: 0 };
            if (key === "documents") entry.documents += 1; else entry.revisions += 1;
            unreadable.set(row.kind, entry);
            continue;
          }
          if (row.kind === "result-version" && row.payload?.review && (limits.readResultReview || row.payload.review.verificationSnapshot)) {
            let review;
            try { review = await limits.readResultReview?.(user, row); }
            catch { review = { status: "unavailable", matrixText: null, verification: null }; }
            review ??= { status: "unknown", matrixText: null, verification: null };
            // The archive does not carry the snapshot store: references cannot replace the review content here.
            const { verificationSnapshot: _snapshot, ...portable } = { ...exported.payload.review, ...review };
            exported.payload.review = portable;
            if (portable.status !== "available") {
              if (key === "documents") unavailableReviews.documents += 1; else unavailableReviews.revisions += 1;
            }
            // Hydration may expand a compact row substantially. Keep the original complete-export budget and stop
            // incrementally, rather than accumulating unbounded matrices before the final buffer check.
            bytes += Math.max(0, Buffer.byteLength(JSON.stringify(exported)) - Buffer.byteLength(JSON.stringify(row)));
            if (bytes > maxBytes) throw tooLarge();
          }
          projected.push(exported);
        }
        tables[key] = projected;
      }
    }
    // Redact source-withdrawn before-images with the same reader the memory page and Undo use.
    if (nativeSourceDeletion) tables.nativeRevisions = await inSnapshot(() =>
      nativeSourceDeletion.redactRevisions(user.id, tables.nativeRevisions));
    /** @type {Map<string, Set<string>>} */
    const sourcePrints = nativeSourceDeletion ? await inSnapshot(() => nativeSourceDeletion.historyFingerprints(user.id)) : new Map();
    const sourceRejections = [...sourcePrints].filter(([uri]) => uri.startsWith(`${nativeRoots[0]}/`))
      .flatMap(([, prints]) => [...prints].map(fingerprint => ({ fingerprint })));
    const nativeMemory = projectNativeMemoryAccountData({ commits: tables.nativeCommits, revisions: tables.nativeRevisions,
      admissions: tables.nativeAdmissions, imports: tables.nativeImports, rejections, sourceRejections }, nativeRoots);
    omissions.push(...unreadable.values());
    if (unavailableReviews.documents || unavailableReviews.revisions) omissions.push(unavailableReviews);
    // The archive says it; this line is so whoever runs the deployment hears
    // it too. Kinds and counts only: neither is the customer's data.
    for (const entry of omissions) {
      report(`account export left out ${entry.kind}: ${entry.reason}, ${entry.documents} documents${entry.revisions === undefined ? "" : `, ${entry.revisions} revisions`}\n`);
    }
    // `version` stays 1 with `nativeMemory`, `priceLists`, `feedbackEvents`, `scriptUses` and `omissions`
    // added, and with new kinds among `documents`: v1 is an additive contract,
    // so a new top-level key, or a kind a reader does not know, is not a break
    // for a reader that keeps parsing what it knows, and a bump would tell
    // every archive holder their parser needs revisiting when it does not. It
    // moves when an existing key changes shape or leaves. `omissions` is
    // always present and empty when nothing was left out: a missing key would
    // read as nobody having looked. `feedbackEvents` is a query like any
    // other, so the row and byte pre-flight above already bounds it.
    // What bounds `priceLists`: the pre-flight count above never sees it —
    // `maxRows` counts database rows — but it holds at most one entry per
    // distinct price version among usage rows already counted there, and the
    // assembled buffer is measured against `maxBytes` below, which refuses the
    // export rather than shipping an over-budget archive.
    const state = {
      version: 1, snapshotAt: owner.snapshotAt, account: { id: owner.id, name: owner.name, accountCreatedAt: owner.accountCreatedAt },
      projects: tables.projects, researchSessions: tables.researchSessions, documents: tables.documents, revisions: tables.revisions,
      inbox: { notifications: tables.notifications, preferences: tables.notificationPreferences[0] ?? null }, usage: tables.usage,
      nativeMemory, priceLists: exportedPriceLists(tables.usage), feedbackEvents: tables.feedbackEvents, scriptUses: tables.scriptUses, omissions,
      frontierEventReads: tables.frontierEventReads,
      evidenceCardRevisions:tables.evidenceCardRevisions,evidenceZones:tables.evidenceZones,evidenceCards:tables.evidenceCards,evidenceZoneFollows:tables.evidenceZoneFollows,
      evidenceComments:tables.evidenceComments,evidenceReviews:tables.evidenceReviews,evidenceZoneFeedback:tables.evidenceZoneFeedback,evidenceChallenges:tables.evidenceChallenges,
      shareLinks:tables.shareLinks,shareLinkUses:tables.shareLinkUses,shareDeliveriesSent:tables.shareDeliveriesSent,shareDeliveriesReceived:tables.shareDeliveriesReceived,
    };
    const skillResources = await exportPersonalSkillResources({ artifacts: limits.skillArtifacts, user,
      rows: [...tables.documents, ...tables.revisions], maxBytes: Math.min(32 * 1024 * 1024, maxBytes) });
    if (skillResources.resources.length) state.personalSkillResources = skillResources.resources;
    const data = Buffer.from(`${JSON.stringify(state)}\n`, "utf8");
    if (data.length > maxBytes) throw tooLarge();
    // Native pack collection may need the namespace registry from this exact
    // snapshot. Borrow only this held client, not another pool connection or a
    // transaction that happens to reuse the client after this callback ends.
    let collecting = true;
    const withDatabaseSnapshot = async work => {
      if (!collecting) throw new HttpError(409, 'account_export_snapshot_closed', 'The account export snapshot has ended.');
      return database.withTransactionClient(client, work);
    };
    try { return await operation({ projects: tables.projects, data, withDatabaseSnapshot }); }
    finally { collecting = false; }
  });
}

/** Add generated state without bypassing the existing archive budgets.
 * @param {any[]} entries @param {Buffer} data @param {Record<string,any>} config */
export function appendAccountStateArchiveEntry(entries, data, config) {
  const count = entries.length + 1;
  const bytes = entries.reduce((sum, entry) => sum + entry.size, data.length);
  if ((Number.isFinite(config.maxArchiveEntries) && config.maxArchiveEntries > 0 && count > config.maxArchiveEntries)
    || (Number.isFinite(config.maxArchiveBytes) && config.maxArchiveBytes > 0 && bytes > config.maxArchiveBytes)) throw tooLarge();
  return [...entries, { rel: "account/customer-state.json", type: "file", data, size: data.length, mode: 0o600, mtime: new Date() }];
}
