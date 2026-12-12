// Fixed bugs from the historical backfill of evals/fix-ledger.json (2026-12-12) that no surviving test held. Each test names the
// ledger row it holds ("E6-<commit>") and states the property that would have failed before that fix. Every test asserts how much
// it enumerated or generated: a property over nothing fails.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import fc from "fast-check";

import { maskIdentifiers } from "../../../packages/domain/src/memoryVocabulary.mjs";
import { maskOutboundIdentifiers } from "../../../packages/domain/src/methodSourcePrivacy.mjs";
import { ALL_ERROR_CODES, errorCodeAudience, errorCodeOutcome } from "../../../packages/domain/src/errorCodes.mjs";
import { FRONTIER_EDIT_INSTRUCTIONS } from "../src/frontierEditor.mjs";
import { AgentRunStore } from "../src/agentRuns.mjs";
import { SourceService } from "../src/sourceService.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const openScience = path.resolve(here, "../../..");
const at = (/** @type {string} */ relative) => path.join(openScience, relative);

test("E6-ef25521be text that leaves the deployment carries no contact: every generated mobile number and address is masked, and the outbound modules use the outbound mask", async () => {
  // Memory keeps contacts for their owner (maskIdentifiers leaves them); a registry search, a reranker query or a model's view of a
  // record must not carry them. Generated: a mainland mobile (optionally +86) or an e-mail address inside ordinary prose.
  const mobile = fc.tuple(fc.constantFrom("", "+86", "86-", "+86 "), fc.constantFrom("3", "5", "7", "8", "9"), fc.stringMatching(/^\d{9}$/))
    .map(([prefix, second, rest]) => `${prefix}1${second}${rest}`);
  const email = fc.tuple(fc.stringMatching(/^[a-z][a-z0-9._]{0,10}$/), fc.stringMatching(/^[a-z]{1,10}$/), fc.constantFrom("org", "com", "cn", "edu"))
    .map(([user, host, tld]) => `${user}@${host}.${tld}`);
  let generated = 0;
  fc.assert(fc.property(fc.oneof(mobile, email), fc.constantFrom("联系 ", "Contact ", "糖尿病 2 型，电话：", "patient reachable at "), fc.constantFrom("", "。", " for follow-up."),
    (contact, before, after) => {
      generated += 1;
      const text = `${before}${contact}${after}`;
      const masked = maskOutboundIdentifiers(text);
      assert.ok(!masked.includes(contact), `${JSON.stringify(text)} -> ${JSON.stringify(masked)}`);
      assert.equal(maskOutboundIdentifiers(masked), masked, "masking twice is masking once");
    }), { numRuns: 200 });
  assert.ok(generated >= 200);
  // The memory mask is unchanged by this: a contact stays useful context there (the 2026-11-04 policy).
  assert.equal(maskIdentifiers("Contact 13800138000 or editor@example.org."), "Contact 13800138000 or editor@example.org.");
  // Clinical numbers are not contacts.
  assert.equal(maskOutboundIdentifiers("HbA1c 7.2%, eGFR 58, NCT01234567"), maskIdentifiers("HbA1c 7.2%, eGFR 58, NCT01234567"));
  // The class: each module that sends text out masks with the outbound mask, never the memory one alone.
  const outbound = ["patientMatchingDiscovery.mjs", "patientMatchingModels.mjs", "vcrCandidateRerank.mjs", "vcrEvidence.mjs"];
  for (const file of outbound) {
    const source = await readFile(at(`apps/server/src/${file}`), "utf8");
    assert.match(source, /maskOutboundIdentifiers\(/, `${file} masks what it sends with maskOutboundIdentifiers`);
    assert.doesNotMatch(source, /(?<![A-Za-z])maskIdentifiers\(/, `${file} calls the memory mask on outbound text`);
  }
});

test("E6-fdc0d831f every code locate_quote and the PMID mode return is registered, with an outcome class and an audience", async () => {
  const files = ["runtime/mcp/evimed-research/quote_locator.py", "runtime/mcp/evimed-research/public_sources.py"];
  const codes = new Set();
  for (const file of files) {
    const source = await readFile(at(file), "utf8");
    for (const match of source.matchAll(/["'](quote_[a-z_]+|public_source_pmid_[a-z_]+)["']/g)) codes.add(match[1]);
  }
  assert.ok(codes.size >= 6 && codes.has("quote_source_not_found") && codes.has("public_source_pmid_invalid"), `read ${codes.size} codes; the scan did not walk`);
  const unregistered = [...codes].filter((code) => !ALL_ERROR_CODES.includes(code));
  assert.deepEqual(unregistered, []);
  const unclassified = [...codes].filter((code) => errorCodeOutcome(code) == null || errorCodeOutcome(code) === "unknown" || errorCodeAudience(code) == null);
  assert.deepEqual(unclassified, []);
});

test("E6-f5f3e3b15 every persistence module parses: a backtick inside DDL held in a template literal cannot end it", async () => {
  const src = at("apps/server/src");
  const modules = (await readdir(src)).filter((name) => /Persistence\.mjs$/.test(name)).sort();
  assert.ok(modules.length >= 5 && modules.includes("frontierPersistence.mjs"), `found ${modules.length} persistence modules`);
  for (const name of modules) {
    await assert.doesNotReject(import(pathToFileURL(path.join(src, name)).href), name);
  }
});

test("E6-63c4ee93c the drug-safety engine is handed the deployment's openFDA key, from the same host variable the gateway reads", async () => {
  const compose = await readFile(at("deploy/web/docker-compose.yml"), "utf8");
  const lines = compose.split("\n");
  const start = lines.findIndex((line) => line === "  evimed-drug-safety-agent:");
  assert.ok(start > 0, "the drug-safety service is in the compose file");
  const end = lines.findIndex((line, index) => index > start && /^ {2}[a-z][a-z0-9-]*:\s*$/.test(line));
  const block = lines.slice(start, end > start ? end : undefined).join("\n");
  assert.ok(block.split("\n").length >= 10, "the service block was read");
  assert.match(block, /^\s+OPENFDA_API_KEY: \$\{OPEN_SCIENCE_OPENFDA_API_KEY:-\}$/m);
  // The control plane's gateway reads the same host variable, so one key serves both.
  assert.match(compose, /OPEN_SCIENCE_OPENFDA_API_KEY: \$\{OPEN_SCIENCE_OPENFDA_API_KEY:-\}/);
});

test("E6-f9e235334 the frontier editor is told to keep the intention-to-treat result and its interval when a paper also reports another analysis set", () => {
  const instructions = String(FRONTIER_EDIT_INSTRUCTIONS);
  assert.ok(instructions.length > 500, "the editor's instructions were read");
  const rule = instructions.split("\n").find((line) => line.includes("意向性治疗（ITT）"));
  assert.ok(rule, "the editor's instructions carry the ITT rule");
  assert.match(rule, /必须呈现 ITT 主要终点及原文提供的置信区间/);
  assert.match(rule, /明确其他结果来自哪个分析集/);
});

test("E6-c032ad2ed concurrent reconciliations of one session are one: callers join it, another session runs its own, and a later call runs again", async () => {
  const store = new AgentRunStore(null, { model: "deepseek-flash" });
  let calls = 0;
  /** @type {Array<() => void>} */
  const release = [];
  store.reconcileSessionOnce = async () => {
    calls += 1;
    await new Promise((resolve) => release.push(() => resolve(undefined)));
    return { calls };
  };
  const project = { userId: "user-1", id: "project-1" };
  const first = store.reconcileSession(project, "session-a", "run-1");
  const joined = [store.reconcileSession(project, "session-a", "run-1"), store.reconcileSession(project, "session-a", "run-1")];
  const other = store.reconcileSession(project, "session-b", "run-2");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2, "one reconciliation for session-a, one for session-b");
  release.splice(0).forEach((done) => done());
  const results = await Promise.all([first, ...joined, other]);
  assert.equal(results[0], results[1]);
  assert.equal(results[0], results[2]);
  assert.notEqual(results[0], results[3]);
  const later = store.reconcileSession(project, "session-a", "run-1");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 3, "a reconciliation after the first ended is its own");
  release.splice(0).forEach((done) => done());
  await later;
});

/** A database whose transactions are counted, answering the lease queries of SourceService as a live lease would. */
function leaseDatabase({ deleting = false } = {}) {
  const state = { open: 0, transactions: 0 };
  const job = { id: "job-1", userId: "user-1", projectId: "project-1", kind: "ingest", leaseToken: "lease-1",
    payload: deleting ? { sourceId: "src-1", action: "source-delete", accountCreatedAt: "2026-01-01", sourceGeneration: 2, deletionRevision: 3 }
      : { sourceId: "src-1", sourceGeneration: 2, accountCreatedAt: "2026-01-01" } };
  const row = { id: "src-1", kind: "source", user_id: "user-1", project_id: "project-1", revision: 4, created_at: null, updated_at: null,
    deleted_at: deleting ? "2026-12-01T00:00:00Z" : null,
    payload: deleting ? { generation: 2, status: "complete", deletion: { jobId: "job-1", revision: 3 } } : { generation: 2, status: "parsing" } };
  const client = {
    /** @param {string} sql */
    query: async (sql) => {
      if (/FROM evimed_control\.users/.test(sql)) return { rows: [{ generation: "2026-01-01" }], rowCount: 1 };
      if (/SELECT 1 FROM evimed_product\.jobs/.test(sql)) return { rows: [{}], rowCount: 1 };
      if (/SELECT \* FROM evimed_product\.documents/.test(sql)) return { rows: [row], rowCount: 1 };
      if (/SELECT 1 FROM evimed_product\.documents/.test(sql)) return { rows: [{}], rowCount: 1 };
      if (/^\s*UPDATE evimed_product\.(?:documents|jobs)/.test(sql)) return { rows: [{ ...row, id: /jobs/.test(sql) ? "job-1" : row.id }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const database = {
    /** @param {(client: any) => Promise<any>} work */
    transaction: async (work) => {
      state.open += 1; state.transactions += 1;
      try { return await work(client); } finally { state.open -= 1; }
    },
    query: client.query,
  };
  const service = new SourceService({ database }, {});
  return { state, job, service };
}

test("E6-d0dfce965 a lease's operation runs with no transaction open, and the lease is checked before and after it", async () => {
  // Before the fix the operation (runtime reservations, prompts, file writes) ran inside the lease transaction that holds the job and
  // source rows, and waited there for locks a registration holding them needed the rows to release.
  const ingest = leaseDatabase();
  await ingest.service.withIngestionLease(ingest.job, async () => { assert.equal(ingest.state.open, 0, "ingestion work holds no transaction"); return "done"; });
  const before = ingest.state.transactions;
  let ran = 0;
  assert.equal(await ingest.service.withIngestionLease(ingest.job, async () => { ran += 1; assert.equal(ingest.state.open, 0); return 7; }), 7);
  assert.equal(ran, 1);
  assert.equal(ingest.state.transactions - before, 2, "one short lease check before the work and one after");

  const cleanup = leaseDatabase();
  let cleaned = 0;
  await cleanup.service.withAttemptCleanup(cleanup.job, async () => { cleaned += 1; assert.equal(cleanup.state.open, 0, "attempt cleanup holds no transaction"); });
  assert.equal(cleaned, 1);

  const deletion = leaseDatabase({ deleting: true });
  let deleted = 0;
  const result = await deletion.service.consumeDeletion(deletion.job, async () => { deleted += 1; assert.equal(deletion.state.open, 0, "deletion cleanup holds no transaction"); });
  assert.equal(deleted, 1);
  assert.equal(result.status, "succeeded");
});

test("E6-fd515cda2 the knowledge plugin's source registry audits clean: no row id is read as a prefixed credential", async () => {
  // A held-back Slovak source's id, `sk-` plus a slug, matched audit:source-secrets' prefixed-credential pattern and failed the release
  // audit; the row was renamed. The audit is a format check and stays one, so the registry's ids must keep clear of its shapes.
  const { suspiciousLines } = await import("../../../scripts/ops/audit-source-secrets.mjs");
  const root = path.resolve(openScience, "../项目代码/knowledge-plugin/registry");
  /** @type {string[]} */
  const files = [];
  const walk = async (/** @type {string} */ directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(full); else files.push(full);
    }
  };
  await walk(root);
  assert.ok(files.length >= 10, `read ${files.length} registry files`);
  const flagged = [];
  for (const file of files) {
    const lines = suspiciousLines(await readFile(file, "utf8"), file);
    if (lines.length) flagged.push(`${path.relative(root, file)}: ${lines.join(",")}`);
  }
  assert.deepEqual(flagged, []);
  // The shape that was flagged is still a credential shape to the audit, so a row named that way would fail again.
  const slug = ["sk", "sukl", "stiahnutia", "liekov"].join("-");
  assert.deepEqual(suspiciousLines(JSON.stringify({ id: slug }), "registry.json"), [1]);
});
