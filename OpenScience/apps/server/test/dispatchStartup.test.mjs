// A controller accepting a connection proves nothing about the runtime. Exercise the actual socket client,
// runtime start/stop join, dispatch ledger and authenticated account deletion on a throwaway account.
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { RuntimeControllerClient } from "../src/runtimeControllerClient.mjs";
import { createWebApiApp } from "./helpers/runLedgerFixture.mjs";

for (const end of ["startup deadline", "controller deadline", "delete during startup"]) {
  test(`silent controller: ${end} releases the reservation and account`, { timeout: 10_000 }, async t => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "startup-"));
    const socketPath = path.join(dataDir, "rc.sock");
    const controller = net.createServer(socket => socket.resume());
    await new Promise(resolve => controller.listen(socketPath, resolve));
    const username = "startup-test", password = "local-fixture-password";
    const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false, bootstrapUser: username,
      bootstrapPassword: password, agentRunDispatchStepTimeoutMs: end === "startup deadline" ? 250 : 5000 });
    t.after(async () => {
      await app.close();
      await new Promise(resolve => controller.close(resolve));
      await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    const { port } = await app.listen(0, "127.0.0.1");
    const base = `http://127.0.0.1:${port}`;
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }) });
    assert.equal(login.status, 200);
    const headers = { "Content-Type": "application/json", Cookie: login.headers.get("set-cookie").split(";")[0],
      "X-Open-Science-CSRF": (await login.json()).data.csrfToken };
    const project = await app.store.requireProject(await app.store.userById(username), "default");
    const manager = app.runtimeManager;
    manager.config.runtimeMode = "kernel";
    manager.config.runtimeSandboxMode = "docker";
    manager.runtimeController = new RuntimeControllerClient({ runtimeControllerSocket: socketPath,
      runtimeControllerTimeoutMs: end === "controller deadline" ? 150 : 10_000 });
    const connected = new Promise(resolve => controller.once("connection", resolve));
    const input = { sessionId: "ses_silent", dispatchId: "d_silent", question: "q", waitForRoom: true, automated: true };
    await app.researchSessions.put(project, input.sessionId, { mode: "open-domain" });
    let prompts = 0;
    const run = await app.agentRuns.dispatch(project, input, async () => { prompts++; }, { background: true });
    const tail = app.agentRuns.dispatchTails.get(run.id).promise;
    await connected;
    await assert.rejects(manager.sessionMessages(project, input.sessionId, { wake: false }), { code: "runtime_not_running" });
    const [pending] = await app.agentRuns.recover(project);
    assert.equal(pending.phase, "reserved");
    if (end !== "delete during startup") {
      await tail;
      const ended = await app.agentRuns.replayDispatch(project, input);
      assert.equal(ended.status, "failed");
      assert.equal(ended.errorCode, "dispatch_timeout");
      assert.equal(ended.errorSubCode, "runtime_never_started");
      assert.deepEqual(await app.agentRuns.activeRuns(project), []);
    }
    const terminal = [];
    const write = app.agentRuns.writeLedger.bind(app.agentRuns);
    app.agentRuns.writeLedger = async (p, row, pending) => {
      await write(p, row, pending);
      if (row.id === run.id && row.event === "finished") terminal.push(row.status);
    };
    const deleted = await fetch(`${base}/api/account`, { method: "DELETE", headers,
      body: JSON.stringify({ confirm: username, password }), signal: AbortSignal.timeout(3000) });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).data.id, username);
    assert.equal(manager.starts.size + manager.coldStartAttempts.size + manager.runtimes.size, 0);
    assert.equal(app.agentRuns.dispatchTails.size + app.agentRuns.dispatchOwners.size, 0);
    assert.deepEqual(terminal, end === "delete during startup" ? ["canceled"] : []);
    assert.equal(prompts, 0);
    await assert.rejects(stat(project.rootDir), { code: "ENOENT" });
  });
}

test("idle eviction cannot take a run reserved during the stop or cancel the next runtime's dispatch", { timeout: 15000 }, async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "yield-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await app.listen(0, "127.0.0.1");
  const project = await app.store.requireProject(await app.store.devUser(), "default");
  const manager = app.runtimeManager, store = app.agentRuns;
  const key = manager.key(project);
  const binding = { sessionId: "ses_yield", mode: "open-domain", agentId: null, agentVersion: null, runtimeAgent: null };
  manager.runtimeBusy = async () => false;
  const beforeStop = manager.onRuntimeStopping;
  let snapshots = 0;
  manager.sessionTranscript = async () => { snapshots++; return null; };
  let cases = 0;
  for (const route of ["adaptive-user", "adaptive-idle", "fixed-global", "adaptive-other"]) {
    const adaptive = route !== "fixed-global";
    Object.assign(manager.config, { runtimeCapacityMode: adaptive ? "adaptive" : "fixed",
      maxRunningRuntimes: adaptive ? null : 1, maxRunningRuntimesPerUser: 1,
      runtimeIdleYieldAfterMs: 120_000, runtimeIdleTimeoutMs: 7_200_000 });
    for (const timing of ["reserved", "tool", "after-detach", "idle", "unknown"]) {
      const tag = `${route}/${timing}`;
      let run, closes = 0, earlySnapshots = 0;
      const reserve = async () => {
        const pending = timing !== "tool";
        ({ run } = await store.reserveRun(project, binding, { automated: true, baselinePending: pending,
          baselineCursor: null, dispatchId: pending ? `d_${cases}` : null }));
        if (!pending) {
          store.readSessionHistory = async () => [{ info: { id: "m1", role: "assistant" }, parts: [{ type: "tool" }] }];
          await store.recordProgress(project, run);
        }
      };
      const original = manager.hasRunningRuns;
      manager.onRuntimeStopping = async (project, options) => {
        if (timing === "reserved" || timing === "tool") {
          await reserve();
          const before = snapshots;
          await beforeStop(project, options);
          earlySnapshots = snapshots - before;
        }
        if (timing === "unknown") manager.hasRunningRuns = async () => { throw new Error("unreadable"); };
      };
      const runtime = { kind: "mock", project, startedAt: new Date().toISOString(), workspaceDir: project.workspaceDir,
        close: async () => { closes++; if (timing === "after-detach") await reserve(); } };
      manager.runtimes.set(key, runtime);
      manager.activityFor(key).lastUseAt = Date.now() - (route === "adaptive-idle" ? 7_201_000 : 121_000);
      if (route === "adaptive-idle") await manager.sweepIdleRuntimes();
      else await manager.makeRoomFor({ userId: route === "adaptive-user" ? project.userId : "another", id: "paper" }, { dispatch: true });
      manager.hasRunningRuns = original;
      const selected = route !== "adaptive-other";
      const reclaimed = selected && (timing === "after-detach" || timing === "idle");
      assert.equal(closes, Number(reclaimed), tag);
      assert.equal(earlySnapshots, 0, `${tag} must not cache an unfinished transcript`);
      assert.equal(manager.runtimes.get(key), reclaimed ? undefined : runtime, tag);
      if (selected && timing !== "idle" && timing !== "unknown") {
        assert.ok(run, tag);
        const [live] = await store.activeRuns(project);
        assert.equal(live?.id, run.id, tag);
        if (timing === "tool") {
          assert.equal((await store.readRuns(project)).get(run.id).observedToolCalls, 1);
          const before = snapshots;
          await beforeStop(project, { by: "user" });
          assert.ok(snapshots > before, "an explicit stop still captures the transcript");
        }
        await store.cancelRun(project, run.id);
      }
      manager.clearIdleTimer(key);
      manager.runtimes.delete(key);
      cases++;
    }
  }
  assert.equal(cases, 20);
});

test("a runtime lost just after readiness settles its pending dispatch without waiting for baseline or admission", { timeout: 6000 }, async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "lost-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: true });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  await app.listen(0, "127.0.0.1");
  const project = await app.store.requireProject(await app.store.devUser(), "default");
  const manager = app.runtimeManager, store = app.agentRuns;
  const input = { sessionId: "ses_ready", dispatchId: "d_ready", question: "q", automated: true };
  await app.researchSessions.put(project, input.sessionId, { mode: "open-domain" });
  let ready, wake, prompts = 0;
  const started = new Promise(resolve => { ready = resolve; });
  const baseline = new Promise(resolve => { wake = resolve; });
  store.readSessionHistory = async (_p, _s, { wake }) => {
    if (!wake) return manager.sessionMessages(project, input.sessionId, { wake: false });
    ready(await manager.start(project));
    return baseline;
  };
  const run = await store.dispatch(project, input, async () => { prompts++; }, { background: true });
  const runtime = await started;
  assert.equal((await store.list(project))[0].phase, "reserved");
  // The same order as the process exit listener, with no idle decision or pre-stop hook.
  manager.runtimes.delete(manager.key(project));
  await runtime.close();
  await manager.notifyRuntimeStop(project, runtime, "failed");
  wake([]);
  const ended = await store.replayDispatch(project, input);
  assert.equal(ended.status, "failed");
  assert.equal(ended.errorCode, "runtime_stopped");
  assert.equal(store.dispatchTails.has(run.id), false);
  assert.equal(prompts, 0);
});
