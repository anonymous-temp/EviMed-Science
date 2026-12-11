import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.mjs";
import { adaptiveCapacitySettings, createHostCapacity } from "../src/runtimeHostCapacity.mjs";
import { buildRuntimeLaunchPlan, RuntimeManager } from "../src/runtimeManager.mjs";

const MiB = 1024 ** 2;
const mount = "123 456 0:23 /evimed.slice/evimed-runtimes.slice /run/open-science-host/runtime-cgroup ro - cgroup2 cgroup ro";
const config = loadConfig({ runtimeSandboxMode: "docker", runtimeCapacityMode: "adaptive", runtimeControllerMode: "socket",
  maxRunningRuntimes: 1, maxRunningRuntimesPerUser: 1, dataDir: "/data" });

function host() {
  let instant = 100;
  const files = { mountinfo: mount, meminfo: "MemAvailable:    4194304 kB\n", "memory.high": String(3 * 1024 * MiB),
    "memory.max": String(4 * 1024 * MiB), "memory.current": String(2 * 1024 * MiB) };
  const diskMiB = { data: 8192, "docker-storage": 16384, "container-storage": 8192 };
  const capacity = createHostCapacity(config, {
    read(file) { return files[basename(file)]; },
    statfs(dir) { return { bavail: diskMiB[basename(dir)], bsize: MiB }; },
    now: () => instant,
  });
  return { capacity, files, diskMiB, advance(ms) { instant += ms; } };
}

test("adaptive admissions reserve the remaining host and slice headroom atomically across projects", () => {
  const { capacity, advance } = host();
  assert.equal(capacity.snapshot().memoryAvailableBytes, 4096 * MiB);
  capacity.reserve("alice/p1");
  advance(65_000); // Docker has not acknowledged a launch. Its reservation still holds.
  capacity.reserve("alice/p2");
  assert.deepEqual(capacity.snapshot().reasons, ["runtime_slice_memory"]);
  assert.throws(() => capacity.reserve("bob/p3"), { status: 429, code: "runtime_capacity_full", retryAfterSeconds: 5 });
  capacity.launched("alice/p1");
  advance(65_000);
  capacity.reserve("bob/p3");
  capacity.release("bob/p3");
  assert.equal(capacity.snapshot().reservedStarts, 1);
});

test("host memory and each storage filesystem independently refuse new starts", () => {
  const { capacity, files, diskMiB } = host();
  files.meminfo = "MemAvailable: 1310720 kB";
  for (const key of Object.keys(diskMiB)) diskMiB[key] = 2048;
  assert.deepEqual(capacity.snapshot().reasons, ["host_memory", "docker_storage", "container_storage", "project_storage"]);
  assert.throws(() => capacity.reserve("denied"), { code: "runtime_capacity_full" });
  assert.equal(capacity.snapshot().reservedStarts, 0);
});

test("an unreadable host, wrong slice mount or unbounded slice cannot admit a runtime", () => {
  for (const [key, invalid] of [["mountinfo", mount.replace("/evimed.slice/", "/different.slice/")],
    ["meminfo", "MemFree: 9000 kB"], ["memory.current", ""], ["memory.max", "max"], ["memory.high", "max"]]) {
    const { capacity, files } = host();
    files[key] = invalid;
    assert.equal(capacity.snapshot().status, "unavailable");
    assert.throws(() => capacity.reserve("p"), { status: 503, code: "runtime_controller_limits_invalid" });
  }
  const { capacity, diskMiB } = host();
  delete diskMiB["container-storage"];
  assert.equal(capacity.snapshot().status, "unavailable");
  assert.throws(() => adaptiveCapacitySettings({ runtimeHostDiskReserveMiB: 0 }, {}), /positive integer/);
});

test("a private cgroup namespace can verify the kernel's sibling slice mount", () => {
  const { capacity, files } = host();
  files.mountinfo = mount.replace("0:23 /evimed", "0:23 /../../evimed");
  assert.equal(capacity.snapshot().status, "available");
  files.mountinfo = mount.replace("0:23 /evimed", "0:23 /another/../../evimed");
  assert.equal(capacity.snapshot().status, "unavailable");
});

test("only adaptive Docker starts trade the global count for the shared slice, keeping the per-user ceiling (B2-4), and retaining container limits", async () => {
  const fixed = loadConfig({ runtimeSandboxMode: "docker", runtimeCapacityMode: "fixed", maxRunningRuntimes: 2, maxRunningRuntimesPerUser: 1 });
  const project = id => ({ id, userId: "alice", workspaceDir: "/tmp/data/workspace", runtimeDir: "/tmp/data/runtime" });
  assert.deepEqual([config.maxRunningRuntimes, config.maxRunningRuntimesPerUser], [null, 1], "B2-4: only the global count is replaced by the host's headroom");
  assert.deepEqual([fixed.maxRunningRuntimes, fixed.maxRunningRuntimesPerUser], [2, 1]);
  for (const cfg of [fixed, config]) {
    const manager = new RuntimeManager(cfg);
    manager.starts.set(manager.key(project("p1")), Promise.resolve());
    if (cfg === fixed) assert.throws(() => manager.enforceRuntimeCapacity(project("p2")), { code: "runtime_limit_exceeded" });
    else assert.throws(() => manager.enforceRuntimeCapacity(project("p2")), { code: "runtime_limit_exceeded" }, "B2-4: the researcher's ceiling holds in adaptive mode too");
    const args = buildRuntimeLaunchPlan(cfg, project("p2"), 49152).args;
    assert.equal(args.includes("--cgroup-parent"), cfg === config);
    if (cfg === config) assert.equal(args[args.indexOf("--cgroup-parent") + 1], "evimed-runtimes.slice");
    for (const [flag, value] of [["--memory", cfg.runtimeMemoryLimit], ["--cpus", cfg.runtimeCpuLimit], ["--pids-limit", cfg.runtimePidsLimit]]) {
      assert.equal(args[args.indexOf(flag) + 1], String(value));
    }
  }
  assert.throws(() => loadConfig({ runtimeSandboxMode: "docker", runtimeProvider: "agentbay", runtimeCapacityMode: "adaptive" }), /Docker kernel sandbox/);
  assert.throws(() => new RuntimeManager({ ...config, runtimeControllerMode: "direct" }).assertDockerControlBoundary(), { code: "runtime_controller_required" });
});

test("the web manager accepts transient pressure, refuses missing probes and a stale fixed-mode controller", async () => {
  const manager = new RuntimeManager(config);
  const { capacity, diskMiB } = host();
  let health = { runtimeCapacityMode: "adaptive", maxRunningRuntimes: null, maxRunningRuntimesPerUser: 1, hostCapacity: capacity.snapshot() };
  manager.runtimeController = { health: async () => health };
  await manager.controllerHealth();
  diskMiB.data = 0;
  health.hostCapacity = capacity.snapshot();
  await manager.controllerHealth();
  assert.equal(manager.controllerHostCapacity.status, "pressure");
  delete diskMiB.data;
  health.hostCapacity = capacity.snapshot();
  await assert.rejects(manager.controllerHealth(), { code: "runtime_controller_limits_invalid" });
  health = { maxRunningRuntimes: 8, maxRunningRuntimesPerUser: 4 };
  await assert.rejects(manager.controllerHealth(), { code: "runtime_controller_limit_mismatch" });
});
