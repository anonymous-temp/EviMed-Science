// F-SRV2 → server: an optional part the controller left out of a runtime start (`degraded: [{ feature, code }]`) is said on the run
// that ran in it, one notice per part, and a runtime that started whole adds none.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentRunStore } from "../src/agentRuns.mjs";

async function finishedRun(/** @type {any[]} */ degraded) {
  const root = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "degraded-start-"));
  const project = { id: "p-degraded", userId: "u-degraded", rootDir: root, workspaceDir: path.join(root, "workspace"), metaDir: path.join(root, ".openscience") };
  await mkdir(project.workspaceDir, { recursive: true });
  await mkdir(project.metaDir, { recursive: true });
  const store = new AgentRunStore({ get: async () => null }, {
    model: "deepseek/deepseek-v4-flash", readSessionHistory: async () => [], monitorIntervalMs: 3_600_000,
    now: () => new Date("2026-12-11T03:00:00.000Z"), runtimeStartDegraded: () => degraded,
  });
  try {
    const run = await store.adoptRuntimeSession(project, "ses_degraded", {});
    await store.finishInternal(project, run.id, { status: "succeeded", artifacts: [] });
    return (await store.list(project)).find((item) => item.id === run.id);
  } finally { await store.closeProject(project); await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
}

test("F-SRV2 #6 a run that ran without the personal skills says so; a runtime that started whole adds nothing", async () => {
  const degraded = await finishedRun([{ feature: "personal-skills", code: "personal_generation_unverified" }]);
  const notices = degraded.qualityNotices.filter((/** @type {any} */ notice) => notice.code === "runtime_start_degraded");
  assert.equal(notices.length, 1);
  assert.match(String(notices[0].detail ?? notices[0].text), /个人技能/);
  const whole = await finishedRun([]);
  assert.equal(whole.qualityNotices.filter((/** @type {any} */ notice) => notice.code === "runtime_start_degraded").length, 0);
});
