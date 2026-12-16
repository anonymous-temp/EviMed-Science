import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RUNTIME_KERNEL_NAME, RUNTIME_START_STAGES, RuntimeManager } from "../src/runtimeManager.mjs";

// The four runtime experience fixes of plan §3.1 #8 that ship on the Docker
// provider: the reaper's ledger rule, the start stages and the refused start a
// waiting shell reads, and the warm start at sign-in.

const project = {
  id: "paper1",
  userId: "alice",
  workspaceDir: "/srv/open-science/users/alice/projects/paper1/workspace",
  runtimeDir: "/srv/open-science/users/alice/projects/paper1/runtime",
};

function fakeRuntime(forProject) {
  return {
    kind: RUNTIME_KERNEL_NAME,
    url: `http://127.0.0.1/${forProject.userId}-${forProject.id}`,
    close: async () => {},
    sandboxMode: "docker",
    networkMode: null,
    workspaceDir: forProject.workspaceDir,
    proxyWorkspaceDir: "/workspace",
    startedAt: new Date().toISOString(),
    pid: 1,
    exitedAt: null,
    project: forProject,
  };
}

function managerWith(config = {}, deps = {}) {
  const manager = new RuntimeManager({
    runtimeMode: "kernel",
    runtimeSandboxMode: "docker",
    maxRunningRuntimes: 10,
    maxRunningRuntimesPerUser: 10,
    ...config,
  }, deps);
  manager.startKernel = async (forProject) => fakeRuntime(forProject);
  manager.runtimeBusy = async () => false;
  return manager;
}

test("the idle sweep leaves a runtime whose ledger still runs a run, and reaps it once the run has ended", async () => {
  let ledgerRunning = true;
  const manager = managerWith({ runtimeIdleTimeoutMs: 60_000 }, { hasRunningRuns: async () => ledgerRunning });
  const stopped = [];
  manager.stopIdleRuntime = async (stopping) => {
    stopped.push(stopping.id);
    manager.runtimes.delete(manager.key(stopping));
    return true;
  };
  await manager.start(project);
  const key = manager.key(project);
  // Idle by the kernel's account and long past the timeout: a nightly run
  // between two turns looks exactly like this.
  manager.runtimeActivity.get(key).lastUseAt = Date.now() - 120_000;
  assert.equal(await manager.sweepIdleRuntimes(), 0);
  assert.deepEqual(stopped, [], "a run the ledger calls running keeps its runtime");
  assert.ok(Date.now() - manager.runtimeActivity.get(key).lastUseAt < 5_000, "a working runtime waits a full idle period again");

  ledgerRunning = false;
  manager.runtimeActivity.get(key).lastUseAt = Date.now() - 120_000;
  assert.equal(await manager.sweepIdleRuntimes(), 1);
  assert.deepEqual(stopped, ["paper1"]);
  await manager.closeAll();
});

test("the idle sweep counts a stop that completed, not one that threw or was skipped", async () => {
  const manager = managerWith({ runtimeIdleTimeoutMs: 60_000 }, { hasRunningRuns: async () => false });
  const outcomes = [new Error("Unconfirmed close"), false, true];
  const asked = [];
  manager.stopIdleRuntime = async (stopping) => {
    asked.push(stopping.id);
    const outcome = outcomes.shift();
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  const projects = ["one", "two", "three"].map((id) => ({ ...project, id, workspaceDir: `${project.workspaceDir}-${id}` }));
  for (const each of projects) {
    await manager.start(each);
    manager.runtimeActivity.get(manager.key(each)).lastUseAt = Date.now() - 120_000;
  }
  assert.equal(await manager.sweepIdleRuntimes(), 1, "three stops asked, one completed");
  assert.deepEqual(asked, ["one", "two", "three"], "a stop that threw does not end the sweep");
  await manager.closeAll();
});

test("a ledger that cannot be read is not an idle one", async () => {
  const manager = managerWith({ runtimeIdleTimeoutMs: 60_000 }, { hasRunningRuns: async () => { throw new Error("ledger unreadable"); } });
  let stops = 0;
  manager.stopIdleRuntime = async () => { stops++; };
  await manager.start(project);
  manager.runtimeActivity.get(manager.key(project)).lastUseAt = Date.now() - 120_000;
  assert.equal(await manager.idleVerdict(project), "unknown");
  assert.equal(await manager.sweepIdleRuntimes(), 0);
  assert.equal(stops, 0);
  await manager.closeAll();
});

test("the per-runtime idle timer holds to the same rule as the sweep", async () => {
  let ledgerRunning = true;
  const manager = managerWith({ runtimeIdleTimeoutMs: 40 }, { hasRunningRuns: async () => ledgerRunning });
  const stopped = [];
  manager.stopIdleRuntime = async (stopping) => {
    stopped.push(stopping.id);
    manager.runtimes.delete(manager.key(stopping));
  };
  await manager.start(project);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(stopped, [], "the timer fired and asked again rather than stopping a runtime with a running run");
  ledgerRunning = false;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(stopped, ["paper1"]);
  await manager.closeAll();
});

async function tempProject(root, userId, id) {
  const rootDir = path.join(root, userId, id);
  const metaDir = path.join(rootDir, ".openscience");
  await mkdir(metaDir, { recursive: true });
  return { id, userId, rootDir, metaDir, workspaceDir: path.join(rootDir, "workspace"), runtimeDir: path.join(rootDir, "runtime") };
}

test("a start under way reports which moment it is in, and a refused one says why", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rt-stage-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const project = await tempProject(root, "alice", "paper1");
  const manager = managerWith({ maxRunningRuntimes: 1 });
  let release;
  manager.startKernel = (forProject) => new Promise((resolve) => {
    manager.noteStartStage(forProject, "kernel");
    release = () => resolve(fakeRuntime(forProject));
  });
  const starting = manager.start(project);
  await new Promise((resolve) => setImmediate(resolve));
  const during = await manager.status(project);
  assert.equal(during.running, false);
  assert.equal(during.startStage, "kernel");
  assert.equal(during.provider, "docker");
  assert.ok(RUNTIME_START_STAGES.includes(during.startStage));
  release();
  await starting;
  manager.startKernel = async (forProject) => fakeRuntime(forProject);
  const up = await manager.status(project);
  assert.equal(up.running, true);
  assert.equal(up.startStage, null);

  // The one slot is taken by another account: the refusal is the slot cap, and
  // the status the shell polls says so rather than leaving a clock to guess.
  const other = await tempProject(root, "bob", "paper2");
  await assert.rejects(() => manager.start(other), (error) => error.status === 429 && error.code === "runtime_capacity_full");
  const refused = await manager.status(other);
  assert.equal(refused.running, false);
  assert.equal(refused.startStage, null);
  assert.equal(refused.startError?.code, "runtime_capacity_full");
  assert.equal(refused.startError?.status, 429);

  // Freed, the next start is the newer answer and the refusal is gone.
  await manager.stop(project);
  await manager.start(other);
  assert.equal((await manager.status(other)).startError, null);
  await manager.closeAll();
});

test("sign-in warms the project whose runtime was used last, or the default one when none ever ran", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rt-warm-"));
  try {
    const makeProject = async (id, updatedAt) => {
      const rootDir = path.join(root, id);
      const metaDir = path.join(rootDir, ".openscience");
      await mkdir(metaDir, { recursive: true });
      if (updatedAt) {
        await writeFile(path.join(metaDir, "runtime-state.json"), JSON.stringify({ version: 1, updatedAt, event: "idle_timeout", running: false }));
      }
      return { id, userId: "alice", rootDir, metaDir, workspaceDir: path.join(rootDir, "workspace"), runtimeDir: path.join(rootDir, "runtime") };
    };
    const manager = managerWith({ runtimeWarmOnSignIn: true });
    const started = [];
    manager.start = async (forProject) => { started.push(forProject.id); return fakeRuntime(forProject); };
    const projects = [
      await makeProject("default", null),
      await makeProject("older", "2026-09-18T01:00:00.000Z"),
      await makeProject("latest", "2026-09-19T08:00:00.000Z"),
    ];
    assert.equal(await manager.warmMostRecent(projects), "latest");
    assert.deepEqual(started, ["latest"]);

    started.length = 0;
    const fresh = [await makeProject("paper9", null), await makeProject("default-2", null)];
    const withDefault = [fresh[0], { ...fresh[1], id: "default" }];
    assert.equal(await manager.warmMostRecent(withDefault), "default", "a first sign-in lands on the default project");

    started.length = 0;
    const off = managerWith({ runtimeWarmOnSignIn: false });
    off.start = async () => { throw new Error("must not start"); };
    assert.equal(await off.warmMostRecent(projects), null);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("the knowledge base and the project's own view of the personal library reach a Docker runtime read-only, and only where they belong", async (t) => {
  const { buildRuntimeLaunchPlan, RUNTIME_KNOWLEDGE_BASE_DIR, RUNTIME_LIBRARY_DIR } = await import("../src/runtimeManager.mjs");
  const { projectLibraryViewDir } = await import("../src/libraryScope.mjs");
  const viewOf = (/** @type {any} */ config, /** @type {string} */ user, /** @type {string} */ project) => projectLibraryViewDir(config, user, project);
  const { symlink } = await import("node:fs/promises");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rt-views-"));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const rootDir = path.join(dataDir, "users", "alice", "projects", "paper1");
  const baseDir = path.join(rootDir, "workspace");
  const docker = {
    dataDir,
    runtimeSandboxMode: "docker",
    runtimeContainerBin: "docker",
    runtimeContainerImage: "evimed-runtime-dsh:test",
    runtimeTransport: "unix",
    runtimeNetworkMode: "none",
    runtimeCpuLimit: "1",
    runtimeMemoryLimit: "1g",
  };
  const base = { id: "paper1", userId: "alice", rootDir, baseDir, workspaceDir: baseDir, runtimeDir: path.join(rootDir, "runtime") };
  const mounts = (plan) => plan.args.filter((_, index) => plan.args[index - 1] === "--mount");

  // Nothing to view yet: no extra mount, and nothing about the plan changes.
  let plan = buildRuntimeLaunchPlan(docker, base, 4096);
  assert.equal(mounts(plan).some((mount) => mount.includes(RUNTIME_KNOWLEDGE_BASE_DIR)), false);
  assert.equal(mounts(plan).some((mount) => mount.includes(RUNTIME_LIBRARY_DIR)), false);

  await mkdir(path.join(baseDir, "knowledge-base"), { recursive: true });
  // The account's own library directory is the master the projects' views are made from; it is there and is never what is mounted.
  await mkdir(path.join(dataDir, "users", "alice", "library"), { recursive: true });
  plan = buildRuntimeLaunchPlan(docker, base, 4096);
  assert.equal(mounts(plan).some((mount) => mount.includes(RUNTIME_LIBRARY_DIR)), false, "the account's library alone mounts nothing");
  await mkdir(viewOf(docker, "alice", "paper1"), { recursive: true });
  plan = buildRuntimeLaunchPlan(docker, base, 4096);
  assert.ok(mounts(plan).includes(`type=bind,src=${path.join(baseDir, "knowledge-base")},dst=${RUNTIME_KNOWLEDGE_BASE_DIR},readonly`));
  assert.ok(mounts(plan).includes(`type=bind,src=${path.join(dataDir, "users", "alice", "library-views", "paper1")},dst=${RUNTIME_LIBRARY_DIR},readonly`));
  assert.equal(mounts(plan).some((mount) => mount.includes(`src=${path.join(dataDir, "users", "alice", "library")},`)), false, "never the account folder");
  // Another project of the same account mounts its own view, never this one's.
  const sibling = { ...base, id: "paper2", rootDir: path.join(dataDir, "users", "alice", "projects", "paper2") };
  sibling.baseDir = sibling.workspaceDir = path.join(sibling.rootDir, "workspace");
  sibling.runtimeDir = path.join(sibling.rootDir, "runtime");
  plan = buildRuntimeLaunchPlan(docker, sibling, 4096);
  assert.equal(mounts(plan).some((mount) => mount.includes(RUNTIME_LIBRARY_DIR)), false, "a project with no view mounts no library");
  await mkdir(viewOf(docker, "alice", "paper2"), { recursive: true });
  plan = buildRuntimeLaunchPlan(docker, sibling, 4096);
  assert.ok(mounts(plan).includes(`type=bind,src=${viewOf(docker, "alice", "paper2")},dst=${RUNTIME_LIBRARY_DIR},readonly`));
  assert.equal(mounts(plan).some((mount) => mount.includes(viewOf(docker, "alice", "paper1"))), false);
  // A shared project context never gets a library.
  const { readOnlyWorkspaceViews } = await import("../src/runtimeManager.mjs");
  assert.equal(readOnlyWorkspaceViews(docker, base, { projectOnly: true }).library, null);
  // Nested after the workspace mount, or the workspace would cover them.
  plan = buildRuntimeLaunchPlan(docker, base, 4096);
  const order = mounts(plan);
  assert.ok(order.findIndex((mount) => mount.endsWith("dst=/workspace")) < order.findIndex((mount) => mount.includes(RUNTIME_KNOWLEDGE_BASE_DIR)));

  // A volume-backed deployment mounts the same subpaths, still read-only.
  plan = buildRuntimeLaunchPlan({ ...docker, runtimeDataVolume: "open-science-data" }, base, 4096);
  assert.ok(mounts(plan).includes(`type=volume,src=open-science-data,dst=${RUNTIME_KNOWLEDGE_BASE_DIR},volume-subpath=users/alice/projects/paper1/workspace/knowledge-base,readonly`));

  // A scratch workspace receives the same project's base knowledge view, still
  // read-only; changing the active workspace never changes its account or project.
  const scratch = { ...base, workspaceDir: path.join(baseDir, "session_2026") };
  await mkdir(scratch.workspaceDir, { recursive: true });
  plan = buildRuntimeLaunchPlan(docker, scratch, 4096);
  assert.ok(mounts(plan).includes(`type=bind,src=${path.join(baseDir, "knowledge-base")},dst=${RUNTIME_KNOWLEDGE_BASE_DIR},readonly`));
  assert.ok(mounts(plan).includes(`type=bind,src=${viewOf(docker, "alice", "paper1")},dst=${RUNTIME_LIBRARY_DIR},readonly`));
  assert.equal(mounts(plan).some((mount) => mount.includes(path.join(scratch.workspaceDir, "knowledge-base"))), false);

  const otherRoot = path.join(dataDir, "users", "bob", "projects", "other");
  const otherBase = path.join(otherRoot, "workspace");
  await mkdir(path.join(otherBase, "knowledge-base"), { recursive: true });
  await mkdir(viewOf(docker, "bob", "other"), { recursive: true });
  assert.equal(mounts(plan).some((mount) => mount.includes(otherRoot) || mount.includes(viewOf(docker, "bob", "other"))), false);
  const otherPlan = buildRuntimeLaunchPlan(docker, { id: "other", userId: "bob", rootDir: otherRoot, baseDir: otherBase,
    workspaceDir: path.join(otherBase, "scratch"), runtimeDir: path.join(otherRoot, "runtime") }, 4096);
  assert.ok(mounts(otherPlan).includes(`type=bind,src=${path.join(otherBase, "knowledge-base")},dst=${RUNTIME_KNOWLEDGE_BASE_DIR},readonly`));
  assert.equal(mounts(otherPlan).some((mount) => mount.includes(baseDir) || mount.includes(viewOf(docker, "alice", "paper1"))), false);

  // A library view that is a symlink is a way out of the account, not a library.
  await rm(viewOf(docker, "alice", "paper1"), { recursive: true });
  await mkdir(path.join(dataDir, "elsewhere"), { recursive: true });
  await symlink(path.join(dataDir, "elsewhere"), viewOf(docker, "alice", "paper1"));
  plan = buildRuntimeLaunchPlan(docker, base, 4096);
  assert.equal(mounts(plan).some((mount) => mount.includes(RUNTIME_LIBRARY_DIR)), false);
});

test("a launch creates the knowledge-base directory first, so its view is mounted from the first start", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rt-kbdir-"));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const baseDir = path.join(dataDir, "users", "alice", "projects", "paper1", "workspace");
  await mkdir(baseDir, { recursive: true });
  const manager = managerWith({ dataDir });
  await manager.ensureKnowledgeBaseDir({ id: "paper1", userId: "alice", baseDir, workspaceDir: baseDir });
  const { stat } = await import("node:fs/promises");
  assert.ok((await stat(path.join(baseDir, "knowledge-base"))).isDirectory());
  // Not in a scratch workspace: nothing is created there.
  const scratch = path.join(baseDir, "session_x");
  await mkdir(scratch);
  await manager.ensureKnowledgeBaseDir({ id: "paper1", userId: "alice", baseDir, workspaceDir: scratch });
  await assert.rejects(() => stat(path.join(scratch, "knowledge-base")));
});

test("a launch asks the library for its project's directory, and does nothing where there is no library", async () => {
  const manager = managerWith({ dataDir: "/unused" });
  // No library (no product store): nothing to ask and nothing to fail.
  await manager.ensureLibraryView({ id: "paper1", userId: "alice" });
  const asked = [];
  manager.libraryViews = { ensure: async (userId, projectId) => { asked.push([userId, projectId]); } };
  await manager.ensureLibraryView({ id: "paper1", userId: "alice" });
  await manager.ensureLibraryView({ id: "", userId: "alice" });
  assert.deepEqual(asked, [["alice", "paper1"]], "for the project that is launching, and only when there is one");
});

test("a password sign-in warms a runtime only when it asks, so a script's sign-in starts nothing", async (t) => {
  const { RuntimeManager } = await import("../src/runtimeManager.mjs");
  const { createWebApiApp } = await import("../src/server.mjs");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rt-warm-login-"));
  const warmed = [];
  const original = RuntimeManager.prototype.warmMostRecent;
  RuntimeManager.prototype.warmMostRecent = async function (projects) {
    warmed.push(projects.map((project) => project.id));
    return null;
  };
  const app = createWebApiApp({
    dataDir, port: 0, runtimeMode: "kernel", runtimeWarmOnSignIn: true, devAuth: false,
    bootstrapUser: "alice", bootstrapPassword: "correct horse battery staple",
  });
  t.after(async () => {
    RuntimeManager.prototype.warmMostRecent = original;
    await app.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const address = await app.listen(0, "127.0.0.1");
  const login = (extra) => fetch(`http://127.0.0.1:${address.port}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "correct horse battery staple", ...extra }),
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

  assert.equal((await login({})).status, 200);
  await settle();
  assert.deepEqual(warmed, [], "the smoke, the acceptance lanes and the probes sign in without asking");

  assert.equal((await login({ warm: true })).status, 200);
  await settle();
  assert.equal(warmed.length, 1, "the web app asks, and its sign-in warms the last project");
});
