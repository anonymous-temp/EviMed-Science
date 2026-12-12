// Round 2 routes of the research surface (2026-12-10): UX-8 (one conversation's binding: "not bound" is not "could not read"), UX-11 (a run
// that is not there is a named answer), UX-14 (one request per conversation, idempotent), UX-19 (a repeated dispatch id is the run that
// exists, before routing).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createWebApiApp } from "../src/server.mjs";
import { noProfile } from "./helpers/residentProfileDouble.mjs";

const headers = { "X-Open-Science-Project": "default", "Content-Type": "application/json" };

/** @param {(context: { base: string, app: any }) => Promise<void>} fn */
async function withApp(fn) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-routes-1210-"));
  const app = createWebApiApp({
    dataDir, port: 0, runtimeMode: "mock", devAuth: true,
    memorySettings: {
      configured: false,
      async status() { return { configured: false, connected: false, code: null }; },
      async settings() { return { learningPaused: false, recallPaused: false, pausedProjects: [] }; },
      async sessionState() { return { trialCapsuleId: null }; },
    },
  });
  try {
    const address = await app.listen(0, "127.0.0.1");
    app.residentProfiles.forDispatch = noProfile;
    app.runtimeManager.dispatchPrompt = async () => ({ accepted: true });
    await fn({ base: `http://127.0.0.1:${address.port}`, app });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

const json = async (/** @type {Response} */ response) => ({ status: response.status, body: /** @type {any} */ (await response.json()) });

/** Binds a session and dispatches into it; returns the run once its prompt was sent. */
async function converse(/** @type {string} */ base, /** @type {string} */ sessionId, /** @type {string} */ dispatchId, /** @type {Record<string, any>} */ extra = {}) {
  await fetch(`${base}/api/research-sessions/${sessionId}`, { method: "PUT", headers, body: JSON.stringify({ mode: "open-domain" }) });
  const response = await fetch(`${base}/api/agent-runs/dispatch`, { method: "POST", headers, body: JSON.stringify({ sessionId, dispatchId, text: "what is a cohort study", automated: true, ...extra }) });
  return json(response);
}

async function settle(/** @type {any} */ app, /** @type {string} */ runId) {
  const user = await app.store.devUser();
  const project = await app.store.defaultProject(user);
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const run = (await app.agentRuns.list(project)).find((/** @type {any} */ item) => item.id === runId);
    if (run && run.dispatchStatus !== "dispatching") return project;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail("the dispatch never left starting");
}

test("UX-8: one conversation's binding is `{ data: session }` or `{ data: null }`, and a conversation that is not bound is not an error", async () => {
  await withApp(async ({ base }) => {
    await fetch(`${base}/api/research-sessions/ses_bound`, { method: "PUT", headers, body: JSON.stringify({ mode: "open-domain" }) });
    const bound = await json(await fetch(`${base}/api/research-sessions/ses_bound`, { headers }));
    assert.equal(bound.status, 200);
    assert.equal(bound.body.data.sessionId, "ses_bound");
    assert.equal(bound.body.data.mode, "open-domain");
    const unbound = await json(await fetch(`${base}/api/research-sessions/ses_never_bound`, { headers }));
    assert.equal(unbound.status, 200);
    assert.equal(unbound.body.data, null, "'not bound' answers null, so a failure to read can only be an error status");
  });
});

test("UX-11: a run is read by its id, and one that is not there is a named 404, never an empty list", async () => {
  await withApp(async ({ base, app }) => {
    const { body } = await converse(base, "ses_one", "d_one");
    await settle(app, body.data.id);
    const found = await json(await fetch(`${base}/api/agent-runs/${body.data.id}`, { headers }));
    assert.equal(found.status, 200);
    assert.equal(found.body.data.id, body.data.id);
    const missing = await json(await fetch(`${base}/api/agent-runs/run_does_not_exist`, { headers }));
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, "agent_run_not_found");
  });
});

test("UX-14: a conversation is shelved, renamed and removed in one request, and doing it twice changes nothing more", async () => {
  await withApp(async ({ base, app }) => {
    const first = await converse(base, "ses_many", "d_many_1");
    const project = await settle(app, first.body.data.id);
    await app.agentRuns.finishInternal(project, first.body.data.id, { status: "succeeded", artifacts: [] });
    // A second run in the same conversation.
    const second = await json(await fetch(`${base}/api/agent-runs/dispatch`, { method: "POST", headers, body: JSON.stringify({ sessionId: "ses_many", dispatchId: "d_many_2", text: "and another", automated: true }) }));
    assert.equal(second.status, 202, JSON.stringify(second.body));
    await settle(app, second.body.data.id);
    const patch = (/** @type {any} */ body, sessionId = "ses_many") => fetch(`${base}/api/agent-runs?sessionId=${sessionId}`, { method: "PATCH", headers, body: JSON.stringify(body) }).then(json);

    const renamed = await patch({ title: "我的队列研究" });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.data.runs.length, 2, "every run of the conversation");
    assert.ok(renamed.body.data.runs.every((/** @type {any} */ run) => run.title === "我的队列研究"));
    const shelved = await patch({ archived: true });
    assert.ok(shelved.body.data.runs.every((/** @type {any} */ run) => run.archived === true));
    const again = await patch({ archived: true });
    assert.equal(again.status, 200, "idempotent: shelving what is shelved is not an error");
    const ledgerBefore = JSON.stringify((await app.agentRuns.list(project)).map((/** @type {any} */ run) => [run.id, run.archived, run.title]));
    await patch({ archived: true });
    assert.equal(JSON.stringify((await app.agentRuns.list(project)).map((/** @type {any} */ run) => [run.id, run.archived, run.title])), ledgerBefore);
    const unshelved = await patch({ archived: false });
    assert.ok(unshelved.body.data.runs.every((/** @type {any} */ run) => !run.archived));

    for (const bad of [{}, { title: 5 }, { archived: "yes" }, { deleted: false }, { title: "x", archived: true }, { surprise: 1 }]) {
      assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
    }
    const nowhere = await patch({ archived: true }, "ses_not_a_conversation");
    assert.equal(nowhere.status, 404);
    assert.equal(nowhere.body.code, "agent_run_not_found");

    const removed = await patch({ deleted: true });
    assert.equal(removed.status, 200);
    assert.ok(removed.body.data.runs.every((/** @type {any} */ run) => run.deleted === true && run.status !== "running"), "a conversation still working is stopped first");
  });
});

test("UX-19: a repeated dispatch id is answered with the run that exists, before routing and the checks that came first", async () => {
  await withApp(async ({ base, app }) => {
    const first = await converse(base, "ses_replay", "d_replay");
    assert.equal(first.status, 202);
    await settle(app, first.body.data.id);
    // A request that routing would refuse outright (an unknown line) is still the same run when its id is a repeat.
    const again = await json(await fetch(`${base}/api/agent-runs/dispatch`, { method: "POST", headers, body: JSON.stringify({ sessionId: "ses_replay", dispatchId: "d_replay", text: "what is a cohort study", automated: true, line: "no-such-capability" }) }));
    assert.equal(again.status, 202, JSON.stringify(again.body));
    assert.equal(again.body.data.id, first.body.data.id);
    // The same id from another conversation is a conflict, not somebody else's run.
    const stolen = await json(await fetch(`${base}/api/agent-runs/dispatch`, { method: "POST", headers, body: JSON.stringify({ sessionId: "ses_other", dispatchId: "d_replay", text: "x", automated: true }) }));
    assert.equal(stolen.status, 409);
    assert.equal(stolen.body.code, "agent_run_dispatch_conflict");
  });
});

test("R-PERF A1: cancelling a run whose runtime is not up yet works, and the prompt is never sent", async () => {
  await withApp(async ({ base, app }) => {
    let prompts = 0;
    let release = () => {};
    const gate = new Promise((resolve) => { release = () => resolve(undefined); });
    app.runtimeManager.dispatchPrompt = async () => { prompts += 1; return { accepted: true }; };
    const realHistory = app.agentRuns.readSessionHistory.bind(app.agentRuns);
    app.agentRuns.readSessionHistory = async (/** @type {any} */ project, /** @type {string} */ sessionId, /** @type {any} */ options) => {
      if (options?.wake === true) await gate;
      return realHistory(project, sessionId, options);
    };
    const { body } = await converse(base, "ses_cancel_early", "d_cancel_early");
    assert.equal(body.data.dispatchStatus, "dispatching");
    const cancelled = await json(await fetch(`${base}/api/agent-runs/${body.data.id}/cancel`, { method: "POST", headers, body: "{}" }));
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.data.run.status, "canceled");
    release();
    await app.agentRuns.dispatchTails.get(body.data.id)?.promise;
    assert.equal(prompts, 0, "the prompt was not sent for a run that was cancelled");
  });
});
