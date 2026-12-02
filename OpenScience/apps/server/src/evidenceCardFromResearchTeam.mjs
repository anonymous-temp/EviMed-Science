import { createHash } from "node:crypto";
import {
  EVIDENCE_BODY_MAX_CHARS, EVIDENCE_CLAIM_LIMIT, EVIDENCE_SOURCE_LIMIT, PLATFORM_PUBLISHER_USER_ID,
  EvidenceCardError, evidenceCardClaims,
} from "@evimed/domain";
import { senderDisplayName } from "./capsuleShareLabel.mjs";
import { citationUrl } from "./evidenceCardFromResult.mjs";
import { receiptFromResultVersion } from "./evidenceCalculationReceipts.mjs";
import { EvidenceZoneService } from "./evidenceZoneService.mjs";
import { HttpError } from "./security.mjs";

/** @typedef {import('./researchTeamService.mjs').ResearchTeams} Teams */
/** @typedef {Awaited<ReturnType<Teams['get']>>['notebook']} Notebook */
/** @typedef {Notebook['findings'][number]} Finding */
/** @typedef {{id:string, title:string}} Citation */

/** @param {string} code @param {number} [status] */
const refused = (code, status = 409) => new HttpError(status, code, code);

/** @param {Citation} source */
function sourceOf(source) {
  const url = citationUrl({ identifier: source.id }) ?? citationUrl({ sourceUrl: /^https?:\/\//i.test(source.id) ? source.id : undefined });
  return url ? { url, title: source.title || source.id } : null;
}

/** Resolve the successful calculation in its owner's project, then read its captured machine values.
 * @param {Teams} teams @param {{id:string,userId:string}} project @param {Notebook['runs'][number]} run */
async function engineReceipt(teams, project, run) {
  if (!run?.engine || !/^replay_[a-f0-9]{64}$/.test(run.jobId ?? "") || !run.results?.sha256) return null;
  const job = await teams.documents.get(project.userId, "result-replay", run.jobId);
  const output = job?.payload;
  if (job?.projectId !== project.id || output?.recordType !== "result-replay" || output.state !== "succeeded"
    || output.partial !== false || !/^rv_[a-f0-9]{64}$/.test(output.outputVersionId)) return null;
  const row = await teams.documents.get(project.userId, "result-version", output.outputVersionId);
  const version = row?.payload;
  if (row?.projectId !== project.id || version?.recordType !== "result-version" || version.producer?.kind !== "engine"
    || version.versionId !== output.outputVersionId) return null;
  const receipt = receiptFromResultVersion(version);
  if (!receipt?.inputs.length || ![receipt.engine, version.method.id, "research_calculate", "mcp__evimed__research_calculate"].includes(run.engine)) return null;
  return { ...receipt, originalBytes: version.digest === run.results.sha256 };
}

/** @param {Finding} finding @param {(import('@evimed/domain').EvidenceCalculationReceipt & {originalBytes:boolean})|null} receipt */
function calculatedClaim(finding, receipt) {
  if (!receipt || !finding.numbers.length) return null;
  const values = [];
  for (const number of finding.numbers) {
    if (!number.matches || number.run !== finding.runs[0]) return null;
    const indexed = /^(?:machineValues|measures)\[(\d+)\]\.value$/.exec(number.key ?? "");
    const entry = indexed && receipt.originalBytes ? receipt.values[Number(indexed[1])] : receipt.values.find(item => item.key === number.key);
    if (!entry || entry.value !== number.found) return null;
    values.push({ valuePath: entry.key, machineValue: entry.value });
  }
  const [first, ...alsoValues] = values;
  return { claimId: finding.id, claim: finding.statement, claimType: "calculated",
    calculation: { engine: receipt.engine, method: receipt.method, receiptId: receipt.receiptId, inputs: receipt.inputs, ...first, alsoValues } };
}

/** @param {Teams} teams @param {{id:string,userId:string}} project @param {Notebook} notebook */
async function build(teams, project, notebook) {
  /** @type {Map<string,{url:string,title:string}>} */
  const sources = new Map();
  const claims = [];
  const omitted = [];
  const receipts = new Map();
  const ordered = [...notebook.findings].sort((a, b) => Number(b.verified) - Number(a.verified));
  for (const finding of ordered) {
    let reason = null;
    let claim;
    const pending = new Map(sources);
    if (finding.kind === "simulated" || finding.kind === "prediction") reason = finding.kind;
    else if (finding.kind === "literature") {
      const indexes = new Set();
      for (const citation of finding.sources) {
        const source = sourceOf(citation);
        if (!source) { reason = "source_not_citable"; break; }
        pending.set(source.url, source);
        indexes.add([...pending.keys()].indexOf(source.url) + 1);
      }
      if (!indexes.size) reason = "source_not_citable";
      const sourceIndexes = [...indexes];
      claim = sourceIndexes.length === 1 ? { claimType: "direct", sourceIndexes } : {
        claimType: "synthesized", confidence: "low", uncertainty: "The notebook cites these sources without preserved passages.",
        supportingSources: sourceIndexes.map(sourceIndex => ({ sourceIndex })),
      };
      claim = { ...claim, claimId: finding.id, claim: finding.statement };
    } else {
      const run = finding.runs.length === 1 && notebook.runs.find(item => item.runId === finding.runs[0]);
      if (run && (!run.rerun || ["identical", "within_tolerance"].includes(run.rerun.outcome))) {
        if (!receipts.has(run.runId)) receipts.set(run.runId, await engineReceipt(teams, project, run));
        claim = calculatedClaim(finding, receipts.get(run.runId));
      }
      if (!claim) reason = "no_engine_receipt";
    }
    if (!reason && claim) {
      const trial = [...claims, claim];
      if (trial.length > EVIDENCE_CLAIM_LIMIT || pending.size > EVIDENCE_SOURCE_LIMIT
        || trial.map(item => item.claim).join("\n\n").length > EVIDENCE_BODY_MAX_CHARS) reason = "over_card_limit";
      else {
        try { evidenceCardClaims(trial, pending.size); }
        catch (error) { if (!(error instanceof EvidenceCardError)) throw error; reason = "claim_not_representable"; }
      }
      if (!reason) {
        claims.push(claim);
        for (const [url, source] of pending) sources.set(url, source);
      }
    }
    if (reason) omitted.push({ findingId: finding.id, reason });
  }
  if (!claims.length) throw refused("research_team_no_claims");
  for (const entry of [...notebook.evidence, ...notebook.findings]) {
    for (const citation of entry.sources) {
      const source = sourceOf(citation);
      if (source && !sources.has(source.url) && sources.size < EVIDENCE_SOURCE_LIMIT) sources.set(source.url, source);
    }
  }
  return { claims, sources: [...sources.values()], omitted };
}

/** @param {{project:any,user:{id:string,name?:string},id:string,zoneId?:string,teams:Teams,zones?:EvidenceZoneService}} args */
export async function publishResearchTeamCard({ project, user, id, zoneId, teams,
  zones = new EvidenceZoneService({ database: teams.database, platformPublisherUserId: PLATFORM_PUBLISHER_USER_ID }) }) {
  const team = await teams.get(project, id);
  const notebook = team.notebook;
  if (!notebook.complete) throw refused("research_team_not_closed");
  const digest = notebook.deliverables.at(-1)?.sha256;
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) throw refused("research_team_deliverable_digest_missing");
  await zones.ready();
  const db = teams.database;
  let zone;
  if (zoneId !== undefined) {
    if (typeof zoneId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(zoneId)) throw refused("evidence_result_request_invalid", 400);
    zone = (await zones.detail(user, zoneId)).zone;
    if (zone?.kind !== "user") throw refused("evidence_result_zone_kind_refused");
    if (!zone.canEdit) throw refused("evidence_result_zone_not_owned", 403);
    if ((await db.query("SELECT 1 FROM evimed_frontier.evidence_zones WHERE id=$1 AND lifecycle<>'none'", [zoneId])).rows.length)
      throw refused("evidence_result_zone_topic_refused");
  }
  const history = async () => (await db.query(
    `SELECT c.id,c.zone_id,c.lineage->>'deliverableSha256' AS digest FROM evimed_frontier.evidence_cards c
       JOIN evimed_frontier.evidence_zones z ON z.id=c.zone_id
       WHERE c.user_id=$1 AND z.user_id=$1 AND c.lineage->>'researchTeamId'=$2
       ORDER BY (c.lineage->>'deliverableSha256'=$3) DESC,c.created_at DESC,c.id LIMIT 1`, [user.id,id,digest])).rows[0];
  /** @param {{zone_id:string,id:string}} row */
  const existing = async row => ({ ...(await zones.detail(user, row.zone_id, row.id)), zone: (await zones.detail(user, row.zone_id)).zone,
    created: false, outcome: "existing", previousCardId: null, omitted: [] });
  const prior = await history();
  if (prior?.digest === digest) return existing(prior);
  const { claims, sources, omitted } = await build(teams, project, notebook);
  if (!zone) {
    const own = (await db.query("SELECT id FROM evimed_frontier.evidence_zones WHERE user_id=$1 AND kind='user' AND lifecycle='none' ORDER BY created_at,id LIMIT 1", [user.id])).rows[0];
    zone = own ? (await zones.detail(user, own.id)).zone : (await zones.save(user, { title: "研究证据", requestId: "research-team-default-zone" })).zone;
  }
  const previousCardId = prior?.id ?? null;
  const card = {
    title: (team.name || notebook.plan?.question || team.title).slice(0, 300), subtype: "academic", state: "draft",
    summary: claims[0].claim.slice(0, 500), body: claims.map(item => item.claim).join("\n\n"), claims, sources,
    producer: { kind: "user", name: senderDisplayName(user.name, user.id, "研究者").slice(0, 300), relation: "none" },
    originality: claims.some(item => item.claimType === "calculated") ? "original_analysis" : "synthesis",
    lineage: { researchTeamId: id, deliverableSha256: digest, ...(previousCardId ? { previousCardId } : {}) },
    requestId: createHash("sha256").update(id + ":" + digest).digest("hex"),
  };
  try {
    const saved = await zones.saveEditorial(user, card, zone.id, null, true, "result");
    return { evidence: saved.evidence, zone, created: true, outcome: prior ? "next_version" : "created", previousCardId, omitted };
  } catch (error) {
    if (!(error instanceof HttpError) || error.code !== "request_conflict") throw error;
    const winner = await history();
    if (winner?.digest !== digest) throw error;
    return existing(winner);
  }
}
