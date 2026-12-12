import { createHash } from "node:crypto";
import { normalizeEvidenceZoneDefinition, EVIDENCE_ZONE_LIMITS } from "@evimed/domain";
import { HttpError } from "./security.mjs";
import { zoneIdFor } from "./evidenceZoneWrites.mjs";
import { evidenceZoneInput } from "./evimedEvidenceZoneService.mjs";

const KIND = "preferences";
const PREFIX = "evidence-zone-create-";
const PENDING_MS = 90_000;
const SAFE_REJECTIONS = new Set([
  "evimed_evidence_zone_invalid_input", "evimed_evidence_zone_creation_forbidden",
  "evimed_evidence_zone_moderation_unavailable", "evimed_evidence_zone_content_rejected",
  "evimed_evidence_zone_image_rejected", "evimed_search_login_required", "evimed_search_unavailable",
]);
/** @param {unknown} value @returns {value is Record<string, any>} */
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
/** Stable field ordering makes a JSON retry independent of object insertion order. @param {any} value @returns {any} */
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
/** @param {unknown} value */
const digest = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
/** @param {unknown} value */
export function evidenceZoneCreationId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(value)) throw new HttpError(400, "evidence_invalid", "Invalid creation request.");
  return value;
}
/** @param {unknown} body */
function inputOf(body) {
  if (!object(body) || Object.keys(body).some(key => !["requestId", "zone", "publication"].includes(key)) || !object(body.zone)) {
    throw new HttpError(400, "evidence_invalid", "A zone definition is required.");
  }
  const requestId = evidenceZoneCreationId(body.requestId), zone = body.zone;
  const definition = normalizeEvidenceZoneDefinition(zone.definition).definition;
  if (Object.keys(zone).some(key => !["title", "definition", "seeds", "published"].includes(key))
    || typeof zone.title !== "string" || !zone.title.trim() || zone.title.length > EVIDENCE_ZONE_LIMITS.titleChars
    || (zone.published !== undefined && typeof zone.published !== "boolean")
    || !definition) {
    throw new HttpError(400, "evidence_invalid", "The zone definition is incomplete.");
  }
  const publication = body.publication == null ? null : body.publication;
  if (publication !== null && !object(publication)) throw new HttpError(400, "evidence_invalid", "Invalid publication fields.");
  if (publication) {
    evidenceZoneInput("create", publication);
    if (publication.title.trim() !== zone.title.trim()) throw new HttpError(400, "evidence_invalid", "The publication must use the zone name.");
  }
  /** @param {unknown} rows */
  const seedIds = rows => [...new Set((Array.isArray(rows) ? rows : []).filter(id => typeof id === "string" && /^[a-z0-9]{12,32}$/.test(id)))].slice(0, EVIDENCE_ZONE_LIMITS.seeds);
  const seeds = { positive: seedIds(zone.seeds?.positive), negative: seedIds(zone.seeds?.negative) };
  const nativeDraft = { title: zone.title.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, EVIDENCE_ZONE_LIMITS.titleChars),
    definition: { ...definition, seeds }, seeds, published: zone.published === true };
  return { requestId, zone, nativeDraft, publication, zoneDigest: digest(zone), publicationDigest: digest(publication) };
}
/** @param {any} result */
function providerTopicId(result) {
  const value = object(result) ? result.id : result;
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === "string" && id.length > 0 && id.length <= 512 && !/[\r\n]/u.test(id) && !id.includes(String.fromCharCode(0)) ? id : null;
}

/**
 * One creation receipt spans the local topic and optional account publication. It keeps the bounded, normalized native draft
 * so an idempotent local write can resume after refresh, plus hashes, ids and stage facts. It never keeps the external profile,
 * publication form, image, credential or provider response. ProductDocuments CAS serializes the single irreversible provider call
 * across processes. A claim survives crashes; an uncertain provider result is never retried automatically. Known topic ids can
 * always resume association without replaying publication. The native write already has its own durable request identity.
 */
export class EvidenceZoneCreation {
  /** @param {{documents:any,writes:any,reads:any,external:any,links:any,syncStore?:any,dedup?:{check:(input:any)=>Promise<any>}|null,now?:()=>Date}} options */
  constructor({ documents, writes, reads, external, links, syncStore = null, dedup = null, now = () => new Date() }) {
    this.documents = documents; this.writes = writes; this.reads = reads;
    this.external = external; this.links = links; this.syncStore = syncStore; this.dedup = dedup; this.now = now;
  }

  /** @param {{id:string}} user @param {string} requestId */
  async record(user, requestId) { return this.documents.get(user.id, KIND, PREFIX + evidenceZoneCreationId(requestId)); }

  /** @param {{id:string}} user @param {any} record @param {Record<string,any>} change */
  async write(user, record, change) {
    const payload = { ...record.payload, ...change, updatedAt: this.now().toISOString() };
    return this.documents.put(user.id, KIND, PREFIX + payload.requestId, payload, { expectedRevision: record.revision });
  }

  /** @param {{id:string}} user @param {any} record @param {()=>Promise<void>} guard */
  async result(user, record, guard) {
    await guard();
    const receipt = record.payload;
    const current = await this.reads.detail(user, receipt.zoneId);
    const nativeUnsettled = ["native-pending", "native-rejected"].includes(receipt.stage);
    // A completed receipt cannot recreate a zone the owner has subsequently deleted.
    if (!current?.zone && !nativeUnsettled) throw new HttpError(404, "not_found", "The created zone is unavailable.");
    const stale = this.now().getTime() - Date.parse(receipt.updatedAt) > PENDING_MS;
    // A read can establish that the idempotent native write committed even when its caller lost the answer. It never starts
    // publication or rewrites the receipt. A stalled native write becomes retryable, rather than pending forever after a crash.
    const nativeOnlyComplete = nativeUnsettled && current?.zone && receipt.publicationDigest === digest(null);
    const needsNativeRetry = nativeUnsettled && (receipt.stage === "native-rejected" || stale);
    const needsPublicationRetry = receipt.stage === "ready" && (stale || receipt.code === "evidence_zone_creation_incomplete");
    const state = receipt.stage === "skipped" || nativeOnlyComplete ? "skipped" : receipt.stage === "complete" ? "complete"
      : receipt.stage === "unknown" || (receipt.stage === "publishing" && stale) ? "unknown"
        : receipt.stage === "rejected" || needsNativeRetry || needsPublicationRetry ? "failed" : "pending";
    const code = state === "skipped" ? null : receipt.code ?? ((needsNativeRetry || needsPublicationRetry) ? "evidence_zone_creation_incomplete" : null);
    const link = receipt.stage === "complete" ? await this.links.get(user, receipt.zoneId, guard) : null;
    await guard();
    return { requestId: receipt.requestId, zone: current?.zone ?? null, link,
      publication: { state, ...(receipt.topicId ? { topicId: receipt.topicId } : {}), ...(code ? { code } : {}) } };
  }

  /** Readback never creates a zone, retries a publication or changes an association.
   * @param {{id:string}} user @param {string} requestId @param {()=>Promise<void>} guard */
  async get(user, requestId, guard) {
    await guard();
    const record = await this.record(user, requestId);
    if (!record) throw new HttpError(404, "not_found", "The creation request was not found.");
    return this.result(user, record, guard);
  }

  /** @param {{id:string}} user @param {any} record @param {{req:any,res:any,guard:()=>Promise<void>}} context */
  async associate(user, record, context) {
    const { req, res, guard } = context;
    await guard();
    try {
      const link = await this.links.put(user, record.payload.zoneId, record.payload.topicId, { req, res, guard });
      record = await this.write(user, record, { stage: "complete", code: null });
      // Also persist the global PG <-> MySQL mapping for public zones so cards bind across accounts.
      if (this.syncStore && typeof this.syncStore.upsertSyncedPair === "function") {
        const isPublic = record.payload.nativeDraft?.published === true || Boolean(link?.topicId);
        if (isPublic) {
          await this.syncStore.upsertSyncedPair({
            pgZoneId: record.payload.zoneId,
            mysqlTopicId: record.payload.topicId,
            pgTitle: link?.zoneTitle ?? record.payload.nativeDraft?.title ?? "",
            mysqlTitle: link?.topicTitle ?? record.payload.nativeDraft?.title ?? "",
            origin: "pg_user",
          }).catch(() => {});
        }
      }
    } catch (error) {
      // A concurrent resume may already have committed this same association. No provider create is repeated either way.
      if (error instanceof HttpError && error.code === "product_revision_conflict") record = await this.record(user, record.payload.requestId);
      else {
        await guard();
        record = await this.write(user, record, { stage: "published", code: "evidence_zone_link_pending" });
      }
    }
    return this.result(user, record, guard);
  }

  /** Finish only the idempotent native stage; provider publication is never called here.
   * @param {{id:string}} user @param {any} record @param {Record<string,any>} zone @param {()=>Promise<void>} guard */
  async ensureNative(user, record, zone, guard) {
    if (!["native-pending", "native-rejected"].includes(record.payload.stage)) return record;
    await guard();
    if (record.payload.stage === "native-rejected") {
      try { record = await this.write(user, record, { stage: "native-pending", code: null }); }
      catch (error) {
        if (error instanceof HttpError && error.code === "product_revision_conflict") return this.record(user, record.payload.requestId);
        throw error;
      }
    }
    await guard();
    let failure = null;
    try { await this.writes.create(user, { ...zone, requestId: record.payload.requestId }); }
    catch (error) {
      if (error instanceof HttpError && error.code === "evidence_request_conflict") throw error;
      // A lost answer after commit is recovered by the stable native id. Failed readback never claims that the row is absent.
      const committed = await this.reads.detail(user, record.payload.zoneId);
      if (!committed?.zone) failure = error instanceof HttpError ? error.code : "evidence_zone_creation_incomplete";
    }
    const stage = failure ? "native-rejected" : record.payload.publicationDigest === digest(null) ? "skipped" : "ready";
    try { return await this.write(user, record, { stage, code: failure }); }
    catch (error) {
      if (error instanceof HttpError && error.code === "product_revision_conflict") return this.record(user, record.payload.requestId);
      throw error;
    }
  }

  /** Resume the local draft or an already-created provider topic without keeping an avatar in browser storage.
   * @param {{id:string}} user @param {string} requestId @param {{req:any,res:any,guard:()=>Promise<void>}} context */
  async resume(user, requestId, context) {
    await context.guard();
    let record = await this.record(user, requestId);
    if (!record) throw new HttpError(404, "not_found", "The creation request was not found.");
    if (["native-pending", "native-rejected"].includes(record.payload.stage) && record.payload.nativeDraft) {
      record = await this.ensureNative(user, record, record.payload.nativeDraft, context.guard);
      if (record.payload.stage === "ready") {
        try { record = await this.write(user, record, { code: "evidence_zone_creation_incomplete" }); }
        catch (error) {
          if (!(error instanceof HttpError && error.code === "product_revision_conflict")) throw error;
          record = await this.record(user, requestId);
        }
      }
    }
    return record.payload.stage === "published" ? this.associate(user, record, context) : this.result(user, record, context.guard);
  }

  /** @param {{id:string}} user @param {{req:any,res:any,guard:()=>Promise<void>}} context */
  async publicationPermission(user, { req, res, guard }) {
    await guard();
    const session = await this.external.account.session(req, res);
    if (session.userId !== user.id) throw new HttpError(401, "unauthorized", "The signed-in account changed.");
    const allowed = await this.external.execute(req, res, "create-permission", {});
    if (allowed !== 1 && allowed !== "1") throw new HttpError(403, "evimed_evidence_zone_creation_forbidden", "This account cannot publish evidence zones.");
    await this.external.account.confirmSession(req, res, session);
    await guard();
  }

  /** Publication recovery needs no reconstructed native definition and never invokes the native writer.
   * @param {{id:string}} user @param {string} requestId @param {unknown} body @param {{req:any,res:any,guard:()=>Promise<void>}} context */
  async retryPublication(user, requestId, body, context) {
    await context.guard();
    if (!object(body) || Object.keys(body).length !== 1 || !object(body.publication)) throw new HttpError(400, "evidence_invalid", "Only publication fields may be supplied.");
    const publication = body.publication;
    evidenceZoneInput("create", publication);
    let record = await this.record(user, requestId);
    if (!record) throw new HttpError(404, "not_found", "The creation request was not found.");
    if (record.payload.stage === "published") return this.associate(user, record, context);
    if (["complete", "skipped", "publishing", "unknown"].includes(record.payload.stage)) return this.result(user, record, context.guard);
    const current = await this.reads.detail(user, record.payload.zoneId);
    if (!current?.zone?.canEdit) throw new HttpError(404, "not_found", "The owned zone is unavailable.");
    if (current.zone.title.trim() !== publication.title.trim()) throw new HttpError(400, "evidence_invalid", "The publication must use the current zone name.");
    if (record.payload.publicationDigest === digest(null)) throw new HttpError(409, "evidence_request_conflict", "This request did not include publication.");
    // A committed native row can recover a crash before its receipt advanced, without replaying the native write.
    if (!["rejected", "ready", "native-pending", "native-rejected"].includes(record.payload.stage)) return this.result(user, record, context.guard);
    await this.publicationPermission(user, context);
    await context.guard();
    const publicationDigest = digest(publication);
    if (record.payload.publicationDigest !== publicationDigest || record.payload.stage.startsWith("native-")) {
      try { record = await this.write(user, record, { publicationDigest, stage: "ready", code: null }); }
      catch (error) {
        // Do not overwrite a concurrent correction or claim. The caller can read its current outcome.
        if (error instanceof HttpError && error.code === "product_revision_conflict") throw new HttpError(409, "evidence_request_conflict", "The publication changed while saving.");
        throw error;
      }
    }
    return this.publish(user, record, publication, context);
  }

  /** The only provider-create path, shared by full-form retries and publication-only recovery.
   * @param {{id:string}} user @param {any} record @param {Record<string,any>} publication @param {{req:any,res:any,guard:()=>Promise<void>}} context */
  async publish(user, record, publication, context) {
    const { req, res, guard } = context;
    await guard();
    if (record.payload.publicationDigest !== digest(publication)) throw new HttpError(409, "evidence_request_conflict", "The publication changed while saving.");
    if (record.payload.stage === "published") return this.associate(user, record, context);
    if (!["ready", "rejected"].includes(record.payload.stage)) return this.result(user, record, guard);
    const current = await this.reads.detail(user, record.payload.zoneId);
    if (!current?.zone?.canEdit) throw new HttpError(404, "not_found", "The owned zone is unavailable.");
    if (current.zone.title.trim() !== publication.title.trim()) throw new HttpError(400, "evidence_invalid", "The publication must use the current zone name.");
    await guard();
    // Only the successful CAS holder is allowed to make the provider's non-idempotent create call.
    try { record = await this.write(user, record, { stage: "publishing", code: null }); }
    catch (error) {
      if (error instanceof HttpError && error.code === "product_revision_conflict") {
        const latest = await this.record(user, record.payload.requestId);
        if (!latest) throw new HttpError(404, "not_found", "The creation request was not found.");
        return this.publish(user, latest, publication, context);
      }
      throw error;
    }
    let topicId;
    try { topicId = providerTopicId(await this.external.execute(req, res, "create", publication)); }
    catch (error) {
      record = await this.write(user, record, {
        stage: error instanceof HttpError && SAFE_REJECTIONS.has(error.code) ? "rejected" : "unknown",
        code: error instanceof HttpError && SAFE_REJECTIONS.has(error.code) ? error.code : "evidence_zone_creation_unknown",
      });
      return this.result(user, record, guard);
    }
    // Preserve an observed provider result even if the initiating session changed; guard still blocks association and delivery.
    record = await this.write(user, record, topicId
      ? { stage: "published", topicId }
      : { stage: "unknown", code: "evidence_zone_creation_unknown" });
    return topicId ? this.associate(user, record, context) : this.result(user, record, guard);
  }

  /** @param {{id:string}} user @param {unknown} body @param {{req:any,res:any,guard:()=>Promise<void>}} context */
  async create(user, body, context) {
    const input = inputOf(body), { requestId, publication } = input, { guard } = context;
    await guard();
    let record = await this.record(user, requestId);
    if (record) {
      if (record.payload.zoneDigest !== input.zoneDigest) throw new HttpError(409, "evidence_request_conflict", "This request already belongs to another zone definition.");
      if (record.payload.publicationDigest !== input.publicationDigest) {
        // A proven pre-write rejection can be corrected without creating a second native topic.
        if (record.payload.stage !== "rejected" || !publication) throw new HttpError(409, "evidence_request_conflict", "This request already belongs to another publication.");
        record = await this.write(user, record, { publicationDigest: input.publicationDigest, code: null });
      }
      if (["complete", "skipped", "publishing", "unknown"].includes(record.payload.stage)) return this.result(user, record, guard);
      if (record.payload.stage === "published") return this.associate(user, record, context);
    }
    // Permission failure before the native write is an ordinary error, not a partially created zone.
    if (publication) await this.publicationPermission(user, context);
    // Cross-DB duplicate check applies ONLY to public zones; private drafts stay unconstrained in PG.
    /** @type {string | null} */
    let reusableMysqlTopicId = null;
    if (!record && this.dedup && (publication || input.nativeDraft.published)) {
      const dup = await this.dedup.check({ title: input.nativeDraft.title, keywords: input.nativeDraft.definition?.keywords ?? [] }).catch(() => null);
      if (dup?.level === "exact") {
        if (dup.exactMatch?.pgZoneId) {
          throw new HttpError(409, "evidence_zone_duplicate", `已存在同名公开证据专区「${dup.exactMatch.title}」，请勿重复创建。`);
        }
        if (dup.exactMatch?.mysqlTopicId) {
          // Legacy MySQL already has this public topic; avoid calling legacy topic/create again and bind directly.
          reusableMysqlTopicId = String(dup.exactMatch.mysqlTopicId);
        }
      }
    }
    await guard();
    if (!record) {
      try {
        record = await this.documents.put(user.id, KIND, PREFIX + requestId,
          { requestId, zoneId: zoneIdFor(user.id, requestId), zoneDigest: input.zoneDigest, nativeDraft: input.nativeDraft, publicationDigest: input.publicationDigest,
            stage: "native-pending", updatedAt: this.now().toISOString() }, { expectedRevision: 0 });
      } catch (error) {
        if (error instanceof HttpError && error.code === "product_revision_conflict") return this.create(user, body, context);
        throw error;
      }
    }
    record = await this.ensureNative(user, record, record.payload.nativeDraft ?? input.nativeDraft, guard);
    if (["native-pending", "native-rejected"].includes(record.payload.stage)) return this.result(user, record, guard);
    if (!publication) {
      if (input.nativeDraft.published && this.syncStore) {
        if (reusableMysqlTopicId && typeof this.syncStore.upsertSyncedPair === "function") {
          await this.syncStore.upsertSyncedPair({
            pgZoneId: record.payload.zoneId,
            mysqlTopicId: reusableMysqlTopicId,
            pgTitle: input.nativeDraft.title,
            mysqlTitle: input.nativeDraft.title,
            origin: "pg_user",
          }).catch(() => {});
        } else if (typeof this.syncStore.enqueuePendingMysql === "function") {
          await this.syncStore.enqueuePendingMysql({
            pgZoneId: record.payload.zoneId,
            pgTitle: input.nativeDraft.title,
            origin: "pg_user",
          }).catch(() => {});
        }
      }
      return this.result(user, record, guard);
    }
    if (reusableMysqlTopicId) {
      record = await this.write(user, record, { stage: "published", topicId: reusableMysqlTopicId, code: null });
      return this.associate(user, record, context);
    }
    return this.publish(user, record, publication, context);
  }
}
