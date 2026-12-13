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
  assert.deepEqual(judge(x), { decision: "eligible", baseline: 11, candidate: 12, primary: "delivery", medianDurationRatio: null, issues: [] });
  x.report.baseline[0].failures = [];
  assert.deepEqual(judge(x).issues, ["no-primary-gain"]);
  x.plan = register(x.live, x.target, { ...x.plan, primary: roster[0] }, Date.parse(x.plan.registeredAt));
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
    (a,b) => b.model = "other", (a,b) => b.binding.releaseId = "old", a => a.failures.push("capture"), a => a.failures.push("unobserved"),
    (a,b) => b.started = "2000-01-01", (a,b,v) => v.usable = false, (a,b,v) => v.after[0] = false,
    (a,b,v) => v.before.pop(), (a,b,v) => v.candidate = a.run, (a,b,v) => v.after.fill(null), (a,b,v) => v.criticalErrors = 1,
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

test("acceptance reads the artifact bytes, including the engine terminal state", async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "research-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal((await inspectBatch(dir)).filter(r => r.failures.includes("missing")).length, 12);
  mkdirSync(path.join(dir, "deliverable"));
  const contract = { id: "peer-review", brief: "case", outputs: [
    { path: "report.md", role: "report", required: true }, { path: "peer-review-run.json", role: "work", required: true }] };
  function record(status, observed = "terminal") {
    const blobs = { "peer-review-run.json": JSON.stringify({ jobStatus: status }), "report.md": "delivery" };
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
      after: Array(total).fill(true), usable: true, criticalErrors: 0, rationale });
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
