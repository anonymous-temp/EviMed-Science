import { HttpError } from "./security.mjs";
import { evidenceZoneInput } from "./evimedEvidenceZoneService.mjs";

/**
 * A reader's explicit links between native topics and account-service topics. One preferences document per reader makes both
 * directions unique under ProductDocuments' transactional revision check, including writes from different server processes.
 * Only ids, display titles and timestamps persist; account credentials and provider content never enter this document.
 * Native visibility is checked on every read. Expired provider authorization does not erase a saved association.
 */
export const EVIDENCE_ZONE_LINKS_DOCUMENT = "evidence-zone-links";
const KIND = "preferences";
const RETRIES = 5;
const REF = /^[A-Za-z0-9_-]{1,100}$/;

/** @typedef {{zoneId:string,zoneTitle:string,topicId:string,topicTitle:string,updatedAt:string}} EvidenceZoneLink */
/** @typedef {{id:string}} Reader */
/** @typedef {() => Promise<void>} Guard */
/** @param {unknown} value @returns {string} */
export function evidenceZoneLinkRef(value) {
  if (typeof value !== "string" || !REF.test(value)) throw new HttpError(400, "evidence_invalid", "Invalid native topic reference.");
  return value;
}
/** @param {any} record @returns {EvidenceZoneLink[]} */
function linksOf(record) {
  const links = record?.payload?.links;
  if (!Array.isArray(links)) return [];
  return links.filter(link => link && typeof link === "object" && ["zoneId", "zoneTitle", "topicId", "topicTitle", "updatedAt"].every(key => typeof link[key] === "string"))
    .map(({ zoneId, zoneTitle, topicId, topicTitle, updatedAt }) => ({ zoneId, zoneTitle, topicId, topicTitle, updatedAt }));
}
const missing = () => new HttpError(404, "not_found", "The native topic is not visible.");

export class EvidenceZoneLinks {
  /** @param {{documents:any,zones:{resolveZone:(user:Reader,ref:string)=>Promise<{id:string,title:string}|null>},external:import('./evimedEvidenceZoneService.mjs').EvimedEvidenceZoneService,now?:()=>Date}} options */
  constructor({ documents, zones, external, now = () => new Date() }) {
    this.documents = documents;
    this.zones = zones;
    this.external = external;
    this.now = now;
  }

  /** @param {Reader} user @param {string} ref */
  async visible(user, ref) {
    const zone = await this.zones.resolveZone(user, evidenceZoneLinkRef(ref));
    if (!zone) throw missing();
    return zone;
  }

  /** @param {Reader} user @param {Guard} guard @returns {Promise<EvidenceZoneLink[]>} */
  async list(user, guard) {
    await guard();
    const links = linksOf(await this.documents.get(user.id, KIND, EVIDENCE_ZONE_LINKS_DOCUMENT));
    const visible = [];
    for (const link of links) {
      const zone = await this.zones.resolveZone(user, link.zoneId);
      if (zone) visible.push({ ...link, zoneId: zone.id, zoneTitle: zone.title });
    }
    await guard();
    return visible.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.zoneId.localeCompare(b.zoneId));
  }

  /** @param {Reader} user @param {string} ref @param {Guard} guard @returns {Promise<EvidenceZoneLink|null>} */
  async get(user, ref, guard) {
    await guard();
    const zone = await this.visible(user, ref);
    const found = linksOf(await this.documents.get(user.id, KIND, EVIDENCE_ZONE_LINKS_DOCUMENT)).find(link => link.zoneId === zone.id);
    const current = await this.visible(user, zone.id);
    await guard();
    return found ? { ...found, zoneTitle: current.title } : null;
  }

  /** @param {Reader} user @param {string} ref @param {unknown} topicId @param {{req:any,res:any,guard:Guard}} context @returns {Promise<EvidenceZoneLink>} */
  async put(user, ref, topicId, { req, res, guard }) {
    const input = evidenceZoneInput("info", { id: topicId });
    await guard();
    const first = await this.visible(user, ref);
    const session = await this.external.account.session(req, res);
    if (session.userId !== user.id) throw new HttpError(401, "unauthorized", "The signed-in account changed.");
    const info = await this.external.execute(req, res, "info", input);
    if (!info || typeof info !== "object" || Array.isArray(info) || String(info.id) !== input.id) {
      throw new HttpError(502, "evimed_evidence_zone_invalid_response", "The provider did not return the requested topic.");
    }
    const title = [info.title, info.name].find(value => typeof value === "string" && value.trim())?.trim();
    if (!title || title.length > 1000) throw new HttpError(502, "evimed_evidence_zone_invalid_response", "The provider topic has no readable title.");
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const record = await this.documents.get(user.id, KIND, EVIDENCE_ZONE_LINKS_DOCUMENT);
      const current = await this.visible(user, first.id);
      const links = linksOf(record);
      const other = links.find(link => link.topicId === input.id && link.zoneId !== current.id);
      // A deleted topic or a topic that became private must not reserve an external id forever in this reader's preferences.
      if (other && await this.zones.resolveZone(user, other.zoneId)) {
        throw new HttpError(409, "evidence_zone_link_conflict", "This account topic is already linked to another native topic.");
      }
      const link = { zoneId: current.id, zoneTitle: current.title, topicId: input.id, topicTitle: title, updatedAt: this.now().toISOString() };
      await guard();
      await this.external.account.confirmSession(req, res, session);
      try {
        await this.documents.put(user.id, KIND, EVIDENCE_ZONE_LINKS_DOCUMENT,
          { links: [...links.filter(item => item.zoneId !== current.id && item.topicId !== input.id), link] }, { expectedRevision: record?.revision ?? 0 });
      } catch (error) {
        if (error instanceof HttpError && error.code === "product_revision_conflict" && attempt + 1 < RETRIES) continue;
        throw error;
      }
      await guard();
      await this.external.account.confirmSession(req, res, session);
      return link;
    }
    throw new HttpError(409, "product_revision_conflict", "The links changed while saving.");
  }

  /** @param {Reader} user @param {string} ref @param {Guard} guard */
  async remove(user, ref, guard) {
    await guard();
    const first = await this.visible(user, ref);
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const record = await this.documents.get(user.id, KIND, EVIDENCE_ZONE_LINKS_DOCUMENT);
      await this.visible(user, first.id);
      const links = linksOf(record);
      await guard();
      if (!links.some(link => link.zoneId === first.id)) return;
      try {
        await this.documents.put(user.id, KIND, EVIDENCE_ZONE_LINKS_DOCUMENT,
          { links: links.filter(link => link.zoneId !== first.id) }, { expectedRevision: record.revision });
      } catch (error) {
        if (error instanceof HttpError && error.code === "product_revision_conflict" && attempt + 1 < RETRIES) continue;
        throw error;
      }
      await guard();
      return;
    }
  }
}
