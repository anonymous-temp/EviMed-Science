// Synthetic controls. No hosted account, model, secret or service is involved.
import { createHash } from "node:crypto";
import { register, exercises } from "../research-release.mjs";

export const digest = data => createHash("sha256").update(data).digest("hex");
export function fixture(target = { app: { releaseId: "new" }, source: { revision: "a".repeat(40) } }) {
  const live = { app: { releaseId: "old" }, source: { revision: "b".repeat(40) } };
  const now = Date.now();
  const plan = register(live, target, { primary: "delivery" }, now - 3000);
  const rows = version => exercises.map(({id, brief}) => {
    const token = version.app.releaseId + id;
    return { id, brief, prompt: digest(id), model: "same", files: 3, failures: [],
      run: digest(token), runIdHash: digest(token + "-run"), durationMs: 100,
      started: new Date(now - 1000).toISOString(), finished: new Date(now - 900).toISOString(),
      binding: { releaseId: version.app.releaseId, revision: version.source.revision, inputs: digest("inputs") } };
  });
  const baseline = rows(live), candidate = rows(target);
  baseline[0].failures.push("run");
  const review = { registration: digest(JSON.stringify(plan)), generalControls: digest("general"),
    generalPassed: ["conversation", "writing", "files", "spreadsheet", "code", "follow-up"],
    ciEvidence: digest("ci"), ciPassed: true, ciRevision: target.source.revision, independentReview: true,
    mrSources: { live: "gwas_catalog+opengwas", baseline: "gwas_catalog+opengwas", candidate: "gwas_catalog+opengwas" },
    withinBudget: true, costAndLatency: digest("cost"),
    rows: exercises.map(({ id, total }, i) => ({ id, before: Array(total).fill(i !== 0), after: Array(total).fill(true), evidence: digest("review" + id),
      usable: true, criticalErrors: 0, criticalErrorsBefore: 0, newCriticalErrors: 0, baseline: baseline[i].run, candidate: candidate[i].run })) };
  return { live, target, plan, report: { baseline, candidate, review } };
}
