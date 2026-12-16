import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assess, exercises, inspectBatch, inspectRun, register, roster } from "../research-release.mjs";
import { digest, fixture } from "./researchQualificationFixture.mjs";

const judge = ({ report, live, target, plan }) => assess(report, live, target, plan);

test("twelve usable tools and a predeclared gain can qualify, no gain cannot", () => {
  const x = fixture();
  const verdict = judge(x);
  assert.equal(verdict.decision, "eligible");
  assert.equal(verdict.baseline, 11);
  assert.equal(verdict.candidate, 12);
  assert.equal(verdict.primary, "delivery");
  assert.equal(verdict.why, "delivery 11/12 -> 12/12");
  assert.deepEqual(verdict.checks, { before: 118 - exercises[0].total, after: 118, total: 118 });
  assert.deepEqual(verdict.tools[roster[0]], { before: 0, after: exercises[0].total, total: exercises[0].total,
    critical: { before: 0, after: 0, added: 0, shared: 0 } });
  assert.equal(verdict.sharedCriticalErrors, 0);
  assert.equal(Object.keys(verdict.tools).length, 12);
  assert.equal(verdict.medianDurationRatio, null);
  assert.deepEqual(verdict.issues, []);
  x.report.baseline[0].failures = [];
  assert.deepEqual(judge(x).issues, ["no-primary-gain"]);
  assert.equal(judge(x).why, "held: no-primary-gain");
  x.plan = register(x.live, x.target, { primary: roster[0] }, Date.parse(x.plan.registeredAt));
  assert.throws(() => judge(x), /changed-registration/);
  x.report.review.registration = digest(JSON.stringify(x.plan));
  assert.equal(judge(x).decision, "eligible");
  x.report.review.rows[0].before.fill(true);
  assert.equal(judge(x).decision, "hold");
});

test("no empty or repeated run, denominator substitution, image drift or expired study", () => {
  for (const mutate of [
    x => x.report.candidate.pop(), x => x.report.review.rows.push(x.report.review.rows[0]),
    x => x.report.baseline = [], x => x.target.web = { imageId: "other" },
    x => x.plan.registeredAt = "2000-01-01T00:00:00Z", x => x.plan.checklist = digest("other"),
    x => x.report.candidate[1].runIdHash = x.report.baseline[1].runIdHash,
  ]) {
    const x = fixture();
    mutate(x);
    assert.throws(() => judge(x));
  }
});

test("a single bad observation stops the release, even with a higher primary score", () => {
  for (const mutate of [
    (a,b) => b.failures.push("engine-incomplete"), (a,b) => delete b.binding, (a,b) => b.files = 0,
    (a,b) => b.binding.inputs = digest("swapped"), (a,b) => b.prompt = digest("easier"),
    (a,b) => b.model = "other", (a,b) => b.binding.releaseId = "old", a => a.failures.push("incomplete-capture"), a => a.failures.push("unobserved"),
    (a,b) => b.started = "2000-01-01", (a,b,v) => v.usable = false, (a,b,v) => { v.after[0] = false; v.after[1] = false; },
    (a,b,v) => v.before.pop(), (a,b,v) => v.candidate = a.run, (a,b,v) => v.after.fill(null), (a,b,v) => v.criticalErrors = 1,
    (a,b,v) => { v.criticalErrors = 1; v.criticalErrorsBefore = 1; v.newCriticalErrors = 1; },
    (a,b,v) => { v.criticalErrors = 2; v.criticalErrorsBefore = 1; v.newCriticalErrors = 0; },
    (a,b,v) => { v.criticalErrors = 1; v.criticalErrorsBefore = 1; v.newCriticalErrors = 2; },
    (a,b,v) => delete v.criticalErrorsBefore, (a,b,v) => delete v.newCriticalErrors, (a,b,v) => v.newCriticalErrors = -1,
    (a,b,v) => v.criticalErrorsBefore = 0.5,
    (a,b,v,r) => r.generalPassed.pop(), (a,b,v,r) => r.withinBudget = false,
    (a,b,v,r) => delete r.mrSources, (a,b,v,r) => r.mrSources.candidate = "gwas_catalog",
    (a,b,v,r) => r.mrSources.live = "opengwas", (a,b,v,r) => r.mrSources = { live: "", baseline: "", candidate: "" },
    (a,b,v,r) => r.ciPassed = false, (a,b,v,r) => r.ciRevision = a.binding.revision,
  ]) {
    const { report, ...rest } = fixture();
    mutate(report.baseline[1], report.candidate[1], report.review.rows[1], report.review);
    assert.equal(judge({ report, ...rest }).decision, "hold", String(mutate));
  }
});

test("only observed delivery failures shared by the same tool are repair items", () => {
  for (let i = 1; i < roster.length; i++) {
    const x = fixture();
    const { baseline, candidate, review } = x.report;
    candidate[i].failures = ["engine-incomplete"];
    assert.ok(judge(x).issues.includes(roster[i] + ":delivery"));
    baseline[i].failures = ["run"];
    const result = judge(x);
    assert.equal(result.decision, "eligible", result.why);
    assert.deepEqual(result.sharedDeliveryFailures, [roster[i]]);
    assert.equal(result.why, "delivery 10/12 -> 11/12");
    review.rows[i].usable = false;
    assert.ok(judge(x).issues.includes(roster[i] + ":quality"));
    review.rows[i].usable = true;
    for (const failures of [["incomplete-capture"], ["run", "unobserved"], ["ambiguous-file"], null, [""]]) {
      candidate[i].failures = failures;
      const broken = judge(x);
      assert.ok(broken.issues.includes(roster[i] + ":delivery"));
      assert.deepEqual(broken.sharedDeliveryFailures, []);
    }
    candidate[i].failures = ["capture"];
    candidate[i].files = 0;
    assert.ok(judge(x).issues.includes(roster[i] + ":delivery"));
  }
});

test("a critical error the baseline also makes is listed for repair, one the baseline lacks holds the release", () => {
  // Positive control: the same two critical errors on both arms leave the release eligible and are counted.
  const shared = fixture();
  Object.assign(shared.report.review.rows[1], { criticalErrors: 2, criticalErrorsBefore: 2, newCriticalErrors: 0 });
  Object.assign(shared.report.review.rows[2], { criticalErrors: 1, criticalErrorsBefore: 3, newCriticalErrors: 0 });
  const kept = judge(shared);
  assert.equal(kept.decision, "eligible", kept.issues.join());
  assert.equal(kept.sharedCriticalErrors, 3);
  assert.deepEqual(kept.tools[roster[1]].critical, { before: 2, after: 2, added: 0, shared: 2 });
  // Counterexample: one of the candidate's errors has no counterpart on the baseline.
  const added = fixture();
  Object.assign(added.report.review.rows[1], { criticalErrors: 2, criticalErrorsBefore: 2, newCriticalErrors: 1 });
  const held = judge(added);
  assert.equal(held.decision, "hold");
  assert.ok(held.issues.includes(roster[1] + ":quality"), held.issues.join());
  // A review that claims more shared errors than the baseline has is inconsistent, not lenient.
  const overclaimed = fixture();
  Object.assign(overclaimed.report.review.rows[1], { criticalErrors: 3, criticalErrorsBefore: 2, newCriticalErrors: 0 });
  assert.equal(judge(overclaimed).decision, "hold");
  assert.equal(judge(overclaimed).tools[roster[1]].critical, null);
});

test("acceptance reads the artifact bytes, including the engine terminal state", async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "research-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal((await inspectBatch(dir)).filter(r => r.failures.includes("missing")).length, 12);
  mkdirSync(path.join(dir, "deliverable"));
  const contract = { id: "peer-review", brief: "case", outputs: [
    { path: "report.md", role: "report", required: true }, { path: "peer-review-run.json", role: "work", required: true }] };
  function record(status, observed = "terminal", duplicate = false) {
    const blobs = { "peer-review-run.json": JSON.stringify({ jobStatus: status }), "report.md": "delivery" };
    if (duplicate) {
      mkdirSync(path.join(dir, "deliverable", "other"));
      blobs["other/report.md"] = "another version";
    }
    const saved = Object.keys(blobs);
    const files = saved.map(name => {
      writeFileSync(path.join(dir, "deliverable", name), blobs[name]);
      return { path: name, bytes: blobs[name].length, sha256: digest(blobs[name]), stored: true };
    });
    writeFileSync(path.join(dir, "run.json"), JSON.stringify({ capability: contract.id, brief: "case", turn: 1,
      model: "M", prompt: "test", runId: "R", observation: { status: observed },
      outcome: { status: "succeeded", effectiveAgentId: contract.id, model: "M", artifacts: saved, unverifiedArtifacts: [] },
      artifactCapture: { files, saved, complete: true, failed: [], hashedOnly: [] } }));
    return inspectRun(dir, contract);
  }
  assert.deepEqual(record("succeeded", "timeout").failures, ["unobserved"]);
  assert.deepEqual(record("queued").failures, ["engine-incomplete"]);
  assert.deepEqual(record("failed").failures, ["engine-not_run"]);
  assert.deepEqual(record("succeeded").failures, []);
  assert.throws(() => record("succeeded", "terminal", true), /ambiguous-file/);
  writeFileSync(path.join(dir, "deliverable", "report.md"), "replaced");
  assert.throws(() => inspectRun(dir, contract), /file-drift/);
});

test("the CLI scores every standing brief from captures and refuses changed evidence or a missing rationale", t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "research-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tool = fileURLToPath(new URL("../research-release.mjs", import.meta.url));
  const run = (action, ...names) => JSON.parse(execFileSync(process.execPath,
    [tool, action, ...names.map(name => path.join(dir, name))], { encoding: "utf8", stdio: "pipe" }));
  const save = (name, item) => {
    const data = JSON.stringify(item);
    writeFileSync(path.join(dir, name), data);
    return digest(data);
  };
  const { live, target, report } = fixture();
  save("live", live);
  save("target", target);
  save("protocol", { primary: "delivery" });
  save("plan", run("register", "live", "target", "protocol"));
  mkdirSync(path.join(dir, "checks"));
  const rationale = "Private test explanation";
  save("checks/general.json", { rationale, passed: report.review.generalPassed, independentReview: true });
  save("checks/cost.json", { rationale, withinBudget: true, mrSources: report.review.mrSources });
  save("checks/ci.json", { rationale, revision: target.source.revision, passed: true });
  for (const { id, brief, total } of exercises) {
    const contract = parse(readFileSync(new URL("../../../capabilities/" + id + "/capability.yaml", import.meta.url), "utf8"));
    const proofs = [];
    for (const [arm, version] of [["baseline", live], ["candidate", target]]) {
      const folder = arm + "/" + id;
      mkdirSync(path.join(dir, folder, "deliverable"), { recursive: true });
      const files = [];
      for (const { path: name, required } of contract.produces.flatMap(p => p.outputs)) {
        if (!required && !(id === "statistical-analysis" && ["analysis-results.json", "analysis-run.json", "statistical-report.md"].includes(name))) continue;
        const body = name.endsWith(".json") ? JSON.stringify({ terminalStatus: "succeeded" }) : "one,two\n1,2\n";
        writeFileSync(path.join(dir, folder, "deliverable", name), body);
        files.push({ path: name, bytes: body.length, sha256: digest(body), stored: true });
      }
      const saved = files.map(f => f.path);
      const time = new Date().toISOString();
      const status = id === roster[0] && arm === "baseline" ? "failed" : "succeeded";
      const runSha256 = save(folder + "/run.json", { capability: id, brief, turn: 1, prompt: "standard exercise " + id,
        runId: arm + id, observation: { status: "terminal" }, artifactCapture: { complete: true, saved, files, failed: [], hashedOnly: [] },
        outcome: { status, model: "fixture", startedAt: time, finishedAt: time, durationMs: 1, effectiveAgentId: id,
          artifacts: saved, unverifiedArtifacts: [] } });
      save(folder + "/trial.json", { runSha256, revision: version.source.revision, releaseId: version.app.releaseId,
        accountDeleted: true, inputsSha256: digest(id) });
      proofs.push(runSha256);
    }
    save("checks/" + id + ".json", { baseline: proofs[0], candidate: proofs[1], before: Array(total).fill(id !== roster[0]),
      after: Array(total).fill(true), usable: true, criticalErrors: 0, criticalErrorsBefore: 0, newCriticalErrors: 0, rationale });
  }
  const compare = () => run("compare", "baseline", "candidate", "checks", "plan", "live", "target");
  const result = compare();
  assert.equal(result.result.decision, "eligible");
  assert.ok(!JSON.stringify(result).includes(rationale));
  save("report", result);
  assert.equal(run("verify", "report", "plan", "live", "target").candidate, 12);
  save("candidate/" + roster[0] + "/trial.json", {});
  assert.throws(compare);
  save("checks/cost.json", { withinBudget: true });
  assert.throws(compare, /missing-rationale/);
});

test("when both sides deliver everything, only a material paired speed gain can win on duration", () => {
  const x = fixture();
  x.plan = register(x.live, x.target, { primary: "duration" }, Date.parse(x.plan.registeredAt));
  x.report.review.registration = digest(JSON.stringify(x.plan));
  for (const row of x.report.candidate) row.durationMs = 90;
  assert.equal(judge(x).decision, "hold", "the baseline is missing a completed deliverable");
  x.report.baseline[0].failures = [];
  x.report.review.rows[0].before.fill(true);
  assert.equal(judge(x).decision, "eligible");
  for (const row of x.report.candidate.slice(0, 6)) row.durationMs = 100;
  assert.equal(judge(x).decision, "hold");
  x.report.candidate[0].durationMs = 1;
  assert.equal(judge(x).decision, "eligible");
  x.report.review.rows[0].after[0] = false;
  assert.equal(judge(x).decision, "hold", "speed cannot buy a lost result");
});

test("genuine baseline failures (zero files, missing required output, unverified capture, timeout) qualify a clean candidate while broken captures still hold", t => {
  for (const shape of [
    row => { row.files = 0; row.failures = ["run", "capture", "required-output"]; },
    row => { row.files = 1; row.failures = ["required-output"]; },
    row => { row.files = 2; row.failures = ["run", "capture"]; },
    row => { row.files = 0; row.failures = ["timeout"]; },
    row => { row.files = 1; row.failures = ["empty-output", "invalid-json"]; },
  ]) {
    const x = fixture();
    shape(x.report.baseline[0]);
    const verdict = judge(x);
    assert.equal(verdict.decision, "eligible", String(shape));
    assert.equal(verdict.baseline, 11);
    assert.equal(verdict.candidate, 12);
  }
  // End-to-end inspectRun shapes: zero files and unverifiedArtifacts vs an actual failed artifact download.
  const dir = mkdtempSync(path.join(os.tmpdir(), "research-baseline-shapes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "deliverable"));
  const contract = { id: "peer-review", brief: "case", outputs: [
    { path: "report.md", role: "report", required: true }, { path: "peer-review-run.json", role: "work", required: true }] };
  writeFileSync(path.join(dir, "run.json"), JSON.stringify({
    capability: contract.id, brief: "case", turn: 1, prompt: "test", runId: "R0",
    observation: { status: "terminal" },
    outcome: { status: "failed", errorCode: "runtime_monitor_timeout", effectiveAgentId: contract.id, model: "M", artifacts: [], unverifiedArtifacts: [] },
    artifactCapture: { files: [], saved: [], complete: true, failed: [], hashedOnly: [] },
  }));
  const zeroFiles = inspectRun(dir, contract);
  assert.equal(zeroFiles.files, 0);
  assert.deepEqual(zeroFiles.failures, ["run", "capture", "required-output"]);

  const draft = "unverified draft";
  writeFileSync(path.join(dir, "deliverable/report.md"), draft);
  writeFileSync(path.join(dir, "run.json"), JSON.stringify({
    capability: contract.id, brief: "case", turn: 1, prompt: "test", runId: "R1",
    observation: { status: "terminal" },
    outcome: { status: "failed", verification: "unverified", effectiveAgentId: contract.id, model: "M", artifacts: [], unverifiedArtifacts: ["report.md"] },
    artifactCapture: { files: [{ path: "report.md", bytes: draft.length, sha256: digest(draft), stored: true }], saved: ["report.md"], complete: true, failed: [], hashedOnly: [] },
  }));
  const unverified = inspectRun(dir, contract);
  assert.deepEqual(unverified.failures, ["run", "capture", "required-output"]);

  writeFileSync(path.join(dir, "run.json"), JSON.stringify({
    capability: contract.id, brief: "case", turn: 1, prompt: "test", runId: "R2",
    observation: { status: "terminal" },
    outcome: { status: "failed", effectiveAgentId: contract.id, model: "M", artifacts: ["report.md"], unverifiedArtifacts: [] },
    artifactCapture: { files: [], saved: [], complete: false, failed: [{ path: "report.md", reason: "read_failed" }], hashedOnly: [] },
  }));
  const brokenDownload = inspectRun(dir, contract);
  assert.ok(brokenDownload.failures.includes("incomplete-capture"));

  for (const broken of [zeroFiles, unverified]) {
    const x = fixture();
    x.report.baseline[0].files = broken.files;
    x.report.baseline[0].failures = broken.failures;
    assert.equal(judge(x).decision, "eligible");
  }
  const x = fixture();
  x.report.baseline[0].failures = brokenDownload.failures;
  assert.equal(judge(x).decision, "hold");
  assert.deepEqual(judge(x).issues, [roster[0] + ":delivery"]);
});

test("candidate at 110/118 vs baseline 104/118 qualifies under quality, while one tool two checks worse is held by name", () => {
  const x = fixture();
  x.report.baseline[0].failures = [];
  x.plan = register(x.live, x.target, { primary: "quality" }, Date.parse(x.plan.registeredAt));
  assert.equal(x.plan.tolerance, 1);
  x.report.review.registration = digest(JSON.stringify(x.plan));
  // Baseline 104/118 (14 checks false across tools 0..3: 4 + 4 + 3 + 3), candidate 110/118 (8 checks false: 1 + 2 + 2 + 3).
  for (const row of x.report.review.rows) { row.before.fill(true); row.after.fill(true); }
  for (const [idx, drop] of [[0, 4], [1, 4], [2, 3], [3, 3]]) {
    for (let k = 0; k < drop; k += 1) x.report.review.rows[idx].before[k] = false;
  }
  for (const [idx, drop] of [[0, 1], [1, 2], [2, 2], [3, 3]]) {
    for (let k = 0; k < drop; k += 1) x.report.review.rows[idx].after[k] = false;
  }
  // Tool 4 drops by 1 check (within tolerance: 1) while tool 0 gains an extra check so total stays 110 vs 104.
  x.report.review.rows[4].after[0] = false;
  x.report.review.rows[0].after[0] = true;
  const verdict = judge(x);
  assert.equal(verdict.decision, "eligible");
  assert.deepEqual(verdict.checks, { before: 104, after: 110, total: 118 });
  assert.equal(verdict.why, "quality 104/118 -> 110/118");

  // One tool (tool 5) two checks worse is held by name, even with total 108 > 104.
  const badTool = structuredClone(x);
  badTool.report.review.rows[5].after[0] = false;
  badTool.report.review.rows[5].after[1] = false;
  const held = judge(badTool);
  assert.equal(held.decision, "hold");
  assert.deepEqual(held.issues, [roster[5] + ":quality"]);
  assert.match(held.why, new RegExp(`held: ${roster[5]}:quality`));

  // Tampering with tolerance in plan.json is rejected even if review.registration is recomputed.
  const tampered = structuredClone(badTool);
  tampered.plan.tolerance = 2;
  tampered.report.review.registration = digest(JSON.stringify(tampered.plan));
  assert.throws(() => judge(tampered), /changed-registration/);
  assert.throws(() => register(x.live, x.target, { primary: "quality", tolerance: 2 }), /invalid-protocol/);

  // Tool-id primary requires both a false -> true check and strictly higher passed count in that tool.
  const swapOnly = fixture();
  swapOnly.report.baseline[0].failures = [];
  swapOnly.plan = register(swapOnly.live, swapOnly.target, { primary: roster[0] }, Date.parse(swapOnly.plan.registeredAt));
  swapOnly.report.review.registration = digest(JSON.stringify(swapOnly.plan));
  for (const row of swapOnly.report.review.rows) { row.before.fill(true); row.after.fill(true); }
  swapOnly.report.review.rows[0].before[0] = false;
  swapOnly.report.review.rows[0].after[0] = true;
  swapOnly.report.review.rows[0].after[1] = false;
  assert.deepEqual(judge(swapOnly).issues, ["no-primary-gain"]);
  swapOnly.report.review.rows[0].after[1] = true;
  swapOnly.report.review.rows[1].after[0] = false; // 117/118 overall (>= 117/118 before), tool 0 improved 9 -> 10
  assert.equal(judge(swapOnly).decision, "eligible");
});

test("maintenance requires a reason, qualifies on non-regression, and holds on any regression", () => {
  const base = fixture();
  assert.throws(() => register(base.live, base.target, { primary: "maintenance" }), /missing-reason/);
  assert.throws(() => register(base.live, base.target, { primary: "maintenance", reason: "   " }), /missing-reason/);

  const x = fixture();
  x.report.baseline[0].failures = [];
  for (const row of x.report.review.rows) { row.before.fill(true); row.after.fill(true); }
  x.report.review.rows[0].before[0] = false;
  x.report.review.rows[0].after[0] = false;
  x.plan = register(x.live, x.target, { primary: "maintenance", reason: "session cookie SameSite fix" }, Date.parse(x.plan.registeredAt));
  x.report.review.registration = digest(JSON.stringify(x.plan));
  const ok = judge(x);
  assert.equal(ok.decision, "eligible");
  assert.equal(ok.reason, "session cookie SameSite fix");
  assert.deepEqual(ok.checks, { before: 117, after: 117, total: 118 });

  // One tool -1 offset by another +1 keeps sum(after) === sum(before) and stays within per-tool tolerance 1.
  const balanced = structuredClone(x);
  balanced.report.review.rows[0].after[0] = true;
  balanced.report.review.rows[1].after[0] = false;
  assert.equal(judge(balanced).decision, "eligible");

  // Uncompensated -1 check drops sum(after) below sum(before) -> held on quality-regression.
  const sumDrop = structuredClone(x);
  sumDrop.report.review.rows[1].after[0] = false;
  assert.equal(judge(sumDrop).decision, "hold");
  assert.deepEqual(judge(sumDrop).issues, ["quality-regression"]);

  // Compensated -2 in one tool (+2 elsewhere) still holds by tool name.
  const toolDrop = structuredClone(x);
  toolDrop.report.review.rows[0].before[1] = false;
  toolDrop.report.review.rows[0].after[0] = true;
  toolDrop.report.review.rows[0].after[1] = true;
  toolDrop.report.review.rows[2].after[0] = false;
  toolDrop.report.review.rows[2].after[1] = false;
  assert.equal(judge(toolDrop).decision, "hold");
  assert.deepEqual(judge(toolDrop).issues, [roster[2] + ":quality"]);
});

test("registration lifetime is 7 days: 6 days old passes, 8 days old is refused", () => {
  const dayMs = 24 * 3600_000;
  const now = Date.parse("2026-12-13T12:00:00Z");
  for (const [ageDays, passes] of [[6, true], [7, true], [8, false]]) {
    const x = fixture();
    const registeredAt = now - ageDays * dayMs;
    x.plan = register(x.live, x.target, { primary: "delivery" }, registeredAt);
    x.report.review.registration = digest(JSON.stringify(x.plan));
    for (const row of [...x.report.baseline, ...x.report.candidate]) {
      row.started = new Date(registeredAt + 60_000).toISOString();
      row.finished = new Date(registeredAt + 120_000).toISOString();
    }
    if (passes) assert.equal(assess(x.report, x.live, x.target, x.plan, now).decision, "eligible", `${ageDays}d`);
    else assert.throws(() => assess(x.report, x.live, x.target, x.plan, now), /expired-registration/, `${ageDays}d`);
  }
});

test("PROP-research-release: over seeded score matrices and protocols, assess() matches the exact non-regression and primary gain specification", () => {
  const rng = seed => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const primaries = ["delivery", "quality", "duration", "maintenance", roster[0], roster[5]];
  let eligibleCases = 0, heldCases = 0;
  for (let seed = 1; seed <= 120; seed += 1) {
    const next = rng(seed);
    const primary = primaries[seed % primaries.length];
    const x = fixture();
    const protocol = primary === "maintenance" ? { primary, reason: `ops-${seed}` } : { primary };
    x.plan = register(x.live, x.target, protocol, Date.parse(x.plan.registeredAt));
    x.report.review.registration = digest(JSON.stringify(x.plan));
    let beforeSum = 0, afterSum = 0, perToolOk = true;
    const cleanEnvelope = seed % 2 === 0;
    for (let i = 0; i < exercises.length; i += 1) {
      const total = exercises[i].total;
      const baseFail = (!cleanEnvelope || primary === "delivery") && next() < 0.25;
      x.report.baseline[i].failures = baseFail ? [["run", "required-output", "capture", "timeout"][Math.floor(next() * 4)]] : [];
      x.report.baseline[i].files = baseFail && next() < 0.5 ? 0 : 2;
      const candFail = !cleanEnvelope && next() < 0.08;
      x.report.candidate[i].failures = candFail ? ["engine-not_run"] : [];
      x.report.candidate[i].durationMs = next() < (cleanEnvelope ? 0.7 : 0.4) ? 85 : 100;
      const before = Array.from({ length: total }, () => next() < 0.8);
      const after = before.slice();
      const deltas = cleanEnvelope ? [-1, 0, 0, 1, 2] : [-2, -1, 0, 0, 1, 2];
      const delta = deltas[Math.floor(next() * deltas.length)];
      if (delta > 0) {
        let added = 0;
        for (let k = 0; k < total && added < delta; k += 1) if (!after[k]) { after[k] = true; added += 1; }
      } else if (delta < 0) {
        let dropped = 0;
        for (let k = 0; k < total && dropped < -delta; k += 1) if (after[k]) { after[k] = false; dropped += 1; }
      }
      x.report.review.rows[i].before = before;
      x.report.review.rows[i].after = after;
      const bCount = before.filter(Boolean).length;
      const aCount = after.filter(Boolean).length;
      beforeSum += bCount;
      afterSum += aCount;
      if (aCount < bCount - 1) perToolOk = false;
    }
    const usableBase = x.report.baseline.filter(r => r.failures.length === 0 && r.files > 0).length;
    const usableCand = x.report.candidate.filter(r => r.failures.length === 0 && r.files > 0).length;
    const ratios = exercises.map((_, i) => x.report.candidate[i].durationMs / x.report.baseline[i].durationMs).sort((a, b) => a - b);
    const median = usableBase === 12 && usableCand === 12 ? (ratios[5] + ratios[6]) / 2 : null;
    const primaryGain = primary === "delivery" ? usableCand > usableBase
      : primary === "quality" ? afterSum > beforeSum
      : primary === "duration" ? (median !== null && median <= 0.90)
      : primary === "maintenance" ? true
      : (() => {
          const idx = roster.indexOf(primary);
          const v = x.report.review.rows[idx];
          return v.after.some((p, k) => p && !v.before[k]) && v.after.filter(Boolean).length > v.before.filter(Boolean).length;
        })();
    const noNewLoss = x.report.candidate.every((row, i) => !row.failures.length || x.report.baseline[i].failures.length);
    const expectedEligible = noNewLoss && perToolOk && afterSum >= beforeSum && primaryGain;
    const verdict = judge(x);
    assert.equal(verdict.decision, expectedEligible ? "eligible" : "hold", `seed ${seed} (${primary}): ${JSON.stringify(verdict)}`);
    assert.deepEqual(verdict.checks, { before: beforeSum, after: afterSum, total: 118 });
    if (expectedEligible) eligibleCases += 1; else heldCases += 1;
  }
  assert.ok(eligibleCases >= 15 && heldCases >= 15, `expected both branches covered, got eligible=${eligibleCases} held=${heldCases}`);
});
