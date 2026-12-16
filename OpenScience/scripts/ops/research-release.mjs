// A development replay can diagnose a release. Only captures made on both
// named releases, with independent outcome checks, can qualify a switch.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { engineRecordState, isRunRecordPath } from "../../apps/server/src/engineRunRecord.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const revision = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const read = file => JSON.parse(readFileSync(file, "utf8"));
const metrics = read(path.join(root, "evals/research-tool-metrics.json")).workflows;
export const roster = metrics.map(m => m.id);
if (roster.length !== 12 || new Set(roster).size !== 12) throw Error("research-roster");
const nonempty = s => typeof s === "string" && s.trim().length > 0;
const sameSet = (a, b) => Array.isArray(a) && a.length === b.length && new Set(a).size === b.length && b.every(x => a.includes(x));
const requireThat = (ok, code) => { if (!ok) throw Error(code); };

// Use the standing briefs. A new prompt, test rubric or required file is a new trial.
export const exercises = metrics.map(({ id, quality }) => {
  const source = quality.instrument.find(name => name.endsWith("briefs.json"));
  const brief = read(path.join(root, source)).briefs[0];
  const positive = brief.mustDo ?? brief.checks;
  const prohibited = brief.mustNotDo ?? [];
  requireThat(positive.length > 0 && [...positive, ...prohibited].every(nonempty), "empty-checklist");
  return { id, brief: brief.id, briefHash: sha(JSON.stringify(brief)), positive, prohibited,
    total: positive.length + prohibited.length, metric: quality.metric };
});

function fileBytes(base, name) {
  requireThat(nonempty(name) && !name.includes("\\") && !name.split("/").some(p => !p || p === ".." || p === "."), "unsafe-path");
  const file = path.join(base, name);
  const stat = lstatSync(file);
  requireThat(realpathSync(file) === file && stat.isFile() && stat.size > 0 && stat.size <= 128 * 1024 ** 2, "invalid-file");
  return readFileSync(file);
}

export function inspectRun(directory, contract) {
  const base = realpathSync(directory);
  const bytes = fileBytes(base, "run.json");
  const run = JSON.parse(bytes);
  const { capability: id, outcome: result, artifactCapture: capture } = run;
  const failures = [];
  const row = { id, brief: run.brief, run: sha(bytes), started: result?.startedAt, finished: result?.finishedAt, failures };
  requireThat(id === contract.id && run.brief === contract.brief && run.turn === 1 && nonempty(run.prompt)
    && nonempty(run.runId) && nonempty(result?.model), "wrong-exercise");
  row.runIdHash = sha(run.runId);
  row.prompt = sha(run.prompt);
  row.model = result.model;
  row.durationMs = result.durationMs;
  // Loss of observation or dispatch to another agent cannot create a baseline loss.
  if (run.observation?.status !== "terminal" || result.effectiveAgentId !== id
    || !["succeeded", "failed"].includes(result.status)) failures.push("unobserved");
  if (result.status !== "succeeded" || result.errorCode || result.verification
    || result.unverifiedArtifacts?.length !== 0) failures.push("run");
  try {
    const proof = JSON.parse(fileBytes(base, "trial.json"));
    if (proof.runSha256 === row.run && proof.accountDeleted === true && revision(proof.revision)
      && nonempty(proof.releaseId) && hash(proof.inputsSha256)
      && (proof.redChecks === undefined || (Array.isArray(proof.redChecks) && proof.redChecks.every(c => c === "backup")))) {
      row.binding = { revision: proof.revision, releaseId: proof.releaseId, inputs: proof.inputsSha256 };
      if (proof.redChecks?.length) row.redChecks = proof.redChecks;
    }
  } catch { /* Legacy runs remain diagnostic. */ }
  const names = capture?.files?.map(item => item.path) ?? [];
  const listed = [...new Set([...(result.artifacts ?? []), ...(result.unverifiedArtifacts ?? [])])];
  if (!capture || capture.complete !== true || !Array.isArray(capture.failed) || capture.failed.length !== 0
    || !sameSet(listed, names) || !sameSet(capture.saved, names)) failures.push("incomplete-capture");
  else if (!names.length || (capture.hashedOnly?.length ?? 0) !== 0
    || !sameSet(result.artifacts, names)) failures.push("capture");
  const found = new Map();
  for (const entry of capture?.files ?? []) {
    if (entry.stored === false && capture?.hashedOnly?.includes(entry.path)) continue;
    const body = fileBytes(base, "deliverable/" + entry.path);
    requireThat(entry.stored === true && entry.bytes === body.length && entry.sha256 === sha(body), "file-drift");
    const name = path.posix.basename(entry.path);
    const declared = contract.outputs.find(o => o.path === name);
    if (!declared) continue;
    requireThat(!found.has(name), "ambiguous-file");
    found.set(name, true);
    const text = body.toString("utf8").trim();
    if (!text || (name.endsWith(".csv") && !/\n\s*\S/.test(text))) failures.push("empty-output");
    if (name.endsWith(".json")) {
      let data = null;
      try { data = JSON.parse(text); } catch { failures.push("invalid-json"); }
      if (data !== null) {
        if (!data || typeof data !== "object" || !Object.keys(data).length) failures.push("empty-data");
        if (declared.role === "work" && isRunRecordPath(name)) {
          const record = engineRecordState(data, { path: name });
          row.engine = record.state;
          if (!record.engineRecord || record.state !== "computed") failures.push("engine-" + record.state);
        }
      }
    }
  }
  // These fixed briefs demand a calculation, even when a different prompt
  // (e.g. discussing a plan without supplying data) legitimately needs none.
  const required = contract.outputs.filter(o => o.required || (id === "statistical-analysis"
    && ["statistical-report.md", "analysis-run.json", "analysis-results.json"].includes(o.path)));
  if (!required.some(o => o.role !== "work") || required.some(o => !found.has(o.path))) failures.push("required-output");
  row.files = names.length;
  return row;
}

export async function inspectBatch(folder) {
  const { parse } = await import("yaml");
  const rows = [];
  const groups = new Map(roster.map(id => [id, []]));
  for (const dir of readdirSync(folder, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const location = path.resolve(folder, dir.name);
    const id = JSON.parse(fileBytes(location, "run.json")).capability;
    requireThat(groups.has(id), "unknown-exercise");
    groups.get(id).push(location);
  }
  for (const { id, brief } of exercises) {
    const locations = groups.get(id);
    if (locations.length !== 1) {
      rows.push({ id, failures: [locations.length ? "duplicate" : "missing"] });
      continue;
    }
    const source = parse(readFileSync(path.join(root, "capabilities", id, "capability.yaml"), "utf8"));
    try {
      rows.push(inspectRun(locations[0], { id, brief, outputs: source.produces.flatMap(p => p.outputs) }));
    } catch (error) {
      rows.push({ id, failures: [["file-drift", "wrong-exercise", "unsafe-path", "ambiguous-file"].includes(error.message)
        ? error.message : "unreadable"] });
    }
  }
  return rows;
}

const fingerprint = obj => sha(JSON.stringify(obj));
const controls = ["conversation", "writing", "files", "spreadsheet", "code", "follow-up"];
const REGISTRATION_TTL_MS = 7 * 24 * 3600_000;
const brokenCaptureFailures = new Set([
  "unobserved", "incomplete-capture", "missing", "duplicate",
  "file-drift", "wrong-exercise", "unsafe-path", "ambiguous-file", "unreadable",
]);

// The operator freezes the scoring checklist, its denominators, the one-check
// per-tool run-to-run tolerance and the primary measure before either release runs.
// The manifests include image identities, not just Git revisions.
export function register(incumbent, target, protocol, now = Date.now()) {
  requireThat(protocol && typeof protocol === "object"
    && ["delivery", "quality", "duration", "maintenance", ...roster].includes(protocol.primary)
    && (protocol.tolerance === undefined || protocol.tolerance === 1), "invalid-protocol");
  if (protocol.primary === "maintenance") requireThat(nonempty(protocol.reason), "missing-reason");
  else requireThat(protocol.reason === undefined || nonempty(protocol.reason), "invalid-protocol");
  requireThat(revision(incumbent?.source?.revision) && revision(target?.source?.revision)
    && incumbent.source.revision !== target.source.revision && nonempty(incumbent?.app?.releaseId)
    && nonempty(target?.app?.releaseId) && incumbent.app.releaseId !== target.app.releaseId, "same-release");
  return {
    schema: "research-release/1",
    registeredAt: new Date(now).toISOString(),
    incumbent: fingerprint(incumbent),
    target: fingerprint(target),
    instruments: fingerprint(metrics),
    primary: protocol.primary,
    tolerance: 1,
    ...(nonempty(protocol.reason) ? { reason: protocol.reason.trim() } : {}),
    checklist: fingerprint(exercises),
  };
}

export function assess(report, incumbent, target, registration, now = Date.now()) {
  const { baseline, candidate, review } = report;
  const issues = [];
  const pin = (row, version) => row.binding?.revision === version?.source?.revision && revision(version?.source?.revision)
    && row.binding?.releaseId === version.app?.releaseId && nonempty(version.app?.releaseId) && hash(row.binding?.inputs);
  for (const entries of [baseline, candidate, review?.rows]) {
    requireThat(Array.isArray(entries) && sameSet(entries.map(r => r.id), roster), "incomplete-roster");
  }
  requireThat(registration && typeof registration === "object", "changed-registration");
  const registered = Date.parse(registration.registeredAt);
  // The plan fingerprints both full release manifests, so staleness is not an integrity question;
  // seven days covers the 24-run live battery, independent review and host staging.
  requireThat(Number.isFinite(registered) && registered <= now && now - registered <= REGISTRATION_TTL_MS, "expired-registration");
  const expectedPlan = register(incumbent, target, {
    primary: registration.primary,
    ...(registration.reason !== undefined ? { reason: registration.reason } : {}),
  }, registered);
  requireThat(fingerprint(registration) === fingerprint(expectedPlan)
    && review.registration === fingerprint(registration), "changed-registration");
  const runs = [...baseline, ...candidate];
  requireThat(new Set(runs.map(r => r.runIdHash)).size === runs.length
    && new Set(runs.map(r => r.run)).size === runs.length && runs.every(r => hash(r.runIdHash) && hash(r.run)), "reused-or-missing-run");
  const isUsable = r => Array.isArray(r.failures) && r.failures.length === 0 && Number.isSafeInteger(r.files) && r.files > 0;
  const usable = rows => rows.filter(isUsable).length;
  const primary = registration.primary;
  const tolerance = registration.tolerance;
  if (runs.some(r => !(Date.parse(r.started) >= registered && Date.parse(r.finished) >= Date.parse(r.started)
    && Date.parse(r.finished) <= now && Number.isFinite(r.durationMs) && r.durationMs > 0))) issues.push("unobserved-window");
  const ratios = [];
  const tools = {};
  let beforeSum = 0, afterSum = 0, totalChecks = 0, allChecksComplete = true;
  let toolGain = false, sharedCritical = 0;
  const sharedDelivery = [];
  for (const { id, brief, total } of exercises) {
    totalChecks += total;
    const a = baseline.find(r => r.id === id), b = candidate.find(r => r.id === id), v = review.rows.find(r => r.id === id);
    ratios.push(b.durationMs / a.durationMs);
    const pairMismatch = !pin(a, incumbent) || !pin(b, target) || !hash(a.prompt) || a.prompt !== b.prompt || !nonempty(a.brief)
      || a.brief !== brief || a.brief !== b.brief || !nonempty(a.model) || a.model !== b.model || a.binding?.inputs !== b.binding?.inputs;
    if (pairMismatch) issues.push(id + ":pair");
    // A shared delivery loss still needs two intact observations and material
    // for the independent candidate review. A failed download is never a loss.
    const observed = row => Array.isArray(row.failures) && row.failures.every(f => nonempty(f) && !brokenCaptureFailures.has(f))
      && Number.isSafeInteger(row.files) && row.files >= 0;
    if (!observed(a) || !observed(b) || !b.files || (!isUsable(b) && isUsable(a))) issues.push(id + ":delivery");
    else if (!pairMismatch && !isUsable(b)) sharedDelivery.push(id);
    // Marks are in rubric order. A "true" on a prohibition means the answer avoided it.
    const complete = values => Array.isArray(values) && values.length === total && values.every(x => typeof x === "boolean");
    const hasBefore = complete(v.before), hasAfter = complete(v.after);
    const beforeCount = hasBefore ? v.before.filter(Boolean).length : null;
    const afterCount = hasAfter ? v.after.filter(Boolean).length : null;
    // A critical error blocks only when the baseline answer to the same brief does not make it too:
    // shared ones go to the repair list, the gate keeps a release from adding any.
    const count = n => Number.isSafeInteger(n) && n >= 0;
    const critical = count(v.criticalErrors) && count(v.criticalErrorsBefore) && count(v.newCriticalErrors)
      && v.newCriticalErrors <= v.criticalErrors && v.criticalErrors - v.newCriticalErrors <= v.criticalErrorsBefore
      ? { before: v.criticalErrorsBefore, after: v.criticalErrors, added: v.newCriticalErrors, shared: v.criticalErrors - v.newCriticalErrors }
      : null;
    if (critical) sharedCritical += critical.shared;
    tools[id] = { before: beforeCount, after: afterCount, total, critical };
    if (hasBefore && hasAfter) {
      beforeSum += beforeCount;
      afterSum += afterCount;
    } else {
      allChecksComplete = false;
    }
    if (v.baseline !== a.run || v.candidate !== b.run || v.usable !== true || !critical || critical.added !== 0
      || !hash(v.evidence) || !hasBefore || !hasAfter || afterCount < beforeCount - tolerance) {
      issues.push(id + ":quality");
    } else if (primary === id && v.after.some((passed, i) => passed && !v.before[i]) && afterCount > beforeCount) {
      toolGain = true;
    }
  }
  if (allChecksComplete && afterSum < beforeSum) issues.push("quality-regression");
  const usableBaseline = usable(baseline), usableCandidate = usable(candidate);
  // When all mandatory outcomes already pass, a faster failed run can never
  // improve the paired time to the complete deliverable. Each tool gets one vote.
  ratios.sort((a, b) => a - b);
  const middle = ratios.length / 2;
  const medianDurationRatio = usableBaseline === roster.length && usableCandidate === roster.length
    && ratios.every(r => Number.isFinite(r) && r > 0) ? (ratios[middle - 1] + ratios[middle]) / 2 : null;
  let gain = false;
  if (primary === "delivery") gain = usableCandidate > usableBaseline;
  else if (primary === "quality") gain = allChecksComplete && afterSum > beforeSum;
  else if (primary === "duration") gain = medianDurationRatio !== null && medianDurationRatio <= 0.90;
  else if (primary === "maintenance") gain = true;
  else gain = toolGain;
  if (!gain) issues.push("no-primary-gain");
  const sources = review.mrSources;
  if (!["gwas_catalog", "opengwas", "gwas_catalog+opengwas"].includes(sources?.live)
    || sources.baseline !== sources.live || sources.candidate !== sources.live) issues.push("mr-source-parity");
  if (!hash(review.generalControls) || !sameSet(review.generalPassed, controls) || !hash(review.costAndLatency)
    || review.withinBudget !== true || review.ciRevision !== target.source.revision || !hash(review.ciEvidence)
    || review.ciPassed !== true || review.independentReview !== true) issues.push("controls");
  const checks = {
    before: allChecksComplete ? beforeSum : null,
    after: allChecksComplete ? afterSum : null,
    total: totalChecks,
  };
  const decision = issues.length ? "hold" : "eligible";
  const why = decision === "hold"
    ? `held: ${issues.join(", ")}`
    : primary === "delivery"
      ? `delivery ${usableBaseline}/${roster.length} -> ${usableCandidate}/${roster.length}`
      : primary === "quality"
        ? `quality ${checks.before}/${totalChecks} -> ${checks.after}/${totalChecks}`
        : primary === "duration"
          ? `duration median ratio ${medianDurationRatio.toFixed(3)} <= 0.900`
          : primary === "maintenance"
            ? `maintenance (${registration.reason}): ${usableCandidate}/${roster.length} usable, ${checks.after}/${totalChecks} checks (before ${checks.before}/${totalChecks})`
            : `${primary} ${tools[primary].before}/${tools[primary].total} -> ${tools[primary].after}/${tools[primary].total}`;
  return {
    decision,
    primary,
    ...(primary === "maintenance" ? { reason: registration.reason } : {}),
    why,
    baseline: usableBaseline,
    candidate: usableCandidate,
    checks,
    tools,
    sharedCriticalErrors: sharedCritical,
    sharedDeliveryFailures: sharedDelivery,
    medianDurationRatio,
    issues,
  };
}

async function main(args) {
  const [action, ...files] = args;
  if (action === "checklist" && !files.length) return exercises;
  if (action === "inspect" && files.length === 1) return inspectBatch(files[0]);
  if (action === "register" && files.length === 3) {
    const [before, after, protocol] = files.map(read);
    return register(before, after, protocol);
  }
  if (action === "compare" && files.length === 6) {
    const [left, right, reviewDir, registration, before, after] = files;
    // Keep private answers, rationale and billing ledgers off the release host.
    const evidence = name => {
      const bytes = fileBytes(realpathSync(reviewDir), name + ".json");
      const item = JSON.parse(bytes);
      requireThat(nonempty(item.rationale), "missing-rationale");
      return { ...item, digest: sha(bytes) };
    };
    const plan = read(registration);
    const general = evidence("general"), cost = evidence("cost"), ci = evidence("ci");
    const rows = roster.map(id => {
      const { baseline, candidate, before, after, usable, criticalErrors, criticalErrorsBefore, newCriticalErrors, digest } = evidence(id);
      return { id, baseline, candidate, before, after, usable, criticalErrors, criticalErrorsBefore, newCriticalErrors, evidence: digest };
    });
    const review = { rows, generalControls: general.digest, generalPassed: general.passed,
      costAndLatency: cost.digest, withinBudget: cost.withinBudget, mrSources: cost.mrSources, ciEvidence: ci.digest,
      ciRevision: ci.revision, ciPassed: ci.passed, independentReview: general.independentReview,
      registration: fingerprint(plan) };
    const report = { baseline: await inspectBatch(left), candidate: await inspectBatch(right), review };
    const result = assess(report, read(before), read(after), plan);
    if (result.decision !== "eligible") process.exitCode = 1;
    return { ...report, result };
  }
  if (action === "verify" && files.length === 4) {
    const [report, plan, before, after] = files.map(read);
    const result = assess(report, before, after, plan);
    if (result.decision !== "eligible") process.exitCode = 1;
    return { ...result, mrSources: report.review.mrSources.live };
  }
  throw Error("usage: research-release.mjs checklist | inspect CAPTURES | register LIVE NEW PROTOCOL | compare BASE CANDIDATE REVIEW_DIR PLAN LIVE NEW | verify REPORT PLAN LIVE NEW");
}
if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error("Research qualification refused:", /^[a-z-]+$/.test(error.message) ? error.message : "missing-or-invalid-proof"); process.exitCode = 1; }
}
