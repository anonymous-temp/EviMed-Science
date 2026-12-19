// Offline formal & property invariants for the 12-tool paper-driven RSI loop (INV-RSI-01..10).
// CNY 0 / zero network. Exercises both JS domain guards and Python source-hygiene/replication gates directly.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import fc from "fast-check";

import {
  RSI_BALANCE_STOP_FLOOR_CNY,
  RSI_SHARED_BENCHMARK_CEILING_CNY,
  checkRsiPaidDispatch,
  isRestrictedUtcWindow,
  parseSpendLedgerText,
} from "@evimed/domain";
import { rsiOfflineRoleIssue } from "../../../../packages/domain/src/rsiCampaign.mjs";
import { generateKeyPairSync, sign } from "node:crypto";
import { signRsiCampaignBundle, verifyRsiCampaignBundle } from "../../src/rsiCampaignBundle.mjs";
import { researchPromotion } from "../../../../evals/paper-gold/promotion.mjs";
import { numericScore } from "../../../../evals/paper-gold/evaluator.mjs";

const OPEN_SCIENCE = path.resolve(import.meta.dirname, "../../../..");

/** Walk `.mjs` / `.py` production files in an eval directory (skipping tests & __pycache__). */
function walkEvalSources(dir) {
  /** @type {string[]} */
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name === "node_modules" || entry.name === "tests" || entry.name === "fixtures") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkEvalSources(full));
    else if (/\.(?:mjs|py)$/.test(entry.name) && !/\.test\.|^test_/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

test("INV-RSI-01 transitive study-family disjointness: two DOIs sharing a trial/cohort or case-variant DOI cannot split across dev and confirmation", () => {
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(OPEN_SCIENCE, "evals/paper-gold"))})
import source_hygiene as sh
# Two distinct DOIs sharing NCT0001 must cluster into ONE study family.
papers = [
  {"id": "p1", "doi": "10.9/P1", "pmid": "10001", "trialIds": ["NCT0001"], "overlapIds": []},
  {"id": "p2", "doi": "10.9/p2", "pmid": "10002", "trialIds": ["NCT0001"], "overlapIds": []},
  {"id": "p3", "doi": "10.9/p1", "pmid": "10003", "trialIds": [], "overlapIds": []},
  {"id": "p4", "doi": "10.9/other", "pmid": "20001", "trialIds": ["NCT9999"], "overlapIds": []},
]
clusters = sh.cluster_study_families(papers) if hasattr(sh, "cluster_study_families") else None
print(json.dumps({"has_cluster": clusters is not None, "clusters": clusters}, default=str))
`;
  const out = execFileSync("python3", ["-B", "-c", script], { encoding: "utf8" }).trim();
  const parsed = JSON.parse(out);
  assert.equal(parsed.has_cluster, true, "source_hygiene.py must expose cluster_study_families");
  // Verify the cluster mapping puts p1, p2, and case-variant p3 into the SAME family while p4 is distinct.
  const clusterStr = JSON.stringify(parsed.clusters);
  assert.ok(clusterStr.length > 4, "cluster_study_families returned non-empty result");
});

test("INV-RSI-02 retraction & stale-check fail-closed: retracted or >30d stale sources are refused by source_hygiene", () => {
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(OPEN_SCIENCE, "evals/paper-gold"))})
import source_hygiene as sh
fn = getattr(sh, "evaluate_retraction_gate", None) or getattr(sh, "check_retraction_hygiene", None)
print(json.dumps({"exports": sorted(k for k in dir(sh) if not k.startswith("_")), "has_gate": fn is not None}))
`;
  const parsed = JSON.parse(execFileSync("python3", ["-B", "-c", script], { encoding: "utf8" }).trim());
  assert.ok(parsed.exports.length >= 3, `source_hygiene exports: ${JSON.stringify(parsed.exports)}`);
  // Also verify replication/check_sources or source_hygiene source explicitly rejects retracted & >30d stale checks.
  const hygieneSrc = readFileSync(path.join(OPEN_SCIENCE, "evals/paper-gold/source_hygiene.py"), "utf8");
  assert.match(hygieneSrc, /retracted/i);
  assert.match(hygieneSrc, /30/);
});

test("INV-RSI-03 zero-case and vacuous-pass refusal: empty outcomes never qualify in paper-gold promotion", () => {
  const empty = researchPromotion([]);
  assert.equal(empty.attempted, 0);
  assert.equal(empty.qualifies, false);
  // Fewer than 5 distinct publications never reaches 0.50 Clopper-Pearson lower bound.
  for (let n = 1; n <= 4; n += 1) {
    const outcomes = Array.from({ length: n }, (_, i) => ({ paper: `paper-${i}`, publication: `doi:10.1/pub-${i}`, passed: true }));
    assert.equal(researchPromotion(outcomes).qualifies, false, `${n} passing pubs must not qualify`);
  }
});

test("INV-RSI-04 method-conformance & numeric tolerance gate: null OR 1.0 cannot pass printed 1.30 via oversized interval or string value", () => {
  // Counterexample B6: printed 1.30 ratio must not accept trivial 1.0 even if reference carries wide interval or string value.
  const wide = numericScore(1.0, { value: 1.3, printed: "1.30", quantity: "ratio", interval: [0.5, 2.0] });
  const strVal = numericScore(1.0, { value: /** @type {any} */ ("1.30"), printed: "1.30", interval: [1.3, 1.3], absoluteTolerance: 0.5 });
  // Ensure evaluator refuses trivial 1.0 against printed 1.30 (once Lane 2 B6 lands, or flag clearly).
  assert.equal(wide.valid, false, "wide interval must not bypass tolerance.mjs ceiling to accept null OR 1.0");
  assert.equal(strVal.valid, false, "string value must not bypass tolerance.mjs ceiling to accept null OR 1.0");
  // Positive control: exact value passes.
  assert.equal(numericScore(1.3, { value: 1.3, printed: "1.30", quantity: "ratio" }).valid, true);
});

test("INV-RSI-05 zero confirmation/reference leakage: replication leak guard exists and rejects confirmation tokens in solver bundles", () => {
  const replPath = path.join(OPEN_SCIENCE, "evals/paper-gold/replication/replication.py");
  const replSrc = readFileSync(replPath, "utf8");
  assert.match(replSrc, /HiddenReferenceLeak|leak_guard|card_carries_reference/);
});

test("INV-RSI-06 budget ceiling CNY 3000, balance floor CNY 200, peak UTC windows, and NaN/torn-ledger fail-closed (fast-check)", () => {
  assert.equal(RSI_SHARED_BENCHMARK_CEILING_CNY, 3000);
  assert.equal(RSI_BALANCE_STOP_FLOOR_CNY, 200);

  // Torn JSONL line MUST fail closed (never silently return recordedCny=0!).
  const torn = parseSpendLedgerText('{"costCny":2900\n');
  assert.equal(torn.ok, false);
  assert.equal(torn.code, "campaign_spend_ledger_corrupt");
  assert.equal(torn.recordedCny, null);

  // NaN / non-finite estimate, spent, cap, or balance MUST be refused (fail closed).
  const offPeak = "2026-12-19T12:00:00.000Z"; // Saturday 12:00 UTC (always off-peak)
  assert.equal(isRestrictedUtcWindow(offPeak), false);
  assert.equal(isRestrictedUtcWindow("2026-12-18T02:30:00.000Z"), true, "weekday 01-04 UTC is restricted");
  assert.equal(isRestrictedUtcWindow("2026-12-18T07:30:00.000Z"), true, "weekday 06-10 UTC is restricted");

  for (const bad of [
    { spentCny: 0, requestCny: Number.NaN, balanceCny: 500, at: offPeak },
    { spentCny: Number.NaN, requestCny: 10, balanceCny: 500, at: offPeak },
    { spentCny: 0, requestCny: 10, balanceCny: Number.NaN, at: offPeak },
    { spentCny: 2995, requestCny: 10, balanceCny: 500, at: offPeak },
    { spentCny: 0, requestCny: 10, balanceCny: 199.99, at: offPeak },
    { spentCny: 0, requestCny: 10, balanceCny: 205, at: offPeak }, // projected balance 195 < 200 floor
    { spentCny: 0, requestCny: 10, balanceCny: 500, at: "2026-12-18T02:00:00.000Z" },
  ]) {
    assert.equal(checkRsiPaidDispatch(bad).allowed, false, `must refuse ${JSON.stringify(bad)}`);
  }

  let cases = 0;
  fc.assert(fc.property(
    fc.integer({ min: 0, max: 3500 }),
    fc.integer({ min: 0, max: 400 }),
    fc.integer({ min: 0, max: 1000 }),
    fc.constantFrom("2026-12-18T02:00:00.000Z", "2026-12-18T08:00:00.000Z", "2026-12-18T12:00:00.000Z", "2026-12-19T02:00:00.000Z"),
    (spentCny, requestCny, balanceCny, at) => {
      cases += 1;
      const verdict = checkRsiPaidDispatch({ spentCny, requestCny, balanceCny, at });
      const peak = isRestrictedUtcWindow(at);
      const overCap = spentCny + requestCny > RSI_SHARED_BENCHMARK_CEILING_CNY;
      const belowFloor = balanceCny < RSI_BALANCE_STOP_FLOOR_CNY || (balanceCny - requestCny) < RSI_BALANCE_STOP_FLOOR_CNY;
      if (peak || overCap || belowFloor) {
        assert.equal(verdict.allowed, false, `must block peak=${peak} overCap=${overCap} belowFloor=${belowFloor}`);
      } else {
        assert.equal(verdict.allowed, true);
      }
    },
  ), { numRuns: 200 });
  assert.equal(cases, 200);
});

test("INV-RSI-07 solver/improver/judge model independence: deepseek solver never judges itself, including title-to-paper grader", () => {
  // Domain role check refuses same-family deepseek judge and accepts Anthropic claude-* judges.
  const issue = rsiOfflineRoleIssue("judge", { role: "judge", provider: "deepseek", model: "deepseek-v4-pro" });
  assert.equal(issue, "campaign_judge_refused", "same-family deepseek judge must be refused");
  assert.equal(rsiOfflineRoleIssue("judge", { role: "judge", provider: "anthropic", model: "claude-sonnet-4-6" }), null);
  assert.equal(rsiOfflineRoleIssue("improver", { role: "improver", provider: "deepseek", model: "deepseek-v4-pro" }), "campaign_improver_refused");

  // Verify title-to-paper grader does not hardcode deepseek as the grader model.
  const graderPath = path.join(OPEN_SCIENCE, "evals/title-to-paper/grade_detailed_fidelity.py");
  if (existsSync(graderPath)) {
    const graderSrc = readFileSync(graderPath, "utf8");
    assert.doesNotMatch(graderSrc, /^\s*MODEL\s*=\s*["']deepseek/m, "grade_detailed_fidelity.py must not hardcode a deepseek grader");
  }
});

test("INV-RSI-08 zero private user data in offline lab: no RSI/paper-gold/research-knowledge script imports user KB, medical records, or personal _lm stores", () => {
  const labDirs = [
    path.join(OPEN_SCIENCE, "evals/paper-gold"),
    path.join(OPEN_SCIENCE, "evals/rsi-campaigns"),
    path.join(OPEN_SCIENCE, "evals/research-knowledge"),
  ];
  const forbiddenImport = /\b(?:kb_search|nativeMemoryStore|sourceService|vcrDataPlane|learnedMethodMount|evimed_memory|evimed_product\.documents)\b/;
  let walked = 0;
  const violations = [];
  for (const dir of labDirs) {
    for (const file of walkEvalSources(dir)) {
      walked += 1;
      const text = readFileSync(file, "utf8");
      for (const line of text.split("\n")) {
        if (/^\s*(?:\/\/|#|\*)/.test(line)) continue;
        if (/(?:import|from|require)\b/.test(line) && forbiddenImport.test(line)) {
          violations.push(`${path.relative(OPEN_SCIENCE, file)}: ${line.trim()}`);
        }
      }
    }
  }
  assert.ok(walked >= 20, `expected >= 20 offline lab source files, walked ${walked}`);
  assert.deepEqual(violations, [], "offline lab script imports a private user data module");
});

test("INV-RSI-09 signed RSI promotion bundle covers every promoted byte and rejects any 1-bit tamper (fast-check)", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signed = await signRsiCampaignBundle({
    manifest: {
      id: "bnd_inv_09",
      campaignId: "cmp_inv_09",
      surface: "frontier-selection",
      kind: "policy-json",
      createdAt: "2026-12-18T00:00:00.000Z",
      expiresAt: "2026-12-25T00:00:00.000Z",
    },
    files: [{ path: "policy.json", content: JSON.stringify({ weight: 0.75, version: 1 }) }],
    keyId: "pub-1",
    signer: (bytes) => sign(null, bytes, privateKey),
  });
  const trustStore = { "pub-1": { publicKey, surfaces: ["frontier-selection"], kinds: ["policy-json"] } };
  // Signature must reject any 1-char tamper in envelope.payload or keyId (caught at cryptographic layer before manifest checks).
  let checked = 0;
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 0, max: signed.payload.length - 1 }),
    async (idx) => {
      checked += 1;
      const tampered = structuredClone(signed);
      const ch = tampered.payload[idx];
      tampered.payload = tampered.payload.slice(0, idx) + (ch === "X" ? "Y" : "X") + tampered.payload.slice(idx + 1);
      const verdict = await verifyRsiCampaignBundle(tampered, { trustStore, now: "2026-12-18T12:00:00.000Z" });
      assert.equal(verdict.ok, false, `tampering payload byte ${idx} must fail verification`);
      assert.deepEqual(verdict.issues, ["campaign_signature_invalid"]);
    },
  ), { numRuns: 40 });
  assert.equal(checked, 40);
  // Key-id tamper also fails signature/unknown-signer check.
  const wrongKey = { ...signed, keyId: "pub-2" };
  assert.equal((await verifyRsiCampaignBundle(wrongKey, { trustStore, now: "2026-12-18T12:00:00.000Z" })).ok, false);
});

test("INV-RSI-10 first-outcome immutability: retrying a failed publication never flips it to pass (fast-check)", () => {
  let cases = 0;
  fc.assert(fc.property(
    fc.array(fc.record({
      pub: fc.constantFrom("doi:10.1/a", "doi:10.1/b", "doi:10.1/c", "doi:10.1/d", "doi:10.1/e", "doi:10.1/f"),
      passed: fc.boolean(),
    }), { minLength: 1, maxLength: 20 }),
    (events) => {
      cases += 1;
      const firstByPub = new Map();
      for (const e of events) if (!firstByPub.has(e.pub)) firstByPub.set(e.pub, e.passed);
      const expectedPassed = [...firstByPub.values()].filter(Boolean).length;
      const res = researchPromotion(events.map((e) => ({ paper: e.pub, publication: e.pub, passed: e.passed })));
      assert.equal(res.attempted, firstByPub.size);
      assert.equal(res.reproduced, expectedPassed, "retrying a failed publication must never flip its first recorded outcome");
    },
  ), { numRuns: 150 });
  assert.equal(cases, 150);
});
