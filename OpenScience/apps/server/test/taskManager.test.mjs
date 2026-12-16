import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { TaskManager } from "../src/taskManager.mjs";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function makeProject(root, userId, projectId) {
  const rootDir = path.join(root, userId, projectId);
  const metaDir = path.join(rootDir, ".openscience");
  await mkdir(metaDir, { recursive: true });
  return { userId, id: projectId, rootDir, metaDir };
}

function context(project, config) {
  return {
    config,
    store: {},
    runtimeManager: {},
    commands: {},
    req: { url: "/api/tasks", headers: {}, socket: {} },
    res: null,
    user: { id: project.userId, name: project.userId },
    project,
  };
}

function controlledInvoker(records) {
  return (command, args, ctx) =>
    new Promise((resolve, reject) => {
      const record = {
        command,
        projectId: ctx.project.id,
        value: args.value,
        signal: ctx.signal,
        resolve,
      };
      records.push(record);
      ctx.signal?.addEventListener(
        "abort",
        () => reject(new Error("aborted")),
        { once: true },
      );
    });
}

test("close waits for terminal task writes after the active count reaches zero", { timeout: 5_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "os-task-terminal-close-"));
  const project = await makeProject(root, "alice", "default");
  const config = { maxConcurrentTasks: 1, commandTimeoutMs: 0 };
  const manager = new TaskManager(config, async () => {});
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let entered;
  const terminalWrite = new Promise((resolve) => { entered = resolve; });
  const persist = manager.persistProject.bind(manager);
  manager.persistProject = async (owner) => {
    await persist(owner);
    if ([...manager.tasks.values()].some((task) => task.status === "succeeded")) {
      entered();
      await held;
      await writeFile(path.join(owner.metaDir, "terminal-tail.json"), "finished");
    }
  };
  let closing;
  try {
    const task = await manager.enqueue("synthetic", {}, context(project, config));
    await terminalWrite;
    assert.equal(manager.active, 0);
    assert.equal(manager.tasks.get(task.id).status, "succeeded");
    let closed = false;
    closing = manager.close().then(() => { closed = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closed, false, "terminal status is not completion of its persistence");
    release();
    await closing;
    assert.equal(await readFile(path.join(project.metaDir, "terminal-tail.json"), "utf8"), "finished");
  } finally {
    release();
    await closing;
    await Promise.allSettled([...manager.tasks.values()].map((task) => task.runPromise));
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function waitForStatus(manager, ctx, taskId, status) {
  const deadline = Date.now() + 1_000;
  let current = null;
  while (Date.now() < deadline) {
    current = await manager.get(ctx, taskId);
    if (current.status === status) return current;
    await sleep(20);
  }
  assert.equal(current?.status, status);
  return current;
}

async function waitForRecords(records, count) {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    if (records.length >= count) return;
    await sleep(20);
  }
  assert.equal(records.length, count);
}

test("task queue enforces per-project concurrency while preserving cross-project slots", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-task-manager-"));
  const config = {
    maxConcurrentTasks: 2,
    maxConcurrentTasksPerProject: 1,
    commandTimeoutMs: 0,
  };
  const records = [];
  const manager = new TaskManager(config, controlledInvoker(records));
  try {
    const projectA = await makeProject(dataDir, "alice", "paper-a");
    const projectB = await makeProject(dataDir, "alice", "paper-b");
    const ctxA = context(projectA, config);
    const ctxB = context(projectB, config);

    const a1 = await manager.enqueue("hold", { value: "a1" }, ctxA);
    const a2 = await manager.enqueue("hold", { value: "a2" }, ctxA);
    const b1 = await manager.enqueue("hold", { value: "b1" }, ctxB);

    assert.equal((await manager.get(ctxA, a1.id)).status, "running");
    assert.equal((await manager.get(ctxA, a2.id)).status, "queued");
    assert.equal((await manager.get(ctxB, b1.id)).status, "running");
    await waitForRecords(records, 2);
    assert.deepEqual(
      records.map((record) => `${record.projectId}:${record.value}`),
      ["paper-a:a1", "paper-b:b1"],
    );

    records.find((record) => record.value === "a1").resolve("done-a1");
    await waitForStatus(manager, ctxA, a2.id, "running");
    await waitForRecords(records, 3);
    assert.deepEqual(
      records.map((record) => `${record.projectId}:${record.value}`),
      ["paper-a:a1", "paper-b:b1", "paper-a:a2"],
    );

    records.find((record) => record.value === "b1").resolve("done-b1");
    records.find((record) => record.value === "a2").resolve("done-a2");
    const finishedA1 = await waitForStatus(manager, ctxA, a1.id, "succeeded");
    const finishedA2 = await waitForStatus(manager, ctxA, a2.id, "succeeded");
    const finishedB1 = await waitForStatus(manager, ctxB, b1.id, "succeeded");
    assert.equal(Object.hasOwn(finishedA1, "result"), false);
    assert.equal(Object.hasOwn(finishedA2, "result"), false);
    assert.equal(Object.hasOwn(finishedB1, "result"), false);
    assert.equal(Object.hasOwn(manager.tasks.get(a1.id), "result"), false);
  } finally {
    await Promise.allSettled(
      [...manager.tasks.values()]
        .map((task) => task.runPromise)
        .filter(Boolean),
    );
    await manager.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("task queue rejects work when the global queue is full", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-task-manager-"));
  const config = {
    maxConcurrentTasks: 0,
    maxConcurrentTasksPerProject: 1,
    maxQueuedTasks: 1,
    maxQueuedTasksPerProject: 10,
    commandTimeoutMs: 0,
  };
  const manager = new TaskManager(config, controlledInvoker([]));
  try {
    const projectA = await makeProject(dataDir, "alice", "paper-a");
    const projectB = await makeProject(dataDir, "alice", "paper-b");
    const ctxA = context(projectA, config);
    const ctxB = context(projectB, config);

    const first = await manager.enqueue("hold", { value: "a1" }, ctxA);
    assert.equal(first.status, "queued");

    await assert.rejects(
      () => manager.enqueue("hold", { value: "b1" }, ctxB),
      (err) => {
        assert.equal(err.status, 429);
        assert.equal(err.code, "task_queue_full");
        assert.match(err.message, /server/);
        return true;
      },
    );
    assert.equal((await manager.list(ctxA)).length, 1);
    assert.equal((await manager.list(ctxB)).length, 0);
  } finally {
    await manager.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("task queue rejects work when the project queue is full", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-task-manager-"));
  const config = {
    maxConcurrentTasks: 0,
    maxConcurrentTasksPerProject: 1,
    maxQueuedTasks: 10,
    maxQueuedTasksPerProject: 1,
    commandTimeoutMs: 0,
  };
  const manager = new TaskManager(config, controlledInvoker([]));
  try {
    const projectA = await makeProject(dataDir, "alice", "paper-a");
    const projectB = await makeProject(dataDir, "alice", "paper-b");
    const ctxA = context(projectA, config);
    const ctxB = context(projectB, config);

    const first = await manager.enqueue("hold", { value: "a1" }, ctxA);
    assert.equal(first.status, "queued");

    await assert.rejects(
      () => manager.enqueue("hold", { value: "a2" }, ctxA),
      (err) => {
        assert.equal(err.status, 429);
        assert.equal(err.code, "task_queue_full");
        assert.match(err.message, /project/);
        return true;
      },
    );

    const otherProject = await manager.enqueue("hold", { value: "b1" }, ctxB);
    assert.equal(otherProject.status, "queued");
    assert.equal((await manager.list(ctxA)).length, 1);
    assert.equal((await manager.list(ctxB)).length, 1);
  } finally {
    await manager.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

// The server-level versions of the next two ran a real Python child through
// the notebook's `kernel_execute`, the one command slow enough to cancel or
// time out. It went with the notebook (2026-09-19). What they proved is the
// queue's own contract — a cancel or a timeout ends the task and reaches the
// running command as an abort — so it is held here, with a command that waits
// until it is told to stop.
test("a running task is canceled, and its command is told to stop", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-task-manager-"));
  const config = { maxConcurrentTasks: 1, maxConcurrentTasksPerProject: 1, commandTimeoutMs: 0 };
  const records = [];
  const manager = new TaskManager(config, controlledInvoker(records));
  try {
    const project = await makeProject(dataDir, "alice", "paper-a");
    const ctx = context(project, config);
    const task = await manager.enqueue("hold", { value: "long" }, ctx);
    assert.equal((await manager.get(ctx, task.id)).status, "running");
    await waitForRecords(records, 1);
    assert.equal(records[0].signal.aborted, false);

    const canceling = await manager.cancel(ctx, task.id);
    assert.ok(["canceling", "canceled"].includes(canceling.status));
    const finished = await waitForStatus(manager, ctx, task.id, "canceled");
    assert.equal(finished.error.code, "task_canceled");
    assert.equal(records[0].signal.aborted, true);
  } finally {
    await Promise.allSettled([...manager.tasks.values()].map((task) => task.runPromise).filter(Boolean));
    await manager.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("a task that outlives the command timeout times out, and its command is told to stop", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "os-web-task-manager-"));
  const config = { maxConcurrentTasks: 1, maxConcurrentTasksPerProject: 1, commandTimeoutMs: 50 };
  const records = [];
  const manager = new TaskManager(config, controlledInvoker(records));
  try {
    const project = await makeProject(dataDir, "alice", "paper-a");
    const ctx = context(project, config);
    const task = await manager.enqueue("hold", { value: "slow" }, ctx);
    const finished = await waitForStatus(manager, ctx, task.id, "timed_out");
    assert.equal(finished.error.code, "command_timeout");
    assert.equal(records[0].signal.aborted, true);
  } finally {
    await Promise.allSettled([...manager.tasks.values()].map((task) => task.runPromise).filter(Boolean));
    await manager.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
