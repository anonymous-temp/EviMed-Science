import assert from "node:assert/strict";
import test from "node:test";
import { verifyEvidenceCardClaims } from "@evimed/domain";
import { publishResearchTeamCard } from "../src/evidenceCardFromResearchTeam.mjs";

function fixture() {
  const id = "rt-1234abcd", user = { id: "owner", name: "Researcher" }, project = { id: "study", userId: user.id };
  const zone = { id: "zone", kind: "user", canEdit: true };
  const digest = "a".repeat(64), receiptId = "rv_" + digest, jobId = "replay_" + digest;
  const paper = { id: "PMID: 121", title: "Paper" };
  const notebook = { complete: true, deliverables: [{ sha256: digest }],
    runs: [{ runId: "R1", engine: "meta_analysis", jobId, results: { sha256: digest }, rerun: null }],
    findings: [
      { id: "F1", statement: "The paper reports an association.", kind: "literature", sources: [paper], verified: false },
      { id: "F2", statement: "The estimate was 0.8.", kind: "computed", runs: ["R1"], sources: [], verified: true,
        numbers: [{ matches: true, run: "R1", key: "estimate", found: 0.8 }] },
      ...["simulated", "prediction", "computed"].map((kind, i) => ({ id: "F" + (i + 3), kind, runs: [], sources: [] })),
    ], evidence: [{ sources: [paper, { id: "NCT12345678", title: "Trial" }] }] };
  const cards = [];
  const database = { async query(sql, args) {
    if (sql.includes("AS digest")) return { rows: cards.toReversed().map(card => ({ id: card.id, zone_id: zone.id, digest: card.lineage.deliverableSha256 }))
      .sort((a,b) => Number(b.digest === args[2]) - Number(a.digest === args[2])) };
    return { rows: sql.startsWith("SELECT id") ? [zone] : [] };
  } };
  const documents = { async get(owner, kind, key) {
    assert.equal(owner, project.userId);
    if (kind === "result-replay" && key === jobId) return { projectId: project.id, payload: {
      recordType: kind, state: "succeeded", partial: false, outputVersionId: receiptId } };
    if (kind === "result-version" && key === receiptId) return { projectId: project.id, payload: {
      recordType: kind, versionId: key, digest, producer: { kind: "engine" }, method: { id: "meta.dl", version: "1" },
      inputs: [{ kind: "data", id: "dataset" }], machineValues: [{ key: "estimate", value: 0.8 }] } };
    return null;
  } };
  const teams = { database, documents, async get() { return { title: "Trial review", notebook }; } };
  const zones = { async ready() {}, async detail(_user, _zone, key) { return key ? { evidence: cards.find(card => card.id === key) } : { zone }; },
    async saveEditorial(actor, card, target, existing, create, origin) {
      assert.deepEqual([actor, target, existing, create, origin], [user, zone.id, null, true, "result"]);
      const evidence = { ...card, id: "ec_" + String(cards.length + 1).padStart(8, "0") };
      cards.push(evidence);
      return { evidence };
    } };
  return { notebook, cards, zone, receiptId, publish: zoneId => publishResearchTeamCard({ teams, zones, id, user, project, zoneId }) };
}

test("closed research creates a draft from citable findings and their real receipts", async () => {
  const f = fixture();
  const { evidence, omitted } = await f.publish();
  assert.equal(evidence.state, "draft");
  assert.equal(evidence.producer.name, "Researcher");
  assert.deepEqual(evidence.sources.map(item => item.url), ["https://pubmed.ncbi.nlm.nih.gov/121/", "https://clinicaltrials.gov/study/NCT12345678"]);
  assert.deepEqual(evidence.claims.map(row => [row.claimId, row.claimType]), [["F2", "calculated"], ["F1", "direct"]]);
  assert.equal(evidence.claims[0].calculation.receiptId, f.receiptId);
  assert.equal(verifyEvidenceCardClaims(evidence).claims.find(row => row.claimId === "F1").mark, "⚠");
  assert.deepEqual(omitted.map(row => row.reason), ["simulated", "prediction", "no_engine_receipt"]);
  assert.equal((await f.publish()).evidence.id, evidence.id);
  f.notebook.deliverables.push({ sha256: "b".repeat(64) });
  assert.equal((await f.publish()).previousCardId, evidence.id);
  assert.equal(f.cards.length, 2);
});

test("verified findings have priority at the claim limit", async () => {
  const f = fixture(), first = f.notebook.findings[0];
  f.notebook.findings = Array.from({ length: 61 }, (_, i) => ({ ...first, id: "F" + i, verified: i === 60 }));
  const { evidence, omitted } = await f.publish();
  assert.equal(evidence.claims.length, 60);
  assert.equal(evidence.claims[0].claimId, "F60");
  assert.deepEqual(omitted, [{ findingId: "F59", reason: "over_card_limit" }]);
});

for (const [code, change] of [
  ["research_team_not_closed", f => { f.notebook.complete = false; }],
  ["research_team_no_claims", f => { f.notebook.findings = [f.notebook.findings[2]]; }],
  ["research_team_no_claims", f => { f.notebook.findings = [f.notebook.findings[1]]; f.notebook.findings[0].numbers[0].found = 1.8; }],
  ["evidence_result_zone_kind_refused", f => { f.zone.kind = "official"; }],
  ["evidence_result_zone_not_owned", f => { f.zone.canEdit = false; }],
]) test(code, async () => {
  const f = fixture();
  change(f);
  await assert.rejects(f.publish("zone"), { code });
  assert.equal(f.cards.length, 0);
});
